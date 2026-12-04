import {
  paidOnCase, refundFigures, stepsFor, stageOf, letterTemplateFor, letterValues, missedMonthsText, daysSince, completionSummary,
} from "./terminations";

const at = "2026-12-02";

test("refund is paid minus work and expenses, never below zero", () => {
  expect(refundFigures({ paid: 4100, work: 3260, expenses: 0 })).toMatchObject({ calculated: 840, amount: 840, owed: 0 });
  expect(refundFigures({ paid: 1000, work: 1200, expenses: 85 })).toMatchObject({ calculated: 0, amount: 0, owed: 285 });
  expect(refundFigures({ paid: 1000, work: 200, override: "500" }).amount).toBe(500);
  expect(refundFigures({ paid: 1000, work: 200, override: "" }).amount).toBe(800);
});

test("paid on the case counts positive payments", () => {
  expect(paidOnCase({ payments: [{ amount: 500 }, { amount: 250.5 }, { amount: -100 }] })).toBe(750.5);
  expect(paidOnCase({})).toBe(0);
});

test("steps: packet and refund only when they apply", () => {
  expect(stepsFor({ packet: "send" })).toEqual(["refund", "contacted", "letter", "packet", "refundPaid"]);
  expect(stepsFor({ packet: "no", steps: { refund: { amount: 0, at } } })).toEqual(["refund", "contacted", "letter"]);
  expect(stepsFor({ packet: "billing", steps: { packet: { applies: false, at } } })).not.toContain("packet");
});

test("stage is the first step left, then ready, then the status", () => {
  expect(stageOf({ packet: "no", status: "open" })).toBe("refund");
  const t = { packet: "no", status: "open", steps: { refund: { amount: 0, at }, contacted: { at } } };
  expect(stageOf(t)).toBe("letter");
  t.steps.letter = { at };
  expect(stageOf(t)).toBe("ready");
  expect(stageOf({ ...t, status: "done" })).toBe("done");
  expect(stageOf({ packet: "billing", status: "open", steps: { refund: { amount: 0, at }, contacted: { at }, letter: { at } } })).toBe("packet");
});

test("letter template follows the figures", () => {
  expect(letterTemplateFor({ paid: 1000, amount: 1000 })).toBe("full");
  expect(letterTemplateFor({ paid: 1000, amount: 300 })).toBe("partial");
  expect(letterTemplateFor({ paid: 1000, amount: 0 })).toBe("none");
});

test("letter values are filled from the termination and the form", () => {
  const v = letterValues({
    termination: { clientName: "MARIA SAMPLE", caseType: "Asylum", steps: { refund: { paid: 4100, work: 3260, expenses: 0, hours: 31.6, amount: 840, owed: 0 } } },
    form: { clientAddress: "123 Sample St" },
    today: new Date(2026, 11, 3),
  });
  expect(v).toMatchObject({ clientName: "MARIA SAMPLE", caseType: "Asylum", amountPaid: "$4,100.00", refundAmount: "$840.00", hoursWorked: "31.6", today: "December 3, 2026", clientAddress: "123 Sample St" });
});

test("missed months read as a list", () => {
  expect(missedMonthsText([{ status: "paid", label: "Sep" }, { status: "missed", label: "October 2026" }, { status: "part", label: "November 2026" }])).toBe("October 2026 and November 2026");
});

test("days since and summary", () => {
  expect(daysSince("2026-12-01T12:00:00Z", new Date("2026-12-03T13:00:00Z"))).toBe(2);
  expect(completionSummary({ clientName: "A B", reason: "Non-payment", steps: { refund: { amount: 0 } } })).toBe("A B — termination complete · Reason: Non-payment · No refund");
});
