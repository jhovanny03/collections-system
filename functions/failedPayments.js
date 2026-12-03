// functions/failedPayments.js
// "Failed payments" page (src/pages/FailedPayments.jsx): every charge MyCase tried and
// couldn't make, month by month, grouped by client, and whether they paid later.
// Prepared with the other figures (functions/portfolioSnapshot.js) into
// portfolio/failedPayments; the sidebar badge comes from portfolio/summary.
//
// MyCase only says a payment failed ("error"), not why, and not how it was made. How a try
// was made is a guess shown as such: a note the client typed = they paid online; the 15th
// (installments are due, autopay runs) with no note = likely autopay; else = likely
// charged by the firm.

const DAY = 864e5;
const ymOf = (iso) => String(iso || "").slice(0, 7);
const isFailedCharge = (p) => String(p.status || "").toLowerCase() !== "success" && Number(p.amount) > 0;
const isFailedRefund = (p) => String(p.status || "").toLowerCase() !== "success" && Number(p.amount) < 0;
const isPaid = (p) => String(p.status || "").toLowerCase() === "success" && Number(p.amount) > 0 && !/credit|refund|reject|reversal|chargeback|void/i.test(String(p.type || ""));

/** How a failed try was most likely made: "online" | "auto" | "firm". */
function sourceOf(dateIso, note) {
  if (String(note || "").trim()) return "online";
  return Number(String(dateIso).slice(8, 10)) === 15 ? "auto" : "firm";
}

/** The latest call outcome logged after `fromIso` ("[Follow-Ups • …] note"), or a RingCentral call. */
function contactAfter(client, fromIso) {
  if (!client) return null;
  const from = new Date(`${fromIso}T00:00:00`);
  let best = null;
  for (const log of [...(client.communicationLogs || []), ...(client.communicationLog || [])]) {
    const msg = String(log.message || "");
    if (!msg.startsWith("[Follow-Ups") && !msg.startsWith("Client promised to pay")) continue;
    const at = new Date(log.timestamp && log.timestamp.toDate ? log.timestamp.toDate() : log.timestamp);
    if (isNaN(at) || at < from) continue;
    const m = msg.match(/^\[Follow-Ups(?:\s*•\s*([^\]]*))?\]\s*(.*)$/);
    const outcome = m ? (m[1] || "").split("•").map((s) => s.trim()).filter(Boolean).pop() || "Called" : "Promised to pay";
    if (!best || at > best.atDate) best = { atDate: at, at: at.toISOString(), by: log.user || "", outcome, note: m ? m[2].slice(0, 160) : "" };
  }
  const rc = client.lastContactAt ? new Date(client.lastContactAt.toDate ? client.lastContactAt.toDate() : client.lastContactAt) : null;
  if (rc && !isNaN(rc) && rc >= from && (!best || rc > best.atDate)) best = { atDate: rc, at: rc.toISOString(), by: client.lastContactBy || "", outcome: "Called (RingCentral)", note: "" };
  if (best) delete best.atDate;
  return best;
}

/**
 * The report for the given months (YYYY-MM).
 *   payments: MyCase mirror rows { caseId, date, amount, status, type, notes, clientName }
 *   byCase:   caseId -> { row, client, onListMonths:Set } for clients in Collections
 *   todayIso: today (YYYY-MM-DD)
 */
function failedPaymentsReport(payments, { byCase = new Map(), months = [], todayIso, cases = new Map() } = {}) {
  const paidByCase = new Map();
  for (const p of payments) {
    if (!isPaid(p)) continue;
    const id = String(p.caseId || "");
    if (!paidByCase.has(id)) paidByCase.set(id, []);
    paidByCase.get(id).push({ d: String(p.date).slice(0, 10), a: Number(p.amount) });
  }
  paidByCase.forEach((l) => l.sort((a, b) => a.d.localeCompare(b.d)));

  // Refunds MyCase did send, any month (a failed try can be resent and go through later).
  const sentRefunds = payments
    .filter((p) => String(p.status || "").toLowerCase() === "success" && Number(p.amount) < 0)
    .map((p) => ({ caseId: String(p.caseId || ""), invoiceId: String(p.invoiceId || ""), amount: -Number(p.amount), d: String(p.date).slice(0, 10) }));
  const out = {};
  for (const ym of months) {
    const inMonth = payments.filter((p) => ymOf(p.date) === ym);
    const groups = new Map();
    for (const p of inMonth.filter(isFailedCharge)) {
      const id = String(p.caseId || "");
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(p);
    }
    const clients = [];
    for (const [caseId, list] of groups) {
      const tries = list
        .map((p) => ({ d: String(p.date).slice(0, 10), a: Number(p.amount), note: String(p.notes || "").trim().slice(0, 120), src: sourceOf(p.date, p.notes) }))
        .sort((a, b) => a.d.localeCompare(b.d));
      const first = tries[0].d;
      const last = tries[tries.length - 1].d;
      const after = (paidByCase.get(caseId) || []).filter((x) => x.d >= last && x.d <= todayIso);
      const paid = after.length ? { d: after[0].d, a: after.reduce((t, x) => t + x.a, 0) } : null;
      const info = byCase.get(caseId) || null;
      const row = info && info.row;
      const kase = cases.get(caseId) || {};
      const method = list.some((p) => /ach|bank|check/i.test(String(p.type || ""))) ? "ACH" : "Card";
      clients.push({
        caseId,
        clientId: row ? row.id : null,
        name: row ? row.name : (list[0].clientName || (kase.clientNames || [])[0] || kase.name || `Case ${caseId}`),
        caseType: row ? row.caseType || "" : kase.practiceArea || "",
        phone: row ? (row.phones || [])[0] || "" : "",
        owes: row ? Math.round(Number(row.amountDue || 0) * 100) / 100 : null,
        inApp: !!row,
        onList: !!(info && info.onListMonths && info.onListMonths.has(ym)),
        method,
        tries,
        first,
        last,
        failedAmt: tries.reduce((t, x) => t + x.a, 0),
        lastSrc: tries[tries.length - 1].src,
        paid,
        daysToPay: paid ? Math.max(0, Math.round((new Date(`${paid.d}T12:00:00`) - new Date(`${last}T12:00:00`)) / DAY)) : null,
        contact: info ? contactAfter(info.client, first) : null,
        status: paid ? "recovered" : "open",
      });
    }
    clients.sort((a, b) => b.last.localeCompare(a.last) || b.tries.length - a.tries.length);

    // Refunds MyCase couldn't send (for billing), grouped by case. MyCase records every
    // retry of a refund as its own failed payment, so one refund retried 7 times is 7 rows:
    // a refund is one (invoice, amount) and is counted once, with its tries apart. A refund
    // that went through later (a successful refund of the same amount on the same invoice,
    // on or after the failed try) is no longer owed and is left out.
    const refunds = new Map();
    const pending = new Map(); // caseId|invoiceId|amount -> { tries, last }
    for (const p of inMonth.filter(isFailedRefund)) {
      const k = `${p.caseId || ""}|${p.invoiceId || ""}|${-Number(p.amount)}`;
      const e = pending.get(k) || { p, tries: 0, last: "" };
      e.tries++;
      if (String(p.date).slice(0, 10) > e.last) e.last = String(p.date).slice(0, 10);
      pending.set(k, e);
    }
    for (const e of pending.values()) {
      const { p } = e;
      const amount = -Number(p.amount);
      const sentLater = sentRefunds.some((s) => s.caseId === String(p.caseId || "") && s.invoiceId === String(p.invoiceId || "") && Math.abs(s.amount - amount) < 0.005 && s.d >= String(p.date).slice(0, 10));
      if (sentLater) continue;
      const id = String(p.caseId || "");
      const info = byCase.get(id);
      const r = refunds.get(id) || { caseId: id, clientId: info && info.row ? info.row.id : null, name: info && info.row ? info.row.name : p.clientName || `Case ${id}`, tries: 0, count: 0, amount: 0, last: "" };
      r.tries += e.tries;
      r.count += 1;
      r.amount += amount;
      if (e.last > r.last) r.last = e.last;
      refunds.set(id, r);
    }

    // Day by day: failed tries, and how many of those clients paid later.
    const [y, m] = ym.split("-").map(Number);
    const daysIn = new Date(y, m, 0).getDate();
    const days = [];
    for (let d = 1; d <= daysIn; d++) {
      const iso = `${ym}-${String(d).padStart(2, "0")}`;
      let failed = 0, recovered = 0, amount = 0;
      for (const c of clients) {
        const n = c.tries.filter((t) => t.d === iso).length;
        if (!n) continue;
        failed += n;
        amount += c.tries.filter((t) => t.d === iso).reduce((t, x) => t + x.a, 0);
        if (c.paid) recovered += n;
      }
      days.push({ iso, d, failed, recovered, amount });
    }
    const bySource = { auto: 0, online: 0, firm: 0 };
    clients.forEach((c) => c.tries.forEach((t) => bySource[t.src]++));
    const rec = clients.filter((c) => c.paid);
    const open = clients.filter((c) => !c.paid);
    const attempts = clients.reduce((t, c) => t + c.tries.length, 0);
    const busiest = days.slice().sort((a, b) => b.failed - a.failed).slice(0, 2);
    out[ym] = {
      k: {
        clients: clients.length,
        attempts,
        failedAmt: clients.reduce((t, c) => t + c.failedAmt, 0),
        recovered: rec.length,
        recoveredAmt: rec.reduce((t, c) => t + c.paid.a, 0),
        open: open.length,
        openOwes: open.reduce((t, c) => t + (c.owes || 0), 0),
        repeat: clients.filter((c) => c.tries.length > 1).length,
        avgDays: rec.length ? Math.round((rec.reduce((t, c) => t + c.daysToPay, 0) / rec.length) * 10) / 10 : null,
        card: clients.filter((c) => c.method === "Card").length,
        ach: clients.filter((c) => c.method === "ACH").length,
        notInApp: clients.filter((c) => !c.inApp).length,
        notContacted: open.filter((c) => c.inApp && !c.contact).length,
        busiest: busiest.map((d) => ({ d: d.d, failed: d.failed })),
        busiestShare: attempts ? Math.round((busiest.reduce((t, d) => t + d.failed, 0) / attempts) * 100) : 0,
        bySource,
      },
      days,
      clients,
      refunds: [...refunds.values()].sort((a, b) => b.amount - a.amount),
    };
  }
  return out;
}

module.exports = { sourceOf, contactAfter, failedPaymentsReport, isFailedCharge, isFailedRefund };
