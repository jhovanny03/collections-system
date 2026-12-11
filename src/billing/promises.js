// src/billing/promises.js
// How a client keeps their payment promises: every promise they made, what became of it,
// and a one-word read of their record (client page "Promise record", Promised payments).
//
// Sources: the paymentPromises collection (every promise since Nov 19, 2026) and, for older
// ones, the "Client promised to pay $X on YYYY-MM-DD" notes the app writes to the call log.
//
// What became of a promise (same 3-day grace as the nightly check and the Promised payments
// page):
//   kept    paid at least the amount between the day it was made and 3 days after its date
//   moved   a new promise was made before this one was kept or its grace ended (the client
//           changed the date), or billing saved a new date over it ("rescheduled")
//   broken  the date and its grace passed without the amount being paid
//   open    still in time
import { parseDate } from "../utils/dates";

export const GRACE_DAYS = 3;
const LOG_RE = /promised to pay \$([\d,]+(?:\.\d+)?) on (\d{4}-\d{2}-\d{2})/i;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Promises recorded only in the call log (before the paymentPromises collection). */
function promisesFromLogs(client) {
  const out = [];
  for (const log of [...(client.communicationLogs || []), ...(client.communicationLog || [])]) {
    const m = LOG_RE.exec(String(log.message || ""));
    if (!m) continue;
    out.push({ date: m[2], amount: Number(m[1].replace(/,/g, "")), createdAt: log.timestamp || null, createdBy: log.user || "", from: "log" });
  }
  return out;
}

/** All of a client's promises, oldest first, without duplicates. */
export function clientPromises(client, promiseDocs = []) {
  const docs = (promiseDocs || []).map((p) => ({ ...p, from: "saved" }));
  const key = (p) => `${String(p.createdAt || "").slice(0, 10)}|${p.date}|${Math.round(Number(p.amount || 0) * 100)}`;
  const seen = new Set(docs.map(key));
  const logs = promisesFromLogs(client || {}).filter((p) => !seen.has(key(p)));
  return [...docs, ...logs]
    // A promise staff removed does not count (it still dedupes its call-log copy above).
    .filter((p) => parseDate(p.date) && p.status !== "removed")
    .sort((a, b) => String(a.createdAt || a.date).localeCompare(String(b.createdAt || b.date)));
}

/**
 * Each promise with its outcome, and the client's record.
 * payments: the client's payments ({ amount, date }); today: a Date.
 * Returns { list: [{ ...promise, status, paid, movedTo }], summary, label, tone }.
 */
export function promiseRecord(client, promiseDocs, payments, today = new Date()) {
  const promises = clientPromises(client, promiseDocs);
  const t0 = startOfDay(today).getTime();
  const pays = (payments || [])
    .map((p) => ({ amount: Number(p.amount || 0), d: parseDate(p.date) }))
    .filter((p) => p.amount > 0 && p.d);
  const paidBetween = (from, to) => pays.reduce((s, p) => (p.d >= from && p.d <= to ? s + p.amount : s), 0);

  const list = promises.map((p, i) => {
    const due = startOfDay(parseDate(p.date));
    // Calendar days (not 24-hour blocks), so a clock change inside the window moves nothing.
    const made = parseDate(p.createdAt) ? startOfDay(parseDate(p.createdAt)) : new Date(due.getFullYear(), due.getMonth(), due.getDate() - 30);
    // The last millisecond of the GRACE_DAYS-th day after the date.
    const graceEnd = new Date(due.getFullYear(), due.getMonth(), due.getDate() + GRACE_DAYS + 1, 0, 0, 0, -1);
    const next = promises[i + 1];
    const nextMade = next && parseDate(next.createdAt) ? parseDate(next.createdAt) : null;
    const amount = Number(p.amount || 0);
    // Paid in full before the next promise (or by the end of the grace) = kept.
    const until = nextMade && nextMade < graceEnd ? nextMade : graceEnd;
    const paid = paidBetween(made, until);
    let status;
    if (amount > 0 && paid >= amount - 0.005) status = "kept";
    else if (p.status === "rescheduled" || (nextMade && nextMade <= graceEnd)) status = "moved";
    else if (p.status === "kept") status = "kept";
    else if (t0 > graceEnd.getTime() || p.status === "broken") status = "broken";
    else status = "open";
    return { ...p, amount, status, paid, movedTo: status === "moved" && next ? next.date : null };
  });

  const n = (s) => list.filter((p) => p.status === s).length;
  const summary = { made: list.length, kept: n("kept"), broken: n("broken"), moved: n("moved"), open: n("open") };
  const settled = summary.kept + summary.broken + summary.moved;
  summary.keepRate = settled ? summary.kept / settled : null;

  let label = "No promises yet";
  let tone = "default";
  if (settled === 0 && summary.open) { label = "First promise open"; tone = "default"; }
  else if (summary.moved >= 3 && summary.moved >= summary.kept) { label = "Keeps moving dates"; tone = "error"; }
  else if (settled >= 3 && summary.keepRate < 0.5) { label = "Rarely keeps promises"; tone = "error"; }
  else if (settled >= 2 && summary.keepRate >= 0.8) { label = "Keeps promises"; tone = "success"; }
  else if (settled) { label = "Mixed record"; tone = "warning"; }
  return { list, summary, label, tone };
}
