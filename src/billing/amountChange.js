// src/billing/amountChange.js
// One way to change what a client pays per month, for every kind of plan (client page,
// Plan & invoices tab). "Pay $350 for 3 months from November" means November, December
// and January; a blank number of months means from then on.
//
//  - Plans billing manages in the app (every plan of a MyCase client, the extra plans of an
//    older client) store the change as a plan adjustment (src/billing/plans.js); the
//    schedule the reports read is rebuilt from it.
//  - The main plan of an older (hand-entered) client has only its installment schedule:
//    the schedule is rewritten month by month with exactly the same amounts the ledger
//    used before, the chosen months changed, and no overlapping entries left.
// Amounts are read with the ledger's own rule (src/billing/ledger.js amountFor).
import {
  sortedPlans, managedPlanIds, planViews, withAdjustment, withoutAdjustment, planUpdates, cleanAdjustment,
} from "./plans";
import { parseDate } from "../utils/dates";

const pad2 = (n) => String(n).padStart(2, "0");
const idx = (ym) => { const [y, m] = ym.split("-").map(Number); return y * 12 + (m - 1); };
const ymAt = (i) => `${Math.floor(i / 12)}-${pad2((i % 12) + 1)}`;
const lastDay = (ym) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${pad2(new Date(y, m, 0).getDate())}`; };
const HORIZON = 240;

/** The monthly amount the ledger uses for `ym` on one plan view. */
export function amountOn(view, ym) {
  const [y, m] = ym.split("-").map(Number);
  const due = new Date(y, m - 1, 15);
  const schedule = (view.installmentSchedule || []).slice()
    .sort((a, b) => (parseDate(a.start) || 0) - (parseDate(b.start) || 0));
  for (const s of schedule) {
    const a = parseDate(s.start);
    const b = parseDate(s.end);
    if (a && b && due >= a && due <= b) return Number(s.amount || 0);
  }
  return Number(view.installmentAmount || 0) || 500;
}

export function amountsFrom(view, fromYm, n) {
  return Array.from({ length: n }, (_, k) => { const ym = ymAt(idx(fromYm) + k); return { ym, amount: amountOn(view, ym) }; });
}

const firstYm = (c) => String(c.expectedAnchor || c.firstInstallmentDate || "").slice(0, 7);

/**
 * The plans whose monthly amount can be changed. key "main" = the main plan of an older
 * client (installment schedule); otherwise the plan's invoice id.
 */
export function amountTargets(client) {
  const plans = sortedPlans(client);
  const managed = new Set(managedPlanIds(client));
  const views = planViews(client);
  if (!plans.length) return /^\d{4}-\d{2}$/.test(firstYm(client)) ? [{ key: "main", label: "Payment plan", index: 0, managed: false, view: client }] : [];
  return plans.map((p, i) => ({
    key: managed.has(String(p.invoiceId)) ? String(p.invoiceId) : "main",
    label: plans.length > 1 ? `Plan for MyCase invoice ${p.invoiceNumber || p.invoiceId}${p.service ? ` (${p.service})` : ""}` : "Payment plan",
    index: i,
    managed: managed.has(String(p.invoiceId)),
    plan: p,
    view: views[i],
  }));
}

function rewriteSchedule(client, change) {
  const start0 = firstYm(client);
  const plan = { total: client.invoiceTotal, startDate: start0 ? `${start0}-01` : "" };
  const a = cleanAdjustment(plan, change);
  const s0 = idx(start0 || a.start);
  const amounts = [];
  const notes = [];
  const old = (client.installmentSchedule || []).slice().sort((x, y) => String(x.start).localeCompare(String(y.start)));
  const noteOf = (ym) => {
    const due = `${ym}-15`;
    const e = old.find((s) => String(s.start).slice(0, 10) <= due && String(s.end || "").slice(0, 10) >= due);
    return e ? e.note || "" : "";
  };
  const from = idx(a.start);
  const to = a.months ? from + a.months : s0 + HORIZON;
  for (let i = 0; i < HORIZON; i++) {
    const ym = ymAt(s0 + i);
    const inChange = s0 + i >= from && s0 + i < to;
    amounts.push(inChange ? a.amount : amountOn(client, ym));
    notes.push(inChange ? (a.note || "Changed on the client page") : noteOf(ym));
  }
  const runs = [];
  for (let i = 0; i < HORIZON; i++) {
    const last = runs[runs.length - 1];
    if (last && last.amount === amounts[i] && last.note === notes[i]) last.to = i;
    else runs.push({ amount: amounts[i], note: notes[i], from: i, to: i });
  }
  return runs.map((r, k) => ({
    amount: r.amount,
    start: `${ymAt(s0 + r.from)}-01`,
    end: k === runs.length - 1 ? `${ymAt(s0 + HORIZON)}-01` : lastDay(ymAt(s0 + r.to)),
    note: r.note,
    // Who changed it and when, on the months this change set.
    ...(a.by && r.from >= from - s0 && r.to < to - s0 ? { by: a.by, at: a.at } : {}),
  }));
}

/** Firestore updates for one change: { amount, start "YYYY-MM", months|null, note, by }. */
export function amountChangeUpdates(client, key, change) {
  const t = amountTargets(client).find((x) => x.key === key);
  if (!t) throw new Error("Choose the plan to change.");
  if (!t.managed) return { installmentSchedule: rewriteSchedule(client, change) };
  const updated = withAdjustment(t.plan, change);
  const all = (client.plans || []).map((p) => (String(p.invoiceId) === String(updated.invoiceId) ? updated : p));
  return planUpdates(client, all);
}

/** Updates that take back adjustment `i` of a managed plan. */
export function removeAdjustmentUpdates(client, key, i) {
  const t = amountTargets(client).find((x) => x.key === key && x.managed);
  if (!t) throw new Error("Nothing to remove.");
  const updated = withoutAdjustment(t.plan, i);
  const all = (client.plans || []).map((p) => (String(p.invoiceId) === String(updated.invoiceId) ? updated : p));
  return planUpdates(client, all);
}

/** Month by month, before and after a change (for the preview), from `fromYm`. */
export function previewChange(client, key, change, fromYm, n = 8) {
  const t = amountTargets(client).find((x) => x.key === key);
  if (!t) return [];
  const before = amountsFrom(t.view, fromYm, n);
  let after = before;
  try {
    const next = { ...client, ...amountChangeUpdates(client, key, change) };
    after = amountsFrom(planViews(next)[t.index] || next, fromYm, n);
  } catch (e) {
    return before.map((b) => ({ ...b, after: null }));
  }
  return before.map((b, i) => ({ ym: b.ym, before: b.amount, after: after[i].amount }));
}

/**
 * The amount stretches of a plan in plain words, for the list of changes: consecutive
 * months at the same amount, from the plan's first month, over the next `n` months.
 */
export function stretches(view, n = 36) {
  const start = firstYm(view);
  if (!/^\d{4}-\d{2}$/.test(start)) return [];
  const out = [];
  for (const m of amountsFrom(view, start, n)) {
    const last = out[out.length - 1];
    if (last && last.amount === m.amount) last.to = m.ym;
    else out.push({ amount: m.amount, from: m.ym, to: m.ym });
  }
  return out;
}
