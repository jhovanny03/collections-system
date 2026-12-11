// Run: node --test functions/duplicates.test.js
// Hand-entered records linked to the MyCase contact page (or only the case title): the sync
// must not create a second record for their case, and an existing pair is combined into the
// old hand record.
const test = require("node:test");
const assert = require("node:assert/strict");
const { candidatesFor, casesByNormTitle, releaseStaleHolds, linkClientToCase } = require("./linkIssues");
const { pointsAtCase, isUnlinkedHandRecord, combineDuplicateRecord, COPY_FIELDS } = require("./duplicates");
const { createFirestoreStore, createIntakeClient } = require("./mycasePaymentsStore");
const { caseFlags } = require("./mycaseSync");

/* ------------------------- in-memory Firestore double ------------------------- */
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
function applyUpdate(cur, upd) {
  const out = { ...cur };
  for (const [k, v] of Object.entries(upd)) {
    if (v && v.constructor && v.constructor.name === "ArrayUnionTransform") out[k] = [...(cur[k] || []), ...clone(v.elements)];
    else out[k] = clone(v);
  }
  return out;
}
function memDb(seed = {}, databaseId = "mycase-rebuild") {
  const data = {};
  for (const [col, docs] of Object.entries(seed)) data[col] = Object.fromEntries(Object.entries(docs).map(([id, d]) => [id, clone(d)]));
  const writes = [];
  const colOf = (c) => (data[c] = data[c] || {});
  const snapOf = (col, id) => ({ id, exists: id in colOf(col), data: () => clone(colOf(col)[id]), ref: refOf(col, id) });
  function refOf(col, id) {
    return {
      id, col,
      get: async () => snapOf(col, id),
      set: async (v, opts) => { writes.push(["set", col, id]); colOf(col)[id] = opts && opts.merge ? applyUpdate(colOf(col)[id] || {}, v) : applyUpdate({}, v); },
      update: async (v) => { if (!(id in colOf(col))) throw new Error(`NOT_FOUND ${col}/${id}`); writes.push(["update", col, id]); colOf(col)[id] = applyUpdate(colOf(col)[id], v); },
      create: async (v) => { if (id in colOf(col)) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 }); writes.push(["create", col, id]); colOf(col)[id] = applyUpdate({}, v); },
      delete: async () => { writes.push(["delete", col, id]); delete colOf(col)[id]; },
    };
  }
  function query(col, filters = []) {
    const run = () => Object.keys(colOf(col)).filter((id) => filters.every(([f, op, v]) => {
      const x = colOf(col)[id][f];
      if (op === "==") return x === v;
      if (op === "array-contains") return Array.isArray(x) && x.includes(v);
      if (op === "in") return v.includes(x);
      throw new Error(`op ${op}`);
    })).map((id) => snapOf(col, id));
    return {
      where: (f, op, v) => query(col, [...filters, [f, op, v]]),
      select: () => query(col, filters),
      get: async () => { const docs = run(); return { docs, empty: !docs.length, size: docs.length, forEach: (fn) => docs.forEach(fn) }; },
    };
  }
  const db = {
    databaseId,
    collection: (col) => ({ doc: (id) => refOf(col, String(id)), ...query(col) }),
    getAll: async (...refs) => refs.map((r) => snapOf(r.col, r.id)),
    batch: () => {
      const ops = [];
      const b = {
        set: (ref, v, o) => { ops.push(() => ref.set(v, o)); return b; },
        update: (ref, v) => { ops.push(() => ref.update(v)); return b; },
        delete: (ref) => { ops.push(() => ref.delete()); return b; },
        commit: async () => { if (ops.length > 500) throw new Error("batch too big"); for (const o of ops) await o(); },
      };
      return b;
    },
  };
  return { db, data, writes };
}

/* ------------------------------ candidatesFor ------------------------------ */

const VIRK_APP = "A (02-25) VIRK, NAGENDER SINGH (T-VISA IN REMOVAL +1 DERIVATIVE) Sacramento (SAC)";
const VIRK_MC = "F (02-25) VIRK, NAGENDER SINGH (T-VISA IN REMOVAL +1 DERIVATIVE) Sacramento (SAC)";

test("candidatesFor: a title that differs only in the letter is suggested when the map is given", async () => {
  const { db } = memDb({ mycaseCases: { 900: { id: "900", name: VIRK_MC, status: "open", clientIds: ["p9"] } } });
  const client = { id: "h1", caseTitle: VIRK_APP, myCaseLink: "" };
  assert.equal((await candidatesFor(db, client)).length, 0); // still usable without the map
  const byNormTitle = await casesByNormTitle(db);
  const list = await candidatesFor(db, client, { byNormTitle });
  assert.equal(list.length, 1);
  assert.equal(list[0].caseId, "900");
  assert.equal(list[0].reason, "The case title matches this MyCase case name (ignoring the A/F letter and the hold note).");
});

test("candidatesFor: a candidate case that already has a record says which one", async () => {
  const { db } = memDb({ mycaseCases: { 38161155: { id: "38161155", name: "F (03-25) EVANS, LILIETHA", status: "open", caseStage: "Intake", clientIds: ["59037638"] } } });
  const hand = { id: "0NR5", firstName: "LILIETHA", lastName: "EVANS", caseTitle: "A (03-25) EVANS, LILIETHA", myCaseLink: "https://law-firm-of-moumita-rahman-pllc.mycase.com/contacts/clients/59037638#x" };
  const auto = { id: "hp1k", firstName: "LILIETHA", lastName: "EVANS", source: "mycase", mycaseCaseId: "38161155" };
  const list = await candidatesFor(db, hand, { clientsByCaseId: new Map([["38161155", [auto]]]) });
  assert.equal(list[0].caseId, "38161155");
  assert.equal(list[0].existingClientId, "hp1k");
  assert.equal(list[0].existingClientName, "LILIETHA EVANS");
});

/* ------------------------------ pointsAtCase ------------------------------ */

const CONTACT = (id) => `https://law-firm-of-moumita-rahman-pllc.mycase.com/contacts/clients/${id}#:~:text=A`;

test("pointsAtCase: contact page with this as the only open case, or the same normalized title", () => {
  const k = { id: "38161155", name: "F (03-25) EVANS, LILIETHA (U VISA)", clientIds: ["59037638"] };
  const byContact = { myCaseLink: CONTACT("59037638"), caseTitle: "something else" };
  assert.equal(pointsAtCase(byContact, k, ["38161155"]), "contact");
  assert.equal(pointsAtCase(byContact, k, ["38161155", "123"]), null); // two open cases: unsure
  assert.equal(pointsAtCase(byContact, k, null), null);
  assert.equal(pointsAtCase({ myCaseLink: CONTACT("111"), caseTitle: "" }, k, ["38161155"]), null); // another person
  assert.equal(pointsAtCase({ caseTitle: "A (03-25) EVANS, LILIETHA (U VISA)" }, k), "title");
  // Only the title as the link text.
  assert.equal(pointsAtCase({ myCaseLink: "A (03-25) EVANS, LILIETHA (U VISA)" }, k), "title");
});

test("isUnlinkedHandRecord: open, not merged / set aside, and on no case", () => {
  assert.equal(isUnlinkedHandRecord({ status: "active", myCaseLink: CONTACT(1) }), true);
  assert.equal(isUnlinkedHandRecord({ status: "closed" }), false);
  assert.equal(isUnlinkedHandRecord({ mergedInto: "x" }), false);
  assert.equal(isUnlinkedHandRecord({ mycaseExcluded: true }), false);
  assert.equal(isUnlinkedHandRecord({ mycaseCaseId: "5" }), false);
  assert.equal(isUnlinkedHandRecord({ myCaseLink: "https://x.mycase.com/court_cases/5" }), false);
  assert.equal(isUnlinkedHandRecord({ mycaseCaseIds: ["5"] }), false);
});

/* ------------------------- autoCreatePending holds the case ------------------------- */

const intakeInv = (caseId) => ({ id: `inv${caseId}`, caseId, number: "IP-1", status: "sent", total: 1500, paid: 0, invoiceDate: "2026-12-05", dueDate: "2026-12-05", description: "Initial payment" });

function autoCreateWorld() {
  return memDb({
    clients: {
      hand: { firstName: "LILIETHA", lastName: "EVANS", status: "active", caseTitle: "A (03-25) EVANS, LILIETHA", myCaseLink: CONTACT("59037638"), payments: [{ amount: 300, date: "2025-03-10" }] },
      virk: { firstName: "NAGENDER", lastName: "VIRK", status: "active", caseTitle: VIRK_APP, myCaseLink: "" },
      closedHand: { firstName: "OLD", lastName: "ONE", status: "closed", caseTitle: "A (01-24) OLD, ONE" },
    },
    mycaseCases: {
      K1: { id: "K1", name: "F (03-25) EVANS, LILIETHA (U VISA)", status: "open", clientIds: ["59037638"], autoCreate: true, openedDate: "2026-12-05" },
      K2: { id: "K2", name: VIRK_MC, status: "open", clientIds: ["p2"], autoCreate: true, openedDate: "2026-12-05" },
      K3: { id: "K3", name: "F (12-26) NEW, PERSON (I-130)", status: "open", clientIds: ["p3"], autoCreate: true, openedDate: "2026-12-05", practiceArea: "Family" },
      K4: { id: "K4", name: "F (01-24) OLD, ONE", status: "open", clientIds: ["p4"], autoCreate: true, openedDate: "2026-12-05" },
    },
    mycaseInvoices: { invK1: intakeInv("K1"), invK2: intakeInv("K2"), invK3: intakeInv("K3"), invK4: intakeInv("K4") },
  });
}

test("autoCreatePending: a case an unlinked hand record points at is held, not created", async () => {
  const { db, data } = autoCreateWorld();
  const log = console.log; console.log = () => {};
  let created;
  try { created = await createFirestoreStore(db).autoCreatePending(); } finally { console.log = log; }
  // K1 (contact page, only open case) and K2 (title, other letter) held; K3 created; K4's
  // hand record is closed, so it is created too.
  assert.equal(created, 2);
  assert.ok(data.clients.mycase_K3);
  assert.ok(data.clients.mycase_K4);
  assert.equal(data.clients.mycase_K1, undefined);
  assert.equal(data.clients.mycase_K2, undefined);
  for (const [k, who] of [["K1", "hand"], ["K2", "virk"]]) {
    const c = data.mycaseCases[k];
    assert.equal(c.autoCreate, false);
    assert.equal(c.autoCreateHeld, true);
    assert.equal(c.heldForClientId, who);
    assert.match(c.heldReason, /Link problems/);
    assert.ok(c.heldAt);
  }
  assert.equal(data.mycaseCases.K1.heldCandidates[0].rule, "contact");
  assert.equal(data.mycaseCases.K2.heldCandidates[0].rule, "title");
});

test("createIntakeClient: a contact with two open cases is not held by the contact rule", async () => {
  const { db, data } = autoCreateWorld();
  data.mycaseCases.K9 = { id: "K9", name: "F (05-26) EVANS, LILIETHA (N-400)", status: "open", clientIds: ["59037638"] };
  data.clients.hand.caseTitle = "";
  const r = await createIntakeClient(db, "K1");
  assert.equal(r.created, true);
});

test("caseFlags: a held case is neither auto-created nor listed for setup", () => {
  const k = { id: "K", name: "X", status: "open", openedDate: "2026-12-05", autoCreateHeld: true };
  const f = caseFlags(k, [intakeInv("K")], [], [], new Date("2026-12-10T12:00:00Z"));
  assert.equal(f.autoCreate, false);
  assert.equal(f.needsSetup, false);
  const free = caseFlags({ ...k, autoCreateHeld: false }, [intakeInv("K")], [], [], new Date("2026-12-10T12:00:00Z"));
  assert.equal(free.autoCreate || free.needsSetup, true);
});

test("releaseStaleHolds: a hold whose record closed is lifted and the case auto-creates again", async () => {
  const { db, data } = memDb({
    mycaseCases: {
      A: { id: "A", autoCreateHeld: true, heldForClientId: "gone" },
      B: { id: "B", autoCreateHeld: true, heldForClientId: "still" },
      C: { id: "C", autoCreateHeld: true, heldForClientId: "still" },
    },
  });
  const all = [{ id: "gone", status: "closed" }, { id: "still", status: "active", myCaseLink: CONTACT(1) }];
  const n = await releaseStaleHolds(db, all, new Map([["C", [{ id: "x" }]]]));
  assert.equal(n, 2);
  assert.equal(data.mycaseCases.A.autoCreateHeld, false);
  assert.equal(data.mycaseCases.A.autoCreate, true);
  assert.equal(data.mycaseCases.B.autoCreateHeld, true);
  assert.equal(data.mycaseCases.C.autoCreateHeld, false); // has a record now: just cleared
  assert.equal(data.mycaseCases.C.autoCreate, undefined);
});

test("linkClientToCase clears a hold on the case", async () => {
  const { db, data } = memDb({
    clients: { h: { status: "active", myCaseLink: CONTACT(1) } },
    mycaseCases: { 77: { id: "77", autoCreateHeld: true, heldForClientId: "h", heldReason: "x" } },
  }, "(default)");
  await linkClientToCase(db, { clientId: "h", caseId: "77", by: "me" });
  assert.equal(data.mycaseCases["77"].autoCreateHeld, false);
  assert.equal(data.mycaseCases["77"].heldForClientId, null);
  assert.equal(data.mycaseCases["77"].trackedClientId, "h");
});

/* ------------------------------ combineDuplicateRecord ------------------------------ */

function pairWorld(over = {}) {
  return memDb({
    clients: {
      keep: {
        firstName: "LILIETHA", lastName: "EVANS", status: "active", caseTitle: "A (03-25) EVANS, LILIETHA", caseType: "U VISA", caseStatus: "ACTIVE",
        myCaseLink: CONTACT("59037638"), payments: [{ amount: 300, date: "2025-03-10" }, { amount: 200, date: "2025-04-10" }],
        communicationLogs: [{ message: "Called, will pay Friday", timestamp: "2026-11-01T00:00:00Z", user: "a" }],
        paymentPromise: { date: "2026-12-20", amount: 200 }, skipMonths: ["2026-01"], callStats: { calls: 4 }, lastContactDate: "2026-11-01",
        ...(over.keep || {}),
      },
      dup: {
        firstName: "LILIETHA", lastName: "EVANS", status: "active", caseTitle: "F (03-25) EVANS, LILIETHA", caseType: "U VISA", caseStatus: "ACTIVE",
        myCaseLink: "https://law-firm-of-moumita-rahman-pllc.mycase.com/court_cases/38161155", mycaseCaseId: "38161155",
        mycaseClientNames: ["Lilietha Evans"], invoiceRoles: { 501: "initial" }, plans: [], invoiceTotal: 6000, mycaseFlatFee: 6000,
        initialPaymentAmount: 1500, initialPaymentDate: "2026-12-07", firstInstallmentDate: null, installmentSchedule: [],
        awaitingPlan: true, source: "mycase", autoCreatedAt: "2026-12-07T10:00:00Z", invoiceUpdatedAt: "2026-12-07T10:00:00Z", invoiceUpdatedBy: "MyCase intake",
        mycasePhones: ["+15550001111"], mycaseStage: "Intake", mycaseCaseStatus: "open",
        payments: [{ id: "mycase_p1", amount: 1500, date: "2026-12-07", kind: "initial" }],
        communicationLogs: [{ message: "Welcome call done", timestamp: "2026-12-08T00:00:00Z", user: "b" }],
        createdAt: "2026-12-07T10:00:00Z",
        ...(over.dup || {}),
      },
      ...(over.clients || {}),
    },
    mycaseCases: { 38161155: { id: "38161155", name: "F (03-25) EVANS, LILIETHA", status: "open", caseStage: "Intake", clientIds: ["59037638"], trackedClientId: "dup", ...(over.case || {}) } },
    payments: {
      mycase_p1: { clientId: "dup", clientName: "LILIETHA EVANS", amount: 1500 },
      typed1: { clientId: "keep", amount: 300 },
      other: { clientId: "someone", amount: 1 },
    },
    paymentAllocations: { typedA: { clientId: "keep" } },
    paymentPromises: { pp1: { clientId: "dup", status: "open" } },
    terminations: {},
    tasks: { t1: { kind: "dq_phone", itemId: "dup", itemKey: "dq_phone:dup" } },
    ringcentralCalls: { call1: { clientIds: ["dup"] }, call2: { clientIds: ["dup", "keep"] }, call3: { clientIds: ["other"] } },
    mycaseLinkIssues: { unlinked_keep: { type: "unlinked" } },
  });
}

test("combineDuplicateRecord: dry run reports the plan and writes nothing", async () => {
  const { db, data, writes } = pairWorld();
  const before = JSON.stringify(data);
  const r = await combineDuplicateRecord(db, { keepId: "keep", dupId: "dup", by: "me", dryRun: true });
  assert.equal(writes.length, 0);
  assert.equal(JSON.stringify(data), before);
  assert.equal(r.dryRun, true);
  assert.equal(r.rule, "contact");
  assert.equal(r.caseId, "38161155");
  assert.ok(r.fieldsCopied.includes("invoiceRoles") && r.fieldsCopied.includes("mycaseCaseId") && !r.fieldsCopied.includes("source"));
  assert.ok(r.fieldsNotOnDuplicate.includes("payInFull"));
  assert.equal(r.typedPaymentsToLegacy, 2);
  assert.equal(r.mycasePayments, 1);
  assert.deepEqual(r.ledgerRepointed, { payments: 1, paymentAllocations: 0 });
  assert.deepEqual(r.keepTypedLedgerDeleted, { payments: 1, paymentAllocations: 1 });
  assert.equal(r.notesMoved, 1);
  assert.deepEqual(r.relatedRepointed, { paymentPromises: 1, terminations: 0, ringcentralCalls: 2, tasks: 1 });
});

test("combineDuplicateRecord: keeps the hand record and moves the MyCase side onto it", async () => {
  const { db, data } = pairWorld();
  await combineDuplicateRecord(db, { keepId: "keep", dupId: "dup", by: "me" });
  const k = data.clients.keep; const d = data.clients.dup;
  // MyCase fields copied.
  const { clients: orig } = pairWorld().data;
  for (const f of ["myCaseLink", "mycaseCaseId", "invoiceRoles", "plans", "invoiceTotal", "initialPaymentAmount", "initialPaymentDate", "firstInstallmentDate", "installmentSchedule", "awaitingPlan", "mycasePhones", "mycaseStage", "mycaseCaseStatus", "mycaseFlatFee", "mycaseClientNames", "autoCreatedAt", "invoiceUpdatedBy"]) {
    assert.deepEqual(k[f], orig.dup[f], f);
  }
  // The team's case type and source stay: source is not copied from the MyCase record.
  assert.equal(k.source, orig.keep.source);
  assert.equal(k.mycaseCaseId, "38161155");
  assert.deepEqual(k.invoiceRoles, { 501: "initial" });
  assert.equal(k.invoiceTotal, 6000);
  assert.equal(k.awaitingPlan, true);
  assert.equal(k.previousMyCaseLink, CONTACT("59037638"));
  assert.equal("payInFull" in k, false); // only fields present on the duplicate
  // Own fields kept.
  assert.equal(k.caseTitle, "A (03-25) EVANS, LILIETHA");
  assert.equal(k.status, "active");
  assert.deepEqual(k.paymentPromise, { date: "2026-12-20", amount: 200 });
  assert.deepEqual(k.skipMonths, ["2026-01"]);
  assert.deepEqual(k.callStats, { calls: 4 });
  assert.equal(k.lastContactDate, "2026-11-01");
  // Payments swapped.
  assert.equal(k.legacyPayments.length, 2);
  assert.deepEqual(k.payments.map((p) => p.id), ["mycase_p1"]);
  // Ledger re-pointed (id kept), the hand-typed rows gone, others untouched.
  assert.equal(data.payments.mycase_p1.clientId, "keep");
  assert.equal(data.payments.mycase_p1.caseTitle, "A (03-25) EVANS, LILIETHA");
  assert.equal(data.payments.typed1, undefined);
  assert.equal(data.paymentAllocations.typedA, undefined);
  assert.equal(data.payments.other.clientId, "someone");
  // Notes moved, plus the log line.
  const msgs = k.communicationLogs.map((l) => l.message);
  assert.equal(msgs[0], "Called, will pay Friday");
  assert.ok(msgs.includes("[from the MyCase record] Welcome call done"));
  assert.ok(msgs.includes("Combined with the duplicate record created from MyCase (case F (03-25) EVANS, LILIETHA)."));
  assert.equal(k.mergedRecords[0].clientId, "dup");
  // Duplicate closed like a merge source.
  assert.equal(d.status, "closed");
  assert.equal(d.closedReason, "Duplicate of LILIETHA EVANS");
  assert.equal(d.mergedInto, "keep");
  assert.equal(d.mycaseExcluded, true);
  assert.deepEqual(d.payments, []);
  assert.equal(d.mergedPayments.length, 1);
  // Case and issues.
  assert.equal(data.mycaseCases["38161155"].trackedClientId, "keep");
  assert.equal(data.mycaseCases["38161155"].autoCreateHeld, false);
  assert.equal(data.mycaseLinkIssues.unlinked_keep, undefined);
  // Related docs.
  assert.equal(data.paymentPromises.pp1.clientId, "keep");
  // Calls move to the kept record (no double entry), others untouched.
  assert.deepEqual(data.ringcentralCalls.call1.clientIds, ["keep"]);
  assert.deepEqual(data.ringcentralCalls.call2.clientIds, ["keep"]);
  assert.deepEqual(data.ringcentralCalls.call3.clientIds, ["other"]);
  assert.equal(data.tasks.t1.itemId, "keep");
  assert.equal(data.tasks.t1.itemKey, "dq_phone:keep");
  // Re-running is refused (the kept record is linked now).
  await assert.rejects(combineDuplicateRecord(db, { keepId: "keep", dupId: "dup" }), /already linked|closed or merged/);
});

test("combineDuplicateRecord: a hand record that already had legacyPayments keeps them (like the rebuild)", async () => {
  const { db, data } = pairWorld({ keep: { legacyPayments: [{ amount: 1, date: "2024-01-01" }] } });
  await combineDuplicateRecord(db, { keepId: "keep", dupId: "dup" });
  assert.deepEqual(data.clients.keep.legacyPayments, [{ amount: 1, date: "2024-01-01" }]);
});

test("combineDuplicateRecord: guards", async () => {
  const run = (over, args = {}) => { const { db } = pairWorld(over); return combineDuplicateRecord(db, { keepId: "keep", dupId: "dup", ...args }); };
  await assert.rejects(run({ keep: { status: "closed" } }), /closed/);
  await assert.rejects(run({ keep: { mycaseCaseId: "1" } }), /already linked/);
  await assert.rejects(run({ keep: { myCaseLink: "https://x.mycase.com/court_cases/1" } }), /already linked/);
  await assert.rejects(run({ dup: { mycaseCaseIds: ["999"] } }), /several MyCase cases/);
  await assert.rejects(run({ dup: { status: "closed" } }), /closed or merged/);
  await assert.rejects(run({ dup: { mergedInto: "x" } }), /closed or merged/);
  // Not pointing at the case: another contact and another title.
  const off = { keep: { myCaseLink: CONTACT("1"), caseTitle: "A (01-20) SOMEONE ELSE" } };
  await assert.rejects(run(off), /does not point at this case/);
  const forced = await run(off, { force: true, dryRun: true });
  assert.equal(forced.rule, "forced");
  // The title rule alone is enough.
  const byTitle = await run({ keep: { myCaseLink: "", caseTitle: "A (03-25) EVANS, LILIETHA" } }, { dryRun: true });
  assert.equal(byTitle.rule, "title");
  // The contact has a second open case: the contact rule no longer applies (title still differs here).
  {
    const { db, data } = pairWorld({ keep: { caseTitle: "" } });
    data.mycaseCases.other = { id: "other", name: "Z", status: "open", clientIds: ["59037638"] };
    await assert.rejects(combineDuplicateRecord(db, { keepId: "keep", dupId: "dup" }), /does not point at this case/);
  }
  // Only in the rebuild database.
  const { db } = pairWorld();
  db.databaseId = "(default)";
  const saved = process.env.FIRESTORE_EMULATOR_HOST; delete process.env.FIRESTORE_EMULATOR_HOST;
  try { await assert.rejects(combineDuplicateRecord(db, { keepId: "keep", dupId: "dup", dryRun: true }), /only allowed in the "mycase-rebuild" database/); } finally { if (saved !== undefined) process.env.FIRESTORE_EMULATOR_HOST = saved; }
});

test("COPY_FIELDS never includes the kept record's own fields", () => {
  for (const f of ["firstName", "lastName", "caseTitle", "caseType", "caseStatus", "status", "communicationLogs", "paymentPromise", "skipMonths", "callStats", "createdAt", "payments"]) {
    assert.equal(COPY_FIELDS.includes(f), false, f);
  }
});
