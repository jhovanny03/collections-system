import { promiseRecord, clientPromises } from "./promises";

const log = (amount, date, timestamp) => ({ message: `Client promised to pay $${amount} on ${date}. Notes: None`, timestamp, user: "Arleen" });

describe("promiseRecord", () => {
  test("kept, moved and broken promises, from saved promises and old call-log notes", () => {
    const client = {
      communicationLogs: [
        log("500", "2026-09-20", "2026-09-10T15:00:00Z"), // kept: paid 9/19
        log("500", "2026-10-20", "2026-10-10T15:00:00Z"), // moved: new promise on 10/18
        log("500", "2026-10-30", "2026-10-18T15:00:00Z"), // broken
      ],
    };
    const saved = [
      { date: "2026-11-25", amount: 300, createdAt: "2026-11-20T15:00:00Z", status: "open" }, // moved: replaced 11/24
      { date: "2026-12-05", amount: 300, createdAt: "2026-11-24T15:00:00Z", status: "open" }, // open
    ];
    const payments = [{ amount: 500, date: "2026-09-19" }];
    const r = promiseRecord(client, saved, payments, new Date(2026, 11, 2));
    expect(r.list.map((p) => p.status)).toEqual(["kept", "moved", "broken", "moved", "open"]);
    expect(r.list[1].movedTo).toBe("2026-10-30");
    expect(r.summary).toMatchObject({ made: 5, kept: 1, broken: 1, moved: 2, open: 1 });
    expect(r.label).toBe("Rarely keeps promises"); // 1 kept of 4 settled
  });

  test("a client who keeps moving the date is flagged", () => {
    const saved = ["2026-10-01", "2026-10-08", "2026-10-15", "2026-10-22"].map((d, i) => ({ date: d, amount: 500, createdAt: `2026-09-${String(25 + i).padStart(2, "0")}T15:00:00Z` }));
    const r = promiseRecord({}, saved, [], new Date(2026, 11, 2));
    expect(r.summary.moved).toBe(3);
    expect(r.label).toBe("Keeps moving dates");
  });

  test("a client who pays what they promise", () => {
    const saved = [{ date: "2026-10-15", amount: 500, createdAt: "2026-10-01T15:00:00Z" }, { date: "2026-11-15", amount: 500, createdAt: "2026-11-01T15:00:00Z" }];
    const r = promiseRecord({}, saved, [{ amount: 500, date: "2026-10-14" }, { amount: 500, date: "2026-11-17" }], new Date(2026, 11, 2));
    expect(r.label).toBe("Keeps promises");
  });

  test("the same promise in the log and in the saved list counts once", () => {
    const client = { communicationLogs: [log("500", "2026-11-25", "2026-11-20T15:00:00Z")] };
    expect(clientPromises(client, [{ date: "2026-11-25", amount: 500, createdAt: "2026-11-20T15:00:01Z" }])).toHaveLength(1);
  });
});
