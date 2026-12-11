import { arrangementOf, isPayWhenAble, isProBono, arrangementUpdate, PAY_WHEN_ABLE, PRO_BONO } from "./arrangement";
import { planLedger, clientPosition, agingOf, clientAging, monthDueCollected, allocationForMonth, planProjection, catchUpForMonth, unpaidInitial } from "./ledger";
import { clientRows, summarize, allPayments, collectionRateByMonth } from "./book";
import { planHealth, writeOffRisk, collectionForecast } from "./insights";
import { steadyPayment } from "./dataQuality";
import { payRecord } from "./callPriority";
import { closeCheck } from "./closeCheck";
import { arrangementEndChange, skipSummary } from "./skips";
import { liveItems } from "../ClientFollowUps/liveFollowUps";

// $500/month from Jan 2026, $5,000 to collect after a $1,000 initial payment, nothing paid
// since: on Dec 11 2026 a normal client owes Jan … Nov.
const base = {
  id: "c1",
  firstName: "Ana",
  lastName: "Low",
  status: "active",
  invoiceTotal: 6000,
  initialPaymentAmount: 1000,
  initialPaymentDate: "2025-12-01",
  firstInstallmentDate: "2026-01-15",
  installmentSchedule: [{ amount: 500, start: "2026-01-01", end: "2046-01-01" }],
  payments: [{ date: "2025-12-01", amount: 1000, kind: "initial" }],
};
const dec11 = new Date(2026, 11, 11, 12);
const dec20 = new Date(2026, 11, 20, 12);
const pwa = { ...base, paymentArrangement: PAY_WHEN_ABLE, arrangementSince: "2026-03-01T15:00:00.000Z", arrangementBy: "Ana", arrangementNote: "attorney approved low bono" };
const pb = { ...pwa, id: "c2", paymentArrangement: PRO_BONO };
const pay = (c, date, amount) => ({ ...c, payments: [...c.payments, { date, amount }] });
const book = (clients, asOf) => {
  const rows = clientRows(clients, asOf);
  return { rows, s: summarize(rows, allPayments(clients), asOf) };
};

describe("arrangementOf", () => {
  test("reads the field; anything else is a normal plan", () => {
    expect(arrangementOf(pwa)).toBe(PAY_WHEN_ABLE);
    expect(arrangementOf(pb)).toBe(PRO_BONO);
    expect(arrangementOf(base)).toBe(null);
    expect(arrangementOf({ paymentArrangement: "other" })).toBe(null);
    expect(arrangementOf(null)).toBe(null);
    expect(isPayWhenAble(pwa) && isProBono(pb)).toBe(true);
  });

  test("the normal client is behind (control)", () => {
    expect(clientPosition(base, dec11)).toMatchObject({ owedNow: 5000, monthsBehind: 10, balance: 5000, planEnded: true });
  });
});

describe("pay when able", () => {
  test("owes nothing now, not behind, not in aging, still $5,000 left", () => {
    expect(planLedger(pwa, dec11)).toMatchObject({ months: [], balance: 5000, writtenOff: 0, arrangement: PAY_WHEN_ABLE });
    expect(clientPosition(pwa, dec20)).toMatchObject({ owedNow: 0, pastDue: 0, thisMonth: 0, monthsBehind: 0, balance: 5000, planEnded: false, initialOwed: 0, arrangement: PAY_WHEN_ABLE, writtenOff: 0 });
    expect(agingOf(pwa, dec20).total).toBe(0);
    expect(clientAging(pwa, dec20).oldest).toBe(null);
    expect(monthDueCollected(pwa, "2026-12", dec20)).toEqual({ due: 0, collected: 0, clients: 0 });
    expect(allocationForMonth(pwa, "2026-12", dec20)).toEqual([]);
    expect(planProjection(pwa, dec20)).toMatchObject({ endYm: null, monthsLeft: 0, scheduledLeft: 0 });
    expect(payRecord(pwa, dec20).due).toBe(0);
  });

  test("a $200 payment is recorded and lowers the balance", () => {
    const c = pay(pwa, "2026-12-05", 200);
    const p = clientPosition(c, dec20);
    expect(p.balance).toBe(4800);
    expect(p.owedNow).toBe(0);
    expect(catchUpForMonth(c, "2026-12", dec20)).toBe(null);
    const { rows, s } = book([c], dec20);
    expect(rows[0]).toMatchObject({ arrangement: PAY_WHEN_ABLE, balance: 4800, amountDue: 0 });
    expect(s.collected.mtd).toBe(200);
  });

  test("an unpaid initial payment is part of the balance, not owed now", () => {
    const c = { ...pwa, invoiceRoles: { i1: "initial" }, payments: [] };
    expect(unpaidInitial(c, dec20)).toBe(0);
    expect(clientPosition(c, dec20)).toMatchObject({ initialOwed: 0, owedNow: 0, balance: 6000 });
  });

  test("steady payments are not flagged as an unconfirmed monthly amount", () => {
    const c = ["2026-09-03", "2026-10-03", "2026-11-03", "2026-12-03"].reduce((x, d) => pay(x, d, 100), { ...pwa, installmentSchedule: [] }); // $500 default
    expect(steadyPayment({ ...c, paymentArrangement: null }, dec20)).not.toBe(null);
    expect(steadyPayment(c, dec20)).toBe(null);
  });
});

describe("pro bono", () => {
  test("shows $0 and writes the rest off", () => {
    expect(planLedger(pb, dec11)).toMatchObject({ months: [], balance: 0, writtenOff: 5000, arrangement: PRO_BONO });
    expect(clientPosition(pb, dec20)).toMatchObject({ owedNow: 0, monthsBehind: 0, balance: 0, writtenOff: 5000, planEnded: false });
    expect(agingOf(pb, dec20).total).toBe(0);
  });

  test("payments already made stay in history and reduce what was written off", () => {
    const c = pay(pb, "2026-02-15", 500);
    const { rows } = book([c], dec20);
    expect(rows[0]).toMatchObject({ arrangement: PRO_BONO, balance: 0, writtenOff: 4500, paidInFull: false, amountDue: 0 });
    expect(allPayments([c]).length).toBe(2);
  });

  test("closed: nothing written off, no arrangement on the row", () => {
    const { rows } = book([{ ...pb, status: "closed" }], dec20);
    expect(rows[0]).toMatchObject({ arrangement: null, writtenOff: 0, balance: 0 });
  });

  test("close check calls it pro bono, not paid in full", () => {
    const c = { ...pb, caseStatus: "APPROVED" };
    const rows = clientRows([c], dec20);
    const r = closeCheck(c, { row: rows[0], asOf: dec20 });
    expect(r.signals.find((x) => x.key === "paidApproved").label).toMatch(/Pro bono/);
  });
});

describe("book totals leave arrangement clients out", () => {
  const behind = { ...base, id: "n1" };
  const clients = [behind, pwa, pb];
  test("Outstanding, Aging, Past due, plan ended and the collection rate", () => {
    const { rows, s } = book(clients, dec20);
    expect(s.outstanding).toBe(5000);
    expect(s.outstandingClients).toBe(1);
    expect(s.receivable).toEqual({ amount: 5000, clients: 1 });
    expect(s.buckets.reduce((t, b) => t + b.clients, 0)).toBe(1);
    expect(s.planEnded.clients).toBe(1);
    expect(s.month.expected).toBe(0); // the behind client is not expected; the others never are
    expect(s.clients.inPlan).toBe(1);
    expect(s.clients.paidInFull).toBe(0);
    expect(s.leftOnPlans).toBe(5000);
    expect(s.payWhenAble).toEqual({ clients: 1, balance: 5000 });
    expect(s.proBono).toEqual({ clients: 1, writtenOff: 5000 });
    expect(rows.filter((r) => r.needsContact).map((r) => r.id)).toEqual(["n1"]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(planHealth(clients, byId, dec20).map((h) => h.id)).toEqual(["n1"]);
    expect(writeOffRisk(clients, byId, 6, dec20).map((h) => h.id)).toEqual(["n1"]);
    expect(collectionRateByMonth([pwa, pb], 3, dec20).every((m) => m.expected === 0)).toBe(true);
    expect(collectionForecast([pwa, pb], 3, dec20).months.every((m) => m.scheduled === 0)).toBe(true);
  });

  test("not on the live follow-up list; a saved item reads 'no longer due'", () => {
    const { rows } = book(clients, dec20);
    const byId = new Map(clients.map((c) => [c.id, c]));
    const items = liveItems([{ clientId: "c1", status: "pending" }], rows, byId, "2026-12");
    expect(items.filter((i) => i.section).map((i) => i.clientId)).toEqual(["n1"]);
    expect(items.find((i) => i.clientId === "c1").resolvedReason).toBe("no_longer_due");
    expect(items.find((i) => i.clientId === "c2")).toBeUndefined();
  });
});

describe("switching back to a normal plan", () => {
  // Paid Jan and Feb, pay when able from Mar 1, back to normal on Jun 1.
  const on = { ...pay(pay(pwa, "2026-01-15", 500), "2026-02-15", 500) };
  const jun1 = new Date(2026, 5, 1, 9);
  const by = { name: "Ana", uid: "u1" };

  test("the months on the arrangement are skipped and moved to the end", () => {
    const ch = arrangementEndChange(on, jun1, by, "2026-06-01T13:00:00.000Z");
    expect(ch.added).toEqual(["2026-03", "2026-04", "2026-05"]);
    expect(ch.skipNotes["2026-03"]).toMatchObject({ reason: "Pay when able", note: "Pay when able 2026-03-01 to 2026-06-01" });
    const back = { ...on, paymentArrangement: null, arrangementSince: null, skipMonths: ch.skipMonths, skipNotes: ch.skipNotes };
    expect(clientPosition(back, jun1)).toMatchObject({ owedNow: 0, monthsBehind: 0, balance: 4000 });
    expect(clientPosition(back, new Date(2026, 5, 20)).owedNow).toBe(500); // June is due as usual
    // Without the skips the arrangement months would be owed at once.
    expect(clientPosition({ ...back, skipMonths: [] }, jun1).owedNow).toBe(1500);
    // Same total, three months later: 8 installments from June = Jan 2027.
    expect(skipSummary(back, ch.skipMonths, jun1).endYm).toBe("2027-01");
  });

  test("pro bono months get the 'Pro bono' reason", () => {
    const ch = arrangementEndChange({ ...on, paymentArrangement: PRO_BONO }, jun1, by, "x");
    expect(ch.skipNotes["2026-04"].reason).toBe("Pro bono");
  });

  test("a client on a normal plan has nothing to skip", () => {
    expect(arrangementEndChange({ ...on, paymentArrangement: null }, jun1, by, "x").added).toEqual([]);
  });
});

describe("arrangementUpdate", () => {
  test("requires a note and writes the history entry", () => {
    expect(() => arrangementUpdate(base, PAY_WHEN_ABLE, { note: " ", by: "Ana" })).toThrow();
    const { fields, entry } = arrangementUpdate(base, PAY_WHEN_ABLE, { note: "attorney approved low bono", by: "Ana", at: "T1" });
    expect(fields).toEqual({ paymentArrangement: PAY_WHEN_ABLE, arrangementSince: "T1", arrangementBy: "Ana", arrangementNote: "attorney approved low bono" });
    expect(entry).toEqual({ from: null, to: PAY_WHEN_ABLE, at: "T1", by: "Ana", note: "attorney approved low bono" });
  });
  test("pay when able -> pro bono keeps the original start; back to normal clears it", () => {
    expect(arrangementUpdate(pwa, PRO_BONO, { note: "n", by: "B", at: "T2" }).fields.arrangementSince).toBe(pwa.arrangementSince);
    const back = arrangementUpdate(pwa, null, { note: "n", by: "B", at: "T3" });
    expect(back.fields).toMatchObject({ paymentArrangement: null, arrangementSince: null });
    expect(back.entry).toMatchObject({ from: PAY_WHEN_ABLE, to: null });
  });
});

describe("Doesn't match MyCase", () => {
  const { mycaseMismatch } = require("./dataQuality");
  test("pro bono: the written-off rest still matches MyCase's open balance", () => {
    const [row] = clientRows([pb], dec20);
    expect(mycaseMismatch(pb, row, { openBalance: 5000 })).toBe(null);
  });
  test("pay when able: balance matches", () => {
    const [row] = clientRows([pwa], dec20);
    expect(mycaseMismatch(pwa, row, { openBalance: 5000 })).toBe(null);
  });
});
