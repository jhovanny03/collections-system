// Run: node --test functions/failedPayments.test.js
// Failed payments page: failed MyCase charges grouped by client, paid later or not.
const test = require("node:test");
const assert = require("node:assert/strict");
const { sourceOf, contactAfter, failedPaymentsReport } = require("./failedPayments");

test("how a try was made: a note = online, the 15th = likely autopay, else the firm", () => {
  assert.equal(sourceOf("2026-11-15", ""), "auto");
  assert.equal(sourceOf("2026-11-15", "Monthly payment"), "online");
  assert.equal(sourceOf("2026-11-20", ""), "firm");
});

test("groups failed tries by case, finds who paid later, and leaves refunds apart", () => {
  const P = (caseId, date, amount, status = "error", extra = {}) => ({ caseId, date, amount, status, type: "PURCHASE", notes: "", clientName: `Client ${caseId}`, ...extra });
  const payments = [
    P("1", "2026-11-15", 500), P("1", "2026-11-20", 500, "error", { notes: "November" }), P("1", "2026-11-22", 500, "success"),
    P("2", "2026-11-15", 750), P("2", "2026-11-01", 750, "success"), // paid before the failure: not "paid later"
    P("3", "2026-11-30", -1000), // a refund that failed
    P("4", "2026-10-15", 300), // another month
  ];
  const byCase = new Map([["1", { row: { id: "c1", name: "Ana", amountDue: 0, phones: ["555"] }, client: { communicationLogs: [{ message: "[Follow-Ups • Failed payment • Card updated, will retry] new card", timestamp: "2026-11-21T15:00:00Z", user: "Arianna" }] }, onListMonths: new Set(["2026-11"]) }]]);
  const r = failedPaymentsReport(payments, { byCase, months: ["2026-10", "2026-11"], todayIso: "2026-11-30" })["2026-11"];
  assert.equal(r.k.clients, 2);
  assert.equal(r.k.attempts, 3);
  assert.equal(r.k.recovered, 1);
  assert.equal(r.k.repeat, 1);
  const ana = r.clients.find((c) => c.caseId === "1");
  assert.deepEqual(ana.paid, { d: "2026-11-22", a: 500 });
  assert.equal(ana.daysToPay, 2);
  assert.deepEqual(ana.tries.map((t) => t.src), ["auto", "online"]);
  assert.equal(ana.onList, true);
  assert.equal(ana.contact.outcome, "Card updated, will retry");
  const two = r.clients.find((c) => c.caseId === "2");
  assert.equal(two.paid, null);
  assert.equal(two.inApp, false);
  assert.equal(r.refunds.length, 1);
  assert.equal(r.refunds[0].amount, 1000);
  assert.equal(r.days.find((d) => d.d === 15).failed, 2);
  assert.deepEqual(r.k.bySource, { auto: 2, online: 1, firm: 0 });
});

test("only contact after the first failed try counts", () => {
  const client = { communicationLogs: [{ message: "[Follow-Ups • No answer] x", timestamp: "2026-11-10T15:00:00Z", user: "A" }] };
  assert.equal(contactAfter(client, "2026-11-15"), null);
  assert.equal(contactAfter(client, "2026-11-01").outcome, "No answer");
});

test("a failed refund retried many times is counted once; a refund sent later drops off", () => {
  const R = (caseId, invoiceId, date, amount, status = "error") => ({ caseId, invoiceId, date, amount, status, type: "REFUND", notes: "", clientName: `Client ${caseId}` });
  const payments = [
    // Wendy Gray: a $1,000 refund retried 7 times and a $500 refund retried 4 times
    ...["19", "19", "19", "19", "19", "30", "30"].map((d) => R("W", "inv1", `2026-11-${d}`, -1000)),
    ...["19", "19", "30", "30"].map((d) => R("W", "inv1", `2026-11-${d}`, -500)),
    // Vishvas: $4,350 failed; a $500 refund failed once, then went through
    R("V", "inv2", "2026-11-02", -4350), R("V", "inv3", "2026-11-02", -500), R("V", "inv3", "2026-11-02", -500, "success"),
  ];
  const r = failedPaymentsReport(payments, { byCase: new Map(), months: ["2026-11"], todayIso: "2026-12-02" })["2026-11"];
  const w = r.refunds.find((x) => x.caseId === "W");
  assert.equal(w.amount, 1500);
  assert.equal(w.count, 2);
  assert.equal(w.tries, 11);
  const v = r.refunds.find((x) => x.caseId === "V");
  assert.equal(v.amount, 4350);
  assert.equal(v.tries, 1);
});
