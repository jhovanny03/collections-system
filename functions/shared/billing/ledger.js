// GENERATED from src/billing/ledger.js by scripts/build-shared.js. Do not edit here.
"use strict";Object.defineProperty(exports, "__esModule", {value: true}); function _optionalChain(ops) { let lastAccessLHS = undefined; let value = ops[0]; let i = 1; while (i < ops.length) { const op = ops[i]; const fn = ops[i + 1]; i += 2; if ((op === 'optionalAccess' || op === 'optionalCall') && value == null) { return undefined; } if (op === 'access' || op === 'optionalAccess') { lastAccessLHS = value; value = fn(value); } else if (op === 'call' || op === 'optionalCall') { value = fn((...args) => value.call(lastAccessLHS, ...args)); lastAccessLHS = undefined; } } return value; }// src/billing/ledger.js
// Month-by-month installment ledger: what each installment was and how much of it has
// been paid. Every billing figure about installments (past due, owed now, due vs
// collected per month) is read from this one structure.
//
// Rules (same as the follow-up list on the server):
//  - Installments are due on the 15th, starting the month of expectedAnchor or
//    firstInstallmentDate. Skipped months are not due. A paused client accrues nothing
//    after the pause.
//  - Each month's amount comes from the installment schedule (fallback: the plan's
//    monthly amount, then $500). The plan stops at its balance (invoice + balance
//    adjustments − initial payment); the last installment is whatever is left, and a
//    remainder under $1 goes on the installment before it (no $0.01 month). A client who
//    has paid all but less than $1 of the plan is paid in full (3 × $333.33 of $1,000).
//  - Payments made after the initial payment (or, with no initial date, every payment
//    not marked initial) pay the oldest unpaid installment first, cents included.
//  - A client on a payment arrangement (src/billing/arrangement.js) has no installment due
//    at all: "pay when able" still owes the balance; "pro bono" owes nothing (the rest is
//    writtenOff). So they are never behind, never in aging, owed, past due or expected.
var _plans = require('./plans');
var _dates = require('../utils/dates');
var _arrangement = require('./arrangement');

const pad2 = (n) => String(n).padStart(2, "0");
const ymOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;

/** A U visa client whose plan waits for the certification (set and cleared on the client page). */
 function isWaitingCertification(c) {
  return !!(c && c.waitingCertification && c.waitingCertification.since);
} exports.isWaitingCertification = isWaitingCertification;

function planBalance(c) {
  const base = Number(c.invoiceTotal || 0);
  const adj = (Array.isArray(c.invoiceAdjustments) ? c.invoiceAdjustments : []).reduce((s, a) => {
    if (String(_optionalChain([a, 'optionalAccess', _ => _.applyTo]) || "balance").toLowerCase() !== "balance") return s;
    return s + Math.max(0, Number(_optionalChain([a, 'optionalAccess', _2 => _2.amount]) || 0) - Math.max(0, Number(_optionalChain([a, 'optionalAccess', _3 => _3.downPayment]) || 0)));
  }, 0);
  return Math.max(0, base + adj - Number(c.initialPaymentAmount || 0));
}

function amountFor(c, schedule, date) {
  for (const s of schedule) {
    const a = _dates.parseDate.call(void 0, s.start);
    const b = _dates.parseDate.call(void 0, s.end);
    if (a && b && date >= a && date <= b) return Number(s.amount || 0);
  }
  return Number(c.installmentAmount || 0) || 500;
}

/**
 * The part of each payment that goes to installments (amount > 0), oldest first, made on
 * or before `cutoff`.
 *  - Clients rebuilt from MyCase: the payment's invoice decides (installment invoice →
 *    installment; initial or other invoice → not an installment).
 *  - Otherwise: payments up to the initial-payment date pay the initial payment, but only
 *    up to its amount; anything above it (e.g. a client who paid the whole plan on day
 *    one) counts toward installments.
 */
 function installmentPayments(c, cutoff = new Date(8640000000000000)) {
  const init = _dates.parseDate.call(void 0, c.initialPaymentDate);
  const roles = c.invoiceRoles || {};
  let initialLeft = Math.max(0, Number(c.initialPaymentAmount || 0));
  const out = [];
  const pays = (Array.isArray(c.payments) ? c.payments : [])
    .map((p) => ({
      amount: Number(p.amount || 0), date: _dates.parseDate.call(void 0, p.date), kind: p.kind, invoiceId: p.invoiceId != null ? String(p.invoiceId) : "",
      // Who / where, for the payment allocation report.
      by: p.unlogged ? "MyCase (not typed in)" : String(p.paymentId || "").startsWith("mycase_") || p.source === "mycase" ? "MyCase" : p.recordedBy || "Typed in",
    }))
    .filter((p) => p.amount > 0 && p.date)
    .sort((a, b) => a.date - b.date);
  for (const p of pays) {
    const role = roles[p.invoiceId];
    let amount = p.amount;
    if (p.kind === "initial" || role === "initial" || role === "full" || role === "other") {
      initialLeft = Math.max(0, initialLeft - (role === "other" ? 0 : amount));
      continue;
    }
    if (role !== "installment" && init && p.date <= init) {
      const toInitial = Math.min(initialLeft, amount);
      initialLeft -= toInitial;
      amount -= toInitial;
    }
    if (amount > 0.005 && p.date <= cutoff) out.push({ amount, date: p.date, by: p.by });
  }
  return out;
} exports.installmentPayments = installmentPayments;

/**
 * One plan (single-plan client or one plan view): installments due up to `asOf`
 * (plus how much has been paid toward each), with payments up to `cutoff`.
 * Returns { months: [{ym, due: Date, amount, paid}], balance, paidTotal, prepaid }.
 */
 function planLedger(c, asOf = new Date(), cutoff = asOf) {
  const status = String(c.status || "active").toLowerCase();
  let cap = planBalance(c);
  const startRaw = c.expectedAnchor || c.firstInstallmentDate;
  const start = _dates.parseDate.call(void 0, startRaw);
  const pays = installmentPayments(c, cutoff);
  const paidTotal = pays.reduce((s, p) => s + p.amount, 0);
  // Cents: within $1 of the plan's balance counts as paid in full (no $0.01 still owed).
  const short = cap - paidTotal;
  if (short > 0.005 && short < 1) cap = paidTotal;
  // A U visa client waiting for the certification (waitingCertification) has paid the
  // initial payment; the monthly plan only starts once billing records the certification.
  if (status === "closed" || !start || cap <= 0 || isWaitingCertification(c)) return { months: [], balance: status === "closed" ? 0 : Math.max(0, cap - paidTotal), paidTotal, prepaid: 0 };
  // Pay when able / pro bono: no installment ever falls due (see arrangement.js).
  const arrangement = status === "closed" ? null : _arrangement.arrangementOf.call(void 0, c);
  if (arrangement) {
    const left = Math.max(0, cap - paidTotal);
    return { months: [], balance: arrangement === _arrangement.PRO_BONO ? 0 : left, paidTotal, prepaid: 0, arrangement, writtenOff: arrangement === _arrangement.PRO_BONO ? left : 0 };
  }

  const schedule = (c.installmentSchedule || []).slice().sort((a, b) => (_dates.parseDate.call(void 0, a.start) || 0) - (_dates.parseDate.call(void 0, b.start) || 0));
  const skip = new Set((c.skipMonths || c.skippedMonths || []).map(String));
  const pausedAt = status === "paused" ? _dates.parseDate.call(void 0, c.pauseStartedAt) : null;
  const stop = pausedAt && pausedAt < asOf ? pausedAt : asOf;

  const months = [];
  let total = 0;
  const cursor = new Date(start.getFullYear(), start.getMonth(), 15);
  for (let guard = 0; cursor <= stop && total < cap - 0.005 && guard < 400; guard++) {
    if (!skip.has(ymOf(cursor))) {
      let amount = Math.min(amountFor(c, schedule, cursor), cap - total);
      // What would be left for a month of its own is under $1: it goes on this one.
      if (cap - total - amount < 1) amount = cap - total;
      months.push({ ym: ymOf(cursor), due: new Date(cursor), amount, paid: 0 });
      total += amount;
    }
    cursor.setMonth(cursor.getMonth() + 1);
  }

  // Oldest payment to oldest unpaid installment; `pieces` records which payment paid what.
  let i = 0;
  let prepaid = 0;
  for (const m of months) m.pieces = [];
  for (const p of pays) {
    let left = p.amount;
    while (left > 0.005 && i < months.length) {
      const m = months[i];
      const take = Math.min(m.amount - m.paid, left);
      if (take > 0.005) {
        m.paid += take;
        m.pieces.push({ date: p.date, amount: take, by: p.by });
        left -= take;
      }
      if (m.paid >= m.amount - 0.005) i++;
    }
    prepaid += Math.max(0, left);
  }
  return { months, balance: Math.max(0, cap - paidTotal), paidTotal, prepaid };
} exports.planLedger = planLedger;

/**
 * Where a client stands today, all plans combined:
 *   pastDue      unpaid installments from months BEFORE the current one
 *   thisMonth    unpaid part of the current month's installment (once the 15th has passed)
 *   owedNow      pastDue + thisMonth (everything due by today and not paid)
 *   monthsBehind installments not fully paid (due by today)
 *   balance      left to collect on the plan(s) (pro bono: 0)
 *   arrangement  "pay_when_able" | "pro_bono" | null (arrangement.js); writtenOff: pro bono's rest
 */
/**
 * Initial payment not (or no longer) paid. Only knowable for clients rebuilt from MyCase,
 * whose payments are tagged by invoice: e.g. MyCase refunded the initial payment.
 */
 function unpaidInitial(c, asOf = new Date()) {
  // Pay when able / pro bono: nothing falls due (clientPosition adds it to their balance or writtenOff).
  if (_arrangement.arrangementOf.call(void 0, c)) return 0;
  return initialShort(c, asOf);
} exports.unpaidInitial = unpaidInitial;

function initialShort(c, asOf) {
  const roles = c.invoiceRoles || {};
  // Pay in full with time to pay (payInFullDue): the unpaid part is not owed before that day.
  const due = c.payInFull && c.payInFullDue ? _dates.parseDate.call(void 0, c.payInFullDue) : null;
  if (due && asOf < new Date(due.getFullYear(), due.getMonth(), due.getDate() + 1)) return 0;
  if (!Object.values(roles).some((r) => r === "initial" || r === "full")) return 0;
  const paid = (c.payments || [])
    .filter((p) => p.kind === "initial" || roles[String(p.invoiceId)] === "initial" || roles[String(p.invoiceId)] === "full")
    .reduce((s, p) => s + Number(p.amount || 0), 0);
  return Math.max(0, Number(c.initialPaymentAmount || 0) - paid);
}

 function clientPosition(client, asOf = new Date()) {
  const cur = ymOf(asOf);
  let pastDue = 0;
  let thisMonth = 0;
  let monthsBehind = 0;
  let balance = 0;
  let planEnded = false;
  // An initial payment never paid (or refunded) is the intake team's (Initial payments
  // page): reported as initialOwed, not counted in what the plans say is owed.
  const closed = String(client.status || "").toLowerCase() === "closed";
  const initialOwed = closed ? 0 : unpaidInitial(client, asOf);
  // Pay when able / pro bono: an unpaid initial payment is part of what they still owe
  // (pay when able) or of what is written off (pro bono), never "owed now".
  const arrangement = closed ? null : _arrangement.arrangementOf.call(void 0, client);
  const initialLeft = arrangement ? initialShort(client, asOf) : 0;
  let writtenOff = arrangement === _arrangement.PRO_BONO ? initialLeft : 0;
  if (arrangement && arrangement !== _arrangement.PRO_BONO) balance += initialLeft;
  for (const v of _plans.planViews.call(void 0, client)) {
    const { months, balance: b, writtenOff: w } = planLedger(v, asOf);
    balance += b;
    writtenOff += w || 0;
    for (const m of months) {
      const unpaid = Math.max(0, m.amount - m.paid);
      if (unpaid <= 0.005) continue;
      monthsBehind++;
      if (m.ym < cur) pastDue += unpaid;
      else thisMonth += unpaid;
    }
    const owed = months.reduce((s, m) => s + Math.max(0, m.amount - m.paid), 0);
    if (owed > 0.005 && owed >= b - 0.5) planEnded = true;
  }
  return { pastDue, thisMonth, owedNow: pastDue + thisMonth, monthsBehind, balance, planEnded, initialOwed, arrangement, writtenOff };
} exports.clientPosition = clientPosition;

/**
 * Due vs collected for month `ym`, for clients who were up to date going into it.
 * A client counts for the month when every earlier installment is paid as of `cutoff`
 * (payments go to the oldest month first). So a client who owed September and October
 * is not expected for October; once they pay September they move up and October's
 * installment counts as due (and whatever they paid toward it as collected).
 * Client-wide: an earlier month unpaid on ANY plan (an ended plan included) means the
 * client was behind, so none of their plans count for the month. Same clients as Home's
 * "Past due this month", the Follow-ups list and Payment allocation.
 */
 function monthDueCollected(client, ym, cutoff) {
  const [y, m] = ym.split("-").map(Number);
  const monthEnd = new Date(y, m, 0, 23, 59, 59);
  let due = 0;
  let collected = 0;
  let any = false;
  for (const v of _plans.planViews.call(void 0, client)) {
    const { months } = planLedger(v, monthEnd, cutoff);
    // Still behind on an earlier month: not expected this month (on any plan).
    if (months.some((x) => x.ym < ym && x.paid < x.amount - 0.005)) return { due: 0, collected: 0, clients: 0 };
    const cur = months.find((x) => x.ym === ym);
    if (!cur) continue;
    due += cur.amount;
    collected += cur.paid;
    any = true;
  }
  return { due, collected, clients: any ? 1 : 0 };
} exports.monthDueCollected = monthDueCollected;

/**
 * The installment(s) of month `ym` (one per plan), what was due, what has been paid
 * toward it as of `asOf`, and which payments paid it (oldest payment first).
 * Returns [] when the client had no installment that month.
 */
 function allocationForMonth(client, ym, asOf = new Date()) {
  if (String(client.status || "").toLowerCase() === "closed") return [];
  const out = [];
  // The month's installment is due on the 15th: build the plan through the end of `ym`
  // (payments still up to `asOf`), so a month still in progress shows what came in so far.
  const [y, mo] = ym.split("-").map(Number);
  const monthEnd = new Date(y, mo, 0, 23, 59, 59);
  const through = monthEnd > asOf ? monthEnd : asOf;
  // "Was current" is decided with payments up to the month's end (now, for the month in
  // progress), as monthDueCollected / Due vs collected do: a client who owed October at the
  // end of November and caught up in December was not current going into November.
  const currentCutoff = monthEnd < asOf ? monthEnd : asOf;
  for (const v of _plans.planViews.call(void 0, client)) {
    const months = planLedger(v, through, asOf).months;
    const i = months.findIndex((x) => x.ym === ym);
    const m = months[i];
    // Up to date going into the month (every earlier installment paid): the clients the
    // collection rate and "Past due this month" count.
    if (m) m.wasCurrent = planLedger(v, monthEnd, currentCutoff).months.filter((x) => x.ym < ym).every((x) => x.paid >= x.amount - 0.005);
    if (m) out.push({
      wasCurrent: m.wasCurrent, plan: v.planCount > 1 ? `Plan ${v.planIndex + 1}${v.planInvoiceNumber ? ` (inv ${v.planInvoiceNumber})` : ""}` : null, due: m.amount, paid: m.paid, pieces: m.pieces || [] });
  }
  return out;
} exports.allocationForMonth = allocationForMonth;

/**
 * Catch-up payments: money received in month `ym` that paid installments of earlier months
 * the client still owed (Home's "Older months"). Payments up to the end of `ym`, or `asOf`
 * for the month in progress. Returns null when none of the month's money went to older months.
 *   toOlder    paid toward earlier months     monthsCovered  those months (oldest first)
 *   toThis     paid toward month `ym` itself   payments       [{date, amount}] of the month
 */
 function catchUpForMonth(client, ym, asOf = new Date()) {
  if (String(client.status || "").toLowerCase() === "closed") return null;
  const [y, mo] = ym.split("-").map(Number);
  const monthStart = new Date(y, mo - 1, 1);
  const monthEnd = new Date(y, mo, 0, 23, 59, 59);
  const cutoff = monthEnd < asOf ? monthEnd : asOf;
  const out = { toOlder: 0, toThis: 0, monthsCovered: new Set(), payments: new Map() };
  for (const v of _plans.planViews.call(void 0, client)) {
    for (const m of planLedger(v, monthEnd, cutoff).months) {
      for (const piece of m.pieces || []) {
        if (piece.date < monthStart || piece.date > monthEnd) continue;
        const day = piece.date.toISOString ? `${piece.date.getFullYear()}-${String(piece.date.getMonth() + 1).padStart(2, "0")}-${String(piece.date.getDate()).padStart(2, "0")}` : String(piece.date);
        out.payments.set(day, (out.payments.get(day) || 0) + piece.amount);
        if (m.ym < ym) {
          out.toOlder += piece.amount;
          out.monthsCovered.add(m.ym);
        } else if (m.ym === ym) out.toThis += piece.amount;
      }
    }
  }
  if (out.toOlder <= 0.005) return null;
  return {
    toOlder: out.toOlder,
    toThis: out.toThis,
    monthsCovered: [...out.monthsCovered].sort(),
    payments: [...out.payments.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, amount]) => ({ date, amount })),
  };
} exports.catchUpForMonth = catchUpForMonth;

/**
 * Installment money received this month (payment plans only: initial payments are left
 * out), and where it went:
 *   thisMonth  this month's installment
 *   catchUp    older months the client still owed (they were behind)
 *   ahead      future months (paid ahead), or a closed client's plan
 */
 function monthMoneySplit(client, asOf = new Date()) {
  const cur = ymOf(asOf);
  const monthStart = new Date(asOf.getFullYear(), asOf.getMonth(), 1);
  const monthEnd = new Date(asOf.getFullYear(), asOf.getMonth() + 1, 0, 23, 59, 59);
  const out = { total: 0, thisMonth: 0, catchUp: 0, ahead: 0 };
  for (const v of _plans.planViews.call(void 0, client)) {
    out.total += installmentPayments(v, asOf).filter((p) => p.date >= monthStart).reduce((s, p) => s + p.amount, 0);
    for (const m of planLedger(v, monthEnd, asOf).months) {
      for (const piece of m.pieces || []) {
        if (piece.date < monthStart) continue;
        if (m.ym === cur) out.thisMonth += piece.amount;
        else if (m.ym < cur) out.catchUp += piece.amount;
      }
    }
  }
  out.ahead = Math.max(0, out.total - out.thisMonth - out.catchUp);
  return out;
} exports.monthMoneySplit = monthMoneySplit;

/** Installment money (no initial payments) received between two dates, all plans. */
 function installmentPaidBetween(client, from, to) {
  return installmentPaymentsBetween(client, from, to).reduce((t, p) => t + p.amount, 0);
} exports.installmentPaidBetween = installmentPaidBetween;

/** The installment parts of a client's payments (all plans) made between `from` and `to`. */
 function installmentPaymentsBetween(client, from, to) {
  const out = [];
  for (const v of _plans.planViews.call(void 0, client)) for (const p of installmentPayments(v, to)) if (p.date >= from) out.push(p);
  return out;
} exports.installmentPaymentsBetween = installmentPaymentsBetween;

/** Accountant aging buckets, by days since the 1st of the installment's month. */
 const AGING_BUCKETS = [
  { key: "b0", label: "0–30 days", help: "Clients who only owe this month's installment" },
  { key: "b30", label: "31–60 days", help: "Clients whose oldest unpaid installment is last month's" },
  { key: "b60", label: "61–90 days", help: "Oldest unpaid installment two months back" },
  { key: "b90", label: "90+ days", help: "Oldest unpaid installment three months back or older" },
]; exports.AGING_BUCKETS = AGING_BUCKETS;

const monthsBetween = (ymA, ymB) => {
  const [ya, ma] = ymA.split("-").map(Number);
  const [yb, mb] = ymB.split("-").map(Number);
  return (yb - ya) * 12 + (mb - ma);
};

/**
 * What a client owes, split into aging buckets. Every installment of the current month
 * counts in 0–30 even before its due date (the 15th): the accountant ages receivables
 * from the 1st of the month. Payments up to `asOf`; oldest installments are paid first.
 * Returns { b0, b30, b60, b90, total }.
 */
 function agingOf(client, asOf = new Date()) {
  const out = { b0: 0, b30: 0, b60: 0, b90: 0, total: 0 };
  if (String(client.status || "").toLowerCase() === "closed") return out;
  const cur = ymOf(asOf);
  const monthEnd = new Date(asOf.getFullYear(), asOf.getMonth() + 1, 0, 23, 59, 59);
  const add = (ym, amount) => {
    if (amount <= 0.005) return;
    const age = Math.max(0, monthsBetween(ym, cur));
    const k = age === 0 ? "b0" : age === 1 ? "b30" : age === 2 ? "b60" : "b90";
    out[k] += amount;
    out.total += amount;
  };
  // Unpaid initial payments are left out (intake's; see clientPosition).
  for (const v of _plans.planViews.call(void 0, client)) {
    for (const m of planLedger(v, monthEnd, asOf).months) add(m.ym, m.amount - m.paid);
  }
  return out;
} exports.agingOf = agingOf;

/**
 * Aging by client: everything a client owes goes in ONE bucket, set by their oldest
 * unpaid installment. So a client who owed October and November (31–60) and pays
 * October moves to 0–30 at once, and 0–30 = clients who only owe this month (= Past due
 * this month, plus any initial payment still unpaid this month).
 * Returns { b0, b30, b60, b90, total, oldest } (oldest: the bucket key, or null).
 */
 function clientAging(client, asOf = new Date()) {
  const a = agingOf(client, asOf);
  const out = { b0: 0, b30: 0, b60: 0, b90: 0, total: a.total, oldest: null };
  if (a.total <= 0.005) return out;
  const oldest = ["b90", "b60", "b30", "b0"].find((k) => a[k] > 0.005) || "b0";
  out[oldest] = a.total;
  out.oldest = oldest;
  return out;
} exports.clientAging = clientAging;

/**
 * The plan from today to its end, all plans combined: when the last installment falls,
 * and what each future month still needs (installments minus anything paid ahead).
 * Returns { endYm, monthsLeft, future: { "YYYY-MM": amount }, scheduledLeft }.
 */
 function planProjection(client, asOf = new Date()) {
  const out = { endYm: null, monthsLeft: 0, future: {}, scheduledLeft: 0 };
  const status = String(client.status || "active").toLowerCase();
  if (status === "closed" || status === "paused") return out;
  const far = new Date(asOf.getFullYear() + 30, 0, 1);
  for (const v of _plans.planViews.call(void 0, client)) {
    const { months } = planLedger(v, far, asOf);
    if (!months.length) continue;
    const last = months[months.length - 1].ym;
    if (!out.endYm || last > out.endYm) out.endYm = last;
    for (const m of months) {
      // Future until its due date (the 15th): before the 15th this month's is still to come.
      if (m.due <= asOf) continue;
      const left = Math.max(0, m.amount - m.paid);
      if (left > 0.005) out.future[m.ym] = (out.future[m.ym] || 0) + left;
    }
  }
  const futureMonths = Object.keys(out.future);
  out.monthsLeft = futureMonths.length;
  out.scheduledLeft = futureMonths.reduce((s, k) => s + out.future[k], 0);
  return out;
} exports.planProjection = planProjection;

/** Latest payment of any kind (initial included), as a Date, or null. */
 function lastPaymentDate(client) {
  let best = null;
  for (const p of client.payments || []) {
    const d = _dates.parseDate.call(void 0, p.date);
    if (d && Number(p.amount || 0) > 0 && (!best || d > best)) best = d;
  }
  return best;
} exports.lastPaymentDate = lastPaymentDate;
