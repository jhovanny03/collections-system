// Run: node --test index.dates.test.js
// Plain "YYYY-MM-DD" dates are days in New York (index.js sets TZ), not UTC midnight.
process.env.FUNCTIONS_UNIT_TEST = "1";
const test = require("node:test");
const assert = require("node:assert/strict");
const { computeFollowUpItemForClient, toDate, unpaidInitialOf, getInstallmentAmountForDate } = require("./index")._test;

const docOf = (id, data) => ({ id, data: () => data });
const june = new Date(2026, 5, 16); // June 2026 cohort (due 15 Jun)

const client = (firstInstallmentDate) => ({
  firstName: "ANA", lastName: "DIAZ", status: "active",
  invoiceTotal: 6000, initialPaymentAmount: 1000, initialPaymentDate: "2026-01-10",
  installmentAmount: 500, firstInstallmentDate,
  payments: [
    { amount: 1000, date: "2026-01-10", kind: "initial" },
    { amount: 500, date: "2026-03-15" },
    { amount: 500, date: "2026-04-15" },
    { amount: 500, date: "2026-05-15" },
  ],
});

test("toDate reads YYYY-MM-DD as that day in New York", () => {
  const d = toDate("2026-03-01");
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()], [2026, 2, 1, 0]);
  assert.equal(toDate("not a date"), null);
  assert.equal(toDate("2026-03-01T12:00:00Z").getTime(), Date.parse("2026-03-01T12:00:00Z"));
});

test("a plan starting on the 1st is not a month further behind than one starting on the 2nd", () => {
  const first = computeFollowUpItemForClient(docOf("c1", client("2026-03-01")), june);
  const second = computeFollowUpItemForClient(docOf("c2", client("2026-03-02")), june);
  assert.ok(first && second);
  assert.equal(first.monthsBehind, second.monthsBehind);
  assert.equal(first.monthsBehind, 1); // March-May paid, June missed
  assert.equal(first.section, "current");
  assert.equal(first.pastDueTotal, second.pastDueTotal);
});

test("pay in full: not owed until the day after payInFullDue", () => {
  const c = { payInFull: true, payInFullDue: "2026-03-10", invoiceRoles: { 7: "full" }, initialPaymentAmount: 1000, payments: [] };
  assert.equal(unpaidInitialOf(c, new Date(2026, 2, 10, 12)), 0);
  assert.equal(unpaidInitialOf(c, new Date(2026, 2, 11, 1)), 1000);
});

test("no schedule segment: the client's monthly amount, 500 only when there is none", () => {
  const march = new Date(2026, 2, 15);
  assert.equal(getInstallmentAmountForDate({ installmentAmount: 350 }, march), 350);
  assert.equal(getInstallmentAmountForDate({ installmentAmount: "350" }, march), 350);
  assert.equal(getInstallmentAmountForDate({}, march), 500);
  assert.equal(getInstallmentAmountForDate({ installmentAmount: 350, installmentSchedule: [{ amount: 200, start: "2026-03-01", end: "2026-03-31" }] }, march), 200);
});

test("a schedule segment starting on the 15th covers that month's due date", () => {
  const c = { installmentAmount: 350, installmentSchedule: [{ amount: 200, start: "2026-03-15", end: "2026-12-15" }] };
  assert.equal(getInstallmentAmountForDate(c, new Date(2026, 2, 15)), 200);
  assert.equal(getInstallmentAmountForDate(c, new Date(2026, 11, 15)), 200);
});
