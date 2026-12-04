// Input validation for every public write route.
// Rule: validation never rewrites a truthful field into a false one. Optional
// fields are stored exactly as typed (trimmed) or as NULL when empty.
const LIMITS = {
  origin: 120, dest: 120, equipment: 80, weight: 80, pickup_window: 160,
  contact: 160, reason: 300,
  // v5
  commodity: 80, notes: 500, broker_phone: 40, broker_email: 160,
  truck_length: 40, source_ref: 60,
  company: 160, lanes: 200, mc_dot: 40, home_base: 120,
  carrier_name: 160, max_weight: 20,
};

function s(v) { return typeof v === "string" ? v.trim() : ""; }
// Forms sometimes post numbers (max_weight, MC number). Accept finite numbers
// as their string form instead of silently dropping them.
function anyStr(v) {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isEmail(v) {
  const t = s(v);
  return t.length <= LIMITS.broker_email && EMAIL_RE.test(t);
}

// A phone is accepted as typed; it just has to contain a real number of digits.
export function isPhone(v) {
  const t = s(v);
  if (!t || t.length > LIMITS.broker_phone) return false;
  if (!/^[0-9()+.\-\s xXextEXT#]+$/.test(t)) return false;
  return (t.match(/\d/g) || []).length >= 7;
}

// Never accept COI / factoring / banking data on any form.
const FORBIDDEN_KEY_RE = /(coi|insurance|certificate|factoring|factorlogin|bank|routing|accountnumber|account|iban|swift|card|cvv|cvc|ssn|ein|taxid|w9|ach)/;

export function forbiddenKeys(body) {
  if (!body || typeof body !== "object") return [];
  const hits = [];
  for (const k of Object.keys(body)) {
    const norm = String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (FORBIDDEN_KEY_RE.test(norm)) hits.push(k);
  }
  return hits;
}

export function validatePost(b) {
  b = b || {};
  const errors = [];
  const origin = s(b.origin), dest = s(b.dest), pickup_window = s(b.pickup_window || b.pickupWindow);
  const rate = Number(b.rate);
  let miles = null;
  const milesRaw = b.miles;
  if (milesRaw !== undefined && milesRaw !== null && String(milesRaw).trim() !== "") {
    miles = Number(milesRaw);
    if (!Number.isInteger(miles) || miles < 1 || miles > 99999) errors.push("miles must be a whole number between 1 and 99999");
  }
  if (!origin) errors.push("origin is required");
  if (!dest) errors.push("destination is required");
  if (dest.toLowerCase().indexOf("anywhere") > -1) errors.push("“Destination anywhere” posts are not allowed — enter the real delivery city");
  if (!Number.isInteger(rate) || rate < 100) errors.push("rate must be at least 100");
  if (!pickup_window) errors.push("pickup window is required");
  for (const [k, v] of Object.entries({ origin, dest, pickup_window })) {
    if (v.length > LIMITS[k]) errors.push(k + " is too long");
  }
  const fields = { equipment: s(b.equipment), weight: s(b.weight), poster_contact: s(b.poster_contact || b.contact) };
  for (const [k, v] of Object.entries(fields)) {
    if (v.length > LIMITS[k === "poster_contact" ? "contact" : k]) errors.push(k + " is too long");
  }
  const terms = b.terms === "btc" ? "btc" : "net30";

  // v5 optional fields. Aliases keep the old form working.
  const commodity = s(b.commodity);
  const notes = s(b.notes);
  const broker_phone = s(b.broker_phone || b.phone);
  const broker_email = s(b.broker_email || b.email);
  const truck_length = s(b.truck_length || b.length);
  const source_ref = s(b.source_ref);
  if (commodity.length > LIMITS.commodity) errors.push("commodity is too long");
  if (notes.length > LIMITS.notes) errors.push("notes is too long");
  if (truck_length.length > LIMITS.truck_length) errors.push("truck length is too long");
  if (source_ref.length > LIMITS.source_ref) errors.push("source ref is too long");
  if (broker_phone && !isPhone(broker_phone)) errors.push("broker phone does not look like a phone number");
  if (broker_email && !isEmail(broker_email)) errors.push("broker email does not look like an email address");

  return {
    ok: errors.length === 0,
    errors,
    value: {
      origin, dest, miles, rate, pickup_window,
      equipment: fields.equipment, weight: fields.weight,
      poster_contact: fields.poster_contact, terms,
      commodity, notes, broker_phone, broker_email, truck_length, source_ref,
    },
  };
}

export function validateReport(b) {
  const errors = [];
  const loadId = Number(b.loadId || b.load_id);
  const reason = s(b.reason).slice(0, LIMITS.reason);
  if (!Number.isInteger(loadId) || loadId < 1) errors.push("loadId is required");
  return { ok: errors.length === 0, errors, value: { loadId, reason } };
}

// v5 — carrier signup. Required: company, equipment, contact, mc_dot.
// Deliberately has no COI, factoring or banking field.
export function validateCarrier(b) {
  b = b || {};
  const errors = [];
  const bad_keys = forbiddenKeys(b);
  if (bad_keys.length) errors.push("we never ask for COI, factoring login or banking details — remove: " + bad_keys.join(", "));

  const company = anyStr(b.company);
  const equipment = anyStr(b.equipment);
  const lanes = anyStr(b.lanes);
  const contact = anyStr(b.contact);
  const mc_dot = anyStr(b.mc_dot || b.mcDot || b.mc);
  const home_base = anyStr(b.home_base || b.homeBase);
  const truck_length = anyStr(b.truck_length || b.truckLength || b.length);
  const max_weight = anyStr(b.max_weight || b.maxWeight);

  if (!company) errors.push("company is required");
  if (company.length > LIMITS.company) errors.push("company is too long");
  if (!equipment) errors.push("equipment is required");
  if (equipment.length > LIMITS.equipment) errors.push("equipment is too long");
  if (!contact) errors.push("contact is required");
  if (contact.length > LIMITS.contact) errors.push("contact is too long");
  if (!mc_dot) errors.push("MC or DOT number is required");
  if (mc_dot.length > LIMITS.mc_dot) errors.push("MC/DOT is too long");
  if (mc_dot && !/\d/.test(mc_dot)) errors.push("MC/DOT must contain digits");
  if (lanes.length > LIMITS.lanes) errors.push("lanes is too long");
  if (home_base.length > LIMITS.home_base) errors.push("home base is too long");
  if (truck_length.length > LIMITS.truck_length) errors.push("truck length is too long");

  let max_weight_value = "";
  if (max_weight) {
    const n = Number(max_weight);
    if (!Number.isInteger(n) || n < 1 || n > 200000) errors.push("max weight must be a whole number of pounds between 1 and 200000");
    else max_weight_value = String(n);
  }

  return {
    ok: errors.length === 0,
    errors,
    value: { company, equipment, lanes, contact, mc_dot, home_base, truck_length, max_weight: max_weight_value },
  };
}

// v5 — one-tap dispatch request for a specific load.
export function validateDispatchRequest(b) {
  b = b || {};
  const errors = [];
  const bad_keys = forbiddenKeys(b);
  if (bad_keys.length) errors.push("we never ask for COI, factoring login or banking details — remove: " + bad_keys.join(", "));

  const load_id = Number(b.load_id === undefined ? b.loadId : b.load_id);
  const carrier_name = anyStr(b.carrier_name || b.carrierName);
  const contact = anyStr(b.contact);
  const mc_dot = anyStr(b.mc_dot || b.mcDot);
  const equipment = anyStr(b.equipment);
  const notes = anyStr(b.notes);

  if (!Number.isInteger(load_id) || load_id < 1) errors.push("load_id is required");
  if (!carrier_name) errors.push("carrier name is required");
  if (carrier_name.length > LIMITS.carrier_name) errors.push("carrier name is too long");
  if (!contact) errors.push("contact is required");
  if (contact.length > LIMITS.contact) errors.push("contact is too long");
  if (mc_dot.length > LIMITS.mc_dot) errors.push("MC/DOT is too long");
  if (equipment.length > LIMITS.equipment) errors.push("equipment is too long");
  if (notes.length > LIMITS.notes) errors.push("notes is too long");

  return { ok: errors.length === 0, errors, value: { load_id, carrier_name, contact, mc_dot, equipment, notes } };
}
