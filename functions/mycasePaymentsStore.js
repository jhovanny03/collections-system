// functions/mycasePaymentsStore.js
// Firestore-backed store for runImport() / runAll(), plus the Case Setup and review actions.

const { computeImport, caseIdFromLink, classifyPayment, planReversal, replayAllocations } = require("./mycasePayments");
const { caseIdsOf } = require("./shared/billing/mycaseOverlay");
const { toMirrorDoc, caseFlags, buildSetupClient, buildIntakeClient, caseTypeFromMyCase, uninvoicedFee, ROLES } = require("./mycaseSync");
const { plansWithNewInvoice, firstPlanFields } = require("./plans");

const REVIEW_COLLECTION = "mycasePaymentReview";
// MyCase payments already dealt with outside the ledger (e.g. both halves of a bounced
// e-check cancelled by the rebuild). The hourly sync skips them.
const HANDLED = "mycaseHandled";
const MIRROR = { cases: "mycaseCases", invoices: "mycaseInvoices", payments: "mycasePayments", clients: "mycaseClients" };
// The payments cursor predates the mirror; keep its document so a deployed importer resumes.
const cursorDoc = (kind = "payments") =>
  kind === "payments" ? "integrations/mycasePayments" : `integrations/mycase_${kind}`;
const BATCH = 400;
// Firestore allows 500 writes per batch; commit at this many.
const WRITE_LIMIT = 450;

async function inChunks(list, size, fn) {
  for (let i = 0; i < list.length; i += size) await fn(list.slice(i, i + size));
}

/** Map of MyCase case ID -> clients on that case (loadClientsByCaseId's shape). */
function groupClientsByCase(clients) {
  const map = new Map();
  for (const c of clients) {
    // A duplicate billing set aside on "Link problems" is never matched to its case.
    if (c.mycaseExcluded) continue;
    // Every case the client follows (main case first): each brings its payments here.
    for (const caseId of caseIdsOf(c)) {
      if (!map.has(caseId)) map.set(caseId, []);
      map.get(caseId).push(c);
    }
  }
  return map;
}

function createFirestoreStore(db) {
  const store = {
    async getCursor(kind) {
      const snap = await db.doc(cursorDoc(kind)).get();
      return snap.exists ? snap.data().cursor || null : null;
    },

    async saveCursor(cursor, kind) {
      await db.doc(cursorDoc(kind)).set({ cursor, updatedAt: new Date().toISOString() }, { merge: true });
    },

    /** Every finished sync run, even one that found nothing new (Home shows its time). */
    async markRun(at = new Date().toISOString()) {
      await db.doc(cursorDoc("payments")).set({ lastRunAt: at }, { merge: true });
    },

    /** Upsert feed rows. merge keeps the computed fields on mycaseCases. */
    async upsertMirror(kind, rows) {
      const col = db.collection(MIRROR[kind]);
      const syncedAt = new Date().toISOString();
      // A deleted invoice is two writes (mirror delete + log): smaller chunks stay under 500.
      await inChunks(rows, kind === "invoices" ? 240 : BATCH, async (chunk) => {
        const batch = db.batch();
        for (const r of chunk) {
          // An invoice deleted in MyCase (the integration's nightly sweep sets deleted_at):
          // drop it from the mirror so it stops counting anywhere, and keep a record of it.
          if (kind === "invoices" && r.deleted_at) {
            batch.delete(col.doc(String(r.id)));
            batch.set(db.collection("mycaseDeletedInvoices").doc(String(r.id)), { ...toMirrorDoc(kind, r), deletedAt: r.deleted_at, removedAt: syncedAt });
            continue;
          }
          batch.set(col.doc(String(r.id)), { ...toMirrorDoc(kind, r), syncedAt }, { merge: true });
        }
        await batch.commit();
      });
    },

    /** Map of MyCase case ID -> clients whose myCaseLink points at that case. */
    /**
     * The client(s) on one MyCase case, as the same Map shape as loadClientsByCaseId but
     * with only that case: Case Setup and MyCase Review actions need one case, and reading
     * all clients for each of them made saving a plan take minutes. Clients are found by
     * mycaseCaseId, which every client carries: rebuilt, linked and MyCase-created ones, and
     * (since 12/02/2026) the app's Create / Edit client save it with the MyCase link.
     */
    async loadClientsForCase(caseId) {
      const id = String(caseId);
      // Its main case, or one of the other cases the client follows (mycaseCaseIds).
      const [main, other] = await Promise.all([
        db.collection("clients").where("mycaseCaseId", "==", id).get(),
        db.collection("clients").where("mycaseCaseIds", "array-contains", id).get(),
      ]);
      const seen = new Set();
      const list = [...main.docs, ...other.docs]
        .filter((d) => (seen.has(d.id) ? false : seen.add(d.id)))
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((c) => !c.mycaseExcluded);
      return list.length ? new Map([[id, list]]) : new Map();
    },

    async loadClientsByCaseId() {
      const all = [];
      (await db.collection("clients").get()).forEach((d) => all.push({ id: d.id, ...d.data() }));
      return groupClientsByCase(all);
    },

    /** Recompute openBalance / needsSetup / trackedClientId. Returns how many need setup. */
    async refreshCases(caseIds, clientsByCaseId) {
      if (!caseIds.length) return 0;
      const invByCase = new Map();
      const push = (inv) => {
        if (!invByCase.has(inv.caseId)) invByCase.set(inv.caseId, []);
        invByCase.get(inv.caseId).push(inv);
      };
      // Payments too, for each case's last payment date (Case Setup filters on it). A
      // payment changes its invoice's paid amount, so a paid case is always touched here.
      const payByCase = new Map();
      const pushPay = (p) => {
        if (!payByCase.has(p.caseId)) payByCase.set(p.caseId, []);
        payByCase.get(p.caseId).push(p);
      };
      if (caseIds.length > 300) {
        // First run or a large catch-up: one scan beats thousands of small queries.
        (await db.collection(MIRROR.invoices).get()).forEach((d) => push(d.data()));
        (await db.collection(MIRROR.payments).select("caseId", "date", "status", "amount").get()).forEach((d) => pushPay(d.data()));
      } else {
        await inChunks(caseIds, 30, async (ids) => {
          (await db.collection(MIRROR.invoices).where("caseId", "in", ids).get()).forEach((d) => push(d.data()));
          (await db.collection(MIRROR.payments).where("caseId", "in", ids).select("caseId", "date", "status", "amount").get())
            .forEach((d) => pushPay(d.data()));
        });
      }
      let flagged = 0;
      await inChunks(caseIds, BATCH, async (ids) => {
        const refs = ids.map((id) => db.collection(MIRROR.cases).doc(id));
        const snaps = await db.getAll(...refs);
        // A case adds up to 3 writes (flags, stage, plan fields); Firestore allows 500 per
        // batch, so commit at 450 instead of trusting 400 cases to stay under it.
        let batch = db.batch();
        let writes = 0;
        for (const s of snaps) {
          if (!s.exists) continue; // invoice for a case the cases feed has not delivered yet
          if (writes + 3 > WRITE_LIMIT) { await batch.commit(); batch = db.batch(); writes = 0; }
          const tracked = clientsByCaseId.get(s.id) || [];
          const flags = caseFlags(s.data(), invByCase.get(s.id) || [], tracked, payByCase.get(s.id) || []);
          if (flags.needsSetup) flagged++;
          batch.set(s.ref, flags, { merge: true });
          writes++;
          // Records created from MyCase follow MyCase: case type (practice area) and, while
          // no plan is set, the flat fee as the total.
          // Stage, case type and fee follow the client's MAIN case only; another case the
          // client follows (mycaseCaseIds) only brings its invoices and payments.
          const only = tracked.length === 1 && caseIdsOf(tracked[0])[0] === s.id ? tracked[0] : null;
          // Where the case is in MyCase (e.g. "Prima Facie Received"), shown on the client.
          if (only) {
            const k = s.data();
            const stage = k.caseStage || null;
            const st = k.status || null;
            if ((only.mycaseStage || null) !== stage || (only.mycaseCaseStatus || null) !== st) {
              batch.update(db.collection("clients").doc(only.id), { mycaseStage: stage, mycaseCaseStatus: st });
              writes++;
            }
          }
          if (only && only.source === "mycase") {
            const upd = {};
            const type = caseTypeFromMyCase(s.data().practiceArea);
            if (type && type !== only.caseType) upd.caseType = type;
            // Paid the whole fee already (often on the initial invoice): no plan needed.
            if (only.awaitingPlan && flags.paidInFull) Object.assign(upd, { awaitingPlan: false, noPlanNeeded: true, noPlanReason: "Paid in full in MyCase", invoiceUpdatedAt: new Date().toISOString(), invoiceUpdatedBy: "MyCase sync" });
            const fee = Number(s.data().flatFee || 0);
            if (only.awaitingPlan && fee > Number(only.invoiceTotal || 0)) {
              upd.invoiceTotal = Math.max(fee, Number(only.initialPaymentAmount || 0));
              upd.mycaseFlatFee = fee;
            }
            if (Object.keys(upd).length) { batch.update(db.collection("clients").doc(only.id), upd); writes++; }
          }
        }
        if (writes) await batch.commit();
      });
      return flagged;
    },

    /**
     * Copy MyCase phone numbers onto Collections clients (field mycasePhones; the team's
     * own fields are never touched): every number of every MyCase person on the client's
     * case. For the people and cases given, or every tracked case with all=true.
     * Returns { clients, withPhone }.
     */
    async refreshPhones({ mycaseClientIds = [], caseIds = [], all: allCases = false } = {}) {
      let all = allCases;
      const byCase = await store.loadClientsByCaseId();
      // A big batch (first run, full re-read) is cheaper as one pass over every case.
      if (mycaseClientIds.length > 2000) all = true;
      const wanted = new Set(all ? [...byCase.keys()] : caseIds.map(String).filter((id) => byCase.has(id)));
      // Cases that include a person whose numbers changed.
      await inChunks([...new Set(mycaseClientIds.map(String))], 30, async (ids) => {
        const snap = await db.collection(MIRROR.cases).where("clientIds", "array-contains-any", ids).select().get();
        snap.forEach((d) => byCase.has(d.id) && wanted.add(d.id));
      });
      // A client on several cases gets ONE list: the union over all its cases (not just the
      // ones touched now), so the last case processed no longer overwrites the others.
      const clientsById = new Map();
      for (const id of wanted) for (const c of byCase.get(id) || []) clientsById.set(c.id, c);
      const caseList = [...new Set([...wanted, ...[...clientsById.values()].flatMap((c) => caseIdsOf(c))])];
      const caseDocs = new Map();
      await inChunks(caseList, 300, async (ids) => {
        (await db.getAll(...ids.map((id) => db.collection(MIRROR.cases).doc(id)))).forEach((s) => s.exists && caseDocs.set(s.id, s.data()));
      });
      const people = new Set();
      caseDocs.forEach((k) => (k.clientIds || []).forEach((id) => people.add(String(id))));
      const phonesByPerson = new Map();
      await inChunks([...people], 300, async (ids) => {
        (await db.getAll(...ids.map((id) => db.collection(MIRROR.clients).doc(id)))).forEach((s) => s.exists && phonesByPerson.set(s.id, s.data().phones || []));
      });
      let updated = 0;
      let withPhone = 0;
      const changed = [];
      for (const c of clientsById.values()) {
        const phones = [...new Set(caseIdsOf(c).flatMap((caseId) => {
          const k = caseDocs.get(caseId);
          return k ? (k.clientIds || []).flatMap((id) => phonesByPerson.get(String(id)) || []) : [];
        }))];
        if (phones.length) withPhone++;
        if (JSON.stringify(c.mycasePhones || []) === JSON.stringify(phones)) continue;
        changed.push({ id: c.id, phones });
      }
      await inChunks(changed, WRITE_LIMIT, async (chunk) => {
        const batch = db.batch();
        for (const { id, phones } of chunk) { batch.update(db.collection("clients").doc(id), { mycasePhones: phones }); updated++; }
        await batch.commit();
      });
      return { clients: updated, withPhone };
    },

    /**
     * Hand-entered clients: keep a copy of every payment MyCase received on their case
     * (all years) in `mycaseReceived`, a field of its own, with what its invoice is for
     * (intake's "IP" invoice = initial, the $150 consultation = other). The app counts
     * these instead of the typed payments (src/billing/mycaseOverlay.js); typed payments
     * are never changed. For the cases given, or every case with all=true.
     * Returns { clients, withPayments }.
     */
    async refreshMyCaseReceived({ caseIds = [], all = false } = {}) {
      const { isHandEntered, isReceived } = require("./shared/billing/mycaseOverlay");
      const { defaultInvoiceRole } = require("./mycaseSync");
      const byCase = await store.loadClientsByCaseId();
      const handCases = [...byCase.keys()].filter((id) => byCase.get(id).some(isHandEntered));
      const wanted = all ? handCases : [...new Set(caseIds.map(String))].filter((id) => byCase.has(id) && byCase.get(id).some(isHandEntered));
      if (!wanted.length) return { clients: 0, withPayments: 0 };
      const paysByCase = new Map();
      const keep = (d) => {
        const p = d.data();
        if (!p.date || !isReceived(p)) return;
        const k = String(p.caseId || "");
        if (!wantedSet.has(k)) return;
        if (!paysByCase.has(k)) paysByCase.set(k, []);
        paysByCase.get(k).push({ id: String(p.id || d.id), date: String(p.date).slice(0, 10), amount: Number(p.amount), invoiceId: p.invoiceId ? String(p.invoiceId) : null });
      };
      const wantedSet = new Set(wanted);
      const roleOf = new Map();
      const keepInv = (d) => {
        const inv = d.data();
        if (wantedSet.has(String(inv.caseId))) roleOf.set(String(inv.id), defaultInvoiceRole(inv));
      };
      const FIELDS = ["id", "caseId", "date", "amount", "status", "type", "invoiceId"];
      if (wanted.length > 300) {
        (await db.collection(MIRROR.payments).select(...FIELDS).get()).forEach(keep);
        (await db.collection(MIRROR.invoices).select("id", "caseId", "description", "total").get()).forEach(keepInv);
      } else {
        await inChunks(wanted, 30, async (ids) => {
          (await db.collection(MIRROR.payments).where("caseId", "in", ids).select(...FIELDS).get()).forEach(keep);
          (await db.collection(MIRROR.invoices).where("caseId", "in", ids).select("id", "caseId", "description", "total").get()).forEach(keepInv);
        });
      }
      paysByCase.forEach((list) => list.forEach((p) => (p.role = (p.invoiceId && roleOf.get(p.invoiceId)) || null)));
      let updated = 0;
      let withPayments = 0;
      await inChunks(wanted, BATCH, async (ids) => {
        const batch = db.batch();
        let writes = 0;
        for (const caseId of ids) {
          const list = (paysByCase.get(caseId) || []).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
          for (const c of byCase.get(caseId).filter(isHandEntered)) {
            if (list.length) withPayments++;
            if (JSON.stringify(c.mycaseReceived || []) === JSON.stringify(list)) continue;
            batch.update(db.collection("clients").doc(c.id), { mycaseReceived: list });
            writes++;
            updated++;
          }
        }
        if (writes) await batch.commit();
      });
      return { clients: updated, withPayments };
    },

    /**
     * New invoices on existing clients, flagged as soon as they appear in MyCase (before
     * any payment): an invoice on a tagged client's case that is not tagged yet becomes a
     * "new_invoice" item on MyCase Review (doc id newinv_<invoiceId>, created once).
     * Billing then says what it is and which service it is for (e.g. a removal defense:
     * its initial invoice and its monthly invoice, which becomes a plan of its own).
     * Open items whose invoice got tagged elsewhere (Case Setup) are closed.
     * Returns { flagged, closed, candidates } (dryRun: nothing written).
     */
    async flagNewInvoices({ caseIds = [], all = false, dryRun = false } = {}) {
      const { isConsultFee, defaultInvoiceRole } = require("./mycaseSync");
      const byCase = await store.loadClientsByCaseId();
      const eligible = (id) => {
        const list = byCase.get(id) || [];
        if (list.length !== 1) return false;
        const c = list[0];
        return !!(c.invoiceRoles && Object.keys(c.invoiceRoles).length) && !(c.rebuild && c.rebuild.status === "needs_tagging") && String(c.status || "active").toLowerCase() !== "closed";
      };
      const wanted = (all ? [...byCase.keys()] : [...new Set(caseIds.map(String))]).filter(eligible);
      const invByCase = new Map();
      await inChunks(wanted, 30, async (ids) => {
        (await db.collection(MIRROR.invoices).where("caseId", "in", ids).get()).forEach((d) => {
          const inv = d.data();
          if (!invByCase.has(inv.caseId)) invByCase.set(inv.caseId, []);
          invByCase.get(inv.caseId).push(inv);
        });
      });
      const candidates = [];
      for (const caseId of wanted) {
        const c = byCase.get(caseId)[0];
        for (const inv of invByCase.get(caseId) || []) {
          if (inv.status === "draft" || !(Number(inv.total) > 0) || isConsultFee(inv) || c.invoiceRoles[String(inv.id)]) continue;
          candidates.push({ c, inv, caseId });
        }
      }
      let flagged = 0;
      await inChunks(candidates, 300, async (chunk) => {
        const refs = chunk.map((x) => db.collection(REVIEW_COLLECTION).doc(`newinv_${x.inv.id}`));
        const snaps = await db.getAll(...refs);
        const batch = db.batch();
        let writes = 0;
        snaps.forEach((s, k) => {
          if (s.exists) return;
          const { c, inv, caseId } = chunk[k];
          flagged++;
          if (dryRun) return;
          batch.set(s.ref, {
            status: "open", reason: "new_invoice", createdAt: new Date().toISOString(),
            caseId, invoiceId: String(inv.id), invoiceNumber: inv.number || "", amount: Number(inv.total || 0), paid: Number(inv.paid || 0),
            invoiceDate: inv.invoiceDate || null, paymentDate: inv.invoiceDate || null, description: inv.description || "",
            suggestedRole: defaultInvoiceRole(inv) || null,
            clientId: c.id, mycaseClientName: `${c.firstName || ""} ${c.lastName || ""}`.trim() || c.name || "",
          });
          writes++;
        });
        if (writes) await batch.commit();
      });
      // Tagged elsewhere since it was flagged: close it.
      let closed = 0;
      const open = await db.collection(REVIEW_COLLECTION).where("reason", "==", "new_invoice").where("status", "==", "open").get();
      for (const d of open.docs) {
        const it = d.data();
        const c = (byCase.get(String(it.caseId)) || [])[0];
        if (!c || !(c.invoiceRoles || {})[String(it.invoiceId)]) continue;
        closed++;
        if (!dryRun) await d.ref.update({ status: "resolved", resolution: "invoice_tagged", resolvedAt: new Date().toISOString(), taggedAs: c.invoiceRoles[String(it.invoiceId)] });
      }
      return { flagged, closed, candidates: candidates.length };
    },

    /** Recompute the prepared figures pages read (functions/portfolioSnapshot.js). */
    async refreshPortfolio() {
      return require("./portfolioSnapshot").refreshPortfolio(db, { by: "MyCase sync" });
    },

    /** Close (or reopen) clients to match their case's status in MyCase. */
    async syncCaseClosures(caseIds, opts = {}) {
      const { syncCaseClosures } = require("./caseClosures");
      return syncCaseClosures(db, { caseIds, clientsByCaseId: await store.loadClientsByCaseId(), ...opts });
    },

    /** Rebuild the "Link problems" list (unlinked records, several records on one case). */
    async refreshLinkIssues() {
      const { refreshLinkIssues } = require("./linkIssues");
      return refreshLinkIssues(db, await store.loadClientsByCaseId());
    },

    /** Create the client for every new intake case flagged autoCreate. Returns how many. */
    async autoCreatePending() {
      const snap = await db.collection(MIRROR.cases).where("autoCreate", "==", true).get();
      if (snap.empty) return 0;
      // One read of the clients serves both lookups: who is on each case, and the unlinked
      // hand-entered records that may already be a case's client (functions/duplicates.js).
      const ctx = await intakeContext(db);
      let created = 0; let held = 0;
      for (const d of snap.docs) {
        // One bad case must not stop the hourly run for the rest.
        try {
          const r = await createIntakeClient(db, d.id, ctx.byCase, ctx.hand);
          if (r.created) created++;
          if (r.reason === "held") held++;
        } catch (e) {
          console.warn(`Auto-create failed for case ${d.id}:`, e && e.message);
        }
      }
      if (held) console.log(`Auto-create: ${held} case(s) held for an existing unlinked record (Case Setup → Link problems).`);
      return created;
    },

    /** Ids (of the given ones) recorded in mycaseHandled. */
    async handledIds(ids) {
      const found = new Set();
      await inChunks(ids.map(String), 300, async (chunk) => {
        const snaps = await db.getAll(...chunk.map((id) => db.collection(HANDLED).doc(id)));
        snaps.forEach((s) => { if (s.exists) found.add(s.id); });
      });
      return found;
    },

    async importPayment(client, payment, opts = {}) {
      const ledgerRef = db.collection("payments").doc(`mycase_${payment.id}`);
      const clientRef = db.collection("clients").doc(client.id);

      return db.runTransaction(async (tx) => {
        const [ledgerSnap, clientSnap] = await Promise.all([tx.get(ledgerRef), tx.get(clientRef)]);
        if (ledgerSnap.exists) return "exists";
        if (!clientSnap.exists) return "no_matching_client";

        // Use the freshest client doc: payments recorded since the clients scan must
        // be reflected in duplicate detection and allocation.
        const fresh = { id: clientSnap.id, ...clientSnap.data() };
        const plan = computeImport(fresh, payment, new Date(), opts);
        if (plan.skip) return plan.skip;

        tx.set(ledgerRef, plan.ledgerDoc);
        const updates = { payments: [...(fresh.payments || []), plan.clientPayment], ...plan.clientUpdates };
        if (plan.clearPromise) updates.paymentPromise = null;
        tx.update(clientRef, updates);

        // Deterministic ids keep allocation rows idempotent too.
        plan.allocationRows.forEach((row, i) => {
          tx.set(db.collection("paymentAllocations").doc(`${plan.ledgerId}_${i}`), row);
        });
        return "imported";
      });
    },

    /**
     * A refund / void / bounced payment from MyCase: remove the counted payment it
     * reverses, delete its ledger row, recompute this client's MyCase allocation rows, and
     * record both ids as handled. Returns "cancelled" or "no_match" (caller sends to review).
     */
    async reversePayment(client, reversal) {
      const clientRef = db.collection("clients").doc(client.id);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(clientRef);
        if (!snap.exists) return "no_match";
        const fresh = { id: snap.id, ...snap.data() };
        const target = planReversal(fresh, reversal);
        if (!target) return "no_match";
        const allocSnap = await tx.get(db.collection("paymentAllocations").where("clientId", "==", client.id));

        const cancelled = fresh.payments[target.index];
        const remaining = fresh.payments.filter((_, i) => i !== target.index);
        const rows = replayAllocations({ ...fresh, payments: remaining });
        const keep = new Set(rows.map((r) => r.id));
        // Only MyCase rows are rebuilt; hand-entered allocation rows are left alone.
        allocSnap.forEach((d) => { if (d.id.startsWith("mycase_") && !keep.has(d.id)) tx.delete(d.ref); });
        rows.forEach((r) => tx.set(db.collection("paymentAllocations").doc(r.id), r.doc));
        tx.delete(db.collection("payments").doc(target.ledgerId));

        const at = new Date().toISOString();
        tx.update(clientRef, {
          payments: remaining,
          reversalsApplied: [...(fresh.reversalsApplied || []), {
            reversalId: String(reversal.id), cancelledPaymentId: target.ledgerId,
            amount: Number(cancelled.amount), paymentDate: cancelled.date,
            reversalDate: reversal.payment_date || null, type: reversal.transaction_type || null, at,
          }],
        });
        const originalId = target.ledgerId.replace(/^mycase_/, "");
        for (const id of [originalId, String(reversal.id)]) {
          tx.set(db.collection(HANDLED).doc(id), { reason: "reversed_pair", clientId: client.id, pair: [originalId, String(reversal.id)], at });
        }
        return "cancelled";
      });
    },

    /** Create-only: a resolved review item must not be reopened by the next run. */
    async addReview(payment, reason) {
      const ref = db.collection(REVIEW_COLLECTION).doc(`${payment.id}_${reason}`);
      try {
        await ref.create({
          status: "open",
          reason,
          paymentId: String(payment.id),
          caseId: payment.case_id ? String(payment.case_id) : null,
          invoiceId: payment.invoice_id ? String(payment.invoice_id) : null,
          mycaseClientName: payment.client_name || null,
          amount: Number(payment.amount),
          paymentDate: payment.payment_date || null,
          transactionType: payment.transaction_type || null,
          invoiceNumber: payment.invoice_number || null,
          raw: payment,
          createdAt: new Date().toISOString(),
        });
      } catch (err) {
        if (err && (err.code === 6 || /ALREADY_EXISTS/.test(String(err.message)))) return false;
        throw err;
      }
      return true;
    },
  };
  return store;
}

/* ------------------------------- Case Setup ------------------------------- */

/** Import a case's mirrored payment history (oldest first) onto one client. */
async function importCaseHistory(db, store, client, payments, caseId = client.mycaseCaseId) {
  const result = { imported: 0, ignored: 0, review: 0 };
  const history = payments
    .filter((p) => p.feed)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));
  const byCase = new Map([[String(caseId), [client]]]);
  for (const p of history) {
    // One failing payment must not abort the rest of the history (a retry is refused once
    // the client exists): it goes to review as "import_failed" and the loop continues.
    try {
      const decision = classifyPayment(p.feed, byCase);
      if (decision.action === "ignore") { result.ignored++; continue; }
      if (decision.action === "review") { await store.addReview(p.feed, decision.reason); result.review++; continue; }
      if (decision.action === "reverse") {
        // History is processed in date order, so the payment being reversed is already in.
        const r = await store.reversePayment(client, p.feed);
        if (r === "cancelled") result.reversed = (result.reversed || 0) + 1;
        else { await store.addReview(p.feed, "refund_or_reversal"); result.review++; }
        continue;
      }
      const outcome = await store.importPayment(client, p.feed, { kind: decision.kind });
      if (outcome === "imported" || outcome === "exists") result.imported++;
      else { await store.addReview(p.feed, outcome); result.review++; }
    } catch (e) {
      console.warn(`Import failed for payment ${p.feed && p.feed.id}:`, e && e.message);
      result.failed = (result.failed || 0) + 1;
      try {
        await store.addReview(p.feed, "import_failed");
        result.review++;
      } catch (e2) {
        console.warn(`Could not queue payment ${p.feed && p.feed.id} for review:`, e2 && e2.message);
      }
    }
  }
  return result;
}

async function caseData(db, caseId) {
  const [inv, pay] = await Promise.all([
    db.collection(MIRROR.invoices).where("caseId", "==", String(caseId)).get(),
    db.collection(MIRROR.payments).where("caseId", "==", String(caseId)).get(),
  ]);
  return { invoices: inv.docs.map((d) => d.data()), payments: pay.docs.map((d) => d.data()) };
}

/**
 * A new intake case: create its client (initial payment only, no plan yet) and import the
 * payments made so far. The record id is fixed per case (mycase_<caseId>), so two runs can
 * never create it twice.
 */
/** The clients read once for a run of auto-creates: byCase, and the unlinked hand records. */
async function intakeContext(db) {
  const { buildHandIndex } = require("./duplicates");
  const all = [];
  (await db.collection("clients").get()).forEach((d) => all.push({ id: d.id, ...d.data() }));
  return { byCase: groupClientsByCase(all), hand: buildHandIndex(all) };
}

async function createIntakeClient(db, caseId, clientsByCaseId, handIndex) {
  const store = createFirestoreStore(db);
  const caseRef = db.collection(MIRROR.cases).doc(String(caseId));
  const caseSnap = await caseRef.get();
  if (!caseSnap.exists) return { created: false, reason: "no_case" };
  if (!clientsByCaseId || !handIndex) {
    const ctx = await intakeContext(db);
    clientsByCaseId = clientsByCaseId || ctx.byCase;
    handIndex = handIndex || ctx.hand;
  }
  const tracked = clientsByCaseId.get(String(caseId)) || [];
  if (tracked.length) {
    await caseRef.set({ autoCreate: false }, { merge: true });
    return { created: false, reason: "already_tracked" };
  }
  // A hand-entered record linked to the MyCase contact page (or carrying only the case
  // title) is not on the case by id, but it is this client: creating a record would make a
  // duplicate. The case waits for billing on Link problems (link, or combine).
  const { findHandRecordsFor, holdFields } = require("./duplicates");
  const hits = await findHandRecordsFor(db, { ...caseSnap.data(), id: String(caseId) }, handIndex);
  if (hits.length) {
    await caseRef.set(holdFields(hits), { merge: true });
    return { created: false, reason: "held", heldForClientId: hits[0].client.id, rule: hits[0].rule };
  }
  const { invoices, payments } = await caseData(db, caseId);
  const clientDoc = buildIntakeClient({ caseDoc: caseSnap.data(), invoices, payments });
  const clientRef = db.collection("clients").doc(`mycase_${caseId}`);
  try {
    await clientRef.create(clientDoc);
  } catch (err) {
    if (err && (err.code === 6 || /ALREADY_EXISTS/.test(String(err.message)))) {
      await caseRef.set({ autoCreate: false }, { merge: true });
      return { created: false, reason: "already_created" };
    }
    throw err;
  }
  await caseRef.set({ trackedClientId: clientRef.id, autoCreate: false, needsSetup: false, needsPlan: true }, { merge: true });
  const result = await importCaseHistory(db, store, { id: clientRef.id, ...clientDoc }, payments);
  return { created: true, clientId: clientRef.id, ...result };
}

/**
 * "Paid in full, no plan needed" on Case Setup's "Waiting for a plan" tab: a client from
 * intake whose fee was billed (and usually paid) in one invoice never gets an installment
 * plan. The record stays as it is (initial payment = the invoice); it just leaves the list.
 * If billing later adds an installment invoice, it can still become the first plan.
 */
async function markNoPlanNeeded(db, { caseId, by }) {
  const caseRef = db.collection(MIRROR.cases).doc(String(caseId));
  const caseSnap = await caseRef.get();
  if (!caseSnap.exists) throw new Error("Case not found in the MyCase mirror.");
  const tracked = (await createFirestoreStore(db).loadClientsForCase(caseId)).get(String(caseId)) || [];
  if (tracked.length !== 1 || !tracked[0].awaitingPlan) throw new Error("This case is not waiting for a plan.");
  const client = tracked[0];
  const invoices = (await db.collection(MIRROR.invoices).where("caseId", "==", String(caseId)).get()).docs.map((d) => d.data());
  const left = uninvoicedFee(caseSnap.data(), invoices);
  if (left > 0) {
    throw new Error(`MyCase's flat fee is $${Number(caseSnap.data().flatFee).toLocaleString()} and $${left.toLocaleString()} of it is not invoiced yet. Add a plan once billing creates the monthly invoice.`);
  }
  const at = new Date().toISOString();
  await db.collection("clients").doc(client.id).update({
    awaitingPlan: false,
    noPlanNeeded: true,
    invoiceUpdatedAt: at,
    invoiceUpdatedBy: by || "Case Setup",
  });
  await caseRef.set({ needsPlan: false }, { merge: true });
  return { clientId: client.id };
}

/** Retry every open review item of a case (after its invoices were tagged). */
async function retryCaseReviews(db, caseId) {
  const open = (await db.collection(REVIEW_COLLECTION).where("caseId", "==", String(caseId)).where("status", "==", "open").get()).docs
    .sort((a, b) => String(a.data().paymentDate).localeCompare(String(b.data().paymentDate)));
  let resolved = 0;
  for (const d of open) if ((await retryReviewItem(db, d.id)).status === "resolved") resolved++;
  return resolved;
}

/**
 * Billing's "Save" on Case Setup. For a new MyCase case it creates the client record; for
 * a client created from intake that is waiting for its plan, it adds the plan to that
 * record. Either way the case's payment history is imported under the invoice tags.
 */
async function setupCase(db, { caseId, roles, plans, by, services = {}, waitingCertification = false, fullDueDates = {} }) {
  const store = createFirestoreStore(db);
  const caseRef = db.collection(MIRROR.cases).doc(String(caseId));
  const caseSnap = await caseRef.get();
  if (!caseSnap.exists) throw new Error("Case not found in the MyCase mirror.");
  const tracked = (await store.loadClientsForCase(caseId)).get(String(caseId)) || [];
  const waiting = tracked.length === 1 && tracked[0].awaitingPlan ? tracked[0] : null;
  if (tracked.length && !waiting) throw new Error("This case already has a Collections record.");

  const { invoices, payments } = await caseData(db, caseId);
  const built = withServices(buildSetupClient({ caseDoc: caseSnap.data(), invoices, roles, plans, payments, by, waitingCertification, fullDueDates }), services);

  let client;
  if (waiting) {
    // Keep the record and the payments already counted; add the plan and the tags.
    // eslint-disable-next-line no-unused-vars
    const { firstName, lastName, mycaseClientNames, payments: _p, createdAt, ...planFields } = built;
    await db.collection("clients").doc(waiting.id).update(planFields);
    client = { ...waiting, ...planFields };
  } else {
    const clientRef = await db.collection("clients").add(built);
    client = { id: clientRef.id, ...built };
  }
  await caseRef.set({ trackedClientId: client.id, needsSetup: false, needsPlan: false, autoCreate: false }, { merge: true });

  const result = { clientId: client.id, ...(await importCaseHistory(db, store, client, payments)) };
  // Payments held while the new invoice was untagged are counted now: close their items.
  if (waiting) result.reviewsSettled = await retryCaseReviews(db, caseId);
  return result;
}

/**
 * Case Setup, "Add to an existing client": the client takes over this MyCase case too
 * (functions/multiCase.js). Its invoices are tagged like a new case; the plans and the
 * initial payment are added to the client, and the case's payment history is imported.
 */
async function addCaseToClient(db, { caseId, clientId, roles, plans, by, fullDueDates = {} }) {
  const { addCaseFields } = require("./multiCase");
  const store = createFirestoreStore(db);
  const caseRef = db.collection(MIRROR.cases).doc(String(caseId));
  const [caseSnap, clientSnap] = await Promise.all([caseRef.get(), db.collection("clients").doc(String(clientId)).get()]);
  if (!caseSnap.exists) throw new Error("Case not found in the MyCase mirror.");
  if (!clientSnap.exists) throw new Error("Client record not found.");
  const tracked = ((await store.loadClientsForCase(caseId)).get(String(caseId)) || []).filter((c) => c.id !== clientSnap.id);
  if (tracked.length) {
    const names = tracked.map((c) => `${c.firstName || ""} ${c.lastName || ""}`.trim()).join(", ");
    throw new Error(`This case already has a Collections record (${names}). Merge that record from the client page instead.`);
  }
  const client = { id: clientSnap.id, ...clientSnap.data() };
  if (String(client.status || "").toLowerCase() === "closed") throw new Error("That client is closed. Reopen it first.");

  const { invoices, payments } = await caseData(db, caseId);
  const built = buildSetupClient({ caseDoc: caseSnap.data(), invoices, roles, plans, payments, by, fullDueDates });
  const at = new Date().toISOString();
  const fields = addCaseFields(client, built, { caseId, caseDoc: caseSnap.data(), by: by || "Case Setup", at });
  const { FieldValue } = require("firebase-admin").firestore;
  await db.collection("clients").doc(client.id).update({
    ...fields,
    communicationLogs: FieldValue.arrayUnion({
      message: `MyCase case added: ${caseSnap.data().name || caseId} (its invoices and payments now count here).`,
      timestamp: at, user: by || "Case Setup",
    }),
  });
  await caseRef.set({ trackedClientId: client.id, needsSetup: false, needsPlan: false, autoCreate: false }, { merge: true });
  const result = { clientId: client.id, ...(await importCaseHistory(db, store, { ...client, ...fields }, payments, caseId)) };
  result.reviewsSettled = await retryCaseReviews(db, caseId);
  await store.refreshCases([String(caseId)], await store.loadClientsForCase(caseId));
  return result;
}

/**
 * "Merge into this client" (client page): a duplicate record that follows another MyCase
 * case of the same person. Its case, invoice tags and plans move to the target client and
 * the case's MyCase payments are imported there. The duplicate is closed (kept for audit,
 * its payments set aside so they are not counted twice) and never matched to MyCase again.
 * Only in the rebuild database: it deletes the duplicate's ledger rows.
 */
async function mergeClientInto(db, { targetId, sourceId, by }) {
  assertRebuildDatabase(db);
  const { addCaseFields } = require("./multiCase");
  if (!targetId || !sourceId || targetId === sourceId) throw new Error("Choose two different client records.");
  const store = createFirestoreStore(db);
  const [tSnap, sSnap] = await Promise.all([db.collection("clients").doc(targetId).get(), db.collection("clients").doc(sourceId).get()]);
  if (!tSnap.exists || !sSnap.exists) throw new Error("Client record not found.");
  const target = { id: tSnap.id, ...tSnap.data() };
  const source = { id: sSnap.id, ...sSnap.data() };
  if (String(target.status || "").toLowerCase() === "closed") throw new Error("This client is closed. Reopen it first.");
  if (source.mergedInto) throw new Error("That record was already merged.");
  const srcCases = caseIdsOf(source);
  if (srcCases.length !== 1) throw new Error(srcCases.length ? "That record follows several MyCase cases; it can't be merged." : "That record has no MyCase case.");
  const caseId = srcCases[0];
  const caseSnap = await db.collection(MIRROR.cases).doc(caseId).get();
  if (!caseSnap.exists) throw new Error("Its MyCase case is not in the mirror yet.");

  const { invoices, payments } = await caseData(db, caseId);
  const live = invoices.filter((i) => i.status !== "draft");
  const roles = {};
  for (const inv of live) if ((source.invoiceRoles || {})[inv.id]) roles[inv.id] = source.invoiceRoles[inv.id];
  const untagged = live.filter((i) => !roles[i.id]);
  if (untagged.length) throw new Error(`Tag invoice ${untagged.map((i) => i.number || i.id).join(", ")} on that record first (Case Setup).`);
  const srcPlans = (source.plans || []).filter((p) => roles[String(p.invoiceId)] === "installment");
  const fullDueDates = {};
  if (source.payInFullDue) for (const inv of live) if (roles[inv.id] === "full") fullDueDates[inv.id] = source.payInFullDue;
  const built = buildSetupClient({
    caseDoc: caseSnap.data(), invoices, roles, payments, by, fullDueDates,
    plans: srcPlans.map((p) => ({ invoiceId: p.invoiceId, monthlyAmount: p.monthlyAmount, startDate: p.startDate })),
  });
  const at = new Date().toISOString();
  const fields = addCaseFields(target, built, { caseId, caseDoc: caseSnap.data(), by: by || "Merge", at, plans: srcPlans });

  // The duplicate's MyCase payments are imported again on the target: free their ledger ids.
  const refs = [];
  for (const col of ["payments", "paymentAllocations"]) {
    (await db.collection(col).where("clientId", "==", source.id).get()).forEach((d) => refs.push(d.ref));
  }
  for (let i = 0; i < refs.length; i += 400) {
    const batch = db.batch();
    refs.slice(i, i + 400).forEach((r) => batch.delete(r));
    await batch.commit();
  }
  const { FieldValue } = require("firebase-admin").firestore;
  const sName = `${source.firstName || ""} ${source.lastName || ""}`.trim();
  const tName = `${target.firstName || ""} ${target.lastName || ""}`.trim();
  const notes = [...(source.communicationLogs || []), ...(source.communicationLog || [])]
    .map((l) => ({ ...l, message: `[from ${sName}] ${l.message || l.note || ""}` }));
  // One batch: a crash between the two updates must not leave two active records on one case.
  const mergeBatch = db.batch();
  mergeBatch.update(db.collection("clients").doc(target.id), {
    ...fields,
    mergedRecords: FieldValue.arrayUnion({ clientId: source.id, name: sName, caseId, at, by: by || "Merge" }),
    communicationLogs: FieldValue.arrayUnion(...notes, {
      message: `Merged ${sName}'s record (MyCase case ${caseSnap.data().name || caseId}) into this client.`,
      timestamp: at, user: by || "Merge",
    }),
  });
  mergeBatch.update(db.collection("clients").doc(source.id), {
    status: "closed", closedAt: at, closedBy: by || "Merge", closedReason: `Merged into ${tName}`,
    mergedInto: target.id, mergedAt: at,
    mycaseExcluded: true, mycaseExcludedReason: `Merged into ${target.id}`,
    mergedPayments: source.payments || [], payments: [],
    communicationLogs: FieldValue.arrayUnion({ message: `Merged into ${tName}: its case, plans and payments are there now.`, timestamp: at, user: by || "Merge" }),
  });
  await mergeBatch.commit();
  await db.collection(MIRROR.cases).doc(caseId).set({ trackedClientId: target.id }, { merge: true });
  const result = { clientId: target.id, caseId, ...(await importCaseHistory(db, store, { ...target, ...fields }, payments, caseId)) };
  result.reviewsSettled = await retryCaseReviews(db, caseId);
  await store.refreshCases([caseId], await store.loadClientsForCase(caseId));
  return result;
}

/**
 * Which service each invoice is for ({ invoiceId: "Removal defense" }): stored on the
 * client as invoiceServices and on that invoice's plan. "Main case" is the default and
 * is not stored.
 */
function withServices(fields, services) {
  const clean = {};
  for (const [inv, svc] of Object.entries(services || {})) if (svc && svc !== "Main case") clean[String(inv)] = String(svc);
  if (!Object.keys(clean).length) return fields;
  return {
    ...fields,
    invoiceServices: { ...(fields.invoiceServices || {}), ...clean },
    ...(Array.isArray(fields.plans) ? { plans: fields.plans.map((p) => (p && clean[String(p.invoiceId)] ? { ...p, service: clean[String(p.invoiceId)] } : p)) } : {}),
  };
}

/* --------------------------- tag & rebuild (existing) --------------------------- */

const REBUILD_DATABASE = "mycase-rebuild";

/**
 * Rebuilding deletes a client's hand-entered ledger rows in the database it runs in.
 * That must only ever happen in the separate rebuild database, never in the original
 * one. The local emulator (FIRESTORE_EMULATOR_HOST) is the only exception, for tests.
 */
function assertRebuildDatabase(db) {
  const id = db.databaseId || "(default)";
  if (id === REBUILD_DATABASE) return;
  if (process.env.FIRESTORE_EMULATOR_HOST) return;
  throw new Error(`Rebuilding is only allowed in the "${REBUILD_DATABASE}" database (this is "${id}").`);
}

/** Replace one client's payments, ledger and allocations with a rebuildClient() result. */
async function writeRebuild(db, clientId, result) {
  assertRebuildDatabase(db);
  const store = createFirestoreStore(db);
  const refsToDelete = [];
  for (const col of ["payments", "paymentAllocations"]) {
    (await db.collection(col).where("clientId", "==", clientId).get()).forEach((d) => refsToDelete.push(d.ref));
  }
  const writes = [
    ...refsToDelete.map((ref) => ({ kind: "delete", ref })),
    ...result.ledger.map((l) => ({ kind: "set", ref: db.collection("payments").doc(l.id), data: l.doc })),
    ...result.allocations.map((a) => ({ kind: "set", ref: db.collection("paymentAllocations").doc(a.id), data: a.doc })),
    ...(result.handled || []).map((h) => ({
      kind: "set", ref: db.collection(HANDLED).doc(h.id),
      data: { reason: h.reason, clientId: h.clientId, at: new Date().toISOString() },
    })),
  ];
  // Deletes are queued before sets, and sets reuse deterministic ids, so a row that is
  // both deleted and rewritten ends up written.
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    for (const w of writes.slice(i, i + 400)) {
      if (w.kind === "delete") batch.delete(w.ref);
      else batch.set(w.ref, w.data);
    }
    await batch.commit();
  }
  const { id, ...doc } = result.client;
  await db.collection("clients").doc(clientId).set(doc);
  for (const r of result.reviews) await store.addReview(r.payment, r.reason);
}

/**
 * Billing tags every invoice of an EXISTING client's case (and enters the amount for any
 * extra installment plan); the client's payment history is rebuilt from the MyCase mirror.
 */
async function retagCase(db, { caseId, roles, plans, by, services = {}, fullDueDates = {} }) {
  assertRebuildDatabase(db);
  const { rebuildClient } = require("./rebuildClient");
  const caseRef = db.collection(MIRROR.cases).doc(String(caseId));
  const caseSnap = await caseRef.get();
  if (!caseSnap.exists) throw new Error("Case not found in the MyCase mirror.");
  const clientId = caseSnap.data().trackedClientId;
  if (!clientId || clientId === "multiple") throw new Error("This case is not linked to exactly one client.");
  const clientSnap = await db.collection("clients").doc(clientId).get();
  if (!clientSnap.exists) throw new Error("Client record not found.");
  // A rebuild starts the client over from ONE case, which would drop the other cases'
  // plans and payments. Their new invoices are tagged on MyCase Review instead.
  if (caseIdsOf(clientSnap.data()).length > 1) {
    throw new Error("This client follows more than one MyCase case, so it can't be rebuilt from one case. Tag new invoices on MyCase Review.");
  }

  const invoices = (await db.collection(MIRROR.invoices).where("caseId", "==", String(caseId)).get()).docs.map((d) => d.data());
  const payments = (await db.collection(MIRROR.payments).where("caseId", "==", String(caseId)).get()).docs
    .map((d) => d.data().feed).filter(Boolean);

  const cleanRoles = {};
  for (const inv of invoices.filter((i) => i.status !== "draft")) {
    const role = roles && roles[inv.id];
    if (!ROLES.includes(role)) throw new Error(`Choose a type for invoice ${inv.number || inv.id}.`);
    cleanRoles[inv.id] = role;
  }

  const result = rebuildClient({
    client: { id: clientId, ...clientSnap.data(), mycaseCaseId: String(caseId) },
    roles: cleanRoles, invoices, payments, extraPlans: plans || [], fullDueDates,
  });
  result.client = withServices(result.client, services);
  result.client.invoiceUpdatedAt = new Date().toISOString();
  result.client.invoiceUpdatedBy = by || "Tagging";
  await writeRebuild(db, clientId, result);
  await caseRef.set({ needsTagging: false }, { merge: true });
  // Close review items the new tags settle, and refresh the case's flags.
  const store = createFirestoreStore(db);
  await retryCaseReviews(db, caseId);
  await store.refreshCases([String(caseId)], await store.loadClientsForCase(caseId));
  return { clientId, ...result.stats };
}

/* ------------------------------ review actions ------------------------------ */

/**
 * Re-run one review item, e.g. after someone fixed the client's myCaseLink.
 * Returns { status: "resolved" | "open", detail }.
 */
async function retryReviewItem(db, reviewId, byEmail = null) {
  const ref = db.collection(REVIEW_COLLECTION).doc(reviewId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Review item not found");
  const item = snap.data();
  if (item.status !== "open") return { status: item.status, detail: "already_handled" };

  const store = createFirestoreStore(db);
  // A new invoice with no payment yet: done once its invoice is tagged (here or in Case Setup).
  if (item.reason === "new_invoice" || !item.raw) {
    const c = ((await store.loadClientsForCase(item.caseId)).get(String(item.caseId)) || [])[0];
    const role = c && (c.invoiceRoles || {})[String(item.invoiceId)];
    if (!role) return { status: "open", detail: "new_invoice" };
    await ref.update({ status: "resolved", resolution: "invoice_tagged", resolvedAt: new Date().toISOString(), resolvedBy: byEmail, taggedAs: role, clientId: c.id });
    return { status: "resolved", detail: "invoice_tagged" };
  }
  const decision = classifyPayment(item.raw, await store.loadClientsForCase(item.caseId));
  if (decision.action === "ignore") {
    // e.g. the invoice was tagged "other": nothing to import, so the item is done.
    await ref.update({ status: "resolved", resolution: `not_counted_${decision.reason}`, resolvedAt: new Date().toISOString(), resolvedBy: byEmail, clientId: decision.client ? decision.client.id : item.clientId || null });
    return { status: "resolved", detail: decision.reason };
  }
  if (decision.action === "reverse") {
    const r = await store.reversePayment(decision.client, item.raw);
    if (r !== "cancelled") return { status: "open", detail: "no_matching_payment_to_reverse" };
    await ref.update({ status: "resolved", resolution: "reversal_applied", resolvedAt: new Date().toISOString(), resolvedBy: byEmail, clientId: decision.client.id });
    return { status: "resolved", detail: "reversal_applied" };
  }
  if (decision.action !== "import") {
    return { status: "open", detail: decision.reason || decision.action };
  }
  const outcome = await store.importPayment(decision.client, item.raw, { kind: decision.kind });
  if (outcome === "imported" || outcome === "exists") {
    await ref.update({
      status: "resolved",
      resolution: outcome === "imported" ? "imported_on_retry" : "already_in_ledger",
      resolvedAt: new Date().toISOString(),
      // For the "Resolved" tab: where the payment went, and as what.
      resolvedBy: byEmail,
      clientId: decision.client.id,
      countedAs: decision.kind,
    });
    return { status: "resolved", detail: outcome };
  }
  return { status: "open", detail: outcome };
}

/**
 * Tag the invoice behind a review item ("untagged_invoice": a payment on an untagged
 * invoice; "new_invoice": a new invoice on an existing client, before any payment) and
 * settle every payment on it.
 * Guardrail: when the client already has an initial invoice or a plan, billing must say
 * which service this invoice is for (`service`), so an additional service's invoice
 * (removal defense, derivative...) is never filed as the main case's by accident.
 */
async function tagReviewItem(db, reviewId, role, byEmail, plan, service = null) {
  if (!ROLES.includes(role)) throw new Error("Unknown invoice type.");
  const snap = await db.collection(REVIEW_COLLECTION).doc(reviewId).get();
  if (!snap.exists) throw new Error("Review item not found");
  const item = snap.data();
  const invoiceId = item.invoiceId || (item.raw && item.raw.invoice_id);
  if (!invoiceId) throw new Error("This payment has no invoice to tag.");
  const clients = (await createFirestoreStore(db).loadClientsForCase(item.caseId)).get(String(item.caseId)) || [];
  if (clients.length !== 1) throw new Error("Could not find exactly one client for this case.");
  const client = clients[0];
  const roles = client.invoiceRoles || {};
  const hasMain = Object.values(roles).some((r) => r === "initial" || r === "installment" || r === "full") || (client.plans || []).length > 0;
  if (role !== "other" && hasMain && !service) {
    throw new Error("This client already has an initial payment or a plan. Choose which service this invoice is for (Main case, Removal defense, Derivative...).");
  }

  const updates = {
    [`invoiceRoles.${invoiceId}`]: role,
    invoiceUpdatedAt: new Date().toISOString(),
    invoiceUpdatedBy: byEmail || "Review",
  };
  if (service) updates[`invoiceServices.${invoiceId}`] = service;
  if (role === "installment") {
    // A new installment invoice is its own plan, with its own monthly amount and start,
    // so its payments count toward it and not toward the existing plan.
    const invSnap = await db.collection(MIRROR.invoices).doc(String(invoiceId)).get();
    if (!invSnap.exists) throw new Error("This invoice is not in the MyCase mirror yet; try again after the next sync.");
    updates.plans = plansWithNewInvoice(client, invSnap.data(), { ...(plan || {}), service });
    if (updates.plans.length === 1) Object.assign(updates, firstPlanFields(client, updates.plans[0]));
  }
  if (role === "full") {
    // Pay in full: this invoice's total is owed once, like the initial payment. A client
    // with no monthly plan becomes a Pay in full client (no plan to wait for).
    const invSnap = await db.collection(MIRROR.invoices).doc(String(invoiceId)).get();
    if (!invSnap.exists) throw new Error("This invoice is not in the MyCase mirror yet; try again after the next sync.");
    const total = Math.round(Number(invSnap.data().total || 0) * 100) / 100;
    const wasCounted = ["initial", "full"].includes(roles[String(invoiceId)]);
    if (!wasCounted) {
      updates.invoiceTotal = Math.round((Number(client.invoiceTotal || 0) + total) * 100) / 100;
      updates.initialPaymentAmount = Math.round((Number(client.initialPaymentAmount || 0) + total) * 100) / 100;
    }
    if (!(client.plans || []).length) {
      Object.assign(updates, { payInFull: true, awaitingPlan: false });
      const due = (plan && plan.startDate) || invSnap.data().dueDate || null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(due || "")) updates.payInFullDue = due;
      if (!client.initialPaymentDate && invSnap.data().invoiceDate) updates.initialPaymentDate = invSnap.data().invoiceDate;
    }
  }
  await db.collection("clients").doc(client.id).update(updates);
  if (updates.awaitingPlan === false) {
    await db.collection(MIRROR.cases).doc(String(item.caseId)).set({ needsPlan: false }, { merge: true });
  }

  // Every payment on this invoice was held as its own review item: settle them all now,
  // oldest first, not just the one that was clicked.
  const siblings = (await db.collection(REVIEW_COLLECTION)
    .where("invoiceId", "==", String(invoiceId)).where("status", "==", "open").get()).docs
    .filter((d) => d.data().reason === "untagged_invoice" && String(d.data().caseId) === String(item.caseId))
    .sort((a, b) => String(a.data().paymentDate).localeCompare(String(b.data().paymentDate)));
  let resolved = 0;
  let clicked = { status: "open", detail: "untagged_invoice" };
  // The "new invoice" item(s) for this invoice are done once it is tagged.
  const at = new Date().toISOString();
  const flagged = (await db.collection(REVIEW_COLLECTION).where("invoiceId", "==", String(invoiceId)).where("status", "==", "open").get()).docs
    .filter((d) => d.data().reason === "new_invoice");
  for (const d of flagged) {
    await d.ref.update({ status: "resolved", resolution: "invoice_tagged", resolvedAt: at, resolvedBy: byEmail || null, taggedAs: role, taggedBy: byEmail || null, service: service || null, clientId: client.id });
  }
  for (const d of siblings) {
    await d.ref.update({ taggedAs: role, taggedBy: byEmail || null, service: service || null });
    const r = await retryReviewItem(db, d.id, byEmail);
    if (r.status === "resolved") resolved++;
    if (d.id === reviewId) clicked = r;
  }
  if (item.reason === "new_invoice") clicked = { status: "resolved", detail: "invoice_tagged" };
  else if (!siblings.some((d) => d.id === reviewId)) clicked = await retryReviewItem(db, reviewId, byEmail);
  // The tag changes what the case owes (e.g. a second initial invoice): refresh its flags
  // now so Initial payments and Case Setup show it without waiting for the next sync.
  const store = createFirestoreStore(db);
  await store.refreshCases([String(item.caseId)], await store.loadClientsForCase(item.caseId));
  return { ...clicked, paymentsSettled: resolved };
}

async function dismissReviewItem(db, reviewId, byEmail) {
  await db.collection(REVIEW_COLLECTION).doc(reviewId).update({
    status: "dismissed",
    resolvedAt: new Date().toISOString(),
    resolvedBy: byEmail || null,
  });
}

module.exports = {
  createFirestoreStore, setupCase, addCaseToClient, mergeClientInto, createIntakeClient, markNoPlanNeeded, retryReviewItem, tagReviewItem, dismissReviewItem,
  retagCase, writeRebuild, assertRebuildDatabase, REBUILD_DATABASE, importCaseHistory, groupClientsByCase,
};
