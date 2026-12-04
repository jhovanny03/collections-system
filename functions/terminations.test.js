const test = require("node:test");
const assert = require("node:assert");
const { caseIdOf, fetchCaseWork } = require("./terminations");

const reply = (status, body) => async (url, opts) => {
  reply.last = { url, opts };
  return { status, ok: status >= 200 && status < 300, json: async () => body };
};

test("caseIdOf reads the case id or the case link", () => {
  assert.strictEqual(caseIdOf({ mycaseCaseId: 42 }), "42");
  assert.strictEqual(caseIdOf({ myCaseLink: "https://x.mycase.com/court_cases/46746504" }), "46746504");
  assert.strictEqual(caseIdOf({}), null);
});

test("fetchCaseWork calls the feed with the token header and shapes the answer", async () => {
  const f = reply(200, {
    entries: 3, hours: "2.5", amount: "410.5",
    by_activity: [{ activity: "DRAFTING", entries: 2, hours: 2, amount: 300 }, { activity: "CASE UPDATE", entries: 1, hours: 0.5, amount: 110.5 }],
    expenses: { entries: 1, amount: "85" }, first_date: "2026-01-02", last_date: "2026-03-04",
  });
  const r = await fetchCaseWork({ baseUrl: "https://feed.example", token: "t", caseId: "123", fetchImpl: f });
  assert.strictEqual(reply.last.url, "https://feed.example/feed/case-work?case_id=123");
  assert.strictEqual(reply.last.opts.headers["x-feed-token"], "t");
  assert.deepStrictEqual([r.hours, r.amount, r.expenses, r.byActivity.length, r.firstDate], [2.5, 410.5, 85, 2, "2026-01-02"]);
});

test("fetchCaseWork: feed not deployed is 'unavailable'; bad ids are refused", async () => {
  await assert.rejects(fetchCaseWork({ baseUrl: "https://f", token: "t", caseId: "1", fetchImpl: reply(404, {}) }), (e) => e.code === "unavailable");
  await assert.rejects(fetchCaseWork({ baseUrl: "https://f", token: "t", caseId: "1 or 1=1", fetchImpl: reply(200, {}) }));
});
