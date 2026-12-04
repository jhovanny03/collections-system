// src/billing/terminations.js
// Terminations (src/pages/Terminations.jsx; replaces the Slack channel "attorney reviewed
// terminations"). An attorney submits the client and the reason; billing works it through
// the steps below; completing it closes the client in Collections.
//
// Stored in terminations/{id}:
//   clientId, clientName, caseType, caseTitle, reason, details, packet ("send" | "no" | "billing"),
//   status ("open" | "done" | "cancelled"), submittedAt, submittedBy {name, uid}
//   steps.refund     {paid, work, hours, expenses, byActivity, source ("mycase" | "typed"),
//                     amount (refund due), owed, override, overrideReason, at, by}
//   steps.contacted  {how, note, at, by}
//   steps.letter     {template, via, at, by}
//   steps.packet     {applies (bool), via, at, by}
//   steps.refundPaid {method, amount, at, by}
//   completedAt, completedBy
//
// Refund = amount paid on the case − (work done + expenses), never below zero. Work done is
// the billable MyCase time entries on the case at their rate (functions/terminations.js).
// The amount paid leaves out the $150 consultation (not refundable, as the letters say).

export const REASONS = ["Non-payment", "Non-cooperation", "Client request", "Conflict", "Other"];

export const PACKET_CHOICES = [
  { value: "send", label: "Send the case packet" },
  { value: "no", label: "Not needed" },
  { value: "billing", label: "Billing decides" },
];

export const STEP_LABELS = {
  refund: "Refund calculated",
  contacted: "Client contacted",
  letter: "Termination letter sent",
  packet: "Case packet sent",
  refundPaid: "Refund provided",
};

export const CONTACT_WAYS = ["Call", "Text", "Email", "In person"];
export const SEND_WAYS = ["Email", "Mail", "Email + mail"];
export const PACKET_WAYS = ["Email", "Mail", "Picked up"];
export const REFUND_WAYS = ["Refund in MyCase", "Check", "Zelle"];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** What the client paid on this case: the payments the billing view counts (MyCase). */
export function paidOnCase(client) {
  return round2((client?.payments || []).reduce((s, p) => s + (Number(p.amount) > 0 ? Number(p.amount) : 0), 0));
}

/** Refund figures from paid, work done and expenses; `override` replaces the refund. */
export function refundFigures({ paid = 0, work = 0, expenses = 0, override = null } = {}) {
  const charged = round2(Number(work) + Number(expenses));
  const calculated = round2(Math.max(0, Number(paid) - charged));
  const owed = round2(Math.max(0, charged - Number(paid)));
  const hasOverride = override !== null && override !== "" && Number.isFinite(Number(override));
  return { paid: round2(paid), work: round2(work), expenses: round2(expenses), calculated, owed, amount: hasOverride ? round2(Math.max(0, Number(override))) : calculated };
}

/** The steps this termination needs, in order. */
export function stepsFor(t) {
  const s = t?.steps || {};
  const out = ["refund", "contacted", "letter"];
  // "billing": billing decides on the packet step itself (it stays until marked either way).
  if (t?.packet !== "no" && !(s.packet && s.packet.applies === false)) out.push("packet");
  if (!s.refund || Number(s.refund.amount) > 0) out.push("refundPaid");
  return out;
}

export const isStepDone = (t, key) => {
  const s = t?.steps?.[key];
  if (!s || !s.at) return false;
  return key === "packet" ? s.applies !== undefined : true;
};

/** Where it stands: the first step left, "ready" (all done, not completed), or the status. */
export function stageOf(t) {
  if (!t) return null;
  if (t.status === "done" || t.status === "cancelled") return t.status;
  const left = stepsFor(t).find((k) => !isStepDone(t, k));
  return left || "ready";
}

/** Board columns: each open termination sits under the last step it finished. */
export const BOARD = [
  { key: "refund", title: "Submitted" },
  { key: "contacted", title: "Refund calculated" },
  { key: "letter", title: "Client contacted" },
  { key: "packet", title: "Letter sent" },
  { key: "refundPaid", title: "Packet sent" },
  { key: "ready", title: "Ready to complete" },
];

export function daysSince(ts, now = new Date()) {
  const d = ts?.toDate ? ts.toDate() : ts ? new Date(ts) : null;
  if (!d || Number.isNaN(d.getTime())) return 0;
  return Math.max(0, Math.floor((now - d) / 86400000));
}

/** Which of the firm's letters fits the figures (public/templates). */
export function letterTemplateFor(refund) {
  const r = refund || {};
  if (Number(r.amount) > 0 && Number(r.amount) >= Number(r.paid) && Number(r.paid) > 0) return "full";
  if (Number(r.amount) > 0) return "partial";
  return "none";
}

export const LETTER_TEMPLATES = {
  full: { label: "Full refund", file: "/templates/TerminationLetter_FullRefund.docx" },
  partial: { label: "Partial refund", file: "/templates/TerminationLetter_PartialRefund.docx" },
  none: { label: "No refund", file: "/templates/TerminationLetterTemplate.docx" },
};

const money = (n) => `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The letter's fields, filled from the termination, the client and what billing typed. */
export function letterValues({ termination, client, form = {}, today = new Date() }) {
  const r = termination?.steps?.refund || {};
  const name = termination?.clientName || [client?.firstName, client?.lastName].filter(Boolean).join(" ");
  return {
    today: today.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }),
    clientName: form.clientName || name || "",
    clientAddress: form.clientAddress || "",
    clientCityStateZip: form.clientCityStateZip || "",
    clientPhone: form.clientPhone || "",
    clientEmail: form.clientEmail || "",
    caseType: form.caseType || termination?.caseType || client?.caseType || "",
    retainerDate: form.retainerDate || "",
    missedDates: form.missedDates || "",
    warningDate: form.warningDate || "",
    amountPaid: money(r.paid),
    valueOfWork: money(r.work),
    expenses: money(r.expenses),
    hoursWorked: String(round2(r.hours)),
    refundAmount: money(r.amount),
    amountOwed: money(r.owed),
  };
}

/** Months the client missed (for the no-refund letter), from the ledger rows. */
export function missedMonthsText(rows) {
  const missed = (rows || []).filter((r) => r.status === "missed" || r.status === "part").map((r) => r.label);
  if (!missed.length) return "";
  if (missed.length === 1) return missed[0];
  return `${missed.slice(0, -1).join(", ")} and ${missed[missed.length - 1]}`;
}

/** The Slack summary posted when a termination is completed (Slack comes later). */
export function completionSummary(t) {
  const r = t?.steps?.refund || {};
  const parts = [`${t?.clientName || "Client"} — termination complete`, `Reason: ${t?.reason || "—"}`];
  parts.push(Number(r.amount) > 0 ? `Refund ${money(r.amount)} (${t?.steps?.refundPaid?.method || "—"})` : "No refund");
  if (t?.steps?.packet?.applies) parts.push(`Case packet sent (${t.steps.packet.via || "—"})`);
  return parts.join(" · ");
}
