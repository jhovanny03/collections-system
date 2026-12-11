// src/tasks/tasks.js
// Task assignment (12/03/2026): a team lead assigns items from the work queues (Case Setup,
// MyCase Review, Data quality) to someone on the billing team. One document per assignment
// in `tasks` (rules: firestore.rules). A task is done by hand, or on its own once the item
// leaves its queue (case set up, review resolved, data-quality issue cleared).
// Pure helpers: what each kind of item is, where it opens, whether it is still waiting,
// and the per-person progress numbers. Tests: tasks.test.js.

export const QUEUES = {
  caseSetup: { label: "Case Setup", to: "/case-setup" },
  mycaseReview: { label: "MyCase Review", to: "/mycase-review" },
  dataQuality: { label: "Data quality", to: "/data-quality" },
};

// source: where the item lives. "doc" kinds read one document; "row" kinds read the
// client's row in the prepared figures (src/data/BookProvider.jsx).
export const KINDS = {
  plan: { queue: "caseSetup", tab: "plan", label: "Welcome call and plan", source: "doc", collection: "mycaseCases", done: "Plan added (left the list)" },
  setup: { queue: "caseSetup", tab: "setup", label: "New MyCase case", source: "doc", collection: "mycaseCases", done: "Set up or removed (left the list)" },
  retag: { queue: "caseSetup", tab: "retag", label: "Existing client to tag", source: "doc", collection: "mycaseCases", done: "Invoices tagged (left the list)" },
  cert: { queue: "caseSetup", tab: "cert", label: "Waiting for certification", source: "doc", collection: "clients", done: "Certification received" },
  link: { queue: "caseSetup", tab: "links", label: "Link problem", source: "doc", collection: "mycaseLinkIssues", done: "Link problem fixed" },
  review: { queue: "mycaseReview", label: "MyCase payment to review", source: "doc", collection: "mycasePaymentReview", done: "Review resolved" },
  dq_amounts: { queue: "dataQuality", tab: "amounts", label: "Monthly amount to confirm", source: "row", done: "Amount confirmed" },
  dq_mycase: { queue: "dataQuality", tab: "mycase", label: "Doesn't match MyCase", source: "row", done: "Now matches MyCase" },
  dq_ended: { queue: "dataQuality", tab: "ended", label: "Plan ended, still owes", source: "row", done: "No longer on the list" },
  dq_services: { queue: "dataQuality", tab: "services", label: "Service without a plan", source: "row", done: "Plan added for the service" },
  dq_closing: { queue: "dataQuality", tab: "closing", label: "Termination & closing", source: "row", done: "Closed or set aside" },
};

const SETUP_FLAG = { plan: "needsPlan", setup: "needsSetup", retag: "needsTagging" };
const isClosed = (r) => String(r?.status || "").toLowerCase() === "closed";

/** One key per item, so an item has at most one open task. */
export const itemKey = (kind, itemId) => `${kind}:${itemId}`;

/**
 * Is the item still waiting in its queue?
 *   doc kinds: src = { exists, data } of the item's document
 *   row kinds: src = { row } (the client's prepared row, or null if it has none)
 * Returns true / false, or null when it cannot tell (nothing loaded).
 */
export function stillInQueue(kind, src) {
  const k = KINDS[kind];
  if (!k || !src) return null;
  if (k.source === "doc") {
    if (src.exists === undefined) return null;
    if (!src.exists) return false;
    const d = src.data || {};
    if (SETUP_FLAG[kind]) return d[SETUP_FLAG[kind]] === true;
    if (kind === "cert") return !!(d.waitingCertification && d.waitingCertification.since);
    if (kind === "link") return true;
    if (kind === "review") return d.status === "open";
    return null;
  }
  const r = src.row;
  if (r === undefined) return null;
  if (!r) return false;
  switch (kind) {
    case "dq_amounts": return !!r.steadyPay;
    case "dq_mycase": return !!r.mycaseCheck && !isClosed(r);
    case "dq_ended": return !!(r.planEnded && r.endedReason);
    case "dq_services": return !!(r.servicesMissingPlan && r.servicesMissingPlan.length) && !isClosed(r);
    case "dq_closing": return !!(r.closeCheck && !r.closeCheck.dismissed) && !isClosed(r);
    default: return null;
  }
}

const q = (s) => encodeURIComponent(String(s || "").trim());

/** Where the item opens (the page reads these parameters). */
export function linkFor(kind, itemId, search = "") {
  const k = KINDS[kind];
  if (!k) return "/dashboard";
  if (k.queue === "caseSetup") return `/case-setup?tab=${k.tab}${search ? `&q=${q(search)}` : ""}&item=${q(itemId)}`;
  if (k.queue === "mycaseReview") return `/mycase-review?item=${q(itemId)}${search ? `&q=${q(search)}` : ""}`;
  return `/data-quality?tab=${k.tab}&focus=${q(itemId)}`;
}

/* ------------------------------ the queues and assignment ------------------------------ */

/**
 * Does an item leave the queue list because it is assigned? Items assigned to someone else
 * do (they are in that person's My tasks and in the section's assignment queue); items
 * assigned to you stay, so you can work them.
 */
export const hiddenFromQueue = (task, uid) => !!task && task.assigneeUid !== uid;

/**
 * Share items out between people as evenly as possible. `load`: uid -> open tasks they
 * already have (counted, so the person with the least work gets the next item).
 * Returns Map uid -> items, in the order of `people`.
 */
export function splitEvenly(items, people, load = {}) {
  const out = new Map(people.map((p) => [p.uid, []]));
  if (!people.length) return out;
  const count = new Map(people.map((p) => [p.uid, Number(load[p.uid] || 0)]));
  for (const it of items) {
    let best = people[0].uid;
    for (const p of people) if (count.get(p.uid) < count.get(best)) best = p.uid;
    out.get(best).push(it);
    count.set(best, count.get(best) + 1);
  }
  return out;
}

/* --------- what a page hands to the assign dialog: { kind, itemId, title, subtitle, link } -------- */

export function caseItem(tab, c) {
  const kind = tab;
  const title = (c.clientNames || []).join(", ") || c.name || `Case ${c.id}`;
  return { kind, itemId: String(c.id), title, subtitle: [c.name !== title ? c.name : "", c.caseNumber ? `#${c.caseNumber}` : ""].filter(Boolean).join(" · "), link: linkFor(kind, c.id, c.caseNumber || (c.clientNames || [])[0] || title) };
}
export function certItem(c) {
  const name = `${c.firstName || ""} ${c.lastName || ""}`.trim() || "(no name)";
  return { kind: "cert", itemId: String(c.id), title: name, subtitle: c.caseTitle || "", link: linkFor("cert", c.id, name) };
}
export function linkIssueItem(i) {
  const title = i.type === "shared" ? i.caseName || `Case ${i.caseId}` : i.clientName || "(no name)";
  const sub = i.type === "shared" ? `${(i.clients || []).length} records on one case` : "Not linked to a MyCase case";
  return { kind: "link", itemId: String(i.id), title, subtitle: sub, link: linkFor("link", i.id, title) };
}
export function reviewItem(it) {
  const title = it.mycaseClientName || `Case ${it.caseId || "?"}`;
  const amt = Number(it.amount || 0);
  const sub = [it.invoiceNumber ? `Invoice ${it.invoiceNumber}` : "", amt ? `${amt < 0 ? "−" : ""}$${Math.abs(amt).toFixed(2)}` : "", it.paymentDate ? String(it.paymentDate).slice(0, 10) : ""].filter(Boolean).join(" · ");
  return { kind: "review", itemId: String(it.id), title, subtitle: sub, link: linkFor("review", it.id, it.mycaseClientName || "") };
}
export function dqItem(kind, r) {
  return { kind, itemId: String(r.id), title: r.name || "(no name)", subtitle: [r.caseType, r.caseTitle].filter(Boolean).join(" · "), link: linkFor(kind, r.id) };
}

/* ------------------------------------ dates ------------------------------------ */

const pad = (n) => String(n).padStart(2, "0");
export const ymdLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Monday 00:00 (local) of the week `d` is in. */
export function weekStart(d = new Date()) {
  const w = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  w.setDate(w.getDate() - ((w.getDay() + 6) % 7));
  return w;
}

export const isOpen = (t) => t.status !== "done";
/** Open and past its due date (due today is not overdue). */
export const isOverdue = (t, today = new Date()) => isOpen(t) && !!t.dueDate && t.dueDate < ymdLocal(today);

/** "due Dec 5", "due today", "3 days overdue". */
export function dueLabel(t, today = new Date()) {
  if (!t.dueDate) return "";
  const td = ymdLocal(today);
  if (t.dueDate === td) return "due today";
  const days = Math.round((new Date(`${td}T12:00:00`) - new Date(`${t.dueDate}T12:00:00`)) / 864e5);
  if (days > 0 && isOpen(t)) return `${days} day${days === 1 ? "" : "s"} overdue`;
  return `due ${new Date(`${t.dueDate}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
}

/** Open tasks first (overdue, then by due date), then done ones (latest first). */
export function sortTasks(list, today = new Date()) {
  return [...list].sort((a, b) => {
    if (isOpen(a) !== isOpen(b)) return isOpen(a) ? -1 : 1;
    if (isOpen(a)) {
      return (isOverdue(b, today) - isOverdue(a, today)) || String(a.dueDate || "9999").localeCompare(String(b.dueDate || "9999")) || String(a.assignedAt || "").localeCompare(String(b.assignedAt || ""));
    }
    return String(b.doneAt || "").localeCompare(String(a.doneAt || ""));
  });
}

/**
 * Per person: assigned, done, open, overdue, done this week.
 * Returns [{ uid, name, email, assigned, done, open, overdue, doneThisWeek, tasks }] sorted
 * by open work (overdue first).
 */
export function progressByPerson(tasks, today = new Date()) {
  const from = weekStart(today).toISOString();
  const people = new Map();
  for (const t of tasks) {
    const uid = t.assigneeUid || "?";
    const p = people.get(uid) || { uid, name: t.assigneeName || t.assigneeEmail || "Unknown", email: t.assigneeEmail || "", assigned: 0, done: 0, open: 0, overdue: 0, doneThisWeek: 0, tasks: [] };
    p.assigned++;
    if (isOpen(t)) {
      p.open++;
      if (isOverdue(t, today)) p.overdue++;
    } else {
      p.done++;
      if (t.doneAt && t.doneAt >= from) p.doneThisWeek++;
    }
    p.tasks.push(t);
    people.set(uid, p);
  }
  return [...people.values()]
    .map((p) => ({ ...p, tasks: sortTasks(p.tasks, today) }))
    .sort((a, b) => b.overdue - a.overdue || b.open - a.open || a.name.localeCompare(b.name));
}
