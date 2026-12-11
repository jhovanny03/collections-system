// functions/duplicates.js
//
// Hand-entered records whose MyCase link is the client's CONTACT page (or only the case
// title as text) have no MyCase case id, so the hourly sync did not see them on their case
// and auto-created a SECOND record for it (12 pairs, 12/07-12/10/2026). This file:
//   - tells when such a record points at a case (isUnlinkedHandRecord, pointsAtCase), so
//     autoCreatePending holds the case instead of creating the duplicate (findHandRecordsFor);
//   - combines an existing pair, keeping the OLD hand-entered record (its id is what notes,
//     promises, letters, terminations, tasks and follow-ups point at): the MyCase case,
//     invoice tags, plan and MyCase payments move onto it and the record created from MyCase
//     is closed (combineDuplicateRecord).

const { caseIdFromLink } = require("./mycasePayments");
const { caseIdsOf } = require("./shared/billing/mycaseOverlay");
const { linkHint, normTitle, recordTitle, ISSUES, HOLD_CLEAR } = require("./linkIssues");

const isClosed = (c) => String((c && c.status) || "").toLowerCase() === "closed";
const nameOf = (c) => `${c.firstName || ""} ${c.lastName || ""}`.trim() || c.name || "(no name)";

/** Open, not merged / set aside, and not on any MyCase case (no case id, no case link). */
function isUnlinkedHandRecord(c) {
  return !!c && !isClosed(c) && !c.mergedInto && !c.mycaseExcluded && !c.mycaseCaseId
    && !caseIdFromLink(c.myCaseLink) && !(Array.isArray(c.mycaseCaseIds) && c.mycaseCaseIds.length);
}

/**
 * Why `client` points at MyCase case `caseDoc` ({ id, name, clientIds }), or null:
 *   "contact": its link is the MyCase contact page of a person on the case, and the case is
 *              that person's only OPEN case (contactOpenCaseIds: ids of their open cases);
 *   "title":   its case title equals the case name, ignoring the A/F letter and hold note.
 */
function pointsAtCase(client, caseDoc, contactOpenCaseIds = null) {
  const caseId = String(caseDoc.id);
  const hint = linkHint(client.myCaseLink);
  if (hint.contactId && (caseDoc.clientIds || []).map(String).includes(hint.contactId)
    && Array.isArray(contactOpenCaseIds) && contactOpenCaseIds.length === 1 && String(contactOpenCaseIds[0]) === caseId) return "contact";
  const t = normTitle(recordTitle(client));
  if (t && t === normTitle(caseDoc.name)) return "title";
  return null;
}

/** Ids of a MyCase person's open cases in the mirror. */
async function openCasesOfContact(db, contactId) {
  const snap = await db.collection("mycaseCases").where("clientIds", "array-contains", String(contactId)).get();
  return snap.docs.filter((d) => d.data().status !== "closed").map((d) => String(d.data().id || d.id));
}

/** The unlinked hand records, by contact id and by normalized title. Built once per run. */
function buildHandIndex(clients) {
  const byContact = new Map();
  const byTitle = new Map();
  const push = (m, k, c) => { if (!m.has(k)) m.set(k, []); m.get(k).push(c); };
  for (const c of clients) {
    if (!isUnlinkedHandRecord(c)) continue;
    const hint = linkHint(c.myCaseLink);
    if (hint.contactId) push(byContact, hint.contactId, c);
    const t = normTitle(recordTitle(c));
    if (t) push(byTitle, t, c);
  }
  return { byContact, byTitle, contactCases: new Map() };
}

/** The unlinked hand records that point at this case: [{ client, rule }]. */
async function findHandRecordsFor(db, caseDoc, index) {
  const hits = new Map();
  for (const pid of (caseDoc.clientIds || []).map(String)) {
    const list = index.byContact.get(pid) || [];
    if (!list.length) continue;
    if (!index.contactCases.has(pid)) index.contactCases.set(pid, await openCasesOfContact(db, pid));
    for (const c of list) if (pointsAtCase(c, caseDoc, index.contactCases.get(pid)) === "contact") hits.set(c.id, { client: c, rule: "contact" });
  }
  const t = normTitle(caseDoc.name);
  for (const c of (t && index.byTitle.get(t)) || []) if (!hits.has(c.id)) hits.set(c.id, { client: c, rule: "title" });
  return [...hits.values()];
}

const RULE_TEXT = {
  contact: "links to this client's MyCase contact page, and this is their only open case",
  title: "has this case's title (ignoring the A/F letter and the hold note)",
};

/** What autoCreatePending writes on a case it does not create because of `hits`. */
function holdFields(hits, at = new Date().toISOString()) {
  const first = hits[0];
  return {
    autoCreate: false,
    autoCreateHeld: true,
    heldForClientId: first.client.id,
    heldReason: `Not created: the Collections record ${nameOf(first.client)} ${RULE_TEXT[first.rule]}. Link or combine it on Case Setup → Link problems.`,
    heldAt: at,
    heldCandidates: hits.map((h) => ({ clientId: h.client.id, name: nameOf(h.client), rule: h.rule })),
  };
}

/* ------------------------------ combining a pair ------------------------------ */

/**
 * Every MyCase / plan field a record created from MyCase carries (mycaseSync.js
 * baseClientFields + buildIntakeClient + buildSetupClient, and what the sync and Case Setup
 * add later: refreshCases, refreshPhones, refreshMyCaseReceived, multiCase.addCaseFields,
 * markNoPlanNeeded, reversePayment, caseClosures, withServices). Copied only when present
 * on the duplicate. The kept record's own name, caseTitle, caseType, caseStatus, status,
 * notes, promise, skip months, pause, callStats and lastContact* are never touched.
 */
const COPY_FIELDS = [
  "myCaseLink", "mycaseCaseId", "mycaseCaseIds", "otherCases",
  "invoiceRoles", "invoiceServices", "plans",
  "invoiceTotal", "initialPaymentAmount", "initialPaymentDate", "firstInstallmentDate", "expectedAnchor",
  "installmentAmount", "installmentSchedule", "payInFull", "payInFullDue",
  "awaitingPlan", "noPlanNeeded", "noPlanReason", "waitingCertification",
  "invoiceUpdatedAt", "invoiceUpdatedBy", "setupBy", "setupAt", "autoCreatedAt",
  "mycasePhones", "mycaseReceived", "mycaseStage", "mycaseCaseStatus", "mycaseClosedDate",
  "mycaseFlatFee", "mycaseClientNames", "reversalsApplied",
];
const WRITE_LIMIT = 450;
const LEDGER = ["payments", "paymentAllocations"];

async function commitInBatches(db, ops) {
  for (let i = 0; i < ops.length; i += WRITE_LIMIT) {
    const batch = db.batch();
    for (const o of ops.slice(i, i + WRITE_LIMIT)) {
      if (o.kind === "delete") batch.delete(o.ref);
      else batch.update(o.ref, o.data);
    }
    await batch.commit();
  }
}

const docsWhere = async (db, col, field, val) => (await db.collection(col).where(field, "==", val).get()).docs;

/**
 * Combine a record created from MyCase (dupId) into the old hand-entered record of the same
 * case (keepId). See the file header. Only in the rebuild database (like mergeClientInto).
 *   force: skip the "keep points at the case" check (contact page or title).
 *   dryRun: read everything, check everything, write nothing; returns the same summary.
 */
async function combineDuplicateRecord(db, { keepId, dupId, by = null, dryRun = false, force = false } = {}) {
  const { assertRebuildDatabase, createFirestoreStore } = require("./mycasePaymentsStore");
  assertRebuildDatabase(db);
  if (!keepId || !dupId || keepId === dupId) throw new Error("Choose two different client records.");
  const [kSnap, dSnap] = await Promise.all([db.collection("clients").doc(keepId).get(), db.collection("clients").doc(dupId).get()]);
  if (!kSnap.exists || !dSnap.exists) throw new Error("Client record not found.");
  const keep = { id: kSnap.id, ...kSnap.data() };
  const dup = { id: dSnap.id, ...dSnap.data() };

  if (isClosed(keep)) throw new Error("The record to keep is closed. Reopen it first.");
  if (keep.mergedInto) throw new Error("The record to keep was merged into another record.");
  if (keep.mycaseExcluded) throw new Error("The record to keep was set aside for MyCase (a duplicate on Link problems).");
  if (caseIdsOf(keep).length) throw new Error("The record to keep is already linked to a MyCase case.");
  if (isClosed(dup) || dup.mergedInto) throw new Error("The MyCase record is already closed or merged.");
  const dupCases = caseIdsOf(dup);
  if (dupCases.length !== 1) throw new Error(dupCases.length ? "The MyCase record follows several MyCase cases; it can't be combined." : "The MyCase record has no MyCase case.");
  const caseId = dupCases[0];
  const caseRef = db.collection("mycaseCases").doc(caseId);
  const caseSnap = await caseRef.get();
  if (!caseSnap.exists) throw new Error("Its MyCase case is not in the mirror yet.");
  const caseDoc = { ...caseSnap.data(), id: caseId };
  const hint = linkHint(keep.myCaseLink);
  const rule = pointsAtCase(keep, caseDoc, hint.contactId ? await openCasesOfContact(db, hint.contactId) : null);
  if (!rule && !force) {
    throw new Error("The record to keep does not point at this case (its link is not this client's contact page with this as the only open case, and its case title differs). Check it and combine with force.");
  }

  const at = new Date().toISOString();
  const keepName = nameOf(keep);
  const fields = {};
  for (const f of COPY_FIELDS) if (dup[f] !== undefined) fields[f] = dup[f];
  // The hand-typed payments stay on the record, not counted, as the rebuild keeps them
  // (functions/rebuildClient.js); the counted list is the MyCase one.
  const legacy = keep.legacyPayments || keep.payments || [];
  fields.legacyPayments = legacy;
  fields.payments = dup.payments || [];
  if (dup.paymentPromise && !keep.paymentPromise) fields.paymentPromise = dup.paymentPromise;
  fields.previousMyCaseLink = keep.myCaseLink || "";
  fields.linkedBy = by || "Combine";
  fields.linkedAt = at;

  const notes = [...(dup.communicationLogs || []), ...(dup.communicationLog || [])]
    .map((l) => ({ ...l, message: `[from the MyCase record] ${l.message || l.note || ""}` }));

  // Ledger: the duplicate's MyCase rows now belong to the kept record (ids stay). The kept
  // record's own hand-typed rows go, as a rebuild removes them (writeRebuild); its typed
  // payments stay in legacyPayments. "mycase_" rows are never deleted, so a re-run after a
  // crash cannot delete the rows already moved.
  const ledgerMove = {}; const ledgerDrop = {}; const ops = [];
  for (const col of LEDGER) {
    const moving = await docsWhere(db, col, "clientId", dup.id);
    const dropping = (await docsWhere(db, col, "clientId", keep.id)).filter((d) => !String(d.id).startsWith("mycase_"));
    ledgerMove[col] = moving.length; ledgerDrop[col] = dropping.length;
    for (const d of dropping) ops.push({ kind: "delete", ref: d.ref });
    const data = col === "payments"
      ? { clientId: keep.id, clientName: keepName, caseTitle: keep.caseTitle || "", caseType: keep.caseType || "", caseStatus: keep.caseStatus || "" }
      : { clientId: keep.id, clientName: keepName, caseTitle: keep.caseTitle || "" };
    for (const d of moving) ops.push({ kind: "update", ref: d.ref, data });
  }
  // Other things filed under the duplicate's id.
  const related = {};
  const relatedOps = [];
  for (const col of ["paymentPromises", "terminations"]) {
    const list = await docsWhere(db, col, "clientId", dup.id);
    related[col] = list.length;
    for (const d of list) relatedOps.push({ kind: "update", ref: d.ref, data: { clientId: keep.id, clientName: keepName } });
  }
  // Calls (RingCentral) counted for the duplicate count for the kept record from now on.
  const rcCalls = (await db.collection("ringcentralCalls").where("clientIds", "array-contains", dup.id).get()).docs;
  related.ringcentralCalls = rcCalls.length;
  for (const d of rcCalls) {
    const ids = [...new Set((d.data().clientIds || []).map((id) => (id === dup.id ? keep.id : id)))];
    relatedOps.push({ kind: "update", ref: d.ref, data: { clientIds: ids } });
  }
  const tasks = await docsWhere(db, "tasks", "itemId", dup.id);
  related.tasks = tasks.length;
  for (const d of tasks) relatedOps.push({ kind: "update", ref: d.ref, data: { itemId: keep.id, itemKey: `${d.data().kind}:${keep.id}` } });

  const summary = {
    dryRun: !!dryRun, keepId: keep.id, keepName, dupId: dup.id, dupName: nameOf(dup), caseId, caseName: caseDoc.name || "",
    rule: rule || "forced",
    fieldsCopied: Object.keys(fields).filter((f) => COPY_FIELDS.includes(f)),
    fieldsNotOnDuplicate: COPY_FIELDS.filter((f) => dup[f] === undefined),
    typedPaymentsToLegacy: (keep.payments || []).length,
    legacyPaymentsKept: legacy.length,
    mycasePayments: fields.payments.length,
    promiseCopied: !!fields.paymentPromise,
    ledgerRepointed: ledgerMove,
    keepTypedLedgerDeleted: ledgerDrop,
    notesMoved: notes.length,
    relatedRepointed: related,
    issuesDeleted: [`unlinked_${keep.id}`, `shared_${caseId}`],
  };
  if (dryRun) return summary;

  const { FieldValue } = require("firebase-admin").firestore;
  await commitInBatches(db, ops);
  // One batch: a crash between the two updates must not leave two active records on one case.
  const b = db.batch();
  b.update(db.collection("clients").doc(keep.id), {
    ...fields,
    mergedRecords: FieldValue.arrayUnion({ clientId: dup.id, name: nameOf(dup), caseId, at, by: by || "Combine", kind: "duplicate_from_mycase" }),
    communicationLogs: FieldValue.arrayUnion(...notes, {
      message: `Combined with the duplicate record created from MyCase (case ${caseDoc.name || caseId}).`,
      timestamp: at, user: by || "Combine",
    }),
  });
  b.update(db.collection("clients").doc(dup.id), {
    status: "closed", closedAt: at, closedBy: by || "Combine", closedReason: `Duplicate of ${keepName}`,
    mergedInto: keep.id, mergedAt: at,
    mycaseExcluded: true, mycaseExcludedReason: `Duplicate of ${keep.id}`,
    mergedPayments: dup.payments || [], payments: [],
    communicationLogs: FieldValue.arrayUnion({ message: `Duplicate of ${keepName}: combined into that record (its case, plan and payments are there now).`, timestamp: at, user: by || "Combine" }),
  });
  await b.commit();
  await caseRef.set({ trackedClientId: keep.id, needsSetup: false, autoCreate: false, ...HOLD_CLEAR }, { merge: true });
  for (const id of summary.issuesDeleted) await db.collection(ISSUES).doc(id).delete();
  await commitInBatches(db, relatedOps);
  const store = createFirestoreStore(db);
  await store.refreshCases([caseId], await store.loadClientsForCase(caseId));
  return summary;
}

module.exports = {
  isUnlinkedHandRecord, pointsAtCase, openCasesOfContact, buildHandIndex, findHandRecordsFor, holdFields,
  combineDuplicateRecord, COPY_FIELDS,
};
