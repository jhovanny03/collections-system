import { amountChangeUpdates, amountTargets, previewChange, stretches, amountOn } from "./amountChange";
import { planLedger } from "./ledger";

// Older (hand-entered) client like the one billing reported: $500 from Apr 2026.
const hand = {
  id: "h", status: "active", invoiceTotal: 6000, initialPaymentAmount: 1000, initialPaymentDate: "2026-03-02",
  firstInstallmentDate: "2026-04-15", installmentAmount: 500, installmentSchedule: [], payments: [],
};

test("3 months from November on a hand-entered plan = Nov, Dec, Jan, then back to $500", () => {
  const up = amountChangeUpdates(hand, "main", { amount: 350, start: "2026-11", months: 3, note: "lost job", by: "Miguel" });
  const c = { ...hand, ...up };
  expect(["2026-10", "2026-11", "2026-12", "2027-01", "2027-02"].map((ym) => amountOn(c, ym))).toEqual([500, 350, 350, 350, 500]);
  // No overlapping entries.
  const s = up.installmentSchedule;
  for (let i = 1; i < s.length; i++) expect(s[i].start > s[i - 1].end).toBe(true);
});

test("the change keeps every other month exactly as the ledger had it", () => {
  const withOld = { ...hand, installmentSchedule: [{ amount: 600, start: "2026-04-15", end: "2026-05-15" }, { amount: 750, start: "2026-06-15", end: "2027-12-15" }] };
  const before = planLedger(withOld, new Date(2027, 11, 20)).months.map((m) => m.amount);
  const up = amountChangeUpdates(withOld, "main", { amount: 200, start: "2026-09", months: 1 });
  const after = planLedger({ ...withOld, ...up }, new Date(2027, 11, 20)).months.map((m) => m.amount);
  // September (Apr = 0) changes; the plan's last installment takes up the difference.
  const changed = after.slice(0, before.length - 1).map((a, i) => (a !== before[i] ? i : -1)).filter((i) => i >= 0);
  expect(changed).toEqual([5]);
  expect(after.reduce((s, x) => s + x, 0)).toBe(before.reduce((s, x) => s + x, 0));
  expect(after[5]).toBe(200);
});

test("blank months = from then on", () => {
  const up = amountChangeUpdates(hand, "main", { amount: 450, start: "2027-02", months: null });
  const c = { ...hand, ...up };
  expect(amountOn(c, "2027-01")).toBe(500);
  expect(amountOn(c, "2030-06")).toBe(450);
});

test("a MyCase plan stores an adjustment and its schedule", () => {
  const mc = { ...hand, source: "mycase", installmentSchedule: undefined, plans: [{ invoiceId: "9", total: 5000, monthlyAmount: 500, startDate: "2026-04-15" }] };
  const [t] = amountTargets(mc);
  expect(t.key).toBe("9");
  const up = amountChangeUpdates(mc, "9", { amount: 350, start: "2026-11", months: 3 });
  expect(up.plans[0].adjustments).toHaveLength(1);
  const rows = previewChange(mc, "9", { amount: 350, start: "2026-11", months: 3 }, "2026-10", 5);
  expect(rows.map((r) => r.after)).toEqual([500, 350, 350, 350, 500]);
  expect(rows.map((r) => r.before)).toEqual([500, 500, 500, 500, 500]);
});

test("bad input is refused", () => {
  expect(() => amountChangeUpdates(hand, "main", { amount: 0, start: "2026-11", months: 3 })).toThrow();
  expect(() => amountChangeUpdates(hand, "main", { amount: 300, start: "2025-01", months: 3 })).toThrow();
});

test("stretches read like the plan", () => {
  const c = { ...hand, ...amountChangeUpdates(hand, "main", { amount: 350, start: "2026-11", months: 3 }) };
  expect(stretches(c, 12)).toEqual([
    { amount: 500, from: "2026-04", to: "2026-10" },
    { amount: 350, from: "2026-11", to: "2027-01" },
    { amount: 500, from: "2027-02", to: "2027-03" },
  ]);
});
