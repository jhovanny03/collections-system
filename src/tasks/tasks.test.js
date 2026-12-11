import { stillInQueue, linkFor, caseItem, reviewItem, dqItem, isOverdue, dueLabel, weekStart, progressByPerson, sortTasks, itemKey, hiddenFromQueue, splitEvenly } from "./tasks";

const today = new Date(2026, 11, 3, 10, 0, 0); // Thu Dec 3, 2026

describe("stillInQueue", () => {
  test("Case Setup items leave when their flag clears or the case is gone", () => {
    expect(stillInQueue("setup", { exists: true, data: { needsSetup: true } })).toBe(true);
    expect(stillInQueue("setup", { exists: true, data: { needsSetup: false } })).toBe(false);
    expect(stillInQueue("plan", { exists: true, data: { needsPlan: true, needsSetup: false } })).toBe(true);
    expect(stillInQueue("retag", { exists: true, data: {} })).toBe(false);
    expect(stillInQueue("setup", { exists: false })).toBe(false);
  });
  test("certification, link problems and reviews", () => {
    expect(stillInQueue("cert", { exists: true, data: { waitingCertification: { since: "2026-11-01" } } })).toBe(true);
    expect(stillInQueue("cert", { exists: true, data: { waitingCertification: null } })).toBe(false);
    expect(stillInQueue("link", { exists: true, data: {} })).toBe(true);
    expect(stillInQueue("link", { exists: false })).toBe(false);
    expect(stillInQueue("review", { exists: true, data: { status: "open" } })).toBe(true);
    expect(stillInQueue("review", { exists: true, data: { status: "resolved" } })).toBe(false);
    expect(stillInQueue("review", { exists: true, data: { status: "dismissed" } })).toBe(false);
  });
  test("data quality uses the prepared row", () => {
    expect(stillInQueue("dq_amounts", { row: { steadyPay: { amount: 300 } } })).toBe(true);
    expect(stillInQueue("dq_amounts", { row: { steadyPay: null } })).toBe(false);
    expect(stillInQueue("dq_mycase", { row: { mycaseCheck: { diff: 5 }, status: "active" } })).toBe(true);
    expect(stillInQueue("dq_mycase", { row: { mycaseCheck: { diff: 5 }, status: "Closed" } })).toBe(false);
    expect(stillInQueue("dq_ended", { row: { planEnded: true, endedReason: "quiet" } })).toBe(true);
    expect(stillInQueue("dq_ended", { row: { planEnded: true, endedReason: null } })).toBe(false);
    expect(stillInQueue("dq_services", { row: { servicesMissingPlan: [] } })).toBe(false);
    expect(stillInQueue("dq_closing", { row: { closeCheck: { group: "close", dismissed: { by: "x" } } } })).toBe(false);
    expect(stillInQueue("dq_closing", { row: { closeCheck: { group: "close" } } })).toBe(true);
    expect(stillInQueue("dq_amounts", { row: null })).toBe(false); // client no longer in the figures
  });
  test("cannot tell before anything is loaded", () => {
    expect(stillInQueue("setup", {})).toBe(null);
    expect(stillInQueue("dq_amounts", {})).toBe(null);
    expect(stillInQueue("nope", { exists: true })).toBe(null);
  });
});

describe("links and items", () => {
  test("links open the right tab with the item", () => {
    expect(linkFor("plan", "55", "1234")).toBe("/case-setup?tab=plan&q=1234&item=55");
    expect(linkFor("link", "u_9", "Ana Díaz")).toBe("/case-setup?tab=links&q=Ana%20D%C3%ADaz&item=u_9");
    expect(linkFor("review", "r1", "Bo")).toBe("/mycase-review?item=r1&q=Bo");
    expect(linkFor("dq_mycase", "c7")).toBe("/data-quality?tab=mycase&focus=c7");
  });
  test("items carry a title and link", () => {
    const c = caseItem("setup", { id: 55, name: "A (03-25) LOPEZ", clientNames: ["Ana Lopez"], caseNumber: "1234" });
    expect(c).toMatchObject({ kind: "setup", itemId: "55", title: "Ana Lopez", link: "/case-setup?tab=setup&q=1234&item=55" });
    expect(reviewItem({ id: "r1", mycaseClientName: "Bo", amount: 250, invoiceNumber: "77" }).subtitle).toBe("Invoice 77 · $250.00");
    expect(dqItem("dq_ended", { id: "c1", name: "Cy", caseType: "U visa" }).subtitle).toBe("U visa");
    expect(reviewItem({ id: "r2", amount: -500 }).subtitle).toBe("−$500.00");
    expect(itemKey("setup", "55")).toBe("setup:55");
    // Two clients, no case number: the link searches one name (the list matches each name).
    const two = caseItem("setup", { id: 56, name: "A (11-26) SOLORZANO", clientNames: ["Carlos Solorzano", "Loyda Calderon"] });
    expect(two.title).toBe("Carlos Solorzano, Loyda Calderon");
    expect(two.link).toBe("/case-setup?tab=setup&q=Carlos%20Solorzano&item=56");
  });
});

describe("assigned items and sharing out", () => {
  test("items assigned to someone else leave the queue; yours stay", () => {
    expect(hiddenFromQueue(null, "me")).toBe(false);
    expect(hiddenFromQueue({ assigneeUid: "me" }, "me")).toBe(false);
    expect(hiddenFromQueue({ assigneeUid: "bea" }, "me")).toBe(true);
  });
  test("split evenly, the person with the least open work first", () => {
    const people = [{ uid: "bea" }, { uid: "ben" }];
    const items = [1, 2, 3, 4, 5].map((n) => ({ itemId: n }));
    const even = splitEvenly(items, people);
    expect(even.get("bea").map((i) => i.itemId)).toEqual([1, 3, 5]);
    expect(even.get("ben").map((i) => i.itemId)).toEqual([2, 4]);
    const balanced = splitEvenly(items, people, { bea: 3 });
    expect(balanced.get("ben").length).toBe(4);
    expect(balanced.get("bea").length).toBe(1);
    expect(splitEvenly(items, []).size).toBe(0);
  });
});

describe("dates and progress", () => {
  const t = (o) => ({ status: "open", assigneeUid: "m", assigneeName: "Maria", ...o });
  test("overdue only when open and past the due date", () => {
    expect(isOverdue(t({ dueDate: "2026-12-02" }), today)).toBe(true);
    expect(isOverdue(t({ dueDate: "2026-12-03" }), today)).toBe(false);
    expect(isOverdue(t({ dueDate: "" }), today)).toBe(false);
    expect(isOverdue(t({ dueDate: "2026-12-01", status: "done" }), today)).toBe(false);
    expect(dueLabel(t({ dueDate: "2026-12-01" }), today)).toBe("2 days overdue");
    expect(dueLabel(t({ dueDate: "2026-12-03" }), today)).toBe("due today");
    expect(dueLabel(t({ dueDate: "2026-12-05" }), today)).toBe("due Dec 5");
  });
  test("weeks start on Monday", () => {
    expect(weekStart(today)).toEqual(new Date(2026, 10, 30));
    expect(weekStart(new Date(2026, 10, 29, 23))).toEqual(new Date(2026, 10, 23)); // Sunday
  });
  test("per person: assigned, done, open, overdue, done this week", () => {
    const tasks = [
      t({ dueDate: "2026-12-01" }),
      t({ dueDate: "2026-12-09" }),
      t({ status: "done", doneAt: new Date(2026, 11, 1, 9).toISOString() }),
      t({ status: "done", doneAt: new Date(2026, 10, 20, 9).toISOString() }),
      t({ assigneeUid: "j", assigneeName: "Jose" }),
    ];
    const [maria, jose] = progressByPerson(tasks, today);
    expect(maria).toMatchObject({ name: "Maria", assigned: 4, done: 2, open: 2, overdue: 1, doneThisWeek: 1 });
    expect(jose).toMatchObject({ name: "Jose", assigned: 1, open: 1, overdue: 0 });
    expect(maria.tasks[0].dueDate).toBe("2026-12-01"); // overdue first
  });
  test("open first, then latest done", () => {
    const list = sortTasks([
      t({ status: "done", doneAt: "2026-12-01", title: "a" }),
      t({ title: "b" }),
      t({ status: "done", doneAt: "2026-12-02", title: "c" }),
      t({ dueDate: "2026-12-04", title: "d" }),
    ], today);
    expect(list.map((x) => x.title)).toEqual(["d", "b", "c", "a"]);
  });
});
