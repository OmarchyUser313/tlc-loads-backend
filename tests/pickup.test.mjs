// earlier revision — offline unit checks for pickup-date filtering. No network, no D1, no deploy.
import test from "node:test";
import assert from "node:assert/strict";
import { nyToday, parsePickup, isPastPickup, filterFreshRows } from "../functions/lib/pickup.js";

const TODAY = "2026-11-23";

test("nyToday uses America/New_York, not UTC", () => {
  assert.equal(nyToday(new Date("2026-11-24T02:00:00Z")), "2026-11-23"); // 21:00 EST Nov 23
  assert.equal(nyToday(new Date("2026-11-24T06:00:00Z")), "2026-11-24"); // 01:00 EST Nov 24
  assert.equal(nyToday(new Date("2026-11-23T12:00:00Z")), "2026-11-23");
  assert.equal(nyToday(new Date("2026-11-24T12:00:00Z")), "2026-11-24");
});

test("before / on / after today for the real stored strings", () => {
  // "Mon Nov 23" (Monday 2026-11-23 is a real Monday) — the 10 stale loads.
  assert.equal(parsePickup("Mon Nov 23", "2026-11-23").date, "2026-11-23");
  assert.equal(isPastPickup("Mon Nov 23", "2026-11-22"), false); // future
  assert.equal(isPastPickup("Mon Nov 23", "2026-11-23"), false); // today: kept
  assert.equal(isPastPickup("Mon Nov 23", "2026-11-24"), true);  // yesterday: hidden
  // "Tue Nov 24" (Tuesday 2026-11-24 is a real Tuesday) — the 5 fresh loads.
  assert.equal(isPastPickup("Tue Nov 24", "2026-11-23"), false);
  assert.equal(isPastPickup("Tue Nov 24", "2026-11-24"), false); // today: kept
  assert.equal(isPastPickup("Tue Nov 24", "2026-11-25"), true);  // hidden
});

test("year inference cross-checks the weekday and bounds the year", () => {
  assert.equal(parsePickup("Mon Nov 23", "2026-11-23").explicitYear, false);
  assert.equal(parsePickup("Mon Nov 23", "2026-11-23").weekdayVerified, true);
  // weekday that matches no nearby year is ambiguous -> fail open (kept)
  assert.equal(parsePickup("Mon Nov 24", "2026-11-23").parseable, false); // Nov 24 2026 is Tue
  // explicit year is honoured directly
  assert.equal(parsePickup("Mon Nov 23, 2026", "2026-11-24").date, "2026-11-23");
  assert.equal(isPastPickup("Mon Nov 23, 2026", "2026-11-24"), true);
  // no weekday: bounded inference still resolves the near date, not next year
  assert.equal(parsePickup("Nov 23", "2026-11-24").date, "2026-11-23");
  assert.equal(isPastPickup("Nov 23", "2026-11-24"), true);
  // full weekday / month names and ordinal-free days
  assert.equal(parsePickup("Tuesday November 24", "2026-11-23").date, "2026-11-24");
});

test("unparseable text is always KEPT (fail open)", () => {
  for (const s of ["ASAP", "", "  ", "Tomorrow · 08:00–14:00", "Call for dates", "11/23", null, undefined, 42]) {
    assert.equal(parsePickup(s, TODAY).parseable, false, String(s));
    assert.equal(isPastPickup(s, TODAY), false, String(s));
  }
  // impossible calendar day
  assert.equal(parsePickup("Mon Feb 31", TODAY).parseable, false);
});

test("filterFreshRows keeps the same rows on Nov 23 and drops exactly 10 on Nov 24", () => {
  const rows = [
    { id: 19, pickup_window: "Tue Nov 24" }, { id: 18, pickup_window: "Mon Nov 23" },
    { id: 17, pickup_window: "Tue Nov 24" }, { id: 16, pickup_window: "Mon Nov 23" },
    { id: 15, pickup_window: "Mon Nov 23" }, { id: 14, pickup_window: "Mon Nov 23" },
    { id: 13, pickup_window: "Mon Nov 23" }, { id: 12, pickup_window: "Mon Nov 23" },
    { id: 11, pickup_window: "Mon Nov 23" }, { id: 10, pickup_window: "Tue Nov 24" },
    { id: 9, pickup_window: "Tue Nov 24" },  { id: 8, pickup_window: "Mon Nov 23" },
    { id: 7, pickup_window: "Mon Nov 23" },  { id: 6, pickup_window: "Tue Nov 24" },
    { id: 5, pickup_window: "Mon Nov 23" },
  ];
  const before = rows.map((r) => ({ ...r }));
  assert.equal(filterFreshRows(rows, "2026-11-23").length, 15);
  const on24 = filterFreshRows(rows, "2026-11-24");
  assert.equal(on24.length, 5);
  assert.deepEqual(on24.map((r) => r.id).sort((a, b) => a - b), [6, 9, 10, 17, 19]);
  assert.equal(filterFreshRows(rows, "2026-11-25").length, 0);
  // filter is read-only: source rows (the D1 result set) are untouched
  assert.deepEqual(rows, before);
});
