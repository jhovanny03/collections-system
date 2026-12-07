import { skipCalendar, skipSummary, skipChange, monthsBetween } from "./skips";

// Plan from Jan 2025: $6,000 at $500/month = Jan 2025 … Dec 2025.
const base = {
  status: "active",
  invoiceTotal: 7000,
  initialPaymentAmount: 1000,
  initialPaymentDate: "2024-12-01",
  firstInstallmentDate: "2025-01-15",
  installmentSchedule: [{ amount: 500, start: "2025-01-01", end: "2045-01-01" }],
};
const pays = (n) => monthsBetween("2025-01", "2025-12").slice(0, n).map((ym) => ({ date: `${ym}-15`, amount: 500 }));
const jun2025 = new Date(2025, 5, 20, 12);

test("the calendar covers the whole plan, months before Dec 2025 included", () => {
  const cal = skipCalendar({ ...base, payments: pays(3) }, [], jun2025);
  expect(cal[0].ym).toBe("2025-01");
  expect(cal.find((m) => m.ym === "2025-12").status).toBe("upcoming");
  expect(cal[cal.length - 1].ym).toBe("2026-03"); // three months past the end
  expect(cal.filter((m) => m.status === "paid").map((m) => m.ym)).toEqual(["2025-01", "2025-02", "2025-03"]);
  expect(cal.filter((m) => m.status === "missed").map((m) => m.ym)).toEqual(["2025-04", "2025-05", "2025-06"]);
});

test("skipping postpones: past due drops, the plan ends later, the total is the same", () => {
  const c = { ...base, payments: pays(3) };
  const before = skipSummary(c, [], jun2025);
  const after = skipSummary(c, ["2025-04", "2025-05"], jun2025);
  expect(before).toMatchObject({ pastDue: 1000, owedNow: 1500, endYm: "2025-12" });
  expect(after).toMatchObject({ pastDue: 0, owedNow: 500, endYm: "2026-02" });
  const cal = skipCalendar(c, ["2025-04", "2025-05"], jun2025);
  expect(cal.find((m) => m.ym === "2025-04").status).toBe("skipped");
  expect(cal.find((m) => m.ym === "2026-02").status).toBe("upcoming");
});

test("skipping a paid month moves its payment to the next month", () => {
  const cal = skipCalendar({ ...base, payments: pays(3) }, ["2025-02"], jun2025);
  expect(cal.find((m) => m.ym === "2025-04").status).toBe("paid");
});

test("saving records who skipped what and why, and un-skips", () => {
  const by = { name: "Ana", uid: "u1" };
  const at = "2026-12-07T12:00:00.000Z";
  const old = { "2025-03": { reason: "Hardship", note: "", by: "Luis", at: "x" }, "2025-04": { reason: "Other", note: "", by: "Luis", at: "x" } };
  const r = skipChange({ current: ["2025-03", "2025-04"], next: ["2025-03", "2025-07", "2025-08"], notes: old, reason: "Attorney approved", note: "per AR", by, at });
  expect(r.skipMonths).toEqual(["2025-03", "2025-07", "2025-08"]);
  expect(r.skipNotes["2025-03"].by).toBe("Luis");
  expect(r.skipNotes["2025-07"]).toEqual({ reason: "Attorney approved", note: "per AR", by: "Ana", at });
  expect(r.skipNotes["2025-04"]).toBeUndefined();
  expect(r.history).toEqual([
    expect.objectContaining({ action: "skip", months: ["2025-07", "2025-08"], reason: "Attorney approved" }),
    expect.objectContaining({ action: "unskip", months: ["2025-04"] }),
  ]);
});
