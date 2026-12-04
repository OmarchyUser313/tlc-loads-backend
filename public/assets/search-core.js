/* TLC Loads search core: pure parsing/filter helpers shared by the board and tests. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TLCSearchCore = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function parseLengthFt(value) {
    if (value == null) return null;
    var s = String(value).toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ").trim();
    if (!s) return null;
    var nums = s.match(/\d+(?:\.\d+)?/g);
    if (!nums || !nums.length) return null;
    var n = Math.max.apply(null, nums.map(Number));
    if (!isFinite(n) || n <= 0) return null;
    if (/\bin(?:ch(?:es)?)?\b/.test(s) && !/\bft\b|'/.test(s)) n = n / 12;
    if (n > 80) return null;
    return Math.round(n * 10) / 10;
  }

  function parseWeightLbs(value) {
    if (value == null) return null;
    var s = String(value).toLowerCase().replace(/,/g, "").replace(/\s+/g, " ").trim();
    if (!s) return null;
    var m = s.match(/(\d+(?:\.\d+)?)\s*k\b/);
    if (m) {
      var k = Number(m[1]) * 1000;
      return isFinite(k) && k > 0 ? Math.round(k) : null;
    }
    m = s.match(/(\d+(?:\.\d+)?)/);
    if (!m) return null;
    var n = Number(m[1]);
    if (!isFinite(n) || n <= 0) return null;
    if (/\btons?\b/.test(s)) n *= 2000;
    return Math.round(n);
  }

  function classifyLoadSize(l) {
    var text = [l && l.notes, l && l.commodity, l && l.equipment, l && l.equip,
      l && l.truckLength, l && l.weight].filter(Boolean).join(" ").toLowerCase();
    if (/\b(ltl|partial|less\s+than\s+(?:a\s+)?truckload)\b/.test(text)) return "LTL";
    if (/\b(ftl|full\s+truckload|full\s+load|truckload|tl)\b/.test(text)) return "TL";

    // Explicit words always win above. When they are absent, use only the
    // numeric attributes already on the row. Deterministic fallback:
    //   30,000 lb+ or 48 ft+ -> TL
    //   15,000 lb or less, or 26 ft or less -> LTL
    // Equipment is the last resort only when both numeric values are absent:
    //   Box Truck / Hotshot -> LTL; Dry Van / Reefer / Flatbed / Power Only -> TL.
    // No marker, no number, and no known equipment still stays unclassified and
    // appears only under All.
    var weight = parseWeightLbs(l && (l.weight_lbs != null ? l.weight_lbs : l.weight));
    var length = parseLengthFt(l && (l.length_ft != null ? l.length_ft : l.truckLength));
    if (weight != null && weight >= 30000) return "TL";
    if (length != null && length >= 48) return "TL";
    if (weight != null && weight <= 15000) return "LTL";
    if (length != null && length <= 26) return "LTL";
    var equip = norm(l && (l.equipment || l.equip));
    if (/\b(box truck|hotshot)\b/.test(equip)) return "LTL";
    if (/\b(dry van|reefer|flatbed|power only)\b/.test(equip)) return "TL";
    return "";
  }

  function norm(s) { return String(s == null ? "" : s).toLowerCase().replace(/\s+/g, " ").trim(); }

  // --- Pickup-date helpers -------------------------------------------------
  // Pickup text arrives as free text like "Thu Dec 3" / "Fri Dec 4 8:00 AM"
  // (weekday abbrev, month abbrev, day, NO year). Parsing mirrors
  // functions/lib/pickup.js: infer the year from {Y-1,Y,Y+1,Y+2}, require the
  // weekday to match when one was supplied, bound candidates to +/-180 days.
  // Unparseable text is kept by the filter (fail open), same policy as D1 reads.
  var MONTH_INDEX = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
    may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
    sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
    dec: 11, december: 11
  };
  var WEEKDAY_INDEX = {
    sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
    wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
    fri: 5, friday: 5, sat: 6, saturday: 6
  };

  function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  function pad2(n) { return n < 10 ? "0" + n : "" + n; }
  function isoDate(y, m, d) { return y + "-" + pad2(m + 1) + "-" + pad2(d); }

  // Calendar date in America/New_York (the same clock the D1 reads use), YYYY-MM-DD.
  function nyDateString(now) {
    var d = now instanceof Date ? now : new Date();
    try {
      var parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"
      }).formatToParts(d);
      var y = "", m = "", day = "";
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === "year") y = parts[i].value;
        else if (parts[i].type === "month") m = parts[i].value;
        else if (parts[i].type === "day") day = parts[i].value;
      }
      if (y && m && day) return y + "-" + m + "-" + day;
    } catch (e) { /* fall through to local time */ }
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function shiftIsoDays(iso, days) {
    var b = iso.split("-");
    var dt = new Date(Date.UTC(Number(b[0]), Number(b[1]) - 1, Number(b[2]) + days));
    return dt.getUTCFullYear() + "-" + pad2(dt.getUTCMonth() + 1) + "-" + pad2(dt.getUTCDate());
  }

  // Returns YYYY-MM-DD for a pickup string, or null when it cannot be read.
  function parsePickupIso(input, todayIso) {
    if (typeof input !== "string") return null;
    var raw = input.trim();
    if (!raw) return null;
    var explicitYear = null;
    var cleaned = raw.replace(/,?\s*\b((?:19|20)\d{2})\b\s*$/, function (m, y) { explicitYear = Number(y); return " " + y; });
    var tokens = cleaned.toLowerCase().replace(/[^a-z0-9\s,]/g, " ").split(/[\s,]+/).filter(Boolean);
    var weekday = null, month = null, day = null;
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (weekday === null && hasOwn(WEEKDAY_INDEX, t)) { weekday = WEEKDAY_INDEX[t]; continue; }
      if (month === null && hasOwn(MONTH_INDEX, t)) { month = MONTH_INDEX[t]; continue; }
      if (day === null && /^\d{1,2}$/.test(t)) {
        var n = Number(t);
        if (n >= 1 && n <= 31) day = n;
      }
    }
    if (month === null || day === null) return null;
    if (new Date(Date.UTC(2000, month, day)).getUTCMonth() !== month) return null;

    var currentYear = Number(todayIso.slice(0, 4));
    var years = explicitYear !== null ? [explicitYear] : [currentYear - 1, currentYear, currentYear + 1, currentYear + 2];
    var candidates = [];
    for (var y = 0; y < years.length; y++) {
      if (weekday !== null && new Date(Date.UTC(years[y], month, day)).getUTCDay() !== weekday) continue;
      candidates.push(isoDate(years[y], month, day));
    }
    if (!candidates.length) return null;
    if (explicitYear !== null) return candidates[0];

    var lo = shiftIsoDays(todayIso, -180), hi = shiftIsoDays(todayIso, 180);
    var bounded = candidates.filter(function (d) { return d >= lo && d <= hi; });
    if (weekday !== null && !bounded.length) return null;
    var pool = bounded.length ? bounded : candidates;
    var future = pool.filter(function (d) { return d >= todayIso; }).sort();
    if (future.length) return future[0];
    return pool.slice().sort().pop();
  }

  // Rated Only: live /api/posts carries `rating: null` on every row (ratings are
  // not populated), so the old `!Number(l.rating)` test hid every load. The
  // price shown to carriers is `rate`; treat only positive numeric values as rated.
  function ratedLoad(l) {
    var raw = l && l.rate;
    var n = typeof raw === "string" ? Number(raw.replace(/[^0-9.\-]/g, "")) : Number(raw);
    return isFinite(n) && n > 0;
  }

  function placeMatches(text, query) {
    var t = norm(text), q = norm(query);
    if (!q) return true;
    if (t.indexOf(q) >= 0) return true;
    var parts = t.split(",").map(function (p) { return p.trim(); });
    return parts[0] === q || (parts[1] || "") === q;
  }

  function filterLoads(posts, opts) {
    var o = opts || {};
    var g = o.geo || {};
    var stats = { blankLengthHidden: 0, blankWeightHidden: 0 };
    var lenMax = o.lenMax == null ? 53 : Number(o.lenMax);
    var wtMax = o.wtMax == null ? 48000 : Number(o.wtMax);
    var lenActive = isFinite(lenMax) && lenMax < 53;
    var wtActive = isFinite(wtMax) && wtMax < 48000;
    var list = (posts || []).filter(function (l) {
      if (o.hidden && o.hidden[l.id]) return false;
      if (o.equip && String(l.equip || "").toLowerCase() !== String(o.equip).toLowerCase()) return false;
      if (o.ratedOnly && !ratedLoad(l)) return false;
      if (o.maxWeight && Number(String(l.weight || "").replace(/[^0-9]/g, "")) > Number(o.maxWeight)) return false;
      if (o.minRpm && o.rpm && Number(o.rpm(l)) < Number(o.minRpm)) return false;
      if (o.loadSize && classifyLoadSize(l) !== o.loadSize) return false;

      if (o.dest) {
        var exactDest = placeMatches(l.dest, o.dest);
        var dr = Number(o.destRadius || 0);
        if (dr > 0) {
          var dd = g.haversineMiles ? g.haversineMiles(o.dest, l.dest) : null;
          if (dd != null) { if (dd > dr) return false; }
          else if (!exactDest) return false;
        } else if (!exactDest) return false;
      }

      if (o.origin) {
        var exactOrigin = placeMatches(l.origin, o.origin);
        if (!exactOrigin) {
          var r = Number(o.radius || 0);
          if (!r || !o.from) return false;
          var oc = g.coords ? g.coords(l.origin) : null;
          if (!oc || !g.deadheadMiles) return false;
          var dh = g.deadheadMiles(o.from, l.origin);
          if (dh == null || Number(dh) > r) return false;
        }
      }

      if (lenActive) {
        var len = parseLengthFt(l.truckLength);
        if (len == null) { stats.blankLengthHidden += 1; return false; }
        if (len > lenMax) return false;
      }
      if (wtActive) {
        var wt = parseWeightLbs(l.weight);
        if (wt == null) { stats.blankWeightHidden += 1; return false; }
        if (wt > wtMax) return false;
      }

      if (o.pickup) {
        var pk = String(o.pickup).toLowerCase();
        if (pk === "today" || pk === "tomorrow" || pk === "3") {
          var todayIso = (o.today && /^\d{4}-\d{2}-\d{2}$/.test(o.today)) ? o.today : nyDateString();
          var firstDay = shiftIsoDays(todayIso, pk === "tomorrow" ? 1 : 0);
          var lastDay = shiftIsoDays(firstDay, pk === "3" ? 2 : 0);
          var pickupIso = parsePickupIso(l.pickup, todayIso);
          // Unreadable pickup text stays visible (fail open, like functions/lib/pickup.js).
          if (pickupIso && (pickupIso < firstDay || pickupIso > lastDay)) return false;
        } else if (String(l.pickup || "").toLowerCase().indexOf(pk) < 0) return false;
      }
      return true;
    });
    return { list: list, stats: stats };
  }

  function filterResetPlan(key) {
    var all = {
      origin: "", radius: "", dest: "", destRadius: "", equip: "", loadSize: "",
      pickup: "", pickupM: "", maxWeight: "", minRpm: "", maxLen: "53", maxWt: "48000", ratedOnly: false
    };
    if (key === "all") return all;
    var plans = {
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
    return plans[key] || {};
  }

  return {
    parseLengthFt: parseLengthFt,
    parseWeightLbs: parseWeightLbs,
    classifyLoadSize: classifyLoadSize,
    placeMatches: placeMatches,
    filterLoads: filterLoads,
    filterResetPlan: filterResetPlan
  };
});
