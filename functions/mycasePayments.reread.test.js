// Run: node --test functions/mycasePayments.reread.test.js
// The payments import starts 6 hours before its bookmark (rows reach the feed late), so
// every row that is read twice must be a no-op the second time. Also the allocation fixes.
const test = require("node:test");
const assert = require("node:assert/strict");
const { computeImport, planReversal, replayAllocations, runImport, buildAllocationRows, rewindCursor } = require("./mycasePayments");

const client = (over = {}) => ({
  id: "c1", firstName: "Ana", lastName: "Diaz", status: "active", mycaseCaseId: "500",
  invoiceTotal: 6000, initialPaymentAmount: 1500, initialPaymentDate: "2026-01-03", firstInstallmentDate: "2026-02-15",
  installmentSchedule: [{ amount: 500, start: "2026-02-01", end: "2046-02-01", note: "" }],
  invoiceRoles: { 10: "initial", 20: "installment", 30: "other" },
  payments: [], ...over,
});
const pay = (o) => ({ status: "success", transaction_type: "PURCHASE", case_id: "500", invoice_id: "20", amount: "500.00", payment_date: "2026-05-01", ...o });

/** In-memory store with the same re-read semantics as createFirestoreStore. */
function fakeStore(clients) {
  const s = {
    cursor: null, ledger: new Map(), handled: new Set(), reviews: new Map(),
    clients: new Map(clients.map((c) => [c.id, c])), reviewCalls: 0,
    getCursor: async () => s.cursor,
    saveCursor: async (c) => { s.cursor = c; },
    loadClientsByCaseId: async () => {
      const m = new Map();
      for (const c of s.clients.values()) m.set(String(c.mycaseCaseId), [c]);
      return m;
    },
    handledIds: async (ids) => new Set(ids.map(String).filter((i) => s.handled.has(i))),
    importPayment: async (c, p, opts) => {
      const id = `mycase_${p.id}`;
      if (s.ledger.has(id)) return "exists";
      const fresh = s.clients.get(c.id);
      const plan = computeImport(fresh, p, new Date(), opts);
      if (plan.skip) return plan.skip;
      s.ledger.set(id, plan.ledgerDoc);
      fresh.payments = [...(fresh.payments || []), plan.clientPayment];
      return "imported";
    },
    reversePayment: async (c, rev) => {
      const fresh = s.clients.get(c.id);
      const t = planReversal(fresh, rev);
      if (!t) return "no_match";
      fresh.payments = fresh.payments.filter((_, i) => i !== t.index);
      s.ledger.delete(t.ledgerId);
      s.handled.add(t.ledgerId.replace(/^mycase_/, ""));
      s.handled.add(String(rev.id));
      return "cancelled";
    },
    addReview: async (p, reason) => {
      s.reviewCalls++;
      const key = `${p.id}_${reason}`;
      if (s.reviews.has(key)) return false; // create-only, whatever its status
      s.reviews.set(key, { status: "open", payment: p });
      return true;
    },
  };
  return s;
}
const snapshot = (s) => JSON.stringify({
  ledger: [...s.ledger], handled: [...s.handled].sort(), reviews: [...s.reviews], clients: [...s.clients],
});

/** One-page feed that honours after_updated_at like the real service. */
function feedOf(rows) {
  return async (url) => {
    const after = new URL(url).searchParams.get("after_updated_at");
    const list = rows.filter((r) => !after || r.updated_at > after).map((r) => r.row);
    const last = rows.filter((r) => !after || r.updated_at > after).slice(-1)[0];
    return { ok: true, status: 200, json: async () => ({
      payments: list, has_more: false,
      next_cursor: last ? { after_updated_at: last.updated_at, after_id: String(last.row.id) } : null,
    }) };
  };
}
const run = (store, rows) => runImport({ store, baseUrl: "http://x", token: "t", fetchImpl: feedOf(rows), log: {} });

test("rewindCursor now lives in mycasePayments", () => {
  assert.deepEqual(rewindCursor({ after_updated_at: "2026-12-08T18:00:00.000Z", after_id: "9" }), { after_updated_at: "2026-12-08T12:00:00.000Z", after_id: "0" });
});

test("a late row older than the bookmark (within 6 hours) is imported", async () => {
  const store = fakeStore([client({ initialPaymentDate: "2026-01-03" })]);
  store.cursor = { after_updated_at: "2026-12-08T18:00:00.000Z", after_id: "50" };
  const rows = [
    { updated_at: "2026-12-08T11:00:00.000Z", row: pay({ id: "old", payment_date: "2026-03-01" }) }, // 7h behind: out of the window
    { updated_at: "2026-12-08T14:00:00.000Z", row: pay({ id: "late", payment_date: "2026-04-01" }) }, // 4h behind
  ];
  const r = await run(store, rows);
  assert.equal(r.imported, 1);
  assert.ok(store.ledger.has("mycase_late"));
  assert.ok(!store.ledger.has("mycase_old"));
});

test("re-reading an imported payment, a dismissed review and an applied reversal writes nothing", async () => {
  const c = client({ payments: [] });
  const store = fakeStore([c]);
  const rows = [
    { updated_at: "2026-12-08T10:00:00.000Z", row: pay({ id: "1", payment_date: "2026-02-15" }) },
    { updated_at: "2026-12-08T10:01:00.000Z", row: pay({ id: "2", payment_date: "2026-03-15" }) },
    { updated_at: "2026-12-08T10:02:00.000Z", row: pay({ id: "3", invoice_id: "99", payment_date: "2026-03-16" }) }, // untagged invoice -> review
    { updated_at: "2026-12-08T10:03:00.000Z", row: pay({ id: "r", amount: "-500.00", payment_date: "2026-03-20", transaction_type: "Rejection" }) },
  ];
  const first = await run(store, rows);
  assert.equal(first.imported, 2);
  assert.equal(first.reversed, 1);
  assert.equal(first.review, 1);
  store.reviews.get("3_untagged_invoice").status = "dismissed"; // staff dismissed it

  const before = snapshot(store);
  store.cursor = { after_updated_at: "2026-12-08T11:00:00.000Z", after_id: "r" }; // rows are inside the 6h window
  const second = await run(store, rows);
  assert.equal(snapshot(store), before, "nothing in the store changed");
  assert.equal(second.imported, 0);
  assert.equal(second.reversed, 0);
  assert.equal(second.review, 0, "no new review item counted");
  assert.equal(store.reviews.get("3_untagged_invoice").status, "dismissed");
});

test("a reversal with no match is reviewed once, not once per hourly run", async () => {
  const store = fakeStore([client()]);
  const rows = [{ updated_at: "2026-12-08T10:00:00.000Z", row: pay({ id: "r", amount: "-123.00", transaction_type: "VOID" }) }];
  assert.equal((await run(store, rows)).review, 1);
  store.cursor = { after_updated_at: "2026-12-08T11:00:00.000Z", after_id: "r" };
  const again = await run(store, rows);
  assert.equal(again.review, 0);
  assert.equal(store.reviews.size, 1);
});

/* ---- allocation fixes ---- */

test("plan anchor 2026-03-01 puts the first bucket in March (local date, not UTC)", () => {
  const c = client({ firstInstallmentDate: "2026-03-01", initialPaymentDate: "2026-01-03", payments: [] });
  const rows = buildAllocationRows({ client: c, paymentId: "mycase_x", paymentDate: "2026-03-10", amount: 500, createdAt: "x" });
  assert.equal(rows[0].dueMonthKey, "2026-03");
});

test("initial-kind and initial/full/other-invoice payments after initialPaymentDate are not installment money", () => {
  const c = client({
    firstInstallmentDate: "2026-02-15",
    payments: [
      { paymentId: "mycase_a", amount: 500, date: "2026-02-20", kind: "initial", invoiceId: "10" },
      { paymentId: "mycase_b", amount: 500, date: "2026-02-21", invoiceId: "30" },
    ],
  });
  const rows = buildAllocationRows({ client: c, paymentId: "mycase_n", paymentDate: "2026-03-10", amount: 500, createdAt: "x" });
  assert.equal(rows[0].dueMonthKey, "2026-02"); // February is still unpaid
  // A true installment payment still counts.
  c.payments.push({ paymentId: "mycase_c", amount: 500, date: "2026-02-22", invoiceId: "20" });
  assert.equal(buildAllocationRows({ client: c, paymentId: "mycase_n", paymentDate: "2026-03-10", amount: 500, createdAt: "x" })[0].dueMonthKey, "2026-03");
});

test("the last, smaller installment gets a bucket: cap 1000 at 300/month -> 300,300,300,100", () => {
  const c = client({
    invoiceTotal: 1000, initialPaymentAmount: 0, firstInstallmentDate: "2026-03-01",
    installmentSchedule: [], installmentAmount: 300, payments: [],
  });
  const rows = buildAllocationRows({ client: c, paymentId: "mycase_x", paymentDate: "2026-03-10", amount: 1000, createdAt: "x" });
  assert.deepEqual(rows.map((r) => r.appliedAmount), [300, 300, 300, 100]);
  assert.deepEqual(rows.map((r) => r.dueMonthKey), ["2026-03", "2026-04", "2026-05", "2026-06"]);
});
