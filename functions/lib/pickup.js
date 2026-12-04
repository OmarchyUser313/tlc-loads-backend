// earlier revision — pickup-date filtering (filter-on-read; D1 rows are NEVER deleted).
//
// How pickup dates are stored today: `posts.pickup_window` is free text typed by
// the poster. The 15 live loads use the form "Mon Nov 23" / "Tue Nov 24"
// (weekday abbrev, month abbrev, 1-2 digit day, NO year, NO time).
//
// Parsing policy (deliberately conservative / fail-open):
//  * Recognise weekday + month + day tokens (and an optional explicit 4-digit
//    year). Day must be a real calendar day.
//  * With no explicit year, infer the year from a candidate set {Y-1,Y,Y+1,Y+2}
//    where Y is the America/New_York current year; when a weekday is present it
//    must match the computed weekday for that candidate (a strong check: the
//    weekday pins the year within this window).
//  * Candidates are bounded to +/-180 days around "today" (NY date). If a
//    weekday was supplied but NO candidate lands in that window, the string is
//    treated as UNPARSEABLE and the load is KEPT (fail open). An unparseable or
//    ambiguous string is always kept; only a confidently parsed past date is
//    hidden.
//  * "Today" is a calendar date in America/New_York via Intl, not UTC.
//  * Comparison is on YYYY-MM-DD strings (lexicographic == chronological).

const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2,
  apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6,
  aug: 7, august: 7, sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const WEEKDAYS = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const pad2 = (n) => (n < 10 ? "0" + n : "" + n);
const ymd = (y, m, d) => y + "-" + pad2(m + 1) + "-" + pad2(d);

/** Calendar date (YYYY-MM-DD) in America/New_York for `now`. */
export function nyToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return get("year") + "-" + get("month") + "-" + get("day");
}

function shiftDate(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return ymd(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
}

/**
 * Parse a pickup_window string against a NY "today" date.
 * Returns { parseable, date|null, raw, reason?, weekdayVerified, explicitYear }.
 */
export function parsePickup(input, todayStr) {
  if (typeof input !== "string") return { parseable: false, raw: input, reason: "not-a-string" };
  const raw = input.trim();
  if (!raw) return { parseable: false, raw, reason: "empty" };

  let explicitYear = null;
  const cleaned = raw.replace(/,?\s*\b((?:19|20)\d{2})\b\s*$/, (_m, y) => { explicitYear = Number(y); return " " + y; });
  const tokens = cleaned.toLowerCase().replace(/[^a-z0-9\s,]/g, " ").split(/[\s,]+/).filter(Boolean);

  let weekday = null, month = null, day = null;
  for (const t of tokens) {
    if (weekday === null && has(WEEKDAYS, t)) { weekday = WEEKDAYS[t]; continue; }
    if (month === null && has(MONTHS, t)) { month = MONTHS[t]; continue; }
    if (day === null && /^\d{1,2}$/.test(t)) {
      const n = Number(t);
      if (n >= 1 && n <= 31) day = n;
    }
  }
  if (month === null || day === null) return { parseable: false, raw, reason: "no-month-or-day" };
  const probe = new Date(Date.UTC(2000, month, day));
  if (probe.getUTCMonth() !== month) return { parseable: false, raw, reason: "invalid-calendar-day" };

  const currentYear = Number(todayStr.slice(0, 4));
  const years = explicitYear !== null ? [explicitYear] : [currentYear - 1, currentYear, currentYear + 1, currentYear + 2];
  const candidates = [];
  for (const y of years) {
    const wd = new Date(Date.UTC(y, month, day)).getUTCDay();
    if (weekday !== null && wd !== weekday) continue;
    candidates.push({ year: y, date: ymd(y, month, day) });
  }
  if (!candidates.length) return { parseable: false, raw, reason: "no-weekday-match" };

  if (explicitYear !== null) {
    return { parseable: true, date: candidates[0].date, raw, weekdayVerified: weekday !== null, explicitYear: true };
  }

  const lo = shiftDate(todayStr, -180), hi = shiftDate(todayStr, 180);
  const bounded = candidates.filter((c) => c.date >= lo && c.date <= hi);
  // A weekday that matches no nearby year is ambiguous -> keep the load.
  if (weekday !== null && !bounded.length) return { parseable: false, raw, reason: "weekday-out-of-window" };
  const pool = bounded.length ? bounded : candidates;
  const future = pool.filter((c) => c.date >= todayStr).sort((a, b) => a.date.localeCompare(b.date));
  const chosen = future.length ? future[0] : pool.slice().sort((a, b) => b.date.localeCompare(a.date))[0];
  return { parseable: true, date: chosen.date, raw, weekdayVerified: weekday !== null, explicitYear: false };
}

/** True only when the pickup date was parsed AND is strictly before NY today. */
export function isPastPickup(pickup, todayStr) {
  const p = parsePickup(pickup, todayStr);
  return p.parseable && p.date < todayStr;
}

/** Filter raw D1 rows (with a `pickup_window` field); keeps rows in D1. */
export function filterFreshRows(rows, todayStr) {
  return rows.filter((r) => !isPastPickup(r.pickup_window, todayStr));
}
