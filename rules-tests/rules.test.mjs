// Tests for ../firestore.rules against the Firestore emulator. Run: npm test
import { test, before, after, beforeEach } from "node:test";
import fs from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, arrayUnion, collection, query, where, deleteField } from "firebase/firestore";

const OWNER = "jhovanny@rahmanlawpllc.com";
let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-collections-rules",
    firestore: { rules: fs.readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"), host: "127.0.0.1", port: 8088 },
  });
});
after(async () => { await env.cleanup(); });

// Profiles as the app stores them (users/{uid}.role).
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const users = {
      viewer: { email: "viewer@rahmanlawpllc.com", role: "basic" },
      billing: { email: "billing@rahmanlawpllc.com", role: "editor" },
      lead: { email: "lead@rahmanlawpllc.com", role: "lead" },
      admin: { email: "admin@rahmanlawpllc.com", role: "admin" },
      owner: { email: OWNER, role: "master" },
      gone: { email: "gone@rahmanlawpllc.com", role: "editor", disabled: true },
      norole: { email: "norole@rahmanlawpllc.com", name: "Old profile" },
    };
    for (const [uid, data] of Object.entries(users)) await setDoc(doc(db, "users", uid), data);
    await setDoc(doc(db, "clients", "c1"), { firstName: "Ana", communicationLogs: [] });
    await setDoc(doc(db, "followUpsCohorts", "2026-11", "items", "i1"), { status: "" });
    // Tasks a lead assigned: one to billing, one to someone else.
    const task = (assigneeUid) => ({ kind: "setup", queue: "caseSetup", itemId: "123", itemKey: "setup:123", title: "Ana", assigneeUid, assigneeName: assigneeUid, assignedByUid: "lead", assignedByName: "Lead", assignedAt: "2026-12-03T10:00:00.000Z", dueDate: "2026-12-05", note: "", status: "open" });
    await setDoc(doc(db, "tasks", "mine"), task("billing"));
    await setDoc(doc(db, "tasks", "theirs"), task("billing2"));
    await setDoc(doc(db, "tasks", "theirsDone"), { ...task("billing2"), status: "done", doneAt: "2026-12-03T12:00:00.000Z" });
  });
});

const as = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).firestore();
const viewer = () => as("viewer", "viewer@rahmanlawpllc.com");
const billing = () => as("billing", "billing@rahmanlawpllc.com");
const lead = () => as("lead", "lead@rahmanlawpllc.com");
const admin = () => as("admin", "admin@rahmanlawpllc.com");
const owner = () => as("owner", OWNER);

/* ------------------------------- who gets in ------------------------------- */
test("signed-out visitors read nothing", async () => {
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "clients", "c1")));
});
test("a personal Google account reads nothing, even with a profile it wrote", async () => {
  const db = as("stranger", "someone@gmail.com");
  await assertFails(getDoc(doc(db, "clients", "c1")));
  await assertFails(getDoc(doc(db, "users", "viewer")));
  await assertFails(setDoc(doc(db, "users", "stranger"), { email: "someone@gmail.com", role: "basic" }));
});
test("a look-alike domain is refused", async () => {
  await assertFails(getDoc(doc(as("x", "x@rahmanlawpllc.com.evil.com"), "clients", "c1")));
  await assertFails(getDoc(doc(as("y", "y@notrahmanlawpllc.com"), "clients", "c1")));
});
test("an unverified firm email is refused", async () => {
  await assertFails(getDoc(doc(as("u", "u@rahmanlawpllc.com", false), "clients", "c1")));
});
test("a disabled account reads and writes nothing", async () => {
  const db = as("gone", "gone@rahmanlawpllc.com");
  await assertFails(getDoc(doc(db, "clients", "c1")));
  await assertFails(updateDoc(doc(db, "clients", "c1"), { firstName: "X" }));
});

/* --------------------------------- viewers --------------------------------- */
test("viewers read clients, follow-ups and the user list", async () => {
  await assertSucceeds(getDoc(doc(viewer(), "clients", "c1")));
  await assertSucceeds(getDoc(doc(viewer(), "followUpsCohorts", "2026-11", "items", "i1")));
  await assertSucceeds(getDoc(doc(viewer(), "users", "admin")));
});
test("viewers cannot change clients, payments or follow-ups", async () => {
  await assertFails(updateDoc(doc(viewer(), "clients", "c1"), { communicationLogs: arrayUnion({ message: "x" }) }));
  await assertFails(setDoc(doc(viewer(), "payments", "p1"), { amount: 1 }));
  await assertFails(updateDoc(doc(viewer(), "followUpsCohorts", "2026-11", "items", "i1"), { status: "Paid" }));
});
test("viewers edit their own name, phone and photo (Onboarding, Profile)", async () => {
  await assertSucceeds(setDoc(doc(viewer(), "users", "viewer"), { name: "V", phone: "1", onboardingCompleted: true }, { merge: true }));
  await assertSucceeds(updateDoc(doc(viewer(), "users", "viewer"), { name: "V2", profileImageURL: "https://firebasestorage.googleapis.com/v0/b/collectionsapp-7d351.appspot.com/o/profile-images%2Fviewer?alt=media&token=t" }));
  await assertSucceeds(updateDoc(doc(viewer(), "users", "viewer"), { profileImageURL: "https://lh3.googleusercontent.com/a/abc=s96-c" }));
  await assertSucceeds(updateDoc(doc(viewer(), "users", "viewer"), { profileImageURL: "" }));
});
test("a profile photo must come from the app's Storage or Google", async () => {
  await assertFails(updateDoc(doc(viewer(), "users", "viewer"), { profileImageURL: "x" }));
  await assertFails(updateDoc(doc(viewer(), "users", "viewer"), { profileImageURL: "https://evil.example/p.png" }));
  await assertFails(updateDoc(doc(viewer(), "users", "viewer"), { profileImageURL: "javascript:alert(1)" }));
  await assertFails(updateDoc(doc(viewer(), "users", "viewer"), { profileImageURL: "https://firebasestorage.googleapis.com.evil.example/x" }));
});
test("nobody raises their own role or re-enables themselves", async () => {
  await assertFails(updateDoc(doc(viewer(), "users", "viewer"), { role: "admin" }));
  await assertFails(updateDoc(doc(billing(), "users", "billing"), { role: "admin" }));
  await assertFails(updateDoc(doc(lead(), "users", "lead"), { role: "master" }));
  await assertFails(updateDoc(doc(viewer(), "users", "viewer"), { email: "x@rahmanlawpllc.com" }));
});
test("viewers and billing cannot change other people", async () => {
  await assertFails(updateDoc(doc(viewer(), "users", "billing"), { name: "X" }));
  await assertFails(updateDoc(doc(billing(), "users", "viewer"), { role: "editor" }));
  await assertFails(deleteDoc(doc(billing(), "users", "viewer")));
});

/* ------------------------------ first sign-in ------------------------------ */
test("first sign-in creates your own profile as a Viewer only", async () => {
  const db = as("newbie", "newbie@rahmanlawpllc.com");
  await assertFails(setDoc(doc(db, "users", "newbie"), { email: "newbie@rahmanlawpllc.com", role: "admin" }));
  await assertFails(setDoc(doc(db, "users", "someoneelse"), { email: "newbie@rahmanlawpllc.com", role: "basic" }));
  await assertSucceeds(setDoc(doc(db, "users", "newbie"), { email: "newbie@rahmanlawpllc.com", role: "basic", firstName: "", lastName: "" }));
});
test("first sign-in stores your own sign-in email, not someone else's", async () => {
  const db = as("newbie", "newbie@rahmanlawpllc.com");
  await assertFails(setDoc(doc(db, "users", "newbie"), { email: OWNER, role: "basic" }));
  await assertFails(setDoc(doc(db, "users", "newbie"), { email: "admin@rahmanlawpllc.com", role: "basic" }));
  await assertSucceeds(setDoc(doc(db, "users", "newbie"), { role: "basic" }));
});
test("the owner's first sign-in creates a master profile", async () => {
  await env.withSecurityRulesDisabled((ctx) => deleteDoc(doc(ctx.firestore(), "users", "owner")));
  await assertSucceeds(setDoc(doc(owner(), "users", "owner"), { email: OWNER, role: "master" }));
});
test("an old profile with no role gets Viewer, not more", async () => {
  const db = as("norole", "norole@rahmanlawpllc.com");
  await assertFails(setDoc(doc(db, "users", "norole"), { role: "editor" }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, "users", "norole"), { role: "basic" }, { merge: true }));
});

/* ------------------------------- billing team ------------------------------ */
test("billing and leads write clients, promises and follow-ups", async () => {
  for (const db of [billing(), lead()]) {
    await assertSucceeds(updateDoc(doc(db, "clients", "c1"), { communicationLogs: arrayUnion({ message: "Called" }) }));
    await assertSucceeds(setDoc(doc(db, "paymentPromises", "pp1"), { amount: 500 }));
    await assertSucceeds(updateDoc(doc(db, "followUpsCohorts", "2026-11", "items", "i1"), { status: "Promise" }));
    await assertSucceeds(setDoc(doc(db, "clients", "new1"), { firstName: "New" }));
  }
});

// Collections only the Cloud Functions write (Admin SDK): read-only for every role.
const SERVER_ONLY = ["mycaseCases", "mycaseInvoices", "mycasePayments", "mycaseClients", "mycasePaymentReview", "mycaseHandled", "mycaseLinkIssues", "payments", "paymentAllocations", "portfolio", "portfolioRows", "portfolioHealth", "integrations", "ringcentralCalls", "agingSnapshots", "briefingNotes", "closeChecks"];
const seedServerOnly = () => env.withSecurityRulesDisabled(async (ctx) => {
  for (const c of SERVER_ONLY) await setDoc(doc(ctx.firestore(), c, "x1"), { needsTagging: true, status: "open" });
});
test("billing and leads cannot write the collections only the server writes", async () => {
  await seedServerOnly();
  for (const db of [billing(), lead(), admin()]) {
    for (const c of SERVER_ONLY) {
      await assertFails(setDoc(doc(db, c, "new1"), { amount: 500 }));
      await assertFails(updateDoc(doc(db, c, "x1"), { needsTagging: false }));
      await assertFails(deleteDoc(doc(db, c, "x1")));
    }
  }
});
test("an editor cannot write mycaseHandled, integrations, mycasePaymentReview or portfolio", async () => {
  await seedServerOnly();
  const db = billing();
  await assertFails(setDoc(doc(db, "mycaseHandled", "p_123"), { handled: true }));
  await assertFails(setDoc(doc(db, "integrations", "mycasePayments"), { lastSyncAt: "2026-12-10" }));
  await assertFails(updateDoc(doc(db, "mycasePaymentReview", "x1"), { status: "dismissed" }));
  await assertFails(setDoc(doc(db, "portfolio", "summary"), { total: 0 }));
  await assertFails(updateDoc(doc(db, "mycaseCases", "x1"), { needsTagging: true }));
  await assertFails(setDoc(doc(db, "payments", "p1"), { amount: 500 }));
});
test("everyone in the firm still reads the server-written collections", async () => {
  await seedServerOnly();
  for (const c of SERVER_ONLY) await assertSucceeds(getDoc(doc(viewer(), c, "x1")));
});

/* ----------------------------- removed people ------------------------------ */
const blockEmail = (email) => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "blockedEmails", email), { at: "2026-12-10", by: OWNER }));
test("a removed person who signs in again (new uid) reads and writes nothing", async () => {
  await blockEmail("removed@rahmanlawpllc.com");
  const db = as("newuid", "removed@rahmanlawpllc.com");
  await assertFails(setDoc(doc(db, "users", "newuid"), { email: "removed@rahmanlawpllc.com", role: "basic" }));
  await assertFails(getDoc(doc(db, "clients", "c1")));
  await assertFails(getDoc(doc(db, "users", "viewer")));
});
test("a removed person whose profile is still there is shut out too", async () => {
  await blockEmail("billing@rahmanlawpllc.com");
  await assertFails(getDoc(doc(billing(), "clients", "c1")));
  await assertFails(updateDoc(doc(billing(), "clients", "c1"), { firstName: "X" }));
  await assertSucceeds(getDoc(doc(viewer(), "clients", "c1")));
});
test("the removed list: admins read it, nobody writes it from the app", async () => {
  await blockEmail("removed@rahmanlawpllc.com");
  await assertSucceeds(getDoc(doc(admin(), "blockedEmails", "removed@rahmanlawpllc.com")));
  await assertFails(getDoc(doc(billing(), "blockedEmails", "removed@rahmanlawpllc.com")));
  await assertFails(getDoc(doc(viewer(), "blockedEmails", "removed@rahmanlawpllc.com")));
  await assertFails(setDoc(doc(admin(), "blockedEmails", "x@rahmanlawpllc.com"), { at: "x" }));
  await assertFails(deleteDoc(doc(admin(), "blockedEmails", "removed@rahmanlawpllc.com")));
  await assertFails(deleteDoc(doc(owner(), "blockedEmails", "removed@rahmanlawpllc.com")));
});

/* ---------------------------------- tasks ---------------------------------- */
const newTask = (by, assigneeUid = "billing") => ({ kind: "review", queue: "mycaseReview", itemId: "r1", itemKey: "review:r1", title: "Bo", assigneeUid, assigneeName: "B", assignedByUid: by, assignedByName: by, assignedAt: "2026-12-03T10:00:00.000Z", dueDate: "", note: "", status: "open" });
const done = { status: "done", doneAt: "2026-12-03T12:00:00.000Z", doneBy: "B", doneByUid: "billing", doneHow: "manual", doneReason: "Marked done" };

test("billing sees every open task (to keep assigned items out of their queues), not teammates' done ones", async () => {
  await assertSucceeds(getDoc(doc(billing(), "tasks", "mine")));
  await assertSucceeds(getDoc(doc(billing(), "tasks", "theirs")));
  await assertFails(getDoc(doc(billing(), "tasks", "theirsDone")));
  await assertSucceeds(getDocs(query(collection(billing(), "tasks"), where("assigneeUid", "==", "billing"), where("status", "==", "open"))));
  await assertSucceeds(getDocs(query(collection(billing(), "tasks"), where("status", "==", "open"))));
  await assertFails(getDocs(collection(billing(), "tasks")));
});
test("billing marks their own task done and reopens it, nothing more", async () => {
  await assertSucceeds(updateDoc(doc(billing(), "tasks", "mine"), done));
  await assertSucceeds(updateDoc(doc(billing(), "tasks", "mine"), { status: "open", doneAt: deleteField(), doneBy: deleteField(), doneByUid: deleteField(), doneHow: deleteField(), doneReason: deleteField() }));
  await assertFails(updateDoc(doc(billing(), "tasks", "mine"), { assigneeUid: "billing2" }));
  await assertFails(updateDoc(doc(billing(), "tasks", "mine"), { dueDate: "2027-01-01" }));
  await assertFails(updateDoc(doc(billing(), "tasks", "mine"), { status: "whatever" }));
  await assertFails(updateDoc(doc(billing(), "tasks", "theirs"), done));
});
test("billing cannot create, assign or remove tasks", async () => {
  await assertFails(setDoc(doc(billing(), "tasks", "n1"), newTask("billing")));
  await assertFails(deleteDoc(doc(billing(), "tasks", "mine")));
});
test("viewers and disabled accounts get no tasks", async () => {
  await assertFails(getDoc(doc(viewer(), "tasks", "mine")));
  await assertFails(setDoc(doc(viewer(), "tasks", "n1"), newTask("viewer")));
  const gone = as("gone", "gone@rahmanlawpllc.com");
  await assertFails(getDoc(doc(gone, "tasks", "mine")));
});
test("leads, admins and the owner see, assign, move and remove every task", async () => {
  for (const [uid, db] of [["lead", lead()], ["admin", admin()], ["owner", owner()]]) {
    await assertSucceeds(getDocs(collection(db, "tasks")));
    await assertSucceeds(setDoc(doc(db, "tasks", `n_${uid}`), newTask(uid)));
    await assertSucceeds(updateDoc(doc(db, "tasks", `n_${uid}`), { assigneeUid: "billing2", assignedByUid: uid, dueDate: "2026-12-10" }));
    await assertSucceeds(updateDoc(doc(db, "tasks", `n_${uid}`), done));
    await assertSucceeds(deleteDoc(doc(db, "tasks", `n_${uid}`)));
  }
});
test("a lead cannot create a task in someone else's name", async () => {
  await assertFails(setDoc(doc(lead(), "tasks", "n1"), newTask("admin")));
  await assertFails(setDoc(doc(lead(), "tasks", "n2"), { ...newTask("lead"), status: "done" }));
});

/* ------------------------------ admins / owner ----------------------------- */
test("admins set other people's roles (up to admin) and disable them", async () => {
  await assertSucceeds(updateDoc(doc(admin(), "users", "viewer"), { role: "editor", name: "V" }));
  await assertSucceeds(updateDoc(doc(admin(), "users", "billing"), { disabled: true }));
  await assertSucceeds(updateDoc(doc(admin(), "users", "lead"), { role: "admin" }));
});
test("admins cannot make a master or touch the owner", async () => {
  await assertFails(updateDoc(doc(admin(), "users", "viewer"), { role: "master" }));
  await assertFails(updateDoc(doc(admin(), "users", "owner"), { role: "basic" }));
  await assertFails(updateDoc(doc(admin(), "users", "owner"), { disabled: true }));
  await assertFails(updateDoc(doc(admin(), "users", "viewer"), { role: "superuser" }));
});
test("the owner can do anything with users, even if their stored role was changed", async () => {
  await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), "users", "owner"), { role: "basic", disabled: true }));
  await assertSucceeds(getDoc(doc(owner(), "clients", "c1")));
  await assertSucceeds(updateDoc(doc(owner(), "users", "admin"), { role: "master" }));
  await assertSucceeds(updateDoc(doc(owner(), "clients", "c1"), { firstName: "Ana M" }));
});

/* ------------------------------ roles made in the app ----------------------------- */
// Users & roles → Roles saves roles/{id} with switches (src/auth/sections.js capsOf).
const seedRoles = () => env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, "roles", "attorney"), { name: "Attorney", access: { clients: "view", terminations: "edit" }, writes: false, assigns: false, manages: false, terminates: true });
  await setDoc(doc(db, "roles", "collector"), { name: "Collector", access: { followups: "edit" }, writes: true, assigns: false, manages: false });
  await setDoc(doc(db, "roles", "editor"), { name: "Billing team", access: { clients: "view" }, writes: false, assigns: false, manages: false });
  await setDoc(doc(db, "users", "atty"), { email: "atty@rahmanlawpllc.com", role: "attorney" });
  await setDoc(doc(db, "users", "coll"), { email: "coll@rahmanlawpllc.com", role: "collector" });
});
const atty = () => as("atty", "atty@rahmanlawpllc.com");
const coll = () => as("coll", "coll@rahmanlawpllc.com");

test("a custom role with no billing edit reads but does not write billing data", async () => {
  await seedRoles();
  await assertSucceeds(getDoc(doc(atty(), "clients", "c1")));
  await assertFails(updateDoc(doc(atty(), "clients", "c1"), { firstName: "X" }));
  await assertFails(getDocs(collection(atty(), "tasks")));
});
test("a custom role with billing edit writes billing data, not users, roles or tasks", async () => {
  await seedRoles();
  await assertSucceeds(updateDoc(doc(coll(), "clients", "c1"), { firstName: "Ana C" }));
  await assertFails(updateDoc(doc(coll(), "users", "viewer"), { role: "editor" }));
  await assertFails(setDoc(doc(coll(), "roles", "collector"), { name: "Boss", access: {}, manages: true }));
  await assertFails(setDoc(doc(coll(), "tasks", "t9"), { assigneeUid: "coll", assignedByUid: "coll", status: "open" }));
});
test("a saved original role overrides its old meaning (billing team made read only)", async () => {
  await seedRoles();
  await assertFails(updateDoc(doc(billing(), "clients", "c1"), { firstName: "X" }));
  await assertSucceeds(updateDoc(doc(lead(), "clients", "c1"), { firstName: "Ana L" }));
});
test("admins make, change and delete roles; nobody saves the Owner role", async () => {
  await assertSucceeds(setDoc(doc(admin(), "roles", "attorney"), { name: "Attorney", access: { clients: "view" }, writes: false }));
  await assertSucceeds(updateDoc(doc(admin(), "roles", "attorney"), { name: "Attorneys" }));
  await assertFails(setDoc(doc(admin(), "roles", "master"), { name: "Owner", access: {} }));
  await assertFails(setDoc(doc(owner(), "roles", "master"), { name: "Owner", access: {} }));
  await assertFails(setDoc(doc(admin(), "roles", "noname"), { name: "", access: {} }));
  await assertSucceeds(deleteDoc(doc(admin(), "roles", "attorney")));
  await assertFails(setDoc(doc(lead(), "roles", "x"), { name: "X", access: {} }));
  await assertFails(setDoc(doc(viewer(), "roles", "x"), { name: "X", access: {} }));
  await assertSucceeds(getDoc(doc(viewer(), "roles", "x")));
});
test("admins give people a saved role, never an unknown one", async () => {
  await seedRoles();
  await assertSucceeds(updateDoc(doc(admin(), "users", "viewer"), { role: "attorney" }));
  await assertFails(updateDoc(doc(admin(), "users", "viewer"), { role: "ghost" }));
});
test("a custom role that manages users can manage people and roles", async () => {
  await seedRoles();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "roles", "office"), { name: "Office manager", access: { users: "edit" }, writes: false, manages: true });
    await setDoc(doc(ctx.firestore(), "users", "om"), { email: "om@rahmanlawpllc.com", role: "office" });
  });
  const om = as("om", "om@rahmanlawpllc.com");
  await assertSucceeds(updateDoc(doc(om, "users", "viewer"), { role: "attorney" }));
  await assertFails(updateDoc(doc(om, "users", "viewer"), { role: "master" }));
  await assertFails(updateDoc(doc(om, "clients", "c1"), { firstName: "X" }));
});
test("a role nobody saved and no original role is a Viewer", async () => {
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "users", "odd"), { email: "odd@rahmanlawpllc.com", role: "ghost" }));
  const odd = as("odd", "odd@rahmanlawpllc.com");
  await assertSucceeds(getDoc(doc(odd, "clients", "c1")));
  await assertFails(updateDoc(doc(odd, "clients", "c1"), { firstName: "X" }));
});

test("terminations: attorneys submit their own, billing works them, viewers neither", async () => {
  await seedRoles();
  const t = (uid) => ({ clientId: "c1", clientName: "A B", reason: "Non-payment", status: "open", submittedBy: { uid, name: "X" } });
  await assertSucceeds(setDoc(doc(atty(), "terminations", "t1"), t("atty")));
  await assertSucceeds(getDoc(doc(atty(), "terminations", "t1")));
  await assertFails(setDoc(doc(atty(), "terminations", "t2"), t("someone-else")));
  await assertFails(setDoc(doc(atty(), "terminations", "t3"), { ...t("atty"), status: "done" }));
  await assertFails(updateDoc(doc(atty(), "terminations", "t1"), { status: "done" }));
  await assertFails(setDoc(doc(viewer(), "terminations", "t4"), t("viewer")));
  await assertSucceeds(updateDoc(doc(coll(), "terminations", "t1"), { "steps.contacted": { how: "Call", at: "2026-12-03" } }));
  await assertSucceeds(setDoc(doc(as("lead", "lead@rahmanlawpllc.com"), "terminations", "t5"), t("lead")));
});
