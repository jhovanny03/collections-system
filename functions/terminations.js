// functions/terminations.js
// Terminations (src/pages/Terminations.jsx): the work done on a client's MyCase case, for
// the refund (amount paid - work done - expenses). Read from the MyCase-Integration
// /feed/case-work endpoint (billable time entries and expenses on the case).

const { caseIdFromLink } = require("./mycasePayments");

function caseIdOf(client) {
  if (!client) return null;
  if (client.mycaseCaseId) return String(client.mycaseCaseId);
  return caseIdFromLink(client.myCaseLink);
}

/** GET {baseUrl}/feed/case-work?case_id=… → the summary, or throws. */
async function fetchCaseWork({ baseUrl, token, caseId, fetchImpl = fetch }) {
  if (!/^\d{1,19}$/.test(String(caseId || ""))) throw new Error("bad case id");
  const url = new URL("/feed/case-work", baseUrl);
  url.searchParams.set("case_id", String(caseId));
  const res = await fetchImpl(url.toString(), { headers: { "x-feed-token": token, Accept: "application/json" } });
  if (res.status === 404) {
    const e = new Error("The MyCase work feed is not available yet.");
    e.code = "unavailable";
    throw e;
  }
  if (!res.ok) throw new Error(`MyCase feed responded ${res.status}`);
  const j = await res.json();
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    caseId: String(caseId),
    entries: num(j.entries),
    hours: num(j.hours),
    amount: num(j.amount),
    expenses: num(j.expenses && j.expenses.amount),
    expenseEntries: num(j.expenses && j.expenses.entries),
    byActivity: (Array.isArray(j.by_activity) ? j.by_activity : []).map((r) => ({
      activity: String(r.activity || "Other"),
      entries: num(r.entries),
      hours: num(r.hours),
      amount: num(r.amount),
    })),
    firstDate: j.first_date || null,
    lastDate: j.last_date || null,
  };
}

/** Work on several cases of one client (mycaseCaseIds), added up. Pure, for tests. */
function combineWork(list) {
  if (list.length === 1) return list[0];
  const byActivity = new Map();
  for (const w of list) {
    for (const r of w.byActivity || []) {
      const cur = byActivity.get(r.activity) || { activity: r.activity, entries: 0, hours: 0, amount: 0 };
      cur.entries += r.entries; cur.hours += r.hours; cur.amount += r.amount;
      byActivity.set(r.activity, cur);
    }
  }
  const sum = (k) => list.reduce((s, w) => s + (Number(w[k]) || 0), 0);
  const dates = (k) => list.map((w) => w[k]).filter(Boolean).sort();
  return {
    caseId: list.map((w) => w.caseId).join(","),
    caseIds: list.map((w) => w.caseId),
    entries: sum("entries"), hours: sum("hours"), amount: sum("amount"),
    expenses: sum("expenses"), expenseEntries: sum("expenseEntries"),
    byActivity: [...byActivity.values()],
    firstDate: dates("firstDate")[0] || null,
    lastDate: dates("lastDate").pop() || null,
  };
}

module.exports = { caseIdOf, fetchCaseWork, combineWork };
