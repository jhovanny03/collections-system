// GENERATED from src/billing/dataQuality.js by scripts/build-shared.js. Do not edit here.
"use strict";Object.defineProperty(exports, "__esModule", {value: true});// src/billing/dataQuality.js
// Data quality checks for the clean-up list (Data quality page). Pure; the server runs the
// same code when it prepares the figures (functions/portfolioSnapshot.js).
//
// Decided with the firm (2026-11-24): $500 is the standard monthly amount; payment
// schedule entries are temporary changes. So a month no schedule entry covers is $500.
// A client who steadily pays a DIFFERENT amount on such months may have agreed to it
// without anyone recording it, or may simply be underpaying: billing confirms each one.
var _ledger = require('./ledger');
var _plans = require('./plans');
var _dates = require('../utils/dates');
var _arrangement = require('./arrangement');

 const STANDARD_MONTHLY = 500; exports.STANDARD_MONTHLY = STANDARD_MONTHLY;
const pad2 = (n) => String(n).padStart(2, "0");
const ymOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
const addMonths = (ym, n) => {
  const [y, m] = ym.split("-").map(Number);
  return ymOf(new Date(y, m - 1 + n, 1));
};

/** The monthly amount the plan expects for month `ym`, and whether it is the $500 default. */
 function expectedAmount(c, ym) {
  const [y, m] = ym.split("-").map(Number);
  const due = new Date(y, m - 1, 15);
  for (const s of c.installmentSchedule || []) {
    const a = _dates.parseDate.call(void 0, s.start);
    const b = _dates.parseDate.call(void 0, s.end);
    if (a && b && due >= a && due <= b) return { amount: Number(s.amount || 0), isDefault: false };
  }
  const amt = Number(c.installmentAmount || 0);
  return amt > 0 ? { amount: amt, isDefault: false } : { amount: exports.STANDARD_MONTHLY, isDefault: true };
} exports.expectedAmount = expectedAmount;

/**
 * A client whose plan expects the $500 default this month but who has steadily paid a
 * different amount: at least 3 of the last 6 months with payments, and the same monthly
 * total (to the nearest $5) in at least 60% of them. Single-plan clients only.
 * Returns { amount, expected, since, fromYm, months } or null.
 *   since   first month of their current run of paying that amount
 *   fromYm  where a confirmed amount would start (never inside an existing schedule entry)
 */
 function steadyPayment(c, asOf = new Date()) {
  if (!c || String(c.status || "active").toLowerCase() === "closed") return null;
  if (c.dataQuality && c.dataQuality.monthly) return null; // billing already decided
  if (_arrangement.arrangementOf.call(void 0, c)) return null; // pay when able / pro bono: no monthly amount to confirm
  const views = _plans.planViews.call(void 0, c);
  if (views.length !== 1) return null;
  const cur = ymOf(asOf);
  const exp = expectedAmount(c, cur);
  if (!exp.isDefault) return null;
  // Monthly totals of installment payments over the last 12 months.
  const totals = new Map();
  for (const p of _ledger.installmentPayments.call(void 0, c, asOf)) {
    const k = ymOf(p.date);
    if (k < addMonths(cur, -11)) continue;
    totals.set(k, (totals.get(k) || 0) + p.amount);
  }
  const recent = [];
  for (let i = 5; i >= 0; i--) {
    const k = addMonths(cur, -i);
    if (totals.has(k)) recent.push(Math.round(totals.get(k) / 5) * 5);
  }
  if (recent.length < 3) return null;
  const freq = new Map();
  recent.forEach((a) => freq.set(a, (freq.get(a) || 0) + 1));
  const [mode, n] = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  if (n / recent.length < 0.6 || mode <= 0 || Math.abs(mode - exp.amount) < 5) return null;
  // Start of the current run of months paying `mode` (months with no payment break it).
  let since = null;
  for (let i = 0; i < 12; i++) {
    const k = addMonths(cur, -i);
    const t = totals.has(k) ? Math.round(totals.get(k) / 5) * 5 : null;
    if (t === mode) since = k;
    else if (since) break;
  }
  since = since || cur;
  // Never start inside an existing schedule entry (those are deliberate changes).
  const lastEnd = (c.installmentSchedule || []).map((s) => _dates.parseDate.call(void 0, s.end)).filter(Boolean).sort((a, b) => b - a)[0];
  const afterSchedule = lastEnd ? addMonths(ymOf(lastEnd), 1) : null;
  const fromYm = afterSchedule && afterSchedule > since ? afterSchedule : since;
  return { amount: mode, expected: exp.amount, since, fromYm, months: n };
} exports.steadyPayment = steadyPayment;

/**
 * Why a client whose plan has ended still owes:
 *   quiet    no installment payment in 6+ months (write-off review)
 *   default  the plan runs on the $500 standard for some months (check the agreed amount)
 *   ranOut   keeps paying but every month of the plan has passed (check the invoice total)
 */
 function planEndedReason(c, asOf = new Date()) {
  const last = _ledger.installmentPayments.call(void 0, c, asOf).slice(-1)[0];
  const sixAgo = new Date(asOf.getFullYear(), asOf.getMonth() - 6, 1);
  if (!last || last.date < sixAgo) return "quiet";
  const months = _plans.planViews.call(void 0, c).flatMap((v) => _ledger.planLedger.call(void 0, v, asOf).months);
  if (months.some((m) => expectedAmount(c, m.ym).isDefault)) return "default";
  return "ranOut";
} exports.planEndedReason = planEndedReason;

/**
 * Additional services (removal defense, derivative...) are billed as two invoices: an
 * initial payment and a monthly plan. Services whose initial invoice is tagged but that
 * have no plan yet; [] when everything is paired.
 */
 function servicesMissingPlan(c) {
  const roles = c.invoiceRoles || {};
  const services = c.invoiceServices || {};
  const withPlan = new Set((c.plans || []).map((p) => p && p.service).filter(Boolean));
  const out = new Set();
  for (const [inv, svc] of Object.entries(services)) {
    if (svc && svc !== "Main case" && roles[inv] === "initial" && !withPlan.has(svc)) out.add(svc);
  }
  return [...out];
} exports.servicesMissingPlan = servicesMissingPlan;

/**
 * Does the client's balance here match what MyCase says the case still owes?
 *   ours    = balance left on the plan + any initial payment still owed (row fields)
 *   mycase  = the case's open balance in MyCase (unpaid invoices, synced every hour)
 * Returns null when they match (within $1) or MyCase has no balance for the case;
 * otherwise { ours, mycase, diff (MyCase − ours), reason, fix }. The reason is the most
 * likely cause, from how the record was set up (CFO report check, 12/02/2026).
 */
 function mycaseMismatch(c, row, caseDoc) {
  if (!c || !row || !caseDoc || caseDoc.openBalance == null) return null;
  // Pro bono: the amount written off here is usually still open in MyCase, so it counts.
  const ours = Math.round((Number(row.balance || 0) + Number(row.initialOwed || 0) + Number(row.writtenOff || 0)) * 100) / 100;
  const mycase = Math.round(Number(caseDoc.openBalance || 0) * 100) / 100;
  const diff = Math.round((mycase - ours) * 100) / 100;
  if (Math.abs(diff) <= 1) return null;
  const rebuild = (c.rebuild && c.rebuild.status) || "";
  let reason;
  let fix;
  if (rebuild === "needs_tagging") {
    reason = "untagged";
    fix = "Tag this client's invoices on Case Setup (Existing clients to tag).";
  } else if (rebuild === "shared_case") {
    reason = "shared";
    fix = "Two records share this MyCase case: keep one on Case Setup (Link problems).";
  } else if (c.source === "mycase" && diff < 0) {
    reason = "notInvoiced";
    fix = "New client: MyCase is waiting for the remaining-balance invoice (welcome call).";
  } else if (diff > 0) {
    reason = "newInvoice";
    fix = "MyCase has invoices not in this plan (a new service or a new plan): tag them on Fix invoices & plans.";
  } else {
    reason = "lower";
    fix = "MyCase shows less than here: check for a payment, credit or write-off not in the plan.";
  }
  return { ours, mycase, diff, reason, fix };
} exports.mycaseMismatch = mycaseMismatch;

 const MISMATCH_REASONS = {
  untagged: "Invoices not tagged yet",
  newInvoice: "New MyCase invoice not in the plan",
  notInvoiced: "Balance invoice not created yet",
  shared: "Two records on one case",
  lower: "MyCase shows less",
}; exports.MISMATCH_REASONS = MISMATCH_REASONS;

/** The schedule entry that records a confirmed monthly amount from `fromYm` on. */
 const confirmedEntry = (amount, fromYm, by) => ({
  amount: Number(amount),
  start: `${fromYm}-15`,
  end: "2046-12-15",
  note: `Confirmed in Data quality${by ? ` by ${by}` : ""}`,
}); exports.confirmedEntry = confirmedEntry;
