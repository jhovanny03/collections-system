// functions/multiCase.js
// One client, several MyCase cases (e.g. an I-751 ECB client who later hires the firm for an
// N400). The client keeps its MAIN case (mycaseCaseId: case type, stage, title, closing) and
// lists every case it follows in mycaseCaseIds. Another case is set up like an additional
// service: its initial (or pay-in-full) invoices add to the client's initial payment, and
// each of its monthly invoices is a plan of its own (plan.caseId, plan.service). Its MyCase
// payments then come to this client (functions/mycasePaymentsStore.js loadClientsByCaseId).
//
// Pure: what to write on the client. The database steps are in mycasePaymentsStore.js
// (addCaseToClient, mergeClientInto).
const { caseIdsOf } = require("./shared/billing/mycaseOverlay");
const { sortedPlans } = require("./shared/billing/plans");

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** "Other case: N400" — the label the other case's invoices and plans carry. */
function otherCaseService(caseType, caseId) {
  return `Other case: ${caseType || `MyCase ${caseId}`}`;
}

/**
 * Fields to update on `client` when it takes over MyCase case `caseId`.
 *   built: buildSetupClient() for that case (its invoice tags, initial total and plans)
 *   plans: optional, the plans to keep instead of built.plans (merging a record keeps its
 *          adjustments as they are)
 */
function addCaseFields(client, built, { caseId, caseDoc = {}, by = "Case Setup", at = new Date().toISOString(), plans = null } = {}) {
  const id = String(caseId);
  const cases = caseIdsOf(client);
  if (!cases.length) throw new Error("This client is not linked to a MyCase case yet. Fix its MyCase link first.");
  if (cases.includes(id)) throw new Error("This client already follows that case.");
  const current = sortedPlans(client);
  if (!current.length) throw new Error("This client has no monthly plan in Collections yet, so another case can't be added to it. Set up its own case's plan first.");
  const service = otherCaseService(built.caseType, id);
  const added = (plans || built.plans || []).map((p) => ({ ...p, caseId: id, service }));
  // The client's first plan must stay first: it carries the initial payment and schedule.
  const early = added.find((p) => String(p.startDate || "") < String(current[0].startDate || ""));
  if (early) throw new Error("This case's monthly plan starts before the client's own plan. Add it the other way around: open the other case's client and add this one to it.");
  const addInitial = round2(built.initialPaymentAmount);
  const invoiceServices = { ...(client.invoiceServices || {}) };
  for (const inv of Object.keys(built.invoiceRoles || {})) invoiceServices[inv] = service;
  return {
    mycaseCaseIds: [...cases, id],
    invoiceTotal: round2(Number(client.invoiceTotal || 0) + addInitial),
    initialPaymentAmount: round2(Number(client.initialPaymentAmount || 0) + addInitial),
    invoiceRoles: { ...(client.invoiceRoles || {}), ...(built.invoiceRoles || {}) },
    invoiceServices,
    plans: [...(client.plans || []), ...added],
    otherCases: {
      ...(client.otherCases || {}),
      [id]: { name: caseDoc.name || "", caseType: built.caseType || "", initial: addInitial, addedAt: at, by },
    },
    invoiceUpdatedAt: at,
    invoiceUpdatedBy: by,
  };
}

module.exports = { addCaseFields, otherCaseService };
