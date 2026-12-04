// scripts/demo-seed.js
// Local demo only (docs/LOCAL-DEMO.md): fills the Firebase EMULATORS with made-up people,
// clients and queue items so the app can be tried without signing in to the real project.
// Refuses to run unless the emulators are the target. Run: npm run demo:seed
// (after npm run demo:emulators). Running it again starts the demo data over.
const path = require("path");
const { createRequire } = require("module");

process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085";
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const PROJECT = "demo-collections";

const fnRequire = createRequire(path.resolve(__dirname, "../functions/package.json"));
const admin = fnRequire("firebase-admin");
const { getFirestore } = fnRequire("firebase-admin/firestore");
const { refreshPortfolio } = require("../functions/portfolioSnapshot");

const PASSWORD = "local-demo-only"; // same as src/dev/localDemo.js; emulator accounts only

const ymd = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return ymd(d); };
const monthsAgo = (n, day = 15) => { const d = new Date(); d.setMonth(d.getMonth() - n, day); return ymd(d); };

const PEOPLE = [
  { uid: "demo-admin", email: "demo.admin@rahmanlawpllc.com", firstName: "Ada", lastName: "Admin", role: "admin" },
  { uid: "demo-lead", email: "demo.lead@rahmanlawpllc.com", firstName: "Dana", lastName: "Lead", role: "lead" },
  { uid: "demo-billing", email: "demo.billing@rahmanlawpllc.com", firstName: "Bea", lastName: "Billing", role: "editor" },
  { uid: "demo-billing2", email: "demo.billing2@rahmanlawpllc.com", firstName: "Ben", lastName: "Billing", role: "editor" },
  { uid: "demo-viewer", email: "demo.viewer@rahmanlawpllc.com", firstName: "Vic", lastName: "Viewer", role: "basic" },
];

const FIRST = ["Ana", "Luis", "Marta", "Jorge", "Rosa", "Pedro", "Elena", "Carlos", "Lucia", "Diego", "Sofia", "Raul", "Irene", "Tomas", "Nora", "Ivan"];
const LAST = ["Ramos", "Vega", "Ortiz", "Cruz", "Mena", "Soto", "Paz", "Lara", "Rios", "Nunez", "Gil", "Leon", "Mora", "Rey", "Sanz", "Toro"];
const TYPES = ["U VISA", "ASYLUM", "VAWA", "ADJUSTMENT", "REMOVAL DEFENSE"];

async function wipe(db) {
  for (const c of await db.listCollections()) await db.recursiveDelete(c);
  const auth = admin.auth();
  const list = await auth.listUsers();
  if (list.users.length) await auth.deleteUsers(list.users.map((u) => u.uid));
}

async function main() {
  admin.initializeApp({ projectId: PROJECT });
  const db = getFirestore();
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error("Emulators only.");
  console.log(`Seeding the emulators (Firestore ${process.env.FIRESTORE_EMULATOR_HOST}, Auth ${process.env.FIREBASE_AUTH_EMULATOR_HOST})…`);
  await wipe(db);

  for (const p of PEOPLE) {
    await admin.auth().createUser({ uid: p.uid, email: p.email, emailVerified: true, password: PASSWORD, displayName: `${p.firstName} ${p.lastName}` });
    await db.doc(`users/${p.uid}`).set({ email: p.email, firstName: p.firstName, lastName: p.lastName, role: p.role, onboardingCompleted: true, disabled: false });
  }

  // Clients: $500/month plans, some behind. c1..c16
  const clients = [];
  for (let i = 0; i < 16; i++) {
    const start = monthsAgo(10 - (i % 5));
    const pays = [];
    const n = 6 - (i % 4);
    for (let m = n; m >= 1; m--) pays.push({ paymentId: `p${i}_${m}`, date: monthsAgo(m, 14), amount: i % 3 === 0 ? 300 : 500, recordedBy: "MyCase sync" });
    const c = {
      firstName: FIRST[i], lastName: LAST[i], status: "active", caseType: TYPES[i % TYPES.length],
      caseTitle: `A (0${(i % 9) + 1}-25) ${LAST[i].toUpperCase()}, ${FIRST[i].toUpperCase()} (${TYPES[i % TYPES.length]})`,
      invoiceTotal: 7000, initialPaymentAmount: 1000, initialPaymentDate: monthsAgo(11, 1), firstInstallmentDate: start,
      installmentSchedule: [{ amount: 500, start: start.slice(0, 8) + "01", end: "2046-01-01" }],
      payments: pays, communicationLogs: [], mycaseCaseLink: `https://example.invalid/court_cases/${9000 + i}`,
    };
    if (i === 14) c.waitingCertification = { since: daysAgo(40), by: "Dana Lead" };
    if (i === 15) c.waitingCertification = { since: daysAgo(12), by: "Dana Lead" };
    clients.push([`c${i + 1}`, c]);
  }
  for (const [id, c] of clients) await db.doc(`clients/${id}`).set(c);

  // MyCase cases waiting in Case Setup.
  const kase = (id, i, extra) => ({
    id, name: `A (11-26) ${LAST[i].toUpperCase()}, ${FIRST[(i + 3) % 16].toUpperCase()} (${TYPES[i % TYPES.length]})`, caseNumber: String(26000 + Number(id)),
    clientNames: [`${FIRST[(i + 3) % 16]} ${LAST[i]}`], practiceArea: TYPES[i % TYPES.length], status: "open", caseStage: "Intake",
    openedDate: daysAgo(5 + i * 3), openBalance: 3000 + i * 250, invoiceCount: 2, flatFee: 7000, uninvoicedFee: 0,
    lastPaymentDate: daysAgo(3 + i), ...extra,
  });
  const cases = [
    ...[1, 2, 3, 4].map((n, i) => kase(String(100 + n), i, { needsPlan: true, ipInvoiceDate: daysAgo(2 + i * 3), setupGroup: "client" })),
    ...[1, 2, 3, 4, 5].map((n, i) => kase(String(200 + n), i + 4, { needsSetup: true, setupGroup: "client" })),
    ...[1, 2, 3].map((n, i) => kase(String(300 + n), i + 9, { needsTagging: true, trackedClientId: `c${i + 1}` })),
  ];
  for (const c of cases) await db.doc(`mycaseCases/${c.id}`).set(c);

  // MyCase Review
  const reasons = ["no_matching_client", "refund_or_reversal", "possible_duplicate", "multiple_matching_clients", "no_matching_client"];
  for (let i = 0; i < 5; i++) {
    await db.doc(`mycasePaymentReview/r${i + 1}`).set({
      status: "open", reason: reasons[i], amount: i === 1 ? -500 : 500, mycaseClientName: `${FIRST[(i + 6) % 16]} ${LAST[(i + 2) % 16]}`,
      paymentDate: daysAgo(i * 2 + 1), invoiceNumber: String(5100 + i), invoiceId: String(7100 + i), caseId: String(8100 + i), description: "Monthly payment",
    });
  }

  // Link problems
  await db.doc("mycaseLinkIssues/u_c5").set({ type: "unlinked", clientId: "c5", clientName: "Rosa Mena", caseTitle: clients[4][1].caseTitle, caseType: "U VISA", invoiceTotal: 7000, paid: 3000, payments: 6, candidates: [] });
  await db.doc("mycaseLinkIssues/u_c6").set({ type: "unlinked", clientId: "c6", clientName: "Pedro Soto", caseTitle: clients[5][1].caseTitle, caseType: "ASYLUM", invoiceTotal: 7000, paid: 2500, payments: 5, candidates: [] });
  await db.doc("mycaseLinkIssues/s_8200").set({ type: "shared", caseId: "8200", caseName: "A (02-25) LARA, CARLOS (VAWA)", case: { practiceArea: "VAWA", openedDate: "2025-02-10" },
    clients: [{ clientId: "c8", clientName: "Carlos Lara", caseType: "VAWA" }, { clientId: "c9", clientName: "Carlos A. Lara", caseType: "VAWA" }] });

  // Prepared figures, with the server's own code, then a few data-quality flags on top.
  const r = await refreshPortfolio(db, { by: "demo seed" });
  console.log(`Prepared figures: ${r.clients} clients.`);
  const snap = await db.collection("portfolioRows").get();
  for (const d of snap.docs) {
    const rows = d.data().rows.map((row) => {
      const n = Number(String(row.id).slice(1));
      if ([1, 4, 7].includes(n)) row.steadyPay = { amount: 300, expected: 500, since: monthsAgo(6).slice(0, 7), fromYm: monthsAgo(6).slice(0, 7), months: 5 };
      if ([2, 5].includes(n)) row.mycaseCheck = { ours: 3500, mycase: 3000, diff: -500, reason: "lower", fix: "Check the payments typed by hand against MyCase." };
      if ([3, 10].includes(n)) { row.planEnded = true; row.endedReason = "quiet"; }
      if (n === 11) row.servicesMissingPlan = ["Removal defense"];
      if ([12, 13].includes(n)) row.closeCheck = { group: n === 12 ? "termination" : "close", score: 3, title: row.caseTitle || "", signals: [{ key: "t", label: "Title says termination in process", strength: 3, kind: "termination" }], refunds: 0 };
      return row;
    });
    await d.ref.update({ rows });
  }
  console.log("Done. Open the demo app (npm run demo) — it signs in as Dana Lead (team lead). Add ?as=billing to be Bea Billing.");
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
