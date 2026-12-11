// Run: node --test functions/mycasePaymentsStore.test.js
// Store-level fixes: history import survives one bad payment; phones are one union per client;
// refreshCases stays under the 500-write batch limit.
const test = require("node:test");
const assert = require("node:assert/strict");
const { importCaseHistory, createFirestoreStore } = require("./mycasePaymentsStore");

const client = () => ({
  id: "c1", mycaseCaseId: "500", invoiceRoles: { 20: "installment" }, payments: [],
  firstInstallmentDate: "2026-02-15", invoiceTotal: 6000, initialPaymentAmount: 0,
});
const hist = (id, date) => ({ id: String(id), date, feed: { id: String(id), status: "success", transaction_type: "PURCHASE", case_id: "500", invoice_id: "20", amount: "500.00", payment_date: date } });

test("importCaseHistory: one failing payment goes to review as import_failed and the rest still import", async () => {
  const reviews = [];
  const imported = [];
  const store = {
    importPayment: async (c, p) => { if (p.id === "2") throw new Error("boom"); imported.push(p.id); return "imported"; },
    addReview: async (p, reason) => { reviews.push([p.id, reason]); },
  };
  const warn = console.warn; console.warn = () => {};
  let r;
  try { r = await importCaseHistory(null, store, client(), [hist(1, "2026-02-15"), hist(2, "2026-03-15"), hist(3, "2026-04-15")]); } finally { console.warn = warn; }
  assert.deepEqual(imported, ["1", "3"]);
  assert.deepEqual(reviews, [["2", "import_failed"]]);
  assert.equal(r.imported, 2);
  assert.equal(r.failed, 1);
});

test("importCaseHistory: if the review write also fails, it is logged and the loop continues", async () => {
  const imported = [];
  const store = {
    importPayment: async (c, p) => { if (p.id === "1") throw new Error("boom"); imported.push(p.id); return "imported"; },
    addReview: async () => { throw new Error("review down"); },
  };
  const warn = console.warn; console.warn = () => {};
  try { await importCaseHistory(null, store, client(), [hist(1, "2026-02-15"), hist(2, "2026-03-15")]); } finally { console.warn = warn; }
  assert.deepEqual(imported, ["2"]);
});

/** Tiny Firestore double: collections of docs, getAll, batches that record their size. */
function fakeDb(data) {
  const batches = [];
  const updates = [];
  const snap = (col, id) => ({ id, exists: !!(data[col] && data[col][id]), data: () => data[col][id], ref: { col, id } });
  const db = {
    collection: (col) => ({
      doc: (id) => ({ col, id }),
      where: (field, op, val) => ({
        select: () => ({ get: async () => ({ forEach: (fn) => Object.keys(data[col] || {}).filter((id) => (data[col][id][field] || []).some((x) => val.includes(x))).forEach((id) => fn({ id })) }) }),
      }),
    }),
    getAll: async (...refs) => refs.map((r) => snap(r.col, r.id)),
    batch: () => {
      const b = { n: 0, update: (ref, v) => { b.n++; updates.push([ref.id, v]); }, set: () => { b.n++; }, commit: async () => { batches.push(b.n); } };
      return b;
    },
  };
  return { db, batches, updates };
}

test("refreshPhones: a client on two cases gets one union of both cases' numbers, written once", async () => {
  const data = {
    mycaseCases: { A: { clientIds: ["p1"] }, B: { clientIds: ["p2"] } },
    mycaseClients: { p1: { phones: ["+15550000001"] }, p2: { phones: ["+15550000002"] } },
  };
  const { db, updates } = fakeDb(data);
  const store = createFirestoreStore(db);
  const multi = { id: "m", mycaseCaseId: "A", mycaseCaseIds: ["B"] };
  store.loadClientsByCaseId = async () => new Map([["A", [multi]], ["B", [multi]]]);
  const r = await store.refreshPhones({ caseIds: ["A", "B"] });
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0][1].mycasePhones.sort(), ["+15550000001", "+15550000002"]);
  assert.equal(r.clients, 1);
  // Only one of its cases touched: still the union over both cases.
  updates.length = 0;
  multi.mycasePhones = [];
  await store.refreshPhones({ caseIds: ["B"] });
  assert.deepEqual(updates[0][1].mycasePhones.sort(), ["+15550000001", "+15550000002"]);
  // Unchanged -> no write.
  updates.length = 0;
  multi.mycasePhones = ["+15550000001", "+15550000002"];
  await store.refreshPhones({ caseIds: ["A"] });
  assert.equal(updates.length, 0);
});

test("refreshCases: batches never exceed 450 writes even at 3 writes per case", async () => {
  const N = 400;
  const cases = {}; const clientsByCase = new Map();
  for (let i = 0; i < N; i++) {
    cases[`k${i}`] = { name: "X", status: "open", caseStage: "New", practiceArea: "VAWA" };
    clientsByCase.set(`k${i}`, [{ id: `cl${i}`, source: "mycase", mycaseCaseId: `k${i}`, awaitingPlan: true, invoiceTotal: 0, caseType: "OTHER", mycaseStage: "Old" }]);
  }
  const { db, batches } = fakeDb({ mycaseCases: cases });
  // collections for invoices/payments: empty
  const base = db.collection;
  db.collection = (col) => (col === "mycaseCases" ? base(col) : { ...base(col), where: () => ({ get: async () => ({ forEach: () => {} }), select: () => ({ get: async () => ({ forEach: () => {} }) }) }), get: async () => ({ forEach: () => {} }), select: () => ({ get: async () => ({ forEach: () => {} }) }) });
  const store = createFirestoreStore(db);
  await store.refreshCases(Object.keys(cases), clientsByCase);
  assert.ok(batches.length >= 1);
  assert.ok(batches.every((n) => n <= 450), JSON.stringify(batches));
  assert.ok(batches.length > 1, "split across several batches: " + JSON.stringify(batches));
  assert.ok(batches.reduce((a, b) => a + b, 0) >= N); // at least the flags write per case
});

test("upsertMirror: an invoice deleted in MyCase leaves the mirror and is logged; live ones are upserted; batches stay under 500 writes", async () => {
  const ops = []; const batches = [];
  const db = {
    collection: (col) => ({ doc: (id) => ({ col, id }) }),
    batch: () => {
      const b = { n: 0, set: (ref, v) => { b.n++; ops.push(["set", ref.col, ref.id, v]); }, delete: (ref) => { b.n++; ops.push(["delete", ref.col, ref.id]); }, commit: async () => { batches.push(b.n); } };
      return b;
    },
  };
  const store = createFirestoreStore(db);
  const row = (id, deleted) => ({ id, case_id: "41833484", invoice_number: `N${id}`, status: "sent", total_amount: "3000", paid_amount: "0", deleted_at: deleted ? "2026-12-12T07:31:00.000Z" : null });
  await store.upsertMirror("invoices", [row("1", false), row("2", true)]);
  assert.deepEqual(ops.map((o) => o.slice(0, 3)), [["set", "mycaseInvoices", "1"], ["delete", "mycaseInvoices", "2"], ["set", "mycaseDeletedInvoices", "2"]]);
  assert.equal(ops[2][3].deletedAt, "2026-12-12T07:31:00.000Z");
  assert.equal(ops[2][3].caseId, "41833484");
  // Worst case, every row deleted: two writes each, still under the 500-write limit per batch.
  ops.length = 0; batches.length = 0;
  await store.upsertMirror("invoices", Array.from({ length: 600 }, (_, i) => row(String(i), true)));
  assert.ok(batches.every((n) => n <= 500), String(batches));
  assert.equal(ops.length, 1200);
});
