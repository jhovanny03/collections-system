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
  await assertSucceeds(updateDoc(doc(viewer(), "users", "viewer"), { name: "V2", profileImageURL: "x" }));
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
test("billing and leads write clients, payments, promises and follow-ups", async () => {
  for (const db of [billing(), lead()]) {
    await assertSucceeds(updateDoc(doc(db, "clients", "c1"), { communicationLogs: arrayUnion({ message: "Called" }) }));
    await assertSucceeds(setDoc(doc(db, "payments", "p1"), { amount: 500 }));
    await assertSucceeds(setDoc(doc(db, "paymentPromises", "pp1"), { amount: 500 }));
    await assertSucceeds(updateDoc(doc(db, "followUpsCohorts", "2026-11", "items", "i1"), { status: "Promise" }));
    await assertSucceeds(setDoc(doc(db, "clients", "new1"), { firstName: "New" }));
  }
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
