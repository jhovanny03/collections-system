// The firm's day is Eastern time. Servers run on UTC, so without this "today" (Collected
// today, promises due today, this week / month in the prepared figures) rolled over at
// 7-8 PM Eastern. The shared billing math already runs on Eastern time in the browser.
process.env.TZ = "America/New_York";

// ---------- Core Firebase Admin & Functions (v1 compat) ----------
const functions = require("firebase-functions/v1"); // v1 compat
const admin = require("firebase-admin");

if (!admin.apps.length) {
  admin.initializeApp();
}

/**
 * Database every function reads and writes. Unset (default) = the original database.
 * Set FIRESTORE_DATABASE=mycase-rebuild in functions/.env to run against the rebuilt one.
 */
const { getFirestore } = require("firebase-admin/firestore");
const { planViews } = require("./plans");
const { caseIdFromLink, isReversal } = require("./mycasePayments");
function appDb() {
  const id = process.env.FIRESTORE_DATABASE;
  return id && id !== "(default)" ? getFirestore(admin.app(), id) : admin.firestore();
}

/* ------------------------------------------------------------------
 * Shared helpers
 * ------------------------------------------------------------------ */

/** Utility: zero-pad */
function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

/** YYYY-MM (cohort id) */
function ymOf(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

/** YYYY-MM-DD */
function ymdOf(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Convert Firestore Timestamp / string / Date-ish to Date or null */
function toDate(raw) {
  if (!raw) return null;
  if (raw.toDate && typeof raw.toDate === "function") {
    try {
      return raw.toDate();
    } catch (e) {
      // fall through
    }
  }
  if (typeof raw.seconds === "number") {
    return new Date(raw.seconds * 1000);
  }
  // A plain "YYYY-MM-DD" is that day in New York (process.env.TZ above), not UTC midnight
  // (which is the evening before here): same as shared/utils/dates.js parseDate.
  const ymd = typeof raw === "string" && raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}

/** Month key YYYY-MM */
function ymKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

/** Label "Month YYYY" */
function labelFor(d) {
  return `${d.toLocaleString("default", { month: "long" })} ${d.getFullYear()}`;
}

/* ------------------------------------------------------------------
 * Scheduled jobs use the v2 scheduler; callables stay on v1.
 * ------------------------------------------------------------------ */
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { setGlobalOptions } = require("firebase-functions/v2");
setGlobalOptions({ region: "us-central1", timeoutSeconds: 540, memory: "512MiB" });

/* -------------------------------------------------------------------
 * Follow-Ups list (built on the 16th, refreshed every 2 hours)
 * ------------------------------------------------------------------- */

/** Installment amount for a given month date using client's schedule */
function getInstallmentAmountForDate(client, date) {
  const schedule = Array.isArray(client.installmentSchedule)
    ? client.installmentSchedule.slice().sort((a, b) => {
        const da = toDate(a.start) || new Date(0);
        const db = toDate(b.start) || new Date(0);
        return da - db;
      })
    : [];

  for (const s of schedule) {
    const sStart = toDate(s.start);
    const sEnd = toDate(s.end);
    if (!sStart || !sEnd) continue;
    if (date >= sStart && date <= sEnd) {
      const amt = Number(s.amount || 0);
      return amt > 0 ? amt : 500;
    }
  }

  // No schedule segment covers the month: the client's monthly amount (same as
  // src/billing/ledger.js amountFor), 500 only when there is none.
  const monthly = Number(client.installmentAmount);
  return monthly > 0 ? monthly : 500;
}

/**
 * Determine if client should be in the follow-up cohort for this anchor.
 * A case with several installment plans (e.g. main fee + removal defense) is judged
 * plan by plan (functions/plans.js): it is listed when some plan missed this month and
 * no plan owes more than one month, for the total missed this month across its plans.
 */
function computeFollowUpItemForClient(clientDoc, anchorDate) {
  // Pay when able / pro bono (src/billing/arrangement.js): no installment ever falls due, never on the list.
  const arr = (clientDoc.data() || {}).paymentArrangement;
  if (arr === "pay_when_able" || arr === "pro_bono") return null;
  const item = installmentFollowUp(clientDoc, anchorDate);
  const client = clientDoc.data();
  // An initial payment that was refunded or never paid puts the client in "behind".
  const status = String(client.status || "active").toLowerCase();
  const owed = status === "closed" ? 0 : unpaidInitialOf(client, anchorDate);
  const initDate = client.initialPaymentDate ? toDate(client.initialPaymentDate) : null;
  if (owed <= 0.005 || !initDate || initDate > anchorDate) return item;
  if (item) {
    return { ...item, section: "behind", monthsBehind: (item.monthsBehind || 0) + 1, pastDueTotal: Number(item.pastDueTotal || 0) + owed, initialUnpaid: owed };
  }
  return {
    clientId: clientDoc.id,
    clientName: `${client.firstName || ""} ${client.lastName || ""}`.trim() || "Unknown",
    myCaseLink: client.myCaseLink || null,
    section: "behind",
    planEnded: false,
    monthsBehind: 1,
    pastDueTotal: owed,
    amountDueCurrentMonth: 0,
    initialUnpaid: owed,
    dueMonthLabel: labelFor(new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 15)),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
}

function installmentFollowUp(clientDoc, anchorDate) {
  const clientId = clientDoc.id;
  const client = clientDoc.data();
  const views = planViews({ id: clientId, ...client });
  if (views.length <= 1) return followUpForPlan(clientId, client, anchorDate);

  const results = views.map((v) => followUpForPlan(clientId, v, anchorDate, { detail: true }));
  const missed = results.filter((r) => r && (r.includeThisMonth || r.planEnded));
  if (!missed.length) return null;
  // The row itself (name, link, month) is the same for every plan: take a missed one's.
  const item = followUpForPlan(clientId, views[results.indexOf(missed[0])], anchorDate);
  const behind = missed.some((r) => r.multiMonthPastDue || r.planEnded);
  return {
    ...item,
    section: behind ? "behind" : "current",
    planEnded: missed.every((r) => r.planEnded),
    monthsBehind: Math.max(...missed.map((r) => r.monthsBehind)),
    pastDueTotal: missed.reduce((sum, r) => sum + r.pastDueTotal, 0),
    amountDueCurrentMonth: missed.reduce((sum, r) => sum + r.pending, 0),
    plansMissed: missed.map((r) => ({ invoiceNumber: r.planInvoiceNumber || null, amount: r.pending, monthsBehind: r.monthsBehind })),
  };
}

/**
 * The part of each payment that goes to installments, oldest first.
 *  - Rebuilt from MyCase: the payment's invoice decides (installment invoice -> installment).
 *  - Otherwise payments up to the initial-payment date pay the initial payment only up to
 *    its amount; the rest counts toward installments (e.g. the whole plan paid on day one).
 */
function installmentPaymentsOf(client) {
  const init = client.initialPaymentDate ? toDate(client.initialPaymentDate) : null;
  const roles = client.invoiceRoles || {};
  let initialLeft = Math.max(0, Number(client.initialPaymentAmount || 0));
  const out = [];
  const pays = (Array.isArray(client.payments) ? client.payments : [])
    .map((p) => ({ amount: Number(p.amount || 0), date: toDate(p.date), kind: p.kind, invoiceId: p.invoiceId != null ? String(p.invoiceId) : "" }))
    .filter((p) => p.amount > 0 && p.date)
    .sort((a, b) => a.date - b.date);
  for (const p of pays) {
    const role = roles[p.invoiceId];
    let amount = p.amount;
    if (p.kind === "initial" || role === "initial" || role === "full" || role === "other") {
      if (role !== "other") initialLeft = Math.max(0, initialLeft - amount);
      continue;
    }
    if (role !== "installment" && init && p.date <= init) {
      const toInitial = Math.min(initialLeft, amount);
      initialLeft -= toInitial;
      amount -= toInitial;
    }
    if (amount > 0.005) out.push({ amount, date: p.date });
  }
  return out;
}

/** Initial payment never paid or refunded (only knowable for clients rebuilt from MyCase). */
function unpaidInitialOf(client, asOf = new Date()) {
  const roles = client.invoiceRoles || {};
  // Pay in full with time to pay: not owed before payInFullDue (src/billing/ledger.js).
  const due = client.payInFull && client.payInFullDue ? toDate(client.payInFullDue) : null;
  if (due && asOf < new Date(due.getFullYear(), due.getMonth(), due.getDate() + 1)) return 0;
  if (!Object.values(roles).some((r) => r === "initial" || r === "full")) return 0;
  const paid = (client.payments || []).filter((p) => p.kind === "initial" || roles[String(p.invoiceId)] === "initial" || roles[String(p.invoiceId)] === "full").reduce((s, p) => s + Number(p.amount || 0), 0);
  return Math.max(0, Number(client.initialPaymentAmount || 0) - paid);
}

/** One plan (or a single-plan client): the follow-up row, or null. */
function followUpForPlan(clientId, client, anchorDate, { detail = false } = {}) {

  const status = (client.status || "active").toLowerCase();
  if (status === "closed") return null;

  const pauseStartedAt = client.pauseStartedAt ? toDate(client.pauseStartedAt) : null;

  // Anchor cohort month (we care about the 15th of this same month)
  const cohortId = ymOf(anchorDate);
  const dueDate = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 15);
  const dueMonthKey = ymKey(dueDate);

  // If paused BEFORE or ON the due date, we don't expect a payment this month
  if (status === "paused" && pauseStartedAt && pauseStartedAt <= dueDate) {
    return null;
  }

  // Basic invoice math (mirrors BillingOverview)
  const invoiceBase = Number(client.invoiceTotal || 0);
  const adjustments = Array.isArray(client.invoiceAdjustments)
    ? client.invoiceAdjustments
    : [];
  const adjToBalanceTotal = adjustments.reduce((sum, a) => {
    const applyTo = (a?.applyTo || "balance").toLowerCase();
    const amt = Number(a?.amount || 0);
    const dp = Number(a?.downPayment || 0);
    return applyTo === "balance" ? sum + Math.max(0, amt - Math.max(0, dp)) : sum;
  }, 0);
  const invoiceEffective = Math.max(0, invoiceBase + adjToBalanceTotal);

  const initialPayment = Number(client.initialPaymentAmount || 0);
  const initialPaymentDate = client.initialPaymentDate
    ? toDate(client.initialPaymentDate)
    : null;

  // If nothing to collect, skip
  const collectibleCap = Math.max(0, invoiceEffective - initialPayment);
  if (collectibleCap <= 0) return null;

  const firstInstallmentDate = client.firstInstallmentDate
    ? toDate(client.firstInstallmentDate)
    : null;
  const expectedAnchor = client.expectedAnchor ? toDate(client.expectedAnchor) : null;
  const anchorForPlan = expectedAnchor || firstInstallmentDate;

  if (!anchorForPlan) return null;
  // U visa clients waiting for the certification: the plan has not started (src/billing/ledger.js).
  if (client.waitingCertification && client.waitingCertification.since) return null;

  // First due = 15 of anchor month
  const firstDueDate = new Date(
    anchorForPlan.getFullYear(),
    anchorForPlan.getMonth(),
    15
  );

  // If first due is AFTER this month's due date, client isn't expected yet
  if (firstDueDate > dueDate) {
    return null;
  }

  // Skip months (YYYY-MM)
  const skipSet = new Set((client.skipMonths || []).map(String));
  const monthIsSkipped = (d) => skipSet.has(ymKey(d));

  // Payments AFTER the initial payment date.
  // NOTE: We intentionally do NOT cap payments at the anchor date. Billing
  // Overview counts every payment on the client, so a payment made a few days
  // after the 15th (e.g. the 17th) still clears that month. Capping at the
  // anchor (the 16th) previously left clients who paid late permanently flagged
  // as owing, even after regenerating.
  // Same rule as the app (src/billing/ledger.js installmentPayments).
  const paymentsAfterInitial = installmentPaymentsOf(client);

  // Build months up to anchor, capped by collectibleCap
  const months = [];
  let expectedAccum = 0;
  const cutoff = new Date(anchorDate);
  let cursor = new Date(firstDueDate);
  let guard = 0;

  while (
    cursor <= cutoff &&
    expectedAccum < collectibleCap - 0.005 &&
    guard < 240 // safety
  ) {
    if (!monthIsSkipped(cursor)) {
      // The last installment is whatever is left of the balance (it may be smaller).
      const amt = Math.min(getInstallmentAmountForDate(client, cursor), collectibleCap - expectedAccum);
      months.push({ date: new Date(cursor), amt });
      expectedAccum += amt;
    }
    cursor.setMonth(cursor.getMonth() + 1);
    guard++;
  }

  // Nothing due this month AND nothing unpaid before it: not a follow-up. A plan whose
  // last month has passed but is still short stays on the list ("behind", plan ended).
  const monthHasDue = months.some((m) => ymKey(m.date) === dueMonthKey);

  // FIFO allocate payments across months
  const pool = paymentsAfterInitial.map((p) => ({
    amount: p.amount,
    date: p.date,
  }));

  let multiMonthPastDue = false;
  let includeThisMonth = false;
  let pendingForThisMonth = 0;
  let monthsBehind = 0; // unpaid (or part-paid) months up to and including this one
  let pastDueTotal = 0;

  for (const { date: m, amt } of months) {
    const mKey = ymKey(m);
    let paid = 0;

    for (const p of pool) {
      if (p.amount <= 0) continue;
      const take = Math.min(amt - paid, p.amount);
      paid += take;
      p.amount -= take;
      if (paid >= amt) break;
    }

    if (paid < amt && m <= dueDate) {
      monthsBehind++;
      pastDueTotal += amt - paid;
    }
    if (mKey === dueMonthKey) {
      if (paid < amt) {
        includeThisMonth = true;
        pendingForThisMonth = amt - paid;
      }
    } else if (m < dueDate) {
      // Any earlier month still unpaid? then this is "owes more than one month"
      if (paid < amt) {
        multiMonthPastDue = true;
      }
    }
  }

  const planEnded = !monthHasDue && monthsBehind > 0;
  if (detail) {
    return { includeThisMonth, multiMonthPastDue, planEnded, monthsBehind, pastDueTotal, pending: pendingForThisMonth, planInvoiceNumber: client.planInvoiceNumber || client.planInvoiceId };
  }

  // Missed this month. Clients who were current before go in the main list ("current");
  // those already owing earlier months (or past the end of their plan) go in "behind".
  if (!includeThisMonth && !planEnded) {
    return null;
  }

  // Build follow-up row
  const clientName = `${client.firstName || ""} ${client.lastName || ""}`.trim() || "Unknown";
  const myCaseLink = client.myCaseLink || null;

  return {
    clientId,
    clientName,
    myCaseLink,
    section: multiMonthPastDue || planEnded ? "behind" : "current",
    planEnded,
    monthsBehind,
    pastDueTotal,
    amountDueCurrentMonth: pendingForThisMonth,
    dueMonthLabel: labelFor(dueDate),
    // status: intentionally omitted -> UI defaults to FOLLOW_UP_STATUS.PENDING
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
}

/**
 * Sync a cohort's items subcollection with a freshly computed list.
 *
 * IMPORTANT: This is NON-DESTRUCTIVE to follow-up progress. Regenerating a
 * cohort refreshes billing-derived fields (amount due, name, MyCase link) but
 * PRESERVES any logged tracking (status, notes, next follow-up date, attempt
 * count, non-payment reason) for clients still in the cohort. Clients who no
 * longer qualify (e.g. they paid) are removed; newly-qualifying clients are added.
 */
/**
 * Why a client on the list no longer owes this month: "paid" when a payment dated in
 * the due month or later is on the client, otherwise "no_longer_due" (closed, paused,
 * plan changed, record deleted).
 */
function resolutionFor(client, cohortId) {
  if (!client) return { resolvedReason: "no_longer_due", paidDate: null };
  const dates = (Array.isArray(client.payments) ? client.payments : [])
    .filter((p) => Number(p.amount || 0) > 0 && p.date)
    .map((p) => {
      // A plain "YYYY-MM-DD" is already the payment's day; parsing it would shift it a day in New York.
      if (typeof p.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(p.date)) return p.date.slice(0, 10);
      const d = toDate(p.date);
      return d ? ymdOf(d) : "";
    })
    .filter((d) => d.slice(0, 7) >= cohortId)
    .sort();
  if (!dates.length) return { resolvedReason: "no_longer_due", paidDate: null };
  return { resolvedReason: "paid", paidDate: dates[dates.length - 1] };
}

async function overwriteCohortItems(cohortId, items, clientsById = new Map()) {
  const db = appDb();
  const cohortRef = db.collection("followUpsCohorts").doc(cohortId);
  const itemsRef = cohortRef.collection("items");

  // Fields that hold follow-up progress and must survive a regeneration.
  const TRACKED_FIELDS = [
    "status",
    "attemptCount",
    "lastContactAt",
    "lastContactSummary",
    "nextFollowUpAt",
    "nonPayReason",
    "nonPayReasonCustom",
    "assignee",
    "escalationFlag",
    "lastContactBy",
    "lastContactByEmail",
    "history",
  ];

  // 1) Load existing items so we can preserve their tracked fields.
  const existingSnap = await itemsRef.get();
  const existingById = new Map();
  existingSnap.forEach((doc) => existingById.set(doc.id, doc.data()));

  const newIds = new Set(items.map((it) => it.clientId));

  // Chunked batch writer (Firestore batch limit is 500 ops).
  let batch = db.batch();
  let opCount = 0;
  const commits = [];
  const flush = () => {
    if (opCount > 0) {
      commits.push(batch.commit());
      batch = db.batch();
      opCount = 0;
    }
  };

  // 2) Upsert new items, carrying over tracked progress for returning clients.
  for (const item of items) {
    const ref = itemsRef.doc(item.clientId);
    const existing = existingById.get(item.clientId);

    let payload = item.resolvedReason ? { ...item, resolvedAt: admin.firestore.FieldValue.serverTimestamp() } : item;
    if (existing) {
      // Owes again (e.g. a bounced payment): back to an open row.
      payload = { resolvedAt: null, resolvedReason: null, paidDate: null, mycaseUnlogged: null, mycaseUnloggedDates: null, ...item };
      if (item.resolvedReason) payload.resolvedAt = existing.resolvedAt || admin.firestore.FieldValue.serverTimestamp();
      for (const f of TRACKED_FIELDS) {
        if (existing[f] !== undefined) payload[f] = existing[f];
      }
      // Keep the original createdAt rather than resetting it.
      if (existing.createdAt !== undefined) payload.createdAt = existing.createdAt;
    }

    batch.set(ref, payload, { merge: true });
    opCount++;
    if (opCount >= 450) flush();
  }

  // 3) Clients who no longer owe this month stay on the list (it is the record of who
  //    missed), marked paid with the date; their call notes are kept.
  existingSnap.forEach((doc) => {
    if (!newIds.has(doc.id) && !doc.data().resolvedAt) {
      const r = resolutionFor(clientsById.get(doc.id), cohortId);
      batch.update(doc.ref, { ...r, resolvedAt: admin.firestore.FieldValue.serverTimestamp() });
      opCount++;
      if (opCount >= 450) flush();
    }
  });

  flush();
  if (commits.length) {
    await Promise.all(commits);
  }

  // 4) Update cohort meta
  await cohortRef.set(
    {
      lastGeneratedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
}

/* ---------------------------------------------------
 * Callable: generateFollowUpsCohort
 * --------------------------------------------------- */
exports.generateFollowUpsCohort = functions.https.onCall(async (data, context) => {
  await requireEditor(context);
  const db = appDb();

  const anchorStr = data && data.anchorDate ? String(data.anchorDate) : null;
  // "YYYY-MM-DD" is that day in New York (toDate), not UTC midnight (the day before).
  const anchor = anchorStr ? toDate(anchorStr) : new Date();
  if (!anchor || isNaN(anchor.getTime())) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      `Invalid anchorDate: ${anchorStr}`
    );
  }

  const r = await generateCohort(db, anchor, "manual");
  return { ok: true, ...r, anchorDate: anchorStr || ymdOf(anchor) };
});

/** Builds (or refreshes) the follow-up list for the anchor's month. */
/**
 * Hand-entered clients (no MyCase invoice tags) only get payments someone types in.
 * Credit them with this month's MyCase payments on their case that are not typed in
 * yet, so the list is right even before the team logs them. Client records are not
 * changed. Clients rebuilt from MyCase already receive MyCase payments: untouched.
 *   - covers what is owed -> row kept at the bottom as "paid_mycase" (to log)
 *   - covers part         -> amounts reduced, the unlogged sum shown on the row
 */
function applyMyCasePayments(item, client, monthPayments) {
  if (!item || !client || (client.invoiceRoles && Object.keys(client.invoiceRoles).length)) return item;
  const caseId = client.mycaseCaseId || caseIdFromLink(client.myCaseLink || "");
  const pays = caseId ? monthPayments.get(String(caseId)) || [] : [];
  const typed = Array.isArray(client.payments) ? client.payments : [];
  const unlogged = pays.filter((mp) => !typed.some((t) => {
    const td = typeof t.date === "string" ? t.date.slice(0, 10) : (toDate(t.date) ? ymdOf(toDate(t.date)) : "");
    return td === mp.date && Math.abs(Number(t.amount || 0) - mp.amount) < 0.005;
  }));
  const sum = unlogged.reduce((s, mp) => s + mp.amount, 0);
  if (sum <= 0) return item;
  const owed = Number(item.pastDueTotal ?? item.amountDueCurrentMonth ?? 0);
  const mycase = { mycaseUnlogged: sum, mycaseUnloggedDates: unlogged.map((mp) => mp.date).sort() };
  if (sum >= owed - 0.005) {
    return { ...item, ...mycase, resolvedReason: "paid_mycase", paidDate: mycase.mycaseUnloggedDates.slice(-1)[0] };
  }
  // Money goes to the oldest month first, so this month's amount only drops once the
  // earlier months are covered.
  const left = owed - sum;
  return { ...item, ...mycase, pastDueTotal: left, amountDueCurrentMonth: Math.min(Number(item.amountDueCurrentMonth || 0), left) };
}

/** This month's received MyCase payments, by case id. */
async function myCasePaymentsForMonth(db, cohortId) {
  const snap = await db.collection("mycasePayments").where("date", ">=", `${cohortId}-01`).where("date", "<=", `${cohortId}-31`).get();
  const byCase = new Map();
  snap.docs.forEach((d) => {
    const p = d.data();
    const amount = Number(p.amount);
    if (p.status !== "success" || !(amount > 0) || isReversal({ amount: p.amount, transaction_type: p.type })) return;
    const k = String(p.caseId || "");
    if (!k) return;
    if (!byCase.has(k)) byCase.set(k, []);
    byCase.get(k).push({ id: String(p.id || d.id), date: String(p.date).slice(0, 10), amount });
  });
  return byCase;
}

async function generateCohort(db, anchor, by) {
  const cohortId = ymOf(anchor);
  const [snap, monthPayments] = await Promise.all([db.collection("clients").get(), myCasePaymentsForMonth(db, cohortId)]);
  const items = [];
  const clientsById = new Map();
  for (const doc of snap.docs) {
    clientsById.set(doc.id, doc.data());
    const item = applyMyCasePayments(computeFollowUpItemForClient(doc, anchor), doc.data(), monthPayments);
    if (item) items.push(item);
  }
  await overwriteCohortItems(cohortId, items, clientsById);
  const open = items.filter((i) => !i.resolvedReason);
  const current = open.filter((i) => i.section !== "behind");
  const meta = {
    lastGeneratedBy: by,
    counts: { current: current.length, behind: open.length - current.length, paidInMyCaseNotLogged: items.length - open.length },
    totals: {
      current: current.reduce((s, i) => s + Number(i.amountDueCurrentMonth || 0), 0),
      behind: open.filter((i) => i.section === "behind").reduce((s, i) => s + Number(i.pastDueTotal || 0), 0),
    },
  };
  // The first scheduled run is the report itself: remember when and how big it was.
  const cohortRef = db.collection("followUpsCohorts").doc(cohortId);
  const existing = await cohortRef.get();
  if (by === "schedule" && !(existing.exists && existing.data().reportAt)) {
    meta.reportAt = admin.firestore.FieldValue.serverTimestamp();
    meta.reportCounts = meta.counts;
    meta.reportTotals = meta.totals;
  }
  await cohortRef.set(meta, { merge: true });
  return { cohortId, total: items.length, ...meta.counts };
}

/** "Today" as a date in New York (Cloud Functions run in UTC). */
function todayInNewYork() {
  const [y, m, d] = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }).split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}

/* ---------------------------------------------------
 * Monthly follow-ups report: 16th at 09:00 New York.
 * Payments are due on the 15th; whoever has not paid this month's installment is
 * listed (current clients first; clients already behind in their own section).
 * --------------------------------------------------- */
exports.monthlyFollowUpsCron = onSchedule(
  { schedule: "0 9 16 * *", timeZone: "America/New_York" },
  async () => {
    const r = await generateCohort(appDb(), todayInNewYork(), "schedule");
    console.log("Monthly follow-ups report", r);
  }
);

/**
 * A promise is kept when the client paid at least the promised amount between the day
 * it was made and 3 days after the promised date. Pure, for tests.
 */
function promiseOutcome(promise, payments, today) {
  const due = String(promise.date || "").slice(0, 10);
  if (!due) return null;
  const made = String(promise.createdAt || "").slice(0, 10) || due;
  const graceEnd = (() => {
    const [y, m, d] = due.split("-").map(Number);
    const g = new Date(y, m - 1, d + 3, 12);
    return ymdOf(g);
  })();
  const paid = (payments || [])
    .filter((p) => Number(p.amount || 0) > 0)
    .map((p) => ({ amount: Number(p.amount), day: typeof p.date === "string" ? p.date.slice(0, 10) : (toDate(p.date) ? ymdOf(toDate(p.date)) : "") }))
    .filter((p) => p.day && p.day >= made && p.day <= graceEnd)
    .reduce((sum, p) => sum + p.amount, 0);
  const target = Number(promise.amount || 0);
  if (target > 0 && paid >= target - 0.005) return { status: "kept", paidAmount: paid };
  if (today > graceEnd) return { status: "broken", paidAmount: paid };
  return null; // still open
}

/**
 * Aging buckets for the whole book as of `at` (same code as the app's Aging report).
 * { b0, b30, b60, b90, total, clients }
 */
function agingTotals(clients, at) {
  // Same as the app: by client, and hand-entered clients get their MyCase payments.
  const { clientAging } = require("./shared/billing/ledger");
  const { withMyCasePayments } = require("./shared/billing/mycaseOverlay");
  const t = { b0: 0, b30: 0, b60: 0, b90: 0, total: 0, clients: 0 };
  for (const c of clients) {
    if (String(c.status || "active").toLowerCase() === "closed") continue;
    let a;
    try {
      a = clientAging(withMyCasePayments(c), at);
    } catch (e) {
      continue;
    }
    if (a.total <= 0.005) continue;
    ["b0", "b30", "b60", "b90", "total"].forEach((k) => (t[k] += a[k]));
    t.clients++;
  }
  return t;
}

/* Nightly: save this month's aging (the last run of the month is the month-end figure).
 * The Aging trend uses these saved months; earlier months are rebuilt from history. */
exports.agingSnapshotCron = onSchedule(
  { schedule: "45 23 * * *", timeZone: "America/New_York" },
  async () => {
    const db = appDb();
    const at = new Date();
    const clients = (await db.collection("clients").get()).docs.map((d) => ({ id: d.id, ...d.data() }));
    const totals = agingTotals(clients, at);
    const key = ymOf(todayInNewYork());
    await db.doc(`agingSnapshots/${key}`).set({ ...totals, month: key, asOf: at.toISOString(), updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    console.log("Aging snapshot", key, totals);
  }
);

/* Nightly: mark payment promises kept or broken (Team page and promise reports). */
exports.checkPromisesCron = onSchedule(
  { schedule: "30 21 * * *", timeZone: "America/New_York" },
  async () => {
    const db = appDb();
    const today = ymdOf(todayInNewYork());
    const open = await db.collection("paymentPromises").where("status", "==", "open").get();
    let kept = 0;
    let broken = 0;
    for (const d of open.docs) {
      const pr = d.data();
      const client = (await db.doc(`clients/${pr.clientId}`).get()).data();
      // Same payments as the app shows (hand-entered clients get their MyCase payments too).
      const { withMyCasePayments } = require("./shared/billing/mycaseOverlay");
      const r = promiseOutcome(pr, client ? (withMyCasePayments(client) || client).payments : [], today);
      if (!r) continue;
      await d.ref.update({ ...r, checkedAt: admin.firestore.FieldValue.serverTimestamp() });
      if (r.status === "kept") kept++;
      else broken++;
    }
    console.log("Promises checked", { open: open.size, kept, broken });
  }
);

/* Keeps this month's list current after the report: people who pay are marked paid.
 * Every 2 hours, 8 AM-8 PM New York, from the 17th to the end of the month. */
exports.refreshFollowUpsCron = onSchedule(
  { schedule: "0 8-20/2 17-31 * *", timeZone: "America/New_York" },
  async () => {
    const db = appDb();
    const anchor = todayInNewYork();
    const cohort = await db.collection("followUpsCohorts").doc(ymOf(anchor)).get();
    if (!cohort.exists || !cohort.data().reportAt) return; // no report this month yet
    const r = await generateCohort(db, anchor, "refresh");
    console.log("Follow-ups refresh", r);
  }
);


/* -------------------------------------------------------------------
 * MyCase sync — hourly, matches the Azure service's sync.
 * Mirrors {MYCASE_FEED_URL}/feed/cases, /feed/invoices and /feed/payments
 * into Firestore (mycaseCases / mycaseInvoices / mycasePayments), flags cases
 * that need setup, and applies payments to tracked clients. Token in the
 * MYCASE_FEED_TOKEN secret. NOT deployed until you run
 * `firebase deploy --only functions:importMyCasePayments`.
 * ------------------------------------------------------------------- */
const { defineSecret, defineString } = require("firebase-functions/params");
const { runAll } = require("./mycaseSync");
const {
  createFirestoreStore, setupCase, addCaseToClient, mergeClientInto, markNoPlanNeeded, retryReviewItem, tagReviewItem, dismissReviewItem, retagCase,
} = require("./mycasePaymentsStore");
const { linkClientToCase, keepRecordForCase } = require("./linkIssues");
const { combineDuplicateRecord } = require("./duplicates");

const MYCASE_FEED_TOKEN = defineSecret("MYCASE_FEED_TOKEN");
const MYCASE_FEED_URL = defineString("MYCASE_FEED_URL");

/* RingCentral: billing calls -> proof of contact on each client (functions/ringcentral.js).
 * Every 15 minutes, 8 AM-8 PM New York, Mon-Sat. Secrets set with
 * `firebase functions:secrets:set RC_CLIENT_ID` (and RC_CLIENT_SECRET, RC_JWT). */
const RC_CLIENT_ID = defineSecret("RC_CLIENT_ID");
const RC_CLIENT_SECRET = defineSecret("RC_CLIENT_SECRET");
const RC_JWT = defineSecret("RC_JWT");
exports.importRingCentralCalls = onSchedule(
  { schedule: "*/15 8-20 * * 1-6", timeZone: "America/New_York", secrets: [RC_CLIENT_ID, RC_CLIENT_SECRET, RC_JWT] },
  async () => {
    const { getToken, importCalls } = require("./ringcentral");
    const token = await getToken({ clientId: RC_CLIENT_ID.value(), clientSecret: RC_CLIENT_SECRET.value(), jwt: RC_JWT.value() });
    // First run: the last 90 days (RingCentral keeps about that much call log).
    const since = new Date(Date.now() - 90 * 864e5).toISOString();
    const r = await importCalls(appDb(), { token, since, admin });
    console.log("RingCentral calls", r);
    // New calls change last contact and follow-up statuses: refresh the prepared figures.
    if (r.clientsUpdated) console.log("Portfolio", await require("./portfolioSnapshot").refreshPortfolio(appDb(), { by: "RingCentral" }));
  }
);

/* Home "Refresh": recompute the prepared figures now (after a pause, a skip, a plan change). */
exports.refreshPortfolioNow = functions
  .runWith({ timeoutSeconds: 300, memory: "1GB" })
  .https.onCall(async (data, context) => {
    const email = await requireEditor(context);
    return require("./portfolioSnapshot").refreshPortfolio(appDb(), { by: email });
  });

// Anthropic key for the AI features (briefing notes, case titles).
const ANTHROPIC_API_KEY = defineSecret("ANTHROPIC_API_KEY");

/* Data quality "Termination & closing": preview, or (run) have Claude read the unclear case
   titles (names taken out: functions/closeCheckAi.js), then update the figures. */
exports.checkCaseTitles = functions
  .runWith({ timeoutSeconds: 300, memory: "1GB", secrets: ["ANTHROPIC_API_KEY"] })
  .https.onCall(async (data, context) => {
    const email = await requireEditor(context);
    const run = !!(data && data.run);
    let client = null;
    if (run) {
      let key = process.env.ANTHROPIC_API_KEY || "";
      if (!key) {
        try {
          key = ANTHROPIC_API_KEY.value();
        } catch (e) {
          key = "";
        }
      }
      if (key) {
        const Anthropic = require("@anthropic-ai/sdk").default;
        client = new Anthropic({ apiKey: key, maxRetries: 2 });
      }
    }
    try {
      const out = await require("./closeCheckAi").checkCaseTitles(appDb(), { run, client, by: email });
      if (run && out.read) out.portfolio = await require("./portfolioSnapshot").refreshPortfolio(appDb(), { by: email });
      return out;
    } catch (err) {
      const Anthropic = require("@anthropic-ai/sdk").default;
      let message = err.message || "Could not read the titles.";
      if (err instanceof Anthropic.AuthenticationError) message = "The AI key was not accepted. Check the key in anthropic.env.";
      else if (err instanceof Anthropic.RateLimitError) message = "The AI service is busy. Try again in a minute.";
      else if (err instanceof Anthropic.APIConnectionError) message = "Could not reach the AI service. Check the internet connection.";
      else if (err instanceof Anthropic.APIError) message = `The AI service returned an error (${err.status || "?"}). Try again.`;
      console.error("checkCaseTitles", err);
      throw new functions.https.HttpsError("failed-precondition", message);
    }
  });

/* Monthly briefing "AI notes": read the saved notes, or (regenerate) have Claude rewrite them
   from the month's firm-level totals. Only totals are sent: functions/briefingNotes.js. */
exports.briefingNotes = functions
  .runWith({ timeoutSeconds: 180, secrets: ["ANTHROPIC_API_KEY"] })
  .https.onCall(async (data, context) => {
    const email = await requireEditor(context);
    const { briefingNotes } = require("./briefingNotes");
    const regenerate = !!(data && data.regenerate);
    let key = process.env.ANTHROPIC_API_KEY || "";
    if (regenerate && !key) {
      try {
        key = ANTHROPIC_API_KEY.value();
      } catch (e) {
        key = "";
      }
    }
    let client = null;
    if (regenerate && key) {
      const Anthropic = require("@anthropic-ai/sdk").default;
      client = new Anthropic({ apiKey: key, maxRetries: 2 });
    }
    try {
      return await briefingNotes(appDb(), { month: data && data.month, facts: data && data.facts, regenerate, by: email, client });
    } catch (err) {
      const Anthropic = require("@anthropic-ai/sdk").default;
      let message = err.message || "Could not write the notes.";
      if (err instanceof Anthropic.AuthenticationError) message = "The AI key was not accepted. Check the key in anthropic.env.";
      else if (err instanceof Anthropic.PermissionDeniedError) message = "The AI key does not have access to this model.";
      else if (err instanceof Anthropic.RateLimitError) message = "The AI service is busy. Try again in a minute.";
      else if (err instanceof Anthropic.APIConnectionError) message = "Could not reach the AI service. Check the internet connection.";
      else if (err instanceof Anthropic.APIError) message = `The AI service returned an error (${err.status || "?"}). Try again.`;
      console.error("briefingNotes", err);
      throw new functions.https.HttpsError("failed-precondition", message);
    }
  });


exports.importMyCasePayments = onSchedule(
  {
    schedule: "every 60 minutes",
    timeZone: "America/New_York",
    secrets: [MYCASE_FEED_TOKEN],
    timeoutSeconds: 540,
    memory: "1GiB", // the first run mirrors ~135k MyCase rows
  },
  async () => {
    await runAll({
      store: createFirestoreStore(appDb()),
      baseUrl: MYCASE_FEED_URL.value(),
      token: MYCASE_FEED_TOKEN.value(),
    });
  }
);

// Case Setup and MyCase Review actions read every client to find the one on a case (and
// rebuild its payment history): more than the 256MB / 60s defaults, which ended in
// "internal" errors when billing saved a plan after go-live (12/02/2026).
const CASE_SETUP_RUNTIME = { timeoutSeconds: 300, memory: "1GB" };
// The three billing uses all day (save a plan, retag, resolve a review) keep one copy
// always running, so nobody waits for a cold start (a small monthly cost each).
const CASE_SETUP_WARM = { ...CASE_SETUP_RUNTIME, minInstances: 1 };

/* Callable only by editor / admin / master (same roles as the Follow Ups page). */
const MASTER_EMAIL = "jhovanny@rahmanlawpllc.com";

// Only firm Google accounts use the app (same rule as src/services/authService.js).
const COMPANY_DOMAIN = "rahmanlawpllc.com";
function requireFirmAccount(context) {
  if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Sign in required.");
  const email = String(context.auth.token.email || "").toLowerCase();
  // Verified emails only, as in firestore.rules (firm Google accounts always are).
  if (!email.endsWith(`@${COMPANY_DOMAIN}`) || context.auth.token.email_verified !== true) {
    throw new functions.https.HttpsError("permission-denied", `Only @${COMPANY_DOMAIN} accounts can use Collections.`);
  }
  return email;
}

// Roles (same as firestore.rules and src/auth/sections.js): a role saved on Users & roles
// (roles/{id}) carries switches (writes, assigns, manages, terminates); the original roles
// with no saved role keep their old meaning. Disabled accounts get nothing; the owner, all.
const ORIGINAL_CAPS = {
  writes: ["editor", "lead", "admin", "master"],
  assigns: ["lead", "admin", "master"],
  manages: ["admin", "master"],
  terminates: ["editor", "lead", "admin", "master"],
};
// People removed on Users & roles (deleteUser) are listed by lowercased email; inviting
// them again (inviteUser) lifts it. firestore.rules shuts them out the same way.
const blockedRef = (email) => appDb().collection("blockedEmails").doc(String(email).toLowerCase());

async function hasCap(context, cap) {
  const email = requireFirmAccount(context);
  if (email === MASTER_EMAIL) return email;
  if ((await blockedRef(email).get()).exists) return null;
  const prof = (await appDb().doc(`users/${context.auth.uid}`).get()).data() || {};
  if (prof.disabled === true) return null;
  const role = String(prof.role || "basic").toLowerCase();
  if (role !== "master") {
    const saved = await appDb().doc(`roles/${role}`).get();
    if (saved.exists) return saved.data()[cap] === true ? email : null;
  }
  return ORIGINAL_CAPS[cap].includes(role) ? email : null;
}

async function requireEditor(context) {
  const email = await hasCap(context, "writes");
  if (!email) throw new functions.https.HttpsError("permission-denied", "Editor access required.");
  return email;
}

async function requireAdmin(context) {
  const email = await hasCap(context, "manages");
  if (!email) throw new functions.https.HttpsError("permission-denied", "Admins only.");
  return email;
}

const USER_ROLES = ["basic", "editor", "lead", "admin"];
async function knownRole(role) {
  if (USER_ROLES.includes(role)) return true;
  if (!/^[a-z0-9-]{2,40}$/.test(role) || role === "master") return false;
  return (await appDb().doc(`roles/${role}`).get()).exists;
}

/**
 * Users & roles: add a person. Creates the sign-in account and the profile, and returns
 * a one-time link for them to set their password (the admin sends it). The admin stays
 * signed in (the old Register page signed the admin out).
 */
exports.inviteUser = functions.https.onCall(async (data, context) => {
  const by = await requireAdmin(context);
  const email = String((data && data.email) || "").trim().toLowerCase();
  const name = String((data && data.name) || "").trim();
  const role = String((data && data.role) || "basic").toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new functions.https.HttpsError("invalid-argument", "Enter a valid email.");
  if (!email.endsWith(`@${COMPANY_DOMAIN}`)) throw new functions.https.HttpsError("invalid-argument", `Only @${COMPANY_DOMAIN} emails can be added.`);
  if (!(await knownRole(role))) throw new functions.https.HttpsError("invalid-argument", "Unknown role.");
  const wasRemoved = (await blockedRef(email).get()).exists;
  let user;
  try {
    // No password: people sign in with their firm Google account, which takes over this
    // account (same email), so the role set here applies from their first sign-in.
    user = await admin.auth().createUser({ email, displayName: name || undefined });
  } catch (e) {
    // A removed person who tried to sign in again already has a (shut out) account: reuse it.
    if (e.code === "auth/email-already-exists" && wasRemoved) user = await admin.auth().getUserByEmail(email);
    else if (e.code === "auth/email-already-exists") throw new functions.https.HttpsError("already-exists", "A user with this email already exists.");
    else throw new functions.https.HttpsError("internal", e.message);
  }
  // Invited again after being removed: lift the block.
  if (wasRemoved) await blockedRef(email).delete();
  const [firstName, ...rest] = name.split(" ");
  await appDb().doc(`users/${user.uid}`).set({
    email, name, firstName: firstName || "", lastName: rest.join(" "), role, disabled: false,
    onboardingCompleted: false, createdAt: admin.firestore.FieldValue.serverTimestamp(), invitedBy: by,
  });
  return { uid: user.uid, email };
});

/**
 * Users & roles: remove a person (profile and sign-in). Not yourself, never the owner.
 * Their email goes on blockedEmails, so signing in again with Google (which makes a new
 * account) gets them nothing; inviting them again lifts it.
 */
exports.deleteUser = functions.https.onCall(async (data, context) => {
  const by = await requireAdmin(context);
  const uid = String((data && data.uid) || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new functions.https.HttpsError("invalid-argument", "Missing user.");
  if (uid === context.auth.uid) throw new functions.https.HttpsError("failed-precondition", "You cannot delete your own account.");
  // The sign-in account's email decides (the profile's email field is only a copy).
  let authEmail = "";
  try {
    authEmail = String((await admin.auth().getUser(uid)).email || "").toLowerCase();
  } catch (e) {
    if (e.code !== "auth/user-not-found") throw new functions.https.HttpsError("internal", e.message);
  }
  const prof = (await appDb().doc(`users/${uid}`).get()).data() || {};
  const profEmail = String(prof.email || "").toLowerCase();
  if (authEmail === MASTER_EMAIL || profEmail === MASTER_EMAIL) throw new functions.https.HttpsError("failed-precondition", "The owner account cannot be deleted.");
  const email = authEmail || profEmail;
  if (email && email !== by) {
    await blockedRef(email).set({ at: admin.firestore.FieldValue.serverTimestamp(), by, uid });
  }
  try {
    await admin.auth().deleteUser(uid);
  } catch (e) {
    if (e.code !== "auth/user-not-found") throw new functions.https.HttpsError("internal", e.message);
  }
  await appDb().doc(`users/${uid}`).delete();
  return { ok: true };
});

// Document ids that reach .doc(): letters, digits, "_" and "-" only (never "/").
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/* Review actions for payments the importer would not guess about. */
exports.resolveMyCaseReview = functions.runWith(CASE_SETUP_WARM).https.onCall(async (data, context) => {
  const email = await requireEditor(context);
  // Review ids are `${paymentId}_${reason}` or `newinv_${invoiceId}` (mycasePaymentsStore.js).
  const reviewId = String((data && data.reviewId) || "");
  const action = String((data && data.action) || "");
  if (!SAFE_ID.test(reviewId) || !["retry", "dismiss", "tag"].includes(action)) {
    throw new functions.https.HttpsError("invalid-argument", "reviewId and action (retry|dismiss|tag) required.");
  }
  const plan = data && data.plan != null ? data.plan : null;
  if (plan !== null && (typeof plan !== "object" || Array.isArray(plan) || JSON.stringify(plan).length > 1000)) {
    throw new functions.https.HttpsError("invalid-argument", "Bad plan.");
  }
  const service = data && data.service ? String(data.service).slice(0, 200) : null;

  const db = appDb();
  try {
    if (action === "dismiss") {
      await dismissReviewItem(db, reviewId, email);
      return { status: "dismissed" };
    }
    if (action === "tag") {
      // For "installment", data.plan = { monthlyAmount, startDate } makes it its own plan.
      // data.service: which service the invoice is for ("Main case", "Removal defense"...).
      return await tagReviewItem(db, reviewId, String(data.role || "").slice(0, 40), email, plan, service);
    }
    return await retryReviewItem(db, reviewId, email);
  } catch (err) {
    throw new functions.https.HttpsError("failed-precondition", err.message || "Action failed.");
  }
});

/* Case Setup, "Link problems": point a record at its MyCase case, or keep one of several. */
exports.linkMyCaseClient = functions.runWith(CASE_SETUP_RUNTIME).https.onCall(async (data, context) => {
  const email = await requireEditor(context);
  const clientId = String((data && data.clientId) || "");
  const caseId = String((data && data.caseId) || "");
  if (!SAFE_ID.test(clientId) || !/^\d+$/.test(caseId)) throw new functions.https.HttpsError("invalid-argument", "clientId and caseId required.");
  try {
    return await linkClientToCase(appDb(), { clientId, caseId, by: email });
  } catch (err) {
    throw new functions.https.HttpsError("failed-precondition", err.message || "Could not link.");
  }
});

exports.keepMyCaseRecord = functions.runWith(CASE_SETUP_RUNTIME).https.onCall(async (data, context) => {
  const email = await requireEditor(context);
  const clientId = String((data && data.clientId) || "");
  const caseId = String((data && data.caseId) || "");
  if (!SAFE_ID.test(clientId) || !/^\d+$/.test(caseId)) throw new functions.https.HttpsError("invalid-argument", "clientId and caseId required.");
  try {
    return await keepRecordForCase(appDb(), { caseId, clientId, by: email });
  } catch (err) {
    throw new functions.https.HttpsError("failed-precondition", err.message || "Could not save.");
  }
});

/* Case Setup, "Link problems": an unlinked hand-entered record and the record the sync
 * created from MyCase for the same case. The hand record is kept (notes, promises, letters)
 * and takes the MyCase case, invoices, plan and payments; the MyCase one is closed.
 * dryRun returns the planned changes without writing. Admins only. */
exports.combineDuplicateRecord = functions.runWith(CASE_SETUP_RUNTIME).https.onCall(async (data, context) => {
  const email = await requireAdmin(context);
  const keepId = String((data && data.keepId) || "");
  const dupId = String((data && data.dupId) || "");
  if (!SAFE_ID.test(keepId) || !SAFE_ID.test(dupId)) throw new functions.https.HttpsError("invalid-argument", "keepId and dupId required.");
  try {
    return await combineDuplicateRecord(appDb(), { keepId, dupId, by: email, dryRun: !!(data && data.dryRun), force: !!(data && data.force) });
  } catch (err) {
    throw new functions.https.HttpsError("failed-precondition", err.message || "Could not combine.");
  }
});

/* Case Setup, "New MyCase cases": take a case off the list (terminated, not a client),
 * or put it back (undo). The sync keeps it off (caseFlags reads setupDismissed). */
exports.dismissMyCaseCaseSetup = functions.runWith(CASE_SETUP_RUNTIME).https.onCall(async (data, context) => {
  const email = await requireEditor(context);
  const caseId = String((data && data.caseId) || "");
  if (!/^\d+$/.test(caseId)) throw new functions.https.HttpsError("invalid-argument", "caseId required.");
  const ref = appDb().collection("mycaseCases").doc(caseId);
  const snap = await ref.get();
  if (!snap.exists) throw new functions.https.HttpsError("not-found", "Case not found.");
  const k = snap.data();
  if (data && data.undo) {
    await ref.set({ setupDismissed: null, needsSetup: Number(k.openBalance || 0) > 0 && !k.trackedClientId && k.status !== "closed" }, { merge: true });
    return { ok: true, restored: true };
  }
  const reason = String((data && data.reason) || "Terminated / not a client").slice(0, 200);
  await ref.set({ setupDismissed: { at: new Date().toISOString(), by: email, reason }, needsSetup: false, autoCreate: false }, { merge: true });
  return { ok: true };
});

/* Case Setup, "Waiting for a plan": the fee was paid in one invoice, no plan needed. */
exports.markMyCaseNoPlanNeeded = functions.runWith(CASE_SETUP_RUNTIME).https.onCall(async (data, context) => {
  const email = await requireEditor(context);
  const caseId = String((data && data.caseId) || "");
  if (!/^\d+$/.test(caseId)) {
    throw new functions.https.HttpsError("invalid-argument", "caseId required.");
  }
  try {
    return await markNoPlanNeeded(appDb(), { caseId, by: email });
  } catch (err) {
    throw new functions.https.HttpsError("failed-precondition", err.message || "Could not save.");
  }
});

/* Case Setup: billing tags a MyCase case's invoices and enters the plan. */
exports.setupMyCaseCase = functions.runWith(CASE_SETUP_WARM).https.onCall(async (data, context) => {
  const email = await requireEditor(context);
  const caseId = String((data && data.caseId) || "");
  if (!/^\d+$/.test(caseId)) {
    throw new functions.https.HttpsError("invalid-argument", "caseId required.");
  }
  // "Add to an existing client": the case joins a client the person already has.
  const existingClientId = String((data && data.existingClientId) || "");
  if (existingClientId) {
    if (existingClientId.includes("/")) throw new functions.https.HttpsError("invalid-argument", "Bad client id.");
    try {
      return await addCaseToClient(appDb(), {
        caseId, clientId: existingClientId,
        roles: (data && data.roles) || {}, plans: (data && data.plans) || [],
        fullDueDates: (data && data.fullDueDates) || {}, by: email,
      });
    } catch (err) {
      throw new functions.https.HttpsError("failed-precondition", err.message || "Could not add the case.");
    }
  }
  try {
    return await setupCase(appDb(), {
      caseId,
      roles: (data && data.roles) || {},
      plans: (data && data.plans) || [],
      services: (data && data.services) || {},
      waitingCertification: !!(data && data.waitingCertification),
      fullDueDates: (data && data.fullDueDates) || {},
      by: email,
    });
  } catch (err) {
    // Validation messages from buildSetupClient are written for billing to read.
    throw new functions.https.HttpsError("failed-precondition", err.message || "Setup failed.");
  }
});

/* Client page, "Merge a duplicate": another record of the same person (another MyCase case)
 * moves into this client; the duplicate is closed and kept for audit. */
exports.mergeClientRecords = functions.runWith(CASE_SETUP_RUNTIME).https.onCall(async (data, context) => {
  const email = await requireEditor(context);
  const targetId = String((data && data.targetId) || "");
  const sourceId = String((data && data.sourceId) || "");
  if (!targetId || !sourceId || targetId.includes("/") || sourceId.includes("/")) {
    throw new functions.https.HttpsError("invalid-argument", "targetId and sourceId required.");
  }
  try {
    return await mergeClientInto(appDb(), { targetId, sourceId, by: email });
  } catch (err) {
    throw new functions.https.HttpsError("failed-precondition", err.message || "Could not merge.");
  }
});

/* Existing clients in the rebuilt database: billing tags the case's invoices (and the
 * amount of any extra installment plan); the payment history is rebuilt from MyCase.
 * Refuses to run anywhere but the "mycase-rebuild" database. */
exports.retagMyCaseClient = functions.runWith(CASE_SETUP_WARM).https.onCall(async (data, context) => {
  let email = await requireEditor(context);
  const caseId = String((data && data.caseId) || "");
  if (!/^\d+$/.test(caseId)) {
    throw new functions.https.HttpsError("invalid-argument", "caseId required.");
  }
  // Re-tagging a client that is already tagged ("Fix invoices & plans" on the profile)
  // rewrites its plans and payment history: admins only. needsTagging is set by the MyCase
  // sync; firestore.rules keeps mycaseCases server-only, so billing cannot set it to skip this.
  const caseDoc = (await appDb().collection("mycaseCases").doc(caseId).get()).data() || {};
  if (!caseDoc.needsTagging) email = await requireAdmin(context);
  try {
    return await retagCase(appDb(), {
      caseId,
      roles: (data && data.roles) || {},
      plans: (data && data.plans) || [],
      services: (data && data.services) || {},
      fullDueDates: (data && data.fullDueDates) || {},
      by: email,
    });
  } catch (err) {
    throw new functions.https.HttpsError("failed-precondition", err.message || "Rebuild failed.");
  }
});

// Unit tests only (FUNCTIONS_UNIT_TEST=1): never set in Cloud Functions, so not deployed.
if (process.env.FUNCTIONS_UNIT_TEST === "1") {
  module.exports._test = { agingTotals, computeFollowUpItemForClient, resolutionFor, generateCohort, overwriteCohortItems, applyMyCasePayments, promiseOutcome, toDate, unpaidInitialOf, getInstallmentAmountForDate };
}

/* Terminations: the work done on a client's MyCase case (billable time entries and
   expenses), for the refund. For people who work terminations or change billing data. */
exports.terminationWorkDone = functions
  .runWith({ timeoutSeconds: 60, secrets: ["MYCASE_FEED_TOKEN"] })
  .https.onCall(async (data, context) => {
    const email = (await hasCap(context, "terminates")) || (await hasCap(context, "writes"));
    if (!email) throw new functions.https.HttpsError("permission-denied", "Terminations access required.");
    const clientId = String((data && data.clientId) || "");
    if (!clientId || clientId.includes("/")) throw new functions.https.HttpsError("invalid-argument", "clientId required.");
    const { fetchCaseWork, combineWork } = require("./terminations");
    const { caseIdsOf } = require("./shared/billing/mycaseOverlay");
    const snap = await appDb().doc(`clients/${clientId}`).get();
    if (!snap.exists) throw new functions.https.HttpsError("not-found", "Client not found.");
    // Every case the client follows (a client can follow several: mycaseCaseIds).
    const caseIds = caseIdsOf(snap.data());
    if (!caseIds.length) throw new functions.https.HttpsError("failed-precondition", "This client has no MyCase case link.");
    try {
      const work = [];
      for (const caseId of caseIds) work.push(await fetchCaseWork({ baseUrl: MYCASE_FEED_URL.value(), token: MYCASE_FEED_TOKEN.value(), caseId }));
      return combineWork(work);
    } catch (e) {
      if (e.code === "unavailable") throw new functions.https.HttpsError("unavailable", e.message);
      console.error("terminationWorkDone", e);
      throw new functions.https.HttpsError("internal", "Could not read the work done from MyCase.");
    }
  });
