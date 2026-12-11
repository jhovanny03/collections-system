// functions/caseClosures.js
// Collections follows MyCase on whether a case is closed:
//  - case closed in MyCase  -> client closed here (status "closed"), with a log note
//  - case reopened in MyCase -> client reopened, ONLY if this sync is what closed it
//    (a client the team closed by hand stays closed)
//  - case name starts with "F" in MyCase (the team renames "A (..)" to "F (..)" once the
//    case is filed) -> case status ACTIVE becomes FILED here, with a log note. Never
//    goes back, and FILED / APPROVED set by hand are left alone.
// Runs on every MyCase sync for the cases that changed; `all: true` sweeps every case.

const BY = "MyCase sync";
const { caseIdsOf } = require("./shared/billing/mycaseOverlay");

/**
 * A client that follows several MyCase cases (mycaseCaseIds) is closed only once EVERY one
 * of its cases is closed, and reopened when any reopens. One case's view of that, as the
 * single case closureUpdate() reads. Pure, for tests.
 */
function combinedCase(client, caseDocs) {
  const docs = caseIdsOf(client).map((id) => caseDocs.get(String(id))).filter(Boolean);
  if (docs.length <= 1) return docs[0] || null;
  const allClosed = docs.every((d) => String(d.status || "").toLowerCase() === "closed");
  if (!allClosed) return { ...docs[0], status: "open", closedDate: null };
  const last = docs.map((d) => d.closedDate).filter(Boolean).sort().pop() || null;
  return { ...docs[0], status: "closed", closedDate: last };
}

/** What to write on a client given its MyCase case, or null for nothing. Pure, for tests. */
function closureUpdate(client, caseDoc, nowIso) {
  if (!client || !caseDoc) return null;
  const caseStatus = String(caseDoc.status || "").toLowerCase();
  const status = String(client.status || "active").toLowerCase();
  if (caseStatus === "closed" && status !== "closed") {
    const when = caseDoc.closedDate || nowIso.slice(0, 10);
    return {
      update: { status: "closed", closedAt: nowIso, closedBy: BY, closedReason: "Closed in MyCase", mycaseClosedDate: caseDoc.closedDate || null, statusBeforeMyCaseClose: status },
      log: `Closed automatically: the case was closed in MyCase${caseDoc.closedDate ? ` on ${when}` : ""}.`,
    };
  }
  if (caseStatus === "open" && status === "closed" && client.closedBy === BY) {
    return {
      update: { status: client.statusBeforeMyCaseClose === "paused" ? "paused" : "active", closedAt: null, closedBy: null, closedReason: null, mycaseClosedDate: null, statusBeforeMyCaseClose: null, reopenedAt: nowIso, reopenedBy: BY },
      log: "Reopened automatically: the case was reopened in MyCase.",
    };
  }
  return null;
}

/** "F (10-24) NAME ..." / "F(10-24) ..." -> true. */
const isFiledName = (name) => /^\s*F\s*\(/i.test(String(name || ""));

/** Case status update when MyCase shows the case as filed, or null. Pure, for tests. */
function filedUpdate(client, caseDoc, nowIso) {
  if (!client || !caseDoc || String(client.status || "active").toLowerCase() === "closed") return null;
  const now = String(client.caseStatus || "").toUpperCase();
  if (!isFiledName(caseDoc.name) || (now && now !== "ACTIVE")) return null;
  return {
    update: { caseStatus: "FILED", caseStatusSetBy: BY, caseStatusSetAt: nowIso },
    log: "Case status set to Filed: the case name in MyCase now starts with F.",
  };
}

/**
 * Apply closures for the given case ids (or every tracked case with all=true).
 * Returns { closed, reopened, names: [...] }.
 */
async function syncCaseClosures(db, { caseIds = [], clientsByCaseId, all = false, admin = null, dryRun = false } = {}) {
  const ids = all ? [...clientsByCaseId.keys()] : caseIds.filter((id) => clientsByCaseId.has(String(id)));
  const nowIso = new Date().toISOString();
  const out = { closed: 0, reopened: 0, filed: 0, names: [] };
  const done = new Set();
  for (let i = 0; i < ids.length; i += 300) {
    const chunk = ids.slice(i, i + 300).map(String);
    const snaps = await db.getAll(...chunk.map((id) => db.collection("mycaseCases").doc(id)));
    const caseDocs = new Map(snaps.filter((s) => s.exists).map((s) => [s.id, s.data()]));
    // The other cases of clients that follow several, to decide closing on all of them.
    const missing = new Set();
    for (const id of chunk) for (const c of clientsByCaseId.get(id) || []) for (const o of caseIdsOf(c)) if (!caseDocs.has(o)) missing.add(o);
    if (missing.size) (await db.getAll(...[...missing].map((id) => db.collection("mycaseCases").doc(id)))).forEach((s) => s.exists && caseDocs.set(s.id, s.data()));
    // Up to 2 writes per client (filed + closure); commit at 450, Firestore's limit is 500.
    let batch = db.batch();
    let writes = 0;
    for (const s of snaps) {
      if (!s.exists) continue;
      for (const client of clientsByCaseId.get(s.id) || []) {
        if (writes + 2 > 450) { await batch.commit(); batch = db.batch(); writes = 0; }
        // A client on several cases changed in this run is handled once.
        if (done.has(client.id)) continue;
        done.add(client.id);
        const arrayUnion = admin ? admin.firestore.FieldValue.arrayUnion : require("firebase-admin").firestore.FieldValue.arrayUnion;
        const main = caseIdsOf(client)[0] === s.id ? s.data() : caseDocs.get(caseIdsOf(client)[0]);
        // "Filed" follows the client's main case only.
        const f = main ? filedUpdate(client, main, nowIso) : null;
        if (f) {
          out.filed++;
          if (!dryRun) {
            batch.update(db.collection("clients").doc(client.id), { ...f.update, communicationLogs: arrayUnion({ message: f.log, timestamp: nowIso, user: BY }) });
            writes++;
          }
        }
        const r = closureUpdate(client, combinedCase(client, caseDocs) || s.data(), nowIso);
        if (!r) continue;
        if (r.update.status === "closed") out.closed++;
        else out.reopened++;
        if (out.names.length < 50) out.names.push(`${client.firstName || ""} ${client.lastName || ""}`.trim() + (r.update.status === "closed" ? "" : " (reopened)"));
        if (dryRun) continue;
        const logEntry = { message: r.log, timestamp: nowIso, user: BY };
        batch.update(db.collection("clients").doc(client.id), { ...r.update, communicationLogs: arrayUnion(logEntry) });
        writes++;
      }
    }
    if (writes) await batch.commit();
    // (A client can get both a filed and a closure update: two updates to one doc in a
    // batch are applied in order, which is fine.)
    // A case closed in MyCase leaves billing's queues too: "Existing clients to tag"
    // (needsTagging) and its open MyCase Review items, which nobody needs to work anymore.
    if (!dryRun) {
      for (const s of snaps) {
        if (!s.exists || String(s.data().status || "").toLowerCase() !== "closed") continue;
        out.queuesCleared = (out.queuesCleared || 0) + (await clearClosedCaseQueues(db, s.id, s.data(), nowIso));
      }
    }
  }
  return out;
}

/** Take a closed case off "Existing clients to tag" and close its open MyCase Review items. */
async function clearClosedCaseQueues(db, caseId, caseDoc, nowIso) {
  let n = 0;
  if (caseDoc.needsTagging) {
    await db.collection("mycaseCases").doc(String(caseId)).set({ needsTagging: false, taggingClearedBy: "case closed in MyCase", taggingClearedAt: nowIso }, { merge: true });
    n++;
  }
  const open = await db.collection("mycasePaymentReview").where("caseId", "==", String(caseId)).where("status", "==", "open").get();
  for (const d of open.docs) {
    await d.ref.update({ status: "resolved", resolution: "case_closed", resolvedAt: nowIso, resolvedBy: BY });
    n++;
  }
  return n;
}

module.exports = { closureUpdate, filedUpdate, combinedCase, isFiledName, syncCaseClosures, clearClosedCaseQueues, CLOSED_BY: BY };
