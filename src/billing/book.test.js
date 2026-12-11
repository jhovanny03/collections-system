import { clientRows, summarize, allPayments } from "./book";

// $500/month from Aug 2026, $6,000 after a $1,000 initial payment.
const client = (id, payments) => ({
  id, firstName: "Ana", lastName: id, status: "active", invoiceTotal: 7000, initialPaymentAmount: 1000,
  initialPaymentDate: "2026-07-01", firstInstallmentDate: "2026-08-15",
  installmentSchedule: [{ amount: 500, start: "2026-08-01", end: "2046-08-01" }], payments,
});
const pay = (date, amount = 500) => ({ date, amount });
const book = (clients, asOf) => summarize(clientRows(clients, asOf), allPayments(clients), asOf);

describe("Past due this month before the 15th", () => {
  // Both up to date through November; one paid December early.
  const clients = [
    client("early", ["2026-08-15", "2026-09-15", "2026-10-15", "2026-11-15", "2026-12-02"].map((d) => pay(d))),
    client("notYet", ["2026-08-15", "2026-09-15", "2026-10-15", "2026-11-15"].map((d) => pay(d))),
  ];
  test("on Dec 3 nobody has missed December: not due until the 15th", () => {
    const s = book(clients, new Date(2026, 11, 3, 12));
    expect(s.pastDue).toMatchObject({ clients: 0, amount: 0, behindAmount: 0, behindClients: 0, notDueYet: true });
    // Due vs collected for the month is unchanged: $1,000 due, $500 in.
    expect(s.month).toMatchObject({ expected: 1000, collectedOnPlan: 500 });
  });
  test("on the 14th still not due; due on the 15th itself", () => {
    expect(book(clients, new Date(2026, 11, 14, 23, 59)).pastDue.notDueYet).toBe(true);
    const s = book(clients, new Date(2026, 11, 15, 9));
    expect(s.pastDue).toMatchObject({ clients: 1, amount: 500, notDueYet: false });
  });
});

describe("Same point last month", () => {
  test("on Dec 31 last month's comparison runs through Nov 30, not Nov 28", () => {
    const c = client("x", ["2026-08-15", "2026-09-15", "2026-10-15", "2026-11-30"].map((d) => pay(d)));
    const s = book([c], new Date(2026, 11, 31, 12));
    expect(s.collected.lastMonthSameTime).toBe(500);
    expect(s.plan.lastMonthSameTime).toBe(500);
  });
  test("on Mar 31 it runs through the end of February", () => {
    const c = client("x", ["2026-08-15", "2026-09-15", "2026-10-15", "2026-11-15", "2026-12-15", "2027-01-15", "2027-02-28"].map((d) => pay(d)));
    const s = book([c], new Date(2027, 2, 31, 12));
    expect(s.collected.lastMonthSameTime).toBe(500);
    expect(s.plan.lastMonthSameTime).toBe(500);
  });
});
