import { json } from "../lib/respond.js";
import { isExpressPayoutEnabled } from "../lib/express-payout.js";

// Operator-controlled host allowlists. Empty/unset means the feature is off.
function allowedHosts(env, name) {
  return new Set(String(env && env[name] || "")
    .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean));
}

function safePayLink(value, env) {
  const allowed = allowedHosts(env, "PAY_LINK_ALLOWED_HOSTS");
  if (!allowed.size || typeof value !== "string" || !value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || !allowed.has(u.hostname.toLowerCase())) return null;
    if (u.port || u.username || u.password) return null;
    return value;
  } catch (e) {
    return null;
  }
}

function safeFactoringUrl(value, env) {
  const allowed = allowedHosts(env, "FACTORING_ALLOWED_HOSTS");
  if (!allowed.size || typeof value !== "string" || !value.trim()) return null;
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "https:" || !allowed.has(u.hostname.toLowerCase())) return null;
    if (u.port || u.username || u.password || u.search) return null;
    return value.trim();
  } catch (e) {
    return null;
  }
}

export async function onRequestGet({ env }) {
  const escrowLive = env.ESCROW_LIVE === "true" && (env.LND_MOCK === "true" || !!(env.LND_REST_URL && env.LND_MACAROON));
  const escrowMock = env.LND_MOCK === "true";
  // One authoritative, fail-closed public-copy switch. Only an explicit
  // server env set to exactly "btc_live", with real escrow armed and no mock,
  // may expose the live wording.
  const escrowCopyState = (
    String(env.ESCROW_COPY_STATE || "").trim() === "btc_live" &&
    escrowLive === true &&
    escrowMock === false
  ) ? "btc_live" : "not_live";
  return json({
    ok: true,
    btcProvider: env.BTC_PROVIDER || "demo",
    btcDemo: (env.BTC_PROVIDER || "demo") === "demo",
    escrowLive,
    escrowMock,
    escrowCopyState,
    expressPayoutEnabled: isExpressPayoutEnabled(env),
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
    onchainAddress: env.BTC_PROVIDER === "onchain" ? (env.ONCHAIN_ADDRESS || null) : null,
    usdPayLinks: {
      banner: safePayLink(env.USD_PAY_LINK_BANNER, env),
      rectangle: safePayLink(env.USD_PAY_LINK_RECTANGLE, env),
    },
    factoringUrl: safeFactoringUrl(env.FACTORING_URL, env),
    usdcBase: !!(env.USDC_BASE_ADDRESS && String(env.USDC_BASE_ADDRESS).trim()),
  });
}
