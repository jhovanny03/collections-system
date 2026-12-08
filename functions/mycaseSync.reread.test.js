const test = require("node:test");
const assert = require("node:assert");
const { syncMirror, rewindCursor } = require("./mycaseSync");

test("rewindCursor starts 6 hours before the bookmark", () => {
  assert.deepEqual(rewindCursor({ after_updated_at: "2026-12-08T17:48:44.000Z", after_id: "51857701" }),
    { after_updated_at: "2026-12-08T11:48:44.000Z", after_id: "0" });
  assert.equal(rewindCursor(null), null);
  assert.deepEqual(rewindCursor({ after_updated_at: "nope" }), { after_updated_at: "nope" });
});

test("a row that reached the feed late (older than the bookmark) is still read", async () => {
  // The bookmark is at 17:48; an invoice updated at 15:00 shows up in the feed afterwards.
  const late = { id: "52000001", case_id: "52620274", invoice_number: "6671141" };
  const asked = [];
  const saved = [];
  const mirrored = [];
  const store = {
    getCursor: async () => ({ after_updated_at: "2026-12-08T17:48:44.000Z", after_id: "51857701" }),
    saveCursor: async (c) => saved.push(c),
    upsertMirror: async (_k, list) => mirrored.push(...list),
  };
  const fetchImpl = async (url) => {
    const u = new URL(url);
    asked.push(u.searchParams.get("after_updated_at"));
    const after = new Date(u.searchParams.get("after_updated_at"));
    const rows = after < new Date("2026-12-08T15:00:00Z") ? [late] : [];
    return { ok: true, status: 200, json: async () => ({ invoices: rows, next_cursor: rows.length ? { after_updated_at: "2026-12-08T15:00:00.000Z", after_id: late.id } : null, has_more: false }) };
  };
  const res = await syncMirror({ store, kind: "invoices", baseUrl: "https://feed.example", token: "t", fetchImpl });
  assert.equal(asked[0], "2026-12-08T11:48:44.000Z");
  assert.equal(res.rows, 1);
  assert.deepEqual(mirrored.map((r) => r.id), ["52000001"]);
  assert.ok(res.touched.has("52620274"));
});
