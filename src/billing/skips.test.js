import { skipCalendar, skipSummary, skipChange, monthsBetween, pausedMonths, resumeChange } from "./skips";
import { clientPosition } from "./ledger";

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

describe("pause and resume: months that fell while paused are skipped (postponed)", () => {
  const mar20 = new Date(2026, 2, 20, 10);
  const jun1 = new Date(2026, 5, 1, 9);

  test("the 15ths after the pause and up to now", () => {
    expect(pausedMonths(mar20, jun1)).toEqual(["2026-04", "2026-05"]); // Mar 15 was before the pause; Jun 15 not reached
    expect(pausedMonths(new Date(2026, 2, 10), new Date(2026, 2, 20))).toEqual(["2026-03"]); // across the 15th
    expect(pausedMonths(new Date(2026, 2, 10), new Date(2026, 2, 14))).toEqual([]); // both before the 15th
    expect(pausedMonths(new Date(2026, 2, 16), new Date(2026, 2, 28))).toEqual([]); // both after the 15th
    // Due at 00:00 on the 15th (ledger rule): paused on the 15th, that month was already due.
    expect(pausedMonths(new Date(2026, 2, 15, 10), new Date(2026, 3, 15, 9))).toEqual(["2026-04"]);
    expect(pausedMonths(new Date(2026, 10, 20), new Date(2027, 1, 16))).toEqual(["2026-12", "2027-01", "2027-02"]); // across the year
  });

  test("pauseStartedAt as a Firestore Timestamp, ISO text or Date; missing gives nothing", () => {
    expect(pausedMonths({ seconds: Math.floor(mar20.getTime() / 1000), nanoseconds: 0 }, jun1)).toEqual(["2026-04", "2026-05"]);
    expect(pausedMonths({ toDate: () => mar20 }, jun1)).toEqual(["2026-04", "2026-05"]);
    expect(pausedMonths(mar20.toISOString(), jun1)).toEqual(["2026-04", "2026-05"]);
    expect(pausedMonths(null, jun1)).toEqual([]);
    expect(pausedMonths(undefined, jun1)).toEqual([]);
    expect(pausedMonths(jun1, mar20)).toEqual([]);
  });

  // $500/month from Feb 15, 2026; Feb and Mar paid; paused Mar 20.
  const paused = {
    status: "paused", pauseStartedAt: { toDate: () => mar20 }, invoiceTotal: 6000, initialPaymentAmount: 0,
    firstInstallmentDate: "2026-02-15", installmentSchedule: [{ amount: 500, start: "2026-02-01", end: "2046-02-01" }],
    payments: [{ date: "2026-02-15", amount: 500 }, { date: "2026-03-15", amount: 500 }],
  };
  const by = { name: "Ana", uid: "u1" };
  const resumed = (c, now) => {
    const ch = resumeChange(c, now, by, "2026-06-01T13:00:00.000Z");
    return { ch, client: { ...c, status: "active", pauseStartedAt: null, skipMonths: ch.skipMonths, skipNotes: ch.skipNotes } };
  };

  test("resuming does not make the paused months due at once", () => {
    expect(clientPosition(paused, jun1).owedNow).toBe(0);
    expect(clientPosition({ ...paused, status: "active", pauseStartedAt: null }, jun1).owedNow).toBe(1000); // the bug, without the skips
    const { ch, client } = resumed(paused, jun1);
    expect(ch.added).toEqual(["2026-04", "2026-05"]);
    expect(ch.skipNotes["2026-04"]).toEqual({ reason: "Paused", note: "Paused 2026-03-20 to 2026-06-01", by: "Ana", at: "2026-06-01T13:00:00.000Z" });
    expect(ch.history).toEqual([expect.objectContaining({ action: "skip", months: ["2026-04", "2026-05"], reason: "Paused" })]);
    expect(clientPosition(client, jun1)).toMatchObject({ owedNow: 0, monthsBehind: 0, balance: 5000 });
    expect(clientPosition(client, new Date(2026, 5, 20)).owedNow).toBe(500); // June is due as usual
    // Postponed to the end: 12 installments still, ending two months later (Jan 2027 -> Mar 2027).
    expect(skipSummary(client, ch.skipMonths, jun1).endYm).toBe("2027-03");
  });

  test("months already skipped are kept once, with their own note", () => {
    const c = { ...paused, skipMonths: ["2026-05"], skipNotes: { "2026-05": { reason: "Hardship", note: "", by: "Luis", at: "x" } } };
    const { ch, client } = resumed(c, jun1);
    expect(ch.added).toEqual(["2026-04"]);
    expect(ch.skipMonths).toEqual(["2026-04", "2026-05"]);
    expect(ch.skipNotes["2026-05"].reason).toBe("Hardship");
    expect(clientPosition(client, jun1).owedNow).toBe(0);
  });

  test("no pauseStartedAt or a pause with no 15th in it: nothing is skipped", () => {
    expect(resumeChange({ ...paused, pauseStartedAt: null }, jun1, by, "t").added).toEqual([]);
    expect(resumeChange({ ...paused, pauseStartedAt: new Date(2026, 4, 16) }, new Date(2026, 4, 30), by, "t").history).toEqual([]);
  });

  test("a client with two plans: the pause covered both", () => {
    const multi = {
      ...paused,
      invoiceTotal: 3000,
      invoiceRoles: { 602: "installment", 902: "installment" },
      plans: [
        { invoiceId: "602", invoiceNumber: "602", total: 3000, monthlyAmount: 500, startDate: "2026-02-15" },
        { invoiceId: "902", invoiceNumber: "902", total: 1500, monthlyAmount: 300, startDate: "2026-03-15" },
      ],
      installmentSchedule: [{ amount: 500, start: "2026-02-01", end: "2046-02-01" }],
      payments: [
        { date: "2026-02-15", amount: 500, invoiceId: "602" },
        { date: "2026-03-15", amount: 500, invoiceId: "602" },
        { date: "2026-03-15", amount: 300, invoiceId: "902" },
      ],
    };
    expect(clientPosition(multi, jun1).owedNow).toBe(0);
    expect(clientPosition({ ...multi, status: "active" }, jun1).owedNow).toBe(1600);
    const { ch, client } = resumed(multi, jun1);
    expect(ch.added).toEqual(["2026-04", "2026-05"]);
    expect(clientPosition(client, jun1).owedNow).toBe(0);
    expect(clientPosition(client, new Date(2026, 5, 20)).owedNow).toBe(800);
  });
});
