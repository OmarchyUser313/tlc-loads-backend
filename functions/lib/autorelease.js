// earlier revision — auto-release on VERIFIED broker POD approval.
// HARD BOUNDARY: this module contains NO payment code and NO refund code. It
// never calls settle/cancel and never moves money. It only (a) reads config,
// (b) verifies the single-use emailed-approval signal + POD + escrow state +
// cap, and (c) returns a decision. The actual release is performed by the
// EXISTING release path (functions/api/escrow/release.js), reused unchanged.
// The named human still releases anything over-cap or failing a check.

export const DEFAULT_CAP_USD = 2000;
const TERMINAL_STATES = ["released", "cancelled", "expired", "disputed"];
const FUNDED_STATES = ["funded", "held"]; // HODL ACCEPTED == funded/held in status.js

// Config VALUES, not hardcoded surprises. Prefer an env override if one is
// ever set; otherwise read the D1 config table seeded by migration 0003.
export async function config(env) {
  let enabled = "true";
  let cap = String(DEFAULT_CAP_USD);
  try {
    const rows = await env.DB.prepare("SELECT key,value FROM auto_release_config").all();
    for (const r of (rows.results || [])) {
      if (r.key === "auto_release_enabled") enabled = r.value;
      if (r.key === "auto_release_cap_usd") cap = r.value;
    }
  } catch (e) { /* table absent -> defaults (fail-safe: enabled, 2000) */ }
  if (env.AUTO_RELEASE_CAP_USD != null && env.AUTO_RELEASE_CAP_USD !== "")
    cap = String(env.AUTO_RELEASE_CAP_USD);
  const capNum = Number(cap);
  return {
    enabled,
    capUsd: Number.isFinite(capNum) && capNum > 0 ? capNum : DEFAULT_CAP_USD,
  };
}

export async function sha256Hex(s) {
  const bytes = new TextEncoder().encode(String(s));
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// A fresh 256-bit single-use bearer token. Only its hash is persisted.
export function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Structured-field POD matching. The load schema has a pickup_window but no
// delivery-date column, so delivery is checked for PRESENCE only (disclosed in
// the report); load ID + rate + pickup are matched to the actual load row.
function podMismatches(pod, post) {
  const miss = [];
  if (String(pod.load_id) !== String(post.id)) miss.push("load ID");
  if (Number(pod.rate) !== Number(post.rate)) miss.push("rate");
  if (!pod.pickup_window || String(pod.pickup_window) !== String(post.pickup_window))
    miss.push("pickup date");
  if (!pod.delivery_window) miss.push("delivery date (present)");
  return miss;
}

// Every check that must PASS before release. Returns
// { decision: "release"|"held", reason, cfg, ctx }. A "held" decision means:
// NO release, NO token consume — fall back to the named-human admin step.
export async function evaluateApproval(env, tokenHash) {
  const cfg = await config(env);

  if (cfg.enabled !== "true")
    return { decision: "held", reason: "auto-release disabled by kill switch", cfg };

  const t = await env.DB.prepare("SELECT * FROM approval_tokens WHERE token_hash=?")
    .bind(tokenHash).first();
  if (!t) return { decision: "held", reason: "unknown approval token", cfg };
  if (t.consumed) return { decision: "held", reason: "approval token already used (single-use)", cfg };

  const exp = Date.parse(t.expires_at);
  if (!Number.isFinite(exp) || exp <= Date.now())
    return { decision: "held", reason: "approval token expired (7 days after load posted)", cfg };

  const post = await env.DB.prepare("SELECT id,rate,pickup_window,status,created_at FROM posts WHERE id=?")
    .bind(t.load_id).first();
  const esc = await env.DB.prepare("SELECT id,load_id,amount_sats,state,payment_hash FROM escrow WHERE id=?")
    .bind(t.escrow_id).first();
  if (!post || !esc) return { decision: "held", reason: "load or escrow not found", cfg };
  if (String(esc.load_id) !== String(post.id) || String(esc.id) !== String(t.escrow_id))
    return { decision: "held", reason: "token not matched to this load+escrow", cfg };

  // Bare POD upload is NOT a trigger: a POD row alone never reaches this point
  // without a valid, presented single-use token. And the POD must match.
  const pod = await env.DB.prepare(
    "SELECT * FROM pod_documents WHERE load_id=? AND escrow_id=? ORDER BY id DESC LIMIT 1"
  ).bind(t.load_id, t.escrow_id).first();
  if (!pod) return { decision: "held", reason: "no POD attached to this load", cfg };
  const miss = podMismatches(pod, post);
  if (miss.length) return { decision: "held", reason: "POD does not match load (" + miss.join(", ") + ")", cfg };

  // Escrow state must be clean & funded — terminal-state guard, no second release.
  if (TERMINAL_STATES.includes(esc.state))
    return { decision: "held", reason: "escrow already " + esc.state + " — no second release", cfg };
  if (!FUNDED_STATES.includes(esc.state))
    return { decision: "held", reason: "escrow not funded — held for human", cfg };

  // Total release amount = carrier payment (load rate, USD) + deposit return
  // (deposit sats at the price captured at deposit creation). No live price
  // call: both figures are stored, so the cap check is deterministic/offline.
  const dep = await env.DB.prepare(
    "SELECT amount_sats,price_usd_per_btc FROM deposits WHERE load_id=? ORDER BY created_at DESC, id DESC LIMIT 1"
  ).bind(t.load_id).first();
  const carrierUsd = Number(post.rate);
  const depUsd = dep ? (Number(dep.amount_sats) / 1e8) * Number(dep.price_usd_per_btc) : 0;
  const totalUsd = (Number.isFinite(carrierUsd) ? carrierUsd : 0) + (Number.isFinite(depUsd) ? depUsd : 0);
  if (totalUsd > cfg.capUsd)
    return { decision: "held", reason: "total $" + totalUsd.toFixed(2) + " over cap $" + cfg.capUsd, cfg,
      ctx: { t, post, esc, pod, dep, carrierUsd, depUsd, totalUsd } };

  return { decision: "release", cfg,
    ctx: { t, post, esc, pod, dep, carrierUsd, depUsd, totalUsd } };
}
