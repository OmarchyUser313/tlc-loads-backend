// the operator — truck route helpers shared by functions/api/route.js and the
// standalone route-ui module. Pure JS: no imports, no network, no D1.
//
// Scope and hard data rules:
//   * Builds a Valhalla /route request body for truck costing using only the two
//     equipment profiles the operator publishes. Dimensions are converted to metres
//     for Valhalla; nothing here invents a dimension.
//   * Decodes Valhalla's polyline6 shape, simplifies it (Douglas-Peucker) and
//     projects it with the exact Map Option A projection used by board-ui.js
//     (w=960, h=520, pad=22, LAT 24.5..49.5, LON -125..-66.5).
//   * Toll handling is a BOOLEAN FLAG plus toll DISTANCE. No dollar figure, no
//     rate, no "toll cost" field is produced anywhere in this file or its output.
//   * Every response and every rendered card must carry DISCLAIMER verbatim.
//
// Toll field shapes vary between Valhalla builds and coverage extracts, so
// extractTolls() reads several possible shapes defensively. It never guesses a
// toll from a route name and never emits money.

export const DISCLAIMER =
  "Route and clearance estimates come from volunteer map data. They may be incomplete or wrong. " +
  "Never rely on this estimate for bridge or legal clearance — verify with the shipper, the route, " +
  "and posted signs before you roll.";

export const ATTRIBUTION = "Route data © OpenStreetMap contributors (ODbL)";

export const LABEL = "Truck-route mileage estimate (OSM/Valhalla)";

export const TOLL_LABEL = "Toll road on route — cost not included";

export const MAP_W = 960;
export const MAP_H = 520;
export const MAP_PAD = 22;
export const LAT_LO = 24.5;
export const LAT_HI = 49.5;
export const LON_LO = -125;
export const LON_HI = -66.5;

// Road distance is a straight-line great-circle distance times this factor, the
// same 1.18 the board has used since us-cities.js. Fallback only.
export const ROAD_FACTOR = 1.18;
export const FALLBACK_MPH = 55;

const FT_TO_M = 0.3048;
const LB_TO_MT = 0.00045359237;
const MI_PER_KM = 0.621371;
const R_MILES = 3958.7613; // mean Earth radius, statute miles

const round = (v, d) => {
  const f = Math.pow(10, d);
  return Math.round(Number(v) * f) / f;
};

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// Two profiles, exactly as published. weightMt is metric tonnes (Valhalla
// expects metric weight), so 26,000 lb and 48,000 lb are converted, not copied.
export const TRUCK_PROFILES = {
  "Box Truck": {
    label: "Box Truck",
    lengthFt: 26,
    heightFt: 12.5,
    widthFt: 8.5,
    weightLb: 26000,
    description: "26 ft box · 12'6\" high · 8'6\" wide · 26,000 lb",
  },
  "Power Only": {
    label: "Power Only",
    lengthFt: 70,
    heightFt: 13.5,
    widthFt: 8.5,
    weightLb: 48000,
    description: "70 ft combination · 13'6\" high · 8'6\" wide · 48,000 lb",
  },
};

export const EQUIPMENT = Object.keys(TRUCK_PROFILES);

export function truckProfile(equipment) {
  const p = TRUCK_PROFILES[equipment] || TRUCK_PROFILES["Box Truck"];
  return {
    label: p.label,
    description: p.description,
    lengthFt: p.lengthFt,
    heightFt: p.heightFt,
    widthFt: p.widthFt,
    weightLb: p.weightLb,
    lengthM: round(p.lengthFt * FT_TO_M, 3),
    heightM: round(p.heightFt * FT_TO_M, 3),
    widthM: round(p.widthFt * FT_TO_M, 3),
    weightMt: round(p.weightLb * LB_TO_MT, 3),
  };
}

// Valhalla /route body. POST this as JSON. If a deployment only accepts the
// GET ?json= form, functions/api/route.js retries that way automatically.
export function buildRouteRequest({ originLL, destLL, equipment }) {
  const p = truckProfile(equipment);
  return {
    locations: [
      { lat: Number(originLL[0]), lon: Number(originLL[1]), type: "break" },
      { lat: Number(destLL[0]), lon: Number(destLL[1]), type: "break" },
    ],
    costing: "truck",
    costing_options: {
      truck: {
        height: p.heightM,
        width: p.widthM,
        length: p.lengthM,
        weight: p.weightMt,
        // Clearance/truck routing only. Toll avoidance is a preference in
        // Valhalla, never a cost model; we surface a flag, never dollars.
        use_tolls: 0.5,
      },
    },
    directions_options: { units: "miles", language: "en-US" },
    shape_format: "polyline6",
  };
}

// ---------------------------------------------------------------- polyline6

export function decodePolyline6(encoded, precision) {
  const prec = Number.isFinite(Number(precision)) ? Number(precision) : 6;
  const factor = Math.pow(10, prec);
  const str = String(encoded == null ? "" : encoded);
  if (!str) return [];
  const out = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  while (index < str.length) {
    let shift = 0;
    let result = 0;
    let b;
    do {
      if (index >= str.length) return [];
      b = str.charCodeAt(index++) - 63;
      if (b < 0 || b > 63 || shift > 30) return [];
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      if (index >= str.length) return [];
      b = str.charCodeAt(index++) - 63;
      if (b < 0 || b > 63 || shift > 30) return [];
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    out.push([lat / factor, lon / factor]);
  }
  return out;
}

export function encodePolyline6(points, precision) {
  const prec = Number.isFinite(Number(precision)) ? Number(precision) : 6;
  const factor = Math.pow(10, prec);
  const enc = (v) => {
    let value = v < 0 ? ~(v << 1) : v << 1;
    let out = "";
    while (value >= 0x20) {
      out += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
      value >>= 5;
    }
    return out + String.fromCharCode(value + 63);
  };
  let lastLat = 0;
  let lastLon = 0;
  let out = "";
  for (const p of Array.isArray(points) ? points : []) {
    const lat = Math.round(Number(p[0]) * factor);
    const lon = Math.round(Number(p[1]) * factor);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    out += enc(lat - lastLat) + enc(lon - lastLon);
    lastLat = lat;
    lastLon = lon;
  }
  return out;
}

// ---------------------------------------------------------------- projection

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Byte-for-byte the Map Option A projection in board-ui.js:391-395, so a route
// drawn here lands on the same pixel as the board's own lane arcs.
export function projectXY(ll) {
  const lat = clamp(Number(ll[0]), LAT_LO, LAT_HI);
  const lon = clamp(Number(ll[1]), LON_LO, LON_HI);
  return [
    Math.round(MAP_PAD + (lon - LON_LO) / (LON_HI - LON_LO) * (MAP_W - 2 * MAP_PAD)),
    Math.round(MAP_PAD + (LAT_HI - lat) / (LAT_HI - LAT_LO) * (MAP_H - 2 * MAP_PAD)),
  ];
}

// ---------------------------------------------------------------- simplify

// Douglas-Peucker over [x, y] pixel points. Endpoints are always kept; a point
// survives when it is farther than `tolerance` px from the segment it sits on.
export function simplifyXY(points, tolerance) {
  const pts = Array.isArray(points) ? points.filter((p) => Array.isArray(p) && p.length >= 2) : [];
  if (pts.length <= 2) return pts.map((p) => [p[0], p[1]]);
  const tol = Number(tolerance) > 0 ? Number(tolerance) : 1.5;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const pair = stack.pop();
    const first = pair[0];
    const last = pair[1];
    if (last - first <= 1) continue;
    const ax = pts[first][0];
    const ay = pts[first][1];
    const bx = pts[last][0];
    const by = pts[last][1];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let maxD = -1;
    let idx = -1;
    for (let i = first + 1; i < last; i++) {
      const px = pts[i][0];
      const py = pts[i][1];
      let d;
      if (len2 === 0) {
        d = Math.hypot(px - ax, py - ay);
      } else {
        let t = ((px - ax) * dx + (py - ay) * dy) / len2;
        t = clamp(t, 0, 1);
        d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      }
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([first, idx], [idx, last]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push([pts[i][0], pts[i][1]]);
  return out;
}

// Decoded lat/lon -> simplified pixel points ready for the SVG path layer.
export function shapeToPointsXY(pointsGeo, tolerance) {
  const xy = (Array.isArray(pointsGeo) ? pointsGeo : []).map(projectXY);
  return simplifyXY(xy, tolerance);
}

export function toPath(pointsXY) {
  const pts = Array.isArray(pointsXY) ? pointsXY : [];
  if (!pts.length) return "";
  return pts
    .map((p, i) => (i === 0 ? "M" : "L") + p[0] + " " + p[1])
    .join(" ");
}

// ---------------------------------------------------------------- tolls

function unitsToMiles(units) {
  const u = String(units || "miles").toLowerCase();
  return u.startsWith("kilometer") || u === "km" ? "km" : "mi";
}

// Returns { hasTolls, tollMiles }. Distances are converted to miles when the
// response is metric. There is deliberately no cost/price field: a toll is a
// flag and a distance, nothing more.
export function extractTolls(input) {
  const trip = input && input.trip ? input.trip : input && input.legs ? input : null;
  const source = trip || {};
  const units = unitsToMiles((input && input.units) || source.units || "miles");
  const toMiles = (v) => (units === "km" ? num(v) * MI_PER_KM : num(v));

  let hasTolls = false;
  let declared = 0;
  let summed = 0;

  const summary = source.summary || {};
  if (summary.has_toll === true || summary.has_tolls === true) hasTolls = true;
  if (summary.toll_length != null) {
    hasTolls = true;
    declared += toMiles(summary.toll_length);
  }
  if (summary.toll_distance != null) {
    hasTolls = true;
    declared += toMiles(summary.toll_distance);
  }

  const legs = Array.isArray(source.legs) ? source.legs : [];
  for (const leg of legs) {
    if (!leg) continue;
    if (leg.toll_length != null) {
      hasTolls = true;
      declared += toMiles(leg.toll_length);
    }
    for (const m of Array.isArray(leg.maneuvers) ? leg.maneuvers : []) {
      if (m && (m.toll === true || m.has_toll === true)) {
        hasTolls = true;
        const len = m.length != null ? m.length : m.distance;
        summed += toMiles(len);
      }
    }
    for (const e of Array.isArray(leg.edges) ? leg.edges : []) {
      if (e && (e.toll === true || e.has_toll === true)) {
        hasTolls = true;
        summed += toMiles(e.length != null ? e.length : e.distance);
      }
    }
  }

  const total = declared > 0 ? declared : summed;
  const tollMiles = hasTolls ? Math.round(total * 10) / 10 : 0;
  return { hasTolls, tollMiles };
}

// ---------------------------------------------------------------- trip -> response

// Turns a Valhalla /route JSON body into the fields /api/route returns.
// Missing pieces degrade to null/[] plus a machine-readable warning; nothing
// here throws on a malformed upstream payload.
export function summarizeTrip(raw) {
  const warnings = [];
  const body = raw && typeof raw === "object" ? raw : {};
  const trip = body.trip && typeof body.trip === "object" ? body.trip : body;
  const legs = Array.isArray(trip.legs) ? trip.legs : [];
  const summary = trip.summary || {};
  const units = unitsToMiles(body.units || trip.units || "miles");
  const toMiles = (v) => (units === "km" ? num(v) * MI_PER_KM : num(v));

  let miles = toMiles(summary.length);
  if (!(miles > 0)) {
    miles = legs.reduce((acc, l) => acc + toMiles(l && l.summary ? l.summary.length : 0), 0);
  }
  if (!(miles > 0)) {
    warnings.push("upstream_missing_distance");
    miles = null;
  } else {
    miles = Math.round(miles * 10) / 10;
  }

  let seconds = num(summary.time);
  if (!(seconds > 0)) {
    seconds = legs.reduce((acc, l) => acc + num(l && l.summary ? l.summary.time : 0), 0);
  }
  const driveMinutes = seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : null;
  if (driveMinutes === null) warnings.push("upstream_missing_time");

  // Each leg shape is independently delta-encoded, so decode per leg and
  // re-encode the concatenated geometry instead of joining raw strings.
  const geo = [];
  for (const leg of legs) {
    const pts = decodePolyline6(leg && leg.shape);
    for (const p of pts) {
      const prev = geo[geo.length - 1];
      if (prev && prev[0] === p[0] && prev[1] === p[1]) continue;
      geo.push(p);
    }
  }
  if (!geo.length && typeof trip.shape === "string") {
    for (const p of decodePolyline6(trip.shape)) geo.push(p);
  }
  if (!geo.length) warnings.push("upstream_missing_shape");

  const polyline6 = geo.length ? encodePolyline6(geo) : null;
  const pointsXY = geo.length ? shapeToPointsXY(geo) : [];

  const tolls = extractTolls(body);

  return {
    miles,
    driveMinutes,
    hasTolls: tolls.hasTolls,
    tollMiles: tolls.tollMiles,
    polyline6,
    pointsXY,
    warnings,
  };
}

// ---------------------------------------------------------------- fallback

export function haversineMiles(a, b) {
  if (!a || !b) return null;
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const la1 = a[0] * rad;
  const la2 = b[0] * rad;
  let h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  h = Math.min(1, Math.max(0, h));
  return 2 * R_MILES * Math.asin(Math.sqrt(h));
}

// Fail-open estimate: straight-line distance times ROAD_FACTOR, and drive time
// at FALLBACK_MPH. Labelled fallback_estimate everywhere; never cached, never
// presented as a routed truck distance.
export function fallbackEstimate(originLL, destLL) {
  const straight = haversineMiles(originLL, destLL);
  if (straight == null) {
    return { miles: null, driveMinutes: null, pointsXY: [], polyline6: null, hasTolls: false, tollMiles: 0 };
  }
  const miles = Math.round(straight * ROAD_FACTOR);
  return {
    miles,
    driveMinutes: Math.max(1, Math.round((miles / FALLBACK_MPH) * 60)),
    pointsXY: [projectXY(originLL), projectXY(destLL)],
    polyline6: null,
    hasTolls: false,
    tollMiles: 0,
  };
}

export function formatDrive(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return "";
  const h = Math.floor(m / 60);
  const mm = Math.round(m % 60);
  if (h <= 0) return mm + " min";
  return h + " h " + String(mm).padStart(2, "0") + " min";
}
