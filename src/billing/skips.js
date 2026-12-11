// src/billing/skips.js
// Skipped months (client.skipMonths, "YYYY-MM"). A skipped month is postponed, not
// forgiven: no installment is due that month, and the plan runs one month longer for the
// same total (src/billing/ledger.js planLedger stops at the plan's balance). Payments still
// go to the oldest month due, so skipping a month someone already paid moves that money on
// to the next month.
//
// Stored on the client:
//   skipMonths   ["2025-03", ...]                  what the billing math reads
//   skipNotes    { "2025-03": {reason, note, by, at} }   why each month is skipped
//   skipHistory  [{action: "skip"|"unskip", months, reason, note, by, at}]
import { planLedger, clientPosition, planProjection } from "./ledger";
import { planViews } from "./plans";
import { parseDate, todayYMD } from "../utils/dates";
import { arrangementOf, ARRANGEMENT_REASON } from "./arrangement";

export const SKIP_REASONS = ["Hardship", "Attorney approved", "Billing error", "Case on hold", "Other"];
/** Reason written on the months skipped when a paused client is resumed. */
export const PAUSE_REASON = "Paused";

const pad2 = (n) => String(n).padStart(2, "0");
export const ymOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
export function addMonths(ym, n) {
  const [y, m] = ym.split("-").map(Number);
  return ymOf(new Date(y, m - 1 + n, 1));
}
/** Every month from `a` to `b`, both included. */
export function monthsBetween(a, b) {
  const out = [];
  for (let ym = a, guard = 0; ym <= b && guard < 600; ym = addMonths(ym, 1), guard++) out.push(ym);
  return out;
}

export const withSkips = (client, skips) => ({ ...client, skipMonths: [...skips].sort(), skippedMonths: undefined });

/**
 * The whole plan (all plans combined) with these skips, month by month, payments as of
 * `asOf`: { first, last, months: Map ym -> {amount, paid, due} }.
 */
function planMonths(client, skips, asOf) {
  const c = withSkips(client, skips);
  const far = new Date(asOf.getFullYear() + 30, 0, 1);
  const months = new Map();
  let first = null;
  let last = null;
  for (const v of planViews(c)) {
    const start = parseDate(v.expectedAnchor || v.firstInstallmentDate);
    if (start && (!first || ymOf(start) < first)) first = ymOf(start);
    for (const m of planLedger(v, far, asOf).months) {
      const row = months.get(m.ym) || { amount: 0, paid: 0, due: m.due };
      row.amount += m.amount;
      row.paid += m.paid;
      months.set(m.ym, row);
      if (!last || m.ym > last) last = m.ym;
    }
  }
  return { first, last, months };
}

/**
 * Months to show in the skip box and where each stands with `skips`:
 * [{ym, status, amount, paid}], status one of
 *   paid · part (due, partly paid) · missed (due, nothing paid) · ahead (not due, paid
 *   ahead) · upcoming · skipped · none (no installment: past the plan's end).
 * From the plan's first month to three months past its end (with or without the skips),
 * plus any skipped month outside that.
 */
export function skipCalendar(client, skips, asOf = new Date(), current = skips) {
  const now = planMonths(client, skips, asOf);
  const was = planMonths(client, current, asOf);
  const first = [now.first, was.first, ...skips, ...current].filter(Boolean).sort()[0];
  const end = [now.last, was.last].filter(Boolean).sort().pop();
  if (!first) return [];
  const last = [end ? addMonths(end, 3) : addMonths(ymOf(asOf), 3), ...skips, ...current].sort().pop();
  const set = new Set(skips);
  return monthsBetween(first, last).map((ym) => {
    if (set.has(ym)) return { ym, status: "skipped", amount: 0, paid: 0 };
    const m = now.months.get(ym);
    if (!m) return { ym, status: "none", amount: 0, paid: 0 };
    const due = m.due <= asOf;
    const status = m.paid >= m.amount - 0.005 ? "paid" : due ? (m.paid > 0.005 ? "part" : "missed") : m.paid > 0.005 ? "ahead" : "upcoming";
    return { ym, status, amount: m.amount, paid: m.paid };
  });
}

/** Owed now, past due and the plan's last month, with these skips. */
export function skipSummary(client, skips, asOf = new Date()) {
  const c = withSkips(client, skips);
  const pos = clientPosition(c, asOf);
  const end = planMonths(client, skips, asOf).last;
  return { owedNow: pos.owedNow, pastDue: pos.pastDue, monthsBehind: pos.monthsBehind, endYm: planProjection(c, asOf).endYm || end };
}

/**
 * What to write when billing saves: the new skipMonths, skipNotes and the history entries.
 * `by` is {name, uid}; `at` an ISO time.
 */
export function skipChange({ current = [], next = [], notes = {}, reason = "", note = "", by, at }) {
  const before = new Set(current);
  const after = new Set(next);
  const added = [...after].filter((m) => !before.has(m)).sort();
  const removed = [...before].filter((m) => !after.has(m)).sort();
  const skipNotes = {};
  for (const m of [...after].sort()) skipNotes[m] = notes[m] || null;
  for (const m of added) skipNotes[m] = { reason, note, by: by.name, at };
  for (const m of Object.keys(skipNotes)) if (!skipNotes[m]) delete skipNotes[m];
  const history = [];
  if (added.length) history.push({ action: "skip", months: added, reason, note, by: by.name, uid: by.uid || "", at });
  if (removed.length) history.push({ action: "unskip", months: removed, reason: "", note, by: by.name, uid: by.uid || "", at });
  return { skipMonths: [...after].sort(), skipNotes, history, added, removed };
}

/**
 * Months whose installment fell due while the client was paused: their 15th is after
 * `pauseStartedAt` and no later than `now`. Same rule as the ledger (a month is due from
 * 00:00 on its 15th; while paused, months due by the pause still count). pauseStartedAt may
 * be a Firestore Timestamp, ISO text or a Date; none gives no months.
 */
export function pausedMonths(pauseStartedAt, now = new Date()) {
  const from = parseDate(pauseStartedAt);
  const to = parseDate(now);
  if (!from || !to || to <= from) return [];
  const cursor = new Date(from.getFullYear(), from.getMonth(), 15);
  if (cursor <= from) cursor.setMonth(cursor.getMonth() + 1);
  const out = [];
  for (let guard = 0; cursor <= to && guard < 600; guard++) {
    out.push(ymOf(cursor));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return out;
}

/**
 * Resuming a paused client: the months that fell due while paused are skipped (moved to the
 * end of the plan like any skip), so resuming adds no past-due months. Only months the
 * plan(s) had an installment in, and not already skipped. Returns skipChange's result
 * (added is empty when there is nothing to skip). Skipped months are client-wide, so
 * every plan of a multi-plan client (all paused together) is covered.
 */
export function resumeChange(client, now = new Date(), by, at = new Date().toISOString()) {
  const current = [...new Set((client.skipMonths || client.skippedMonths || []).map(String))].sort();
  const notes = client.skipNotes || {};
  const from = parseDate(client.pauseStartedAt);
  const candidates = from ? pausedMonths(from, now).filter((ym) => !current.includes(ym)) : [];
  if (!candidates.length) return skipChange({ current, next: current, notes, by, at });
  // Months with an installment had the client not been paused.
  const due = new Set();
  for (const v of planViews(withSkips({ ...client, status: "active", pauseStartedAt: null }, current))) {
    for (const m of planLedger(v, now, now).months) due.add(m.ym);
  }
  const months = candidates.filter((ym) => due.has(ym));
  return skipChange({ current, next: [...current, ...months], notes, reason: PAUSE_REASON, note: `Paused ${todayYMD(from)} to ${todayYMD(now)}`, by, at });
}

/**
 * Going back to a normal plan from "pay when able" or "pro bono" (arrangement.js): like
 * resuming a pause, the months whose 15th fell while on the arrangement (from
 * arrangementSince to `now`) are skipped with reason "Pay when able" / "Pro bono" and move
 * to the end of the plan, so going back adds no past-due months. Only months the plan(s) had
 * an installment in, and not already skipped. Returns skipChange's result.
 */
export function arrangementEndChange(client, now = new Date(), by, at = new Date().toISOString()) {
  const current = [...new Set((client.skipMonths || client.skippedMonths || []).map(String))].sort();
  const notes = client.skipNotes || {};
  const was = arrangementOf(client);
  const from = parseDate(client.arrangementSince);
  const candidates = was && from ? pausedMonths(from, now).filter((ym) => !current.includes(ym)) : [];
  if (!candidates.length) return skipChange({ current, next: current, notes, by, at });
  // Months with an installment had the client stayed on the normal plan.
  const due = new Set();
  for (const v of planViews(withSkips({ ...client, paymentArrangement: null }, current))) {
    for (const m of planLedger(v, now, now).months) due.add(m.ym);
  }
  const months = candidates.filter((ym) => due.has(ym));
  const reason = ARRANGEMENT_REASON[was];
  return skipChange({ current, next: [...current, ...months], notes, reason, note: `${reason} ${todayYMD(from)} to ${todayYMD(now)}`, by, at });
}
