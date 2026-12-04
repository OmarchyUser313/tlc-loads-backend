import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import vm from "node:vm";

const TREE = resolve(import.meta.dirname, "..");
const coreBox = {};
vm.runInNewContext(readFileSync(join(TREE, "public/assets/search-core.js"), "utf8"), coreBox);
const core = coreBox.TLCSearchCore;
const geoBox = { window: {} };
vm.runInNewContext(readFileSync(join(TREE, "public/assets/us-cities.js"), "utf8"), geoBox);
const geo = geoBox.window.tlcGeo;

const posts = [
  { id: 1, origin: "Detroit, MI", dest: "Nashville, TN", equip: "Dry Van", truckLength: "53 ft", weight: "42,000 lbs", rate: 1800, notes: "Full truckload" },
  { id: 2, origin: "Detroit, MI", dest: "Miami, FL", equip: "Box Truck", truckLength: "26 ft", weight: "10,000 lbs", rate: 900, notes: "LTL partial" },
  { id: 3, origin: "Chicago, IL", dest: "Detroit, MI", equip: "Power Only", truckLength: "", weight: "8500", rate: 700, notes: "" },
  { id: 4, origin: "Nashville, TN", dest: "Detroit, MI", equip: "Dry Van", truckLength: "48'", weight: "10k", rate: 1200, notes: "TL" },
  { id: 5, origin: "Atlanta, GA", dest: "Tampa, FL", equip: "Reefer", truckLength: "53", weight: "48,000 lbs", rate: 1600, notes: "" },
  { id: 6, origin: "Dallas, TX", dest: "Houston, TX", equip: "Flatbed", truckLength: "", weight: "", rate: 800, notes: "" },
  { id: 7, origin: "Detroit, MI", dest: "Atlanta, GA", equip: "Hotshot", truckLength: "40 ft", weight: "12,500 lbs", rate: 1100, notes: "" },
  { id: 8, origin: "Nashville, TN", dest: "Miami, FL", equip: "Box Truck", truckLength: "26 ft", weight: "8,000 lbs", rate: 1000, notes: "partial load" }
];
const base = { geo, hidden: {}, origin: "", radius: 0, dest: "", destRadius: 0, loadSize: "", lenMax: 53, wtMax: 48000 };

test("length strings parse defensively", () => {
  assert.equal(core.parseLengthFt("26 ft"), 26);
  assert.equal(core.parseLengthFt("53'"), 53);
  assert.equal(core.parseLengthFt("48"), 48);
  assert.equal(core.parseLengthFt("48-53 ft"), 53);
  assert.equal(core.parseLengthFt("636 in"), 53);
  assert.equal(core.parseLengthFt(""), null);
  assert.equal(core.parseLengthFt(null), null);
});

test("weight strings parse defensively", () => {
  assert.equal(core.parseWeightLbs("42,000 lbs"), 42000);
  assert.equal(core.parseWeightLbs("10k"), 10000);
  assert.equal(core.parseWeightLbs("10.5k"), 10500);
  assert.equal(core.parseWeightLbs("8500"), 8500);
  assert.equal(core.parseWeightLbs("2 tons"), 4000);
  assert.equal(core.parseWeightLbs(""), null);
  assert.equal(core.parseWeightLbs(null), null);
});

test("TL/LTL classifier uses explicit markers first, then numeric/equipment fallback", () => {
  assert.equal(core.classifyLoadSize(posts[0]), "TL");
  assert.equal(core.classifyLoadSize(posts[1]), "LTL");
  assert.equal(core.classifyLoadSize(posts[2]), "LTL");
  assert.equal(core.classifyLoadSize(posts[3]), "TL");
  assert.equal(core.classifyLoadSize(posts[7]), "LTL");

  assert.equal(core.classifyLoadSize({ notes: "LTL partial", equipment: "Dry Van", weight: "48,000 lbs", truckLength: "53 ft" }), "LTL");
  assert.equal(core.classifyLoadSize({ notes: "Full truckload", equipment: "Box Truck", weight: "8,000 lbs", truckLength: "26 ft" }), "TL");
  assert.equal(core.classifyLoadSize({ equipment: "Dry Van", weight_lbs: 42000, length_ft: 53 }), "TL");
  assert.equal(core.classifyLoadSize({ equipment: "Box Truck", weight_lbs: 8000, length_ft: 26 }), "LTL");
  assert.equal(core.classifyLoadSize({ equipment: "Reefer", weight: "48,000 lbs", truckLength: "53 ft" }), "TL");
  assert.equal(core.classifyLoadSize({ equipment: "Power Only", weight: "8500" }), "LTL");
  assert.equal(core.classifyLoadSize({ equipment: "Flatbed" }), "TL");
  assert.equal(core.classifyLoadSize({ equipment: "Unknown" }), "");
});

test("default bounds hide zero loads, including blank length and weight", () => {
  const out = core.filterLoads(posts, base);
  assert.equal(out.list.length, posts.length);
  assert.equal(out.stats.blankLengthHidden, 0);
  assert.equal(out.stats.blankWeightHidden, 0);
});

test("active length filter excludes missing/out-of-range rows and reports blanks", () => {
  const out = core.filterLoads(posts, { ...base, lenMax: 30 });
  assert.deepEqual(out.list.map((l) => l.id), [2, 8]);
  assert.equal(out.stats.blankLengthHidden, 2);
  assert.equal(out.stats.blankWeightHidden, 0);
});

test("active weight filter excludes missing/out-of-range rows and reports blanks", () => {
  const out = core.filterLoads(posts, { ...base, wtMax: 12000 });
  assert.deepEqual(out.list.map((l) => l.id), [2, 3, 4, 8]);
  assert.equal(out.stats.blankLengthHidden, 0);
  assert.equal(out.stats.blankWeightHidden, 1);
});

test("load size filter partitions explicit and board-like rows", () => {
  assert.deepEqual(core.filterLoads(posts, { ...base, loadSize: "TL" }).list.map((l) => l.id), [1, 4, 5, 6]);
  assert.deepEqual(core.filterLoads(posts, { ...base, loadSize: "LTL" }).list.map((l) => l.id), [2, 3, 7, 8]);
});

test("origin radius uses the deadhead estimate and keeps exact origin text", () => {
  const exact = core.filterLoads(posts, { ...base, origin: "Nashville, TN", radius: 25 });
  assert.deepEqual(exact.list.map((l) => l.id), [4, 8]);
  const wider = core.filterLoads(posts, { ...base, origin: "Nashville, TN", radius: 300, from: geo.coords("Nashville, TN") });
  assert.ok(wider.list.some((l) => l.id === 5), "Atlanta is within the 300 mi road estimate of Nashville");
  assert.ok(!wider.list.some((l) => l.id === 1), "Detroit is outside 300 mi of Nashville");
});

test("destination radius uses Haversine when coordinates resolve", () => {
  const any = core.filterLoads(posts, { ...base, dest: "FL", destRadius: 0 });
  assert.deepEqual(any.list.map((l) => l.id), [2, 5, 8]);
  const near = core.filterLoads(posts, { ...base, dest: "Miami, FL", destRadius: 25 });
  assert.deepEqual(near.list.map((l) => l.id), [2, 8]);
});

test("destination radius falls back to exact city/state when coordinates are unavailable", () => {
  const unknown = [
    { id: 91, origin: "Mystery, ZZ", dest: "Nowhere, ZZ", equip: "Box Truck", truckLength: "26 ft", weight: "10k" },
    { id: 92, origin: "Mystery, ZZ", dest: "Somewhere, ZZ", equip: "Box Truck", truckLength: "26 ft", weight: "10k" }
  ];
  const out = core.filterLoads(unknown, { ...base, dest: "Nowhere, ZZ", destRadius: 50 });
  assert.deepEqual(out.list.map((l) => l.id), [91]);
});

test("filter reset plans clear exactly one filter and Clear All resets everything", () => {
  const cases = {
    origin: { origin: "", radius: "" },
    dest: { dest: "", destRadius: "" },
    equip: { equip: "" },
    loadSize: { loadSize: "" },
    len: { maxLen: "53" },
    wt: { maxWt: "48000" },
    pickup: { pickup: "", pickupM: "" },
    rated: { ratedOnly: false },
    maxWeight: { maxWeight: "" },
    minRpm: { minRpm: "" }
  };
  for (const [key, expected] of Object.entries(cases)) {
    const plan = core.filterResetPlan(key);
    for (const [field, value] of Object.entries(expected)) {
      assert.equal(plan[field], value, `${key}.${field}`);
    }
    const allowed = new Set(Object.keys(expected));
    for (const field of Object.keys(plan)) assert.ok(allowed.has(field), `${key} does not touch ${field}`);
  }
  const all = core.filterResetPlan("all");
  assert.equal(all.origin, "");
  assert.equal(all.radius, "");
  assert.equal(all.dest, "");
  assert.equal(all.destRadius, "");
  assert.equal(all.equip, "");
  assert.equal(all.loadSize, "");
  assert.equal(all.pickup, "");
  assert.equal(all.pickupM, "");
  assert.equal(all.maxWeight, "");
  assert.equal(all.minRpm, "");
  assert.equal(all.maxLen, "53");
  assert.equal(all.maxWt, "48000");
  assert.equal(all.ratedOnly, false);
});

