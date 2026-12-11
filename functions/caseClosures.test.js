// Run: node --test caseClosures.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { closureUpdate } = require("./caseClosures");
const NOW = "2026-11-20T15:00:00.000Z";

test("case closed in MyCase closes an open client, with a note", () => {
  const r = closureUpdate({ status: "active" }, { status: "closed", closedDate: "2026-11-18" }, NOW);
  assert.equal(r.update.status, "closed");
  assert.equal(r.update.closedBy, "MyCase sync");
  assert.equal(r.update.statusBeforeMyCaseClose, "active");
  assert.match(r.log, /closed in MyCase on 2026-11-18/);
});

test("already closed, or case open: nothing to do", () => {
  assert.equal(closureUpdate({ status: "closed" }, { status: "closed" }, NOW), null);
  assert.equal(closureUpdate({ status: "active" }, { status: "open" }, NOW), null);
});

test("reopened in MyCase: reopen only what the sync closed, back to its old status", () => {
  const r = closureUpdate({ status: "closed", closedBy: "MyCase sync", statusBeforeMyCaseClose: "paused" }, { status: "open" }, NOW);
  assert.equal(r.update.status, "paused");
  assert.equal(closureUpdate({ status: "closed", closedBy: "Arleen" }, { status: "open" }, NOW), null); // closed by hand stays closed
});

test("filedUpdate: case renamed A -> F in MyCase moves ACTIVE to FILED, never back, never over a hand-set status", () => {
  const { filedUpdate, isFiledName } = require("./caseClosures");
  const now = "2026-11-23T12:00:00.000Z";
  assert.equal(isFiledName("F (10-24) ALJIZAWE, ESSAM (SPOUSE I-360+AOS)"), true);
  assert.equal(isFiledName("F(10-24) X"), true);
  assert.equal(isFiledName("A (10-26) KURNIAWAN, NYOMAN"), false);
  assert.equal(isFiledName("FERNANDEZ (T-VISA)"), false);
  const up = filedUpdate({ status: "active", caseStatus: "ACTIVE" }, { name: "F (01-25) BHAGWANDAS, LEONARD" }, now);
  assert.equal(up.update.caseStatus, "FILED");
  assert.equal(filedUpdate({ status: "active", caseStatus: "" }, { name: "F (01-25) X" }, now).update.caseStatus, "FILED");
  assert.equal(filedUpdate({ status: "active", caseStatus: "APPROVED" }, { name: "F (01-25) X" }, now), null);
  assert.equal(filedUpdate({ status: "active", caseStatus: "FILED" }, { name: "A (01-25) X" }, now), null);
  assert.equal(filedUpdate({ status: "closed", caseStatus: "ACTIVE" }, { name: "F (01-25) X" }, now), null);
});

test("syncCaseClosures never puts more than 450 writes in one batch", async () => {
  const { syncCaseClosures } = require("./caseClosures");
  const N = 300; // one chunk; each client gets a filed update AND a closure update = 600 writes
  const caseData = new Map();
  const clientsByCaseId = new Map();
  for (let i = 0; i < N; i++) {
    caseData.set(`c${i}`, { name: "F (01-25) X", status: "closed", closedDate: "2026-11-18" });
    clientsByCaseId.set(`c${i}`, [{ id: `cl${i}`, status: "active", caseStatus: "ACTIVE", mycaseCaseId: `c${i}` }]);
  }
  const sizes = [];
  const db = {
    collection: (name) => ({
      doc: (id) => ({ name, id }),
      where() { return this; },
      get: async () => ({ docs: [] }),
    }),
    getAll: async (...refs) => refs.map((r) => ({ id: r.id, exists: caseData.has(r.id), data: () => caseData.get(r.id), ref: r })),
    batch: () => {
      let n = 0;
      return { update: () => { n++; }, commit: async () => { sizes.push(n); } };
    },
  };
  const admin = { firestore: { FieldValue: { arrayUnion: (x) => x } } };
  const out = await syncCaseClosures(db, { caseIds: [...caseData.keys()], clientsByCaseId, admin });
  assert.equal(out.closed, N);
  assert.equal(sizes.reduce((a, b) => a + b, 0), 2 * N);
  assert.ok(sizes.length > 1 && sizes.every((n) => n <= 450), JSON.stringify(sizes));
});
