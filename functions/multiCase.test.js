const test = require("node:test");
const assert = require("node:assert");
const { addCaseFields } = require("./multiCase");
const { buildSetupClient } = require("./mycaseSync");
const { combinedCase, closureUpdate } = require("./caseClosures");
const { combineWork } = require("./terminations");
const { clientPosition, planLedger } = require("./shared/billing/ledger");
const { planViews } = require("./shared/billing/plans");

// Sacheka McKenzie: I-751 ECB (paid in full), then an N400 on another MyCase case.
const ecb = {
  id: "ecb", status: "active", source: "mycase", mycaseCaseId: "33221971",
  invoiceTotal: 12500, initialPaymentAmount: 2000, initialPaymentDate: "2024-05-23", firstInstallmentDate: "2024-06-14",
  installmentSchedule: [{ amount: 500, start: "2024-06-01", end: "2044-06-01" }],
  plans: [{ invoiceId: "30074598", invoiceNumber: "53278", total: 10500, monthlyAmount: 500, startDate: "2024-06-14" }],
  invoiceRoles: { 29182747: "other", 29303041: "initial", 30074598: "installment" },
  payments: [{ date: "2024-05-23", amount: 2000, kind: "initial", invoiceId: "29303041" },
    ...Array.from({ length: 21 }, (_, i) => ({ date: new Date(2024, 5 + i, 15).toISOString().slice(0, 10), amount: 500, invoiceId: "30074598" }))],
};
const n400Case = { id: "36287479", name: "A(10-24) MCKENZIE, SACHEKA (N400)", practiceArea: "N400", status: "open", openedDate: "2024-10-24" };
const n400Invoices = [
  { id: "32461576", number: "1", invoiceDate: "2024-10-24", dueDate: "2024-10-24", total: 1000, paid: 1000, status: "paid" },
  { id: "43738235", number: "6559203", invoiceDate: "2026-02-11", dueDate: "2026-03-15", total: 1500, paid: 500, status: "partial" },
];
const built = buildSetupClient({
  caseDoc: n400Case, invoices: n400Invoices,
  roles: { 32461576: "initial", 43738235: "installment" },
  plans: [{ invoiceId: "43738235", monthlyAmount: 500, startDate: "2026-03-15" }],
  payments: [], by: "test",
});

test("a second case becomes its own plan on the same client", () => {
  const f = addCaseFields(ecb, built, { caseId: "36287479", caseDoc: n400Case, by: "Ana", at: "2026-12-07T00:00:00Z" });
  assert.deepEqual(f.mycaseCaseIds, ["33221971", "36287479"]);
  assert.equal(f.initialPaymentAmount, 3000);
  assert.equal(f.invoiceTotal, 13500);
  assert.equal(f.plans.length, 2);
  assert.equal(f.plans[1].caseId, "36287479");
  assert.match(f.plans[1].service, /^Other case: /);
  assert.equal(f.invoiceRoles["43738235"], "installment");
  assert.equal(f.invoiceRoles["30074598"], "installment");

  // With the N400 payments on the client: ECB done, N400 owes April and May ($1,000).
  const merged = { ...ecb, ...f, payments: [...ecb.payments,
    { date: "2024-10-24", amount: 1000, kind: "initial", invoiceId: "32461576" },
    { date: "2026-03-17", amount: 500, invoiceId: "43738235" }] };
  const views = planViews(merged);
  assert.equal(views.length, 2);
  assert.equal(planLedger(views[0], new Date(2026, 11, 7)).balance, 0);
  const pos = clientPosition(merged, new Date(2026, 11, 7));
  assert.equal(pos.owedNow, 1000);
  assert.equal(pos.initialOwed, 0);
});

test("guards: same case twice, no plan yet, a plan that would start first", () => {
  assert.throws(() => addCaseFields(ecb, built, { caseId: "33221971" }), /already follows/);
  assert.throws(() => addCaseFields({ ...ecb, plans: [] }, built, { caseId: "36287479" }), /no monthly plan/);
  const early = { ...built, plans: [{ ...built.plans[0], startDate: "2023-01-15" }] };
  assert.throws(() => addCaseFields(ecb, early, { caseId: "36287479" }), /starts before/);
});

test("closing: a client on two cases closes only when both are closed", () => {
  const client = { ...ecb, mycaseCaseIds: ["33221971", "36287479"] };
  const docs = new Map([["33221971", { status: "closed", closedDate: "2026-11-01" }], ["36287479", { status: "open" }]]);
  assert.equal(combinedCase(client, docs).status, "open");
  assert.equal(closureUpdate(client, combinedCase(client, docs), "2026-12-07T00:00:00Z"), null);
  docs.set("36287479", { status: "closed", closedDate: "2026-12-05" });
  const c = combinedCase(client, docs);
  assert.equal(c.status, "closed");
  assert.equal(c.closedDate, "2026-12-05");
  assert.equal(closureUpdate(client, c, "2026-12-07T00:00:00Z").update.status, "closed");
});

test("termination work done adds up the client's cases", () => {
  const w = combineWork([
    { caseId: "1", entries: 2, hours: 3, amount: 600, expenses: 50, expenseEntries: 1, byActivity: [{ activity: "Drafting", entries: 2, hours: 3, amount: 600 }], firstDate: "2024-01-01", lastDate: "2024-05-01" },
    { caseId: "2", entries: 1, hours: 1, amount: 200, expenses: 0, expenseEntries: 0, byActivity: [{ activity: "Drafting", entries: 1, hours: 1, amount: 200 }], firstDate: "2025-01-01", lastDate: "2026-01-01" },
  ]);
  assert.equal(w.amount, 800);
  assert.equal(w.hours, 4);
  assert.deepEqual(w.byActivity, [{ activity: "Drafting", entries: 3, hours: 4, amount: 800 }]);
  assert.equal(w.lastDate, "2026-01-01");
});
