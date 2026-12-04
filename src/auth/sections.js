// src/auth/sections.js
// What a role can reach, section by section (Users & roles → Roles). Each section is
// "none" (hidden), "view" or "edit". Roles live in Firestore (roles/{roleId}); the four
// original roles (Viewer, Billing team, Team lead, Admin) use the defaults below until
// someone edits them. The owner account always has everything.
//
// The database rules (firestore.rules) and the server (functions/index.js) do not read
// sections; they read three switches saved on the role with it (capsOf):
//   writes   – may change billing data (clients, payments, follow-ups, promises, queues)
//   assigns  – may assign tasks to the team (team lead)
//   manages  – may manage people and roles (admin)
//   terminates – may submit and work terminations

export const LEVELS = ["none", "view", "edit"];
export const LEVEL_LABELS = { none: "No access", view: "View", edit: "View & edit" };

// group: where it sits in the menu. viewOnly: nothing to edit there.
export const SECTIONS = [
  { key: "home", label: "Home", help: "Dashboard figures", group: "main", viewOnly: true, paths: ["/dashboard"] },
  { key: "clients", label: "Clients", help: "List and profiles; edit = change plans, notes and promises", group: "main", paths: ["/clients", "/client/"] },
  { key: "tasks", label: "My tasks", help: "Work a team lead assigned", group: "work", paths: ["/my-tasks"] },
  { key: "followups", label: "Follow-ups", group: "work", paths: ["/follow-ups"] },
  { key: "promises", label: "Promised payments", group: "work", paths: ["/promised-payments"] },
  { key: "failed", label: "Failed payments", group: "work", paths: ["/failed-payments"] },
  { key: "initial", label: "Initial payments", group: "work", paths: ["/initial-payments"] },
  { key: "casesetup", label: "Case Setup", help: "New MyCase cases, tagging, links", group: "work", paths: ["/case-setup", "/create-client"] },
  { key: "review", label: "MyCase Review", group: "work", paths: ["/mycase-review"] },
  { key: "dataquality", label: "Data quality", group: "work", paths: ["/data-quality"] },
  { key: "terminations", label: "Terminations", help: "Submit terminations and follow them", group: "work", paths: ["/terminations"] },
  { key: "reports", label: "Reports", group: "insights", viewOnly: true, paths: ["/reports"] },
  { key: "team", label: "Team", help: "Team performance; edit = assign tasks to the team", group: "team", paths: ["/team"] },
  { key: "users", label: "Users & roles", help: "Edit = invite people, change roles", group: "admin", paths: ["/admin"] },
];
export const SECTION_KEYS = SECTIONS.map((s) => s.key);

// Sections whose "edit" means changing billing data (the "writes" switch).
const BILLING = ["clients", "tasks", "followups", "promises", "failed", "initial", "casesetup", "review", "dataquality"];

export const BUILT_IN = ["basic", "editor", "lead", "admin"];
export const OWNER_ROLE = "master";
export const BUILT_IN_LABELS = { basic: "Viewer", editor: "Billing team", lead: "Team lead", admin: "Admin", master: "Owner" };
export const BUILT_IN_HELP = {
  basic: "Sees Home, Clients and Reports. Cannot change anything.",
  editor: "Works the follow-ups, promises, payments, Case Setup and MyCase Review.",
  lead: "Everything the billing team does, plus assigning tasks and team performance.",
  admin: "Everything a team lead does, plus people and roles.",
  master: "Owner account: everything, always.",
};

const all = (level) => Object.fromEntries(SECTION_KEYS.map((k) => [k, level]));
const clamp = (access) => Object.fromEntries(SECTIONS.map((s) => {
  const v = LEVELS.includes(access?.[s.key]) ? access[s.key] : "none";
  return [s.key, s.viewOnly && v === "edit" ? "view" : v];
}));

/** Default access of the original roles (what they could do before roles were editable). */
export function defaultAccess(roleId) {
  if (roleId === OWNER_ROLE) return clamp(all("edit"));
  const viewer = { ...all("none"), home: "view", clients: "view", reports: "view" };
  if (roleId === "basic" || !BUILT_IN.includes(roleId)) return clamp(viewer);
  const billing = { ...viewer, ...Object.fromEntries(BILLING.map((k) => [k, "edit"])), terminations: "edit" };
  if (roleId === "editor") return clamp(billing);
  if (roleId === "lead") return clamp({ ...billing, team: "edit" });
  return clamp({ ...billing, team: "edit", users: "edit" });
}

/** The three switches the database rules and the server read. */
export function capsOf(access) {
  const a = clamp(access);
  return {
    writes: BILLING.some((k) => a[k] === "edit"),
    assigns: a.team === "edit",
    manages: a.users === "edit",
    terminates: a.terminations === "edit",
  };
}

/** A role as stored (roles/{id}) or its defaults: { id, name, description, access, builtIn }. */
export function resolveRole(roleId, stored) {
  const id = String(roleId || "basic");
  if (id === OWNER_ROLE) return { id, name: BUILT_IN_LABELS.master, description: BUILT_IN_HELP.master, access: defaultAccess(id), builtIn: true, locked: true };
  const builtIn = BUILT_IN.includes(id);
  return {
    id,
    name: stored?.name || BUILT_IN_LABELS[id] || id,
    description: stored?.description ?? BUILT_IN_HELP[id] ?? "",
    access: stored?.access ? clamp(stored.access) : defaultAccess(id),
    builtIn,
    edited: !!stored,
  };
}

/** What to save for a role (roles/{id}). */
export function roleDoc({ name, description, access }, by) {
  const a = clamp(access);
  return { name: String(name || "").trim(), description: String(description || "").trim(), access: a, ...capsOf(a), updatedAt: new Date().toISOString(), updatedBy: by || "" };
}

/** A new role's id from its name ("Attorney" → "attorney"). */
export function roleIdFor(name, taken = []) {
  const base = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "role";
  const reserved = new Set([...BUILT_IN, OWNER_ROLE, ...taken]);
  let id = base;
  for (let i = 2; reserved.has(id); i++) id = `${base}-${i}`;
  return id;
}

export function sectionForPath(pathname) {
  const p = String(pathname || "");
  return SECTIONS.find((s) => s.paths.some((x) => (x.endsWith("/") ? p.startsWith(x) : p === x || p.startsWith(`${x}/`)))) || null;
}
