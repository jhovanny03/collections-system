// src/auth/permissions.js
// One place for who can do what. A person has one role (users/{uid}.role): one of the
// original roles (basic = Viewer, editor = Billing team, lead = Team lead, admin) or a
// role made on Users & roles → Roles. What a role can reach is set per section
// (src/auth/sections.js); roles saved in Firestore (roles/{id}) override the defaults.
// The owner email is always the Owner (master), whatever its stored role says.
import { resolveRole, capsOf, BUILT_IN, BUILT_IN_LABELS, BUILT_IN_HELP, OWNER_ROLE } from "./sections";

export const BYPASS_EMAIL = "jhovanny@rahmanlawpllc.com";

export const ROLES = [...BUILT_IN, OWNER_ROLE];
export const ROLE_LABELS = BUILT_IN_LABELS;
export const ROLE_HELP = BUILT_IN_HELP;

const nx = (s) => String(s || "").trim().toLowerCase();

/** The person's role id (any role, built-in or made on Users & roles). */
export function roleOf(user) {
  if (!user) return null;
  if (nx(user.email) === nx(BYPASS_EMAIL)) return OWNER_ROLE;
  const r = nx(user.role);
  return /^[a-z0-9-]{2,40}$/.test(r) ? r : "basic";
}

/**
 * The person's role with its access. `roles`: the saved roles by id (AuthProvider loads
 * them); without it, the role's defaults (or the access the profile already carries).
 */
export function roleFor(user, roles) {
  const id = roleOf(user);
  if (!id) return null;
  return resolveRole(id, roles ? roles[id] : user && user.roleDoc);
}

/** A role name for display ("Billing team", "Attorney"...). */
export function roleLabel(roleId, roles) {
  return resolveRole(roleId, roles ? roles[roleId] : null).name;
}

export function accessOf(user, roles) {
  const r = roleFor(user, roles);
  return r ? r.access : {};
}
const capsFor = (user, roles) => {
  if (!user) return { writes: false, assigns: false, manages: false, terminates: false };
  return capsOf(accessOf(user, roles));
};

export const canSee = (user, section, roles) => !!user && ["view", "edit"].includes(accessOf(user, roles)[section]);
export const canEdit = (user, section, roles) => !!user && accessOf(user, roles)[section] === "edit";

export const isMaster = (user) => roleOf(user) === OWNER_ROLE;
export const isAdmin = (user) => roleOf(user) === "admin";
export const isEditor = (user) => roleOf(user) === "editor";
export const isBasic = (user) => roleOf(user) === "basic";

/** May change billing data (the billing team and up, or any role with edit on a billing section). */
export const isEditorOrHigher = (user, roles) => capsFor(user, roles).writes;
/** May assign tasks and see the Team section. */
export const isLeadOrHigher = (user, roles) => capsFor(user, roles).assigns;
/** May invite people and manage roles. */
export const canManageUsers = (user, roles) => capsFor(user, roles).manages;

/** The name to show and to record on actions ("who did this"). */
export function displayNameOf(user) {
  if (!user) return "";
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return full || user.name || user.displayName || user.email || "";
}
