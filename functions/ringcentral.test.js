// Run: node --test ringcentral.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { toCall, logLine, callStats } = require("./ringcentral");

// Records in RingCentral's call-log shape (view=Simple).
const out = (over = {}) => ({
  id: "A1", telephonySessionId: "s-1", startTime: "2026-11-20T15:00:00.000Z", duration: 240, type: "Voice",
  direction: "Outbound", result: "Call connected",
  from: { phoneNumber: "+17164681651", extensionNumber: "99159", name: "Miguel Cañas" },
  to: { phoneNumber: "(555) 123-4567" },
  ...over,
});

test("toCall: a billing call becomes a call record with the client's number", () => {
  const c = toCall(out());
  assert.equal(c.by, "Miguel Cañas");
  assert.equal(c.phone, "+15551234567");
  assert.equal(c.direction, "outbound");
  assert.equal(c.connected, true);
  assert.equal(logLine(c), "Call (RingCentral): called the client, talked 4 min.");
});

test("toCall: matched by name when the extension number is missing", () => {
  assert.equal(toCall(out({ from: { phoneNumber: "+17164681651", name: "Arleen Francisco" } })).by, "Arleen Francisco");
});

test("toCall: calls by people outside billing, and non-voice records, are ignored", () => {
  assert.equal(toCall(out({ from: { phoneNumber: "+1", extensionNumber: "99125", name: "Aaron Mendez" } })), null);
  assert.equal(toCall(out({ type: "Fax" })), null);
});

test("toCall: no answer, voicemail, and a missed call from the client", () => {
  const na = toCall(out({ result: "No Answer", duration: 0 }));
  assert.equal(na.connected, false);
  assert.match(logLine(na), /no answer/);
  assert.match(logLine(toCall(out({ result: "Voicemail", duration: 20 }))), /voicemail/);
  const missed = toCall({ ...out(), direction: "Inbound", result: "Missed", duration: 0, from: { phoneNumber: "5551234567" }, to: { phoneNumber: "+17164681651", extensionNumber: "99159" } });
  assert.equal(missed.missed, true);
  assert.equal(missed.phone, "+15551234567");
});

test("toCall: a short 'connected' outbound call counts as likely voicemail, not a talk", () => {
  const c = toCall(out({ duration: 25 }));
  assert.equal(c.connected, false);
  assert.equal(c.voicemail, true);
  assert.equal(logLine(c), "Call (RingCentral): called, short call (25 sec, likely voicemail).");
  assert.equal(toCall(out({ duration: 40 })).connected, true);
});

test("toCall: a client call to the main number is credited to the team member who took it (legs)", () => {
  const rec = {
    id: "I1", startTime: "2026-11-20T15:00:00Z", duration: 230, type: "Voice", direction: "Inbound", result: "Accepted",
    from: { phoneNumber: "5551234567", name: "CLIENT" }, to: { phoneNumber: "+18005550000" },
    legs: [
      { direction: "Inbound", result: "Missed", duration: 0, to: { name: "Miguel Cañas", extensionNumber: "99159" } },
      { direction: "Inbound", result: "Accepted", duration: 225, to: { name: "Arianna Orantes - Billing & collection specialist." } },
    ],
  };
  const c = toCall(rec);
  assert.equal(c.by, "Arianna Orantes");
  assert.equal(c.direction, "inbound");
  assert.equal(c.connected, true);
  assert.equal(c.durationSec, 225);
  assert.equal(logLine(c), "Call (RingCentral): client called in, talked 4 min.");
  // Nobody on the team was on it: not ours.
  assert.equal(toCall({ ...rec, legs: [{ direction: "Inbound", result: "Accepted", duration: 200, to: { name: "Reception" } }] }), null);
});

test("callStats: last contacted, attempts this month, talk time, call back flag", () => {
  const now = new Date("2026-11-25T12:00:00Z");
  const calls = [
    toCall(out({ id: "1", startTime: "2026-10-30T15:00:00Z", duration: 120 })),
    toCall(out({ id: "2", startTime: "2026-11-05T15:00:00Z", result: "No Answer", duration: 0 })),
    toCall(out({ id: "3", startTime: "2026-11-12T15:00:00Z", duration: 300 })),
    toCall({ ...out({ id: "4", startTime: "2026-11-20T15:00:00Z", result: "Missed", duration: 0 }), direction: "Inbound", from: { phoneNumber: "5551234567" }, to: { phoneNumber: "+1", extensionNumber: "99031" } }),
  ];
  const s = callStats(calls, now);
  assert.equal(s.lastContactAt, "2026-11-12T15:00:00Z");
  assert.equal(s.lastContactBy, "Miguel Cañas");
  assert.equal(s.callStats.attemptsThisMonth, 2);
  assert.equal(s.callStats.reachedThisMonth, 1);
  assert.equal(s.callStats.talkSecTotal, 420);
  assert.equal(s.callStats.missedCallback, true); // the client called last and nobody answered
});

test("followUpUpdate: calls after the 15th move a follow-up forward, never over the team's status", () => {
  const { followUpUpdate } = require("./ringcentral");
  const since = "2026-11-16T05:00:00.000Z";
  const noAnswer = toCall(out({ id: "n", startTime: "2026-11-17T15:00:00Z", result: "No Answer", duration: 0 }));
  const talked = toCall(out({ id: "t", startTime: "2026-11-18T15:00:00Z", duration: 300 }));
  const early = toCall(out({ id: "e", startTime: "2026-11-10T15:00:00Z", duration: 300 }));
  assert.equal(followUpUpdate({ status: "Pending" }, [early], since), null); // before the list
  assert.equal(followUpUpdate({ status: "Pending" }, [noAnswer], since).status, "Attempted-No-Contact");
  const up = followUpUpdate({ status: "Attempted-No-Contact" }, [noAnswer, talked], since);
  assert.equal(up.status, "Reached-Working");
  assert.equal(up.rcCalls, 2);
  assert.equal(up.lastContactBy, "Miguel Cañas");
  const promise = followUpUpdate({ status: "Promise" }, [talked], since);
  assert.equal(promise.status, undefined); // counts only
  assert.equal(promise.rcReached, 1);
});

/* ---- paging and write order ---- */
function fakeRcDb({ failOnCallSet = false } = {}) {
  const store = new Map([["integrations/ringcentral", { lastTo: "2026-12-01T00:00:00.000Z" }], ["clients/c1", { status: "active", mycasePhones: ["+15551234567"], communicationLogs: [] }]]);
  const calls = new Map();
  const events = [];
  const docRef = (path) => ({
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
    set: async (v) => { events.push(`set ${path}`); store.set(path, { ...(store.get(path) || {}), ...v }); },
    update: async (v) => {
      events.push(`update ${path}`);
      const cur = { ...(store.get(path) || {}) };
      for (const [k, val] of Object.entries(v)) {
        cur[k] = val && val.__union ? [...(cur[k] || []).filter((x) => JSON.stringify(x) !== JSON.stringify(val.__union)), val.__union] : val;
      }
      store.set(path, cur);
    },
  });
  const db = {
    doc: docRef,
    collection: (name) => ({
      where: () => ({ get: async () => ({ docs: name === "ringcentralCalls" ? [...calls.values()].map((d) => ({ data: () => d })) : [], forEach: (fn) => name === "clients" && fn({ id: "c1", data: () => store.get("clients/c1") }) }) }),
      doc: (id) => ({
        get: async () => ({ exists: calls.has(id), data: () => calls.get(id) }),
        set: async (v) => {
          if (failOnCallSet) throw new Error("crash");
          events.push(`set call ${id}`); calls.set(id, { ...(calls.get(id) || {}), ...v });
        },
      }),
    }),
  };
  return { db, store, calls, events };
}
const rcRecord = { id: "77", type: "Voice", direction: "Outbound", startTime: "2026-12-09T15:00:00.000Z", duration: 300, result: "Call connected",
  from: { extensionNumber: "99031" }, to: { phoneNumber: "+15551234567" } };
const admin = { firestore: { FieldValue: { arrayUnion: (x) => ({ __union: x }) } } };
const jsonPage = (records, next) => ({ ok: true, status: 200, json: async () => ({ records, navigation: next ? { nextPage: { uri: "x" } } : {} }) });

test("fetchCallLog flags truncation when maxPages ends while a next page exists", async () => {
  const { fetchCallLog } = require("./ringcentral");
  const out = await fetchCallLog({ token: "t", dateFrom: "x", maxPages: 2, fetchImpl: async () => jsonPage([{ id: "1" }], true) });
  assert.equal(out.length, 2);
  assert.equal(out.truncated, true);
  const done = await fetchCallLog({ token: "t", dateFrom: "x", maxPages: 2, fetchImpl: async () => jsonPage([{ id: "1" }], false) });
  assert.equal(done.truncated, false);
});

test("importCalls does not advance lastTo when the call log was truncated", async () => {
  const { importCalls } = require("./ringcentral");
  const { db, store } = fakeRcDb();
  const warn = console.warn; console.warn = () => {};
  try {
    const r = await importCalls(db, { token: "t", since: "2026-01-01", now: new Date("2026-12-10T12:00:00Z"), admin, fetchImpl: async () => jsonPage([rcRecord], true) });
    assert.equal(r.truncated, true);
  } finally { console.warn = warn; }
  assert.equal(store.get("integrations/ringcentral").lastTo, "2026-12-01T00:00:00.000Z");
});

test("importCalls writes the client log line before the call doc, and repairs a crash in between", async () => {
  const { importCalls } = require("./ringcentral");
  const crashing = fakeRcDb({ failOnCallSet: true });
  const opts = (fx) => ({ token: "t", since: "2026-01-01", now: new Date("2026-12-10T12:00:00Z"), admin, fetchImpl: async () => jsonPage([rcRecord], false) });
  await assert.rejects(importCalls(crashing.db, opts()), /crash/);
  assert.equal(crashing.store.get("clients/c1").communicationLogs.length, 1); // line is in, call doc is not
  assert.ok(!crashing.calls.has("77"));
  // Next run (doc now writable) completes the call without a second log line.
  const ok = fakeRcDb();
  ok.store.set("clients/c1", crashing.store.get("clients/c1"));
  const r = await importCalls(ok.db, opts());
  assert.equal(r.matched, 1);
  assert.equal(ok.store.get("clients/c1").communicationLogs.length, 1);
  assert.ok(ok.calls.has("77"));
  assert.ok(ok.events.indexOf("update clients/c1") < ok.events.indexOf("set call 77"));
});

test("rematchCalls: a past call nobody matched counts once the number is a client's; a call on a combined duplicate moves to the kept record", async () => {
  const { rematchCalls } = require("./ringcentral");
  const docs = {
    "clients/c1": { communicationLogs: [] }, "clients/keep": { communicationLogs: [] },
    "clients/dup": { status: "closed", mergedInto: "keep" }, "clients/gone": { status: "closed" },
  };
  const calls = {
    a: { id: "a", at: "2026-12-01T15:00:00.000Z", phone: "+15551234567", by: "Miguel Cañas", direction: "outbound", connected: true, durationSec: 120, result: "Call connected", clientIds: [] },
    b: { id: "b", at: "2026-12-02T15:00:00.000Z", phone: "+15550000002", by: "David Cuellar", direction: "outbound", connected: true, durationSec: 90, result: "Call connected", clientIds: ["dup"] },
    c: { id: "c", at: "2026-12-03T15:00:00.000Z", phone: "+15550000003", by: "David Cuellar", direction: "outbound", connected: true, durationSec: 90, result: "Call connected", clientIds: ["gone"] },
    d: { id: "d", at: "2026-12-04T15:00:00.000Z", phone: "+15559999999", by: "David Cuellar", direction: "outbound", connected: false, durationSec: 0, result: "No Answer", clientIds: [] },
    old: { id: "old", at: "2026-01-01T15:00:00.000Z", phone: "+15551234567", by: "Miguel Cañas", direction: "outbound", connected: true, durationSec: 120, result: "Call connected", clientIds: [] },
  };
  const db = {
    doc: (p) => ({
      get: async () => ({ data: () => docs[p] }),
      update: async (v) => { const cur = docs[p]; for (const [k, val] of Object.entries(v)) cur[k] = val.__union ? [...(cur[k] || []), val.__union] : val; },
    }),
    collection: () => ({
      where: (f, op, v) => ({ get: async () => ({ docs: Object.values(calls).filter((c) => c.at >= v).map((c) => ({ data: () => c })) }) }),
      doc: (id) => ({ set: async (v) => Object.assign(calls[id], v) }),
    }),
  };
  const byPhone = new Map([["+15551234567", ["c1"]], ["+15550000002", ["keep"]]]);
  const touched = new Set();
  const n = await rematchCalls(db, { byPhone, now: new Date("2026-12-11T18:00:00Z"), FieldValue: admin.firestore.FieldValue, touched });
  assert.equal(n, 2);
  assert.deepEqual(calls.a.clientIds, ["c1"]);
  assert.deepEqual(calls.b.clientIds, ["keep"]);
  assert.deepEqual(calls.c.clientIds, ["gone"]); // closed but not combined: left alone
  assert.deepEqual(calls.d.clientIds, []); // still nobody's number
  assert.deepEqual(calls.old.clientIds, []); // older than the window
  assert.equal(docs["clients/c1"].communicationLogs.length, 1);
  assert.equal(docs["clients/c1"].communicationLogs[0].callId, "a");
  assert.equal(docs["clients/keep"].communicationLogs.length, 1);
  assert.deepEqual([...touched].sort(), ["c1", "keep"]);
  // Second run: nothing left to change.
  assert.equal(await rematchCalls(db, { byPhone, now: new Date("2026-12-11T19:00:00Z"), FieldValue: admin.firestore.FieldValue, touched: new Set() }), 0);
});
