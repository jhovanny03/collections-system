// src/billing/arrangement.js
// Payment arrangements for low bono / pro bono clients who cannot be on a payment plan
// (owner's decision, 2026-12). Stored on the client:
//   paymentArrangement   null | "pay_when_able" | "pro_bono"
//   arrangementSince     ISO time it started       arrangementBy    who set it
//   arrangementNote      why (required)            arrangementHistory [{from, to, at, by, note}]
//
//  - Pay when able: still owes the balance, but no monthly installment ever falls due.
//    Never late, never in Aging / Outstanding / Past due / follow-ups / call lists /
//    "Plan ended, still owes" / the collection rate. Payments are recorded as usual and
//    lower the balance ("Balance left $X · pays when able").
//  - Pro bono: owes nothing. Whatever is left is written off (balance $0, writtenOff = the
//    rest). Payments already made stay in history.
// planLedger (src/billing/ledger.js) reads this, so every figure built on it follows.
// Switching back to a normal plan: the months whose 15th fell while on the arrangement are
// skipped (moved to the end of the plan), like resuming a pause (skips.js arrangementEndChange).
// No imports: ledger.js imports this file, and the server copy (functions/shared) too.

export const PAY_WHEN_ABLE = "pay_when_able";
export const PRO_BONO = "pro_bono";

export const ARRANGEMENTS = [
  { key: null, label: "Normal plan", help: "Monthly installments due on the 15th, as usual." },
  { key: PAY_WHEN_ABLE, label: "Pay when able", help: "Still owes the balance, but no monthly installment falls due: never late, out of every owing / late list." },
  { key: PRO_BONO, label: "Pro bono", help: "Owes nothing: whatever is left is written off. Payments already made stay in history." },
];

/** Reason written on the months skipped when the client goes back to a normal plan. */
export const ARRANGEMENT_REASON = { [PAY_WHEN_ABLE]: "Pay when able", [PRO_BONO]: "Pro bono" };

/** The client's arrangement: "pay_when_able", "pro_bono" or null (a normal plan). */
export function arrangementOf(client) {
  const a = client && client.paymentArrangement;
  return a === PAY_WHEN_ABLE || a === PRO_BONO ? a : null;
}
export const isPayWhenAble = (client) => arrangementOf(client) === PAY_WHEN_ABLE;
export const isProBono = (client) => arrangementOf(client) === PRO_BONO;
/** On either arrangement: no installment ever falls due. */
export const hasArrangement = (client) => arrangementOf(client) !== null;

export function arrangementLabel(a) {
  return a === PAY_WHEN_ABLE ? "Pays when able" : a === PRO_BONO ? "Pro bono" : "";
}

/**
 * The fields to write when billing sets an arrangement (`to`: null | "pay_when_able" |
 * "pro_bono"). `by` is a display name; `at` an ISO time. The history entry goes in with
 * arrayUnion. Returns { fields, entry }.
 */
export function arrangementUpdate(client, to, { note, by, at = new Date().toISOString() }) {
  const next = to === PAY_WHEN_ABLE || to === PRO_BONO ? to : null;
  const text = String(note || "").trim();
  if (!text) throw new Error("A note is required (e.g. attorney approved low bono).");
  const from = arrangementOf(client);
  const entry = { from, to: next, at, by: by || "", note: text };
  // Moving between the two arrangements keeps the original start: no installment fell due
  // since then, so going back to a normal plan later skips every month from that day.
  const fields = next
    ? { paymentArrangement: next, arrangementSince: from ? client.arrangementSince || at : at, arrangementBy: by || "", arrangementNote: text }
    : { paymentArrangement: null, arrangementSince: null, arrangementBy: by || "", arrangementNote: text };
  return { fields, entry };
}
