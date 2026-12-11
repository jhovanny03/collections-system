import { allocationForMonth, catchUpForMonth, clientPosition } from "./ledger";
import { withMyCasePayments } from "./mycaseOverlay";

const base = {
  status: "active",
  invoiceTotal: 7000,
  initialPaymentAmount: 1000,
  initialPaymentDate: "2026-07-01",
  firstInstallmentDate: "2026-08-15",
  installmentSchedule: [{ amount: 500, start: "2026-08-01", end: "2046-08-01" }],
};
const nov20 = new Date(2026, 10, 20, 12);

describe("payment allocation", () => {
  test("each month lists the payments that paid it, oldest month first", () => {
    // Aug paid on time; nothing in Sep; Oct 20 $500 pays Sep; Nov 16 $700 pays Oct + $200 of Nov.
    const c = { ...base, payments: [{ date: "2026-08-15", amount: 500 }, { date: "2026-10-20", amount: 500 }, { date: "2026-11-16", amount: 700, recordedBy: "Miguel" }] };
    const [sep] = allocationForMonth(c, "2026-09", nov20);
    expect(sep.paid).toBe(500);
    expect(sep.pieces.map((p) => p.date.getMonth())).toEqual([9]); // paid in October
    const [oct] = allocationForMonth(c, "2026-10", nov20);
    expect(oct.paid).toBe(500);
    const [nov] = allocationForMonth(c, "2026-11", nov20);
    expect(nov.paid).toBe(200);
    expect(nov.pieces).toEqual([expect.objectContaining({ amount: 200, by: "Miguel" })]);
  });
});

describe("month in progress and catch-up payments", () => {
  const dec4 = new Date(2026, 11, 4, 12);
  test("a month before its 15th shows what came in so far", () => {
    // Aug-Nov paid on time; Dec 2 $500 pays December early.
    const pays = ["2026-08-15", "2026-09-15", "2026-10-15", "2026-11-15", "2026-12-02"].map((date) => ({ date, amount: 500 }));
    const [dec] = allocationForMonth({ ...base, payments: pays }, "2026-12", dec4);
    expect(dec).toMatchObject({ due: 500, paid: 500, wasCurrent: true });
  });
  test("catch-up: money in the month that paid older months", () => {
    // Aug paid; Sep, Oct, Nov unpaid; Dec 3 $1,200 pays Sep, Oct and $200 of Nov.
    const c = { ...base, payments: [{ date: "2026-08-15", amount: 500 }, { date: "2026-12-03", amount: 1200 }] };
    const r = catchUpForMonth(c, "2026-12", dec4);
    expect(r).toMatchObject({ toOlder: 1200, toThis: 0, monthsCovered: ["2026-09", "2026-10", "2026-11"] });
    expect(r.payments).toEqual([{ date: "2026-12-03", amount: 1200 }]);
    // On time in December: no catch-up.
    expect(catchUpForMonth({ ...base, payments: ["2026-08-15", "2026-09-15", "2026-10-15", "2026-11-15"].map((date) => ({ date, amount: 500 })) }, "2026-12", dec4)).toBeNull();
    // A past month: November's catch-up, with payments only through November.
    const n = catchUpForMonth({ ...base, payments: [{ date: "2026-08-15", amount: 500 }, { date: "2026-11-20", amount: 500 }, { date: "2026-12-03", amount: 500 }] }, "2026-11", dec4);
    expect(n).toMatchObject({ toOlder: 500, monthsCovered: ["2026-09"] });
  });
});

describe("hand-entered clients count MyCase payments, not typed ones", () => {
  const rec = (id, date, amount, role = null) => ({ id, date, amount, invoiceId: "9", role });
  test("MyCase list replaces typed payments; consultation fee left out; IP pays the initial", () => {
    const c = {
      ...base,
      myCaseLink: "https://x.mycase.com/court_cases/123",
      payments: [{ date: "2026-08-15", amount: 9999 }], // typed: ignored
      mycaseReceived: [rec("c", "2026-06-20", 150, "other"), rec("i", "2026-07-01", 1000, "initial"), rec("a", "2026-08-15", 500), rec("b", "2026-09-15", 500), rec("d", "2026-10-15", 500), rec("e", "2026-11-16", 500)],
    };
    const v = withMyCasePayments(c);
    expect(v.payments.map((p) => p.amount)).toEqual([1000, 500, 500, 500, 500]);
    expect(v.typedPayments).toHaveLength(1);
    expect(clientPosition(v, nov20).owedNow).toBe(0);
  });
  test("this month's live MyCase rows count before the sync stores them", () => {
    const c = { ...base, myCaseLink: "https://x.mycase.com/court_cases/123", payments: [], mycaseReceived: [rec("a", "2026-08-15", 500)] };
    const v = withMyCasePayments(c, [{ id: "z", date: "2026-11-16", amount: 500, status: "success", type: "PURCHASE" }, { id: "y", date: "2026-11-17", amount: 500, status: "error" }]);
    expect(v.payments.map((p) => p.paymentId)).toEqual(["mycase_a", "mycase_z"]);
  });
  test("rebuilt clients, and hand-entered clients with no case link or no list, are unchanged", () => {
    const typed = { ...base, payments: [{ date: "2026-08-15", amount: 500 }] };
    expect(withMyCasePayments({ ...typed, invoiceRoles: { 9: "installment" }, myCaseLink: "https://x/court_cases/1", mycaseReceived: [] })).toEqual({ ...typed, invoiceRoles: { 9: "installment" }, myCaseLink: "https://x/court_cases/1", mycaseReceived: [] });
    expect(withMyCasePayments({ ...typed, mycaseReceived: [] }).payments).toEqual(typed.payments);
    expect(withMyCasePayments({ ...typed, myCaseLink: "https://x/court_cases/1" }).payments).toEqual(typed.payments);
  });
});

describe("was the client current going into a past month", () => {
  test("decided with payments up to that month's end, like Due vs collected", () => {
    const { monthDueCollected } = require("./ledger");
    // Aug, Sep paid on time; nothing in Oct or Nov; Dec 5 $1,000 pays Oct and Nov.
    const c = { ...base, payments: [{ date: "2026-08-15", amount: 500 }, { date: "2026-09-15", amount: 500 }, { date: "2026-12-05", amount: 1000 }] };
    const dec10 = new Date(2026, 11, 10, 12);
    const [nov] = allocationForMonth(c, "2026-11", dec10);
    expect(nov).toMatchObject({ due: 500, paid: 500, wasCurrent: false }); // owed October at the end of November
    expect(monthDueCollected(c, "2026-11", new Date(2026, 10, 30, 23, 59, 59)).clients).toBe(0);
    const [oct] = allocationForMonth(c, "2026-10", dec10);
    expect(oct.wasCurrent).toBe(true);
    // The month in progress: payments up to now (the Dec 5 catch-up counts).
    const [dec] = allocationForMonth(c, "2026-12", dec10);
    expect(dec.wasCurrent).toBe(true);
  });
});
