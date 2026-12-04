import * as demo from "./demo.js";
import * as lightningRest from "./lightning-rest.js";
import * as lnbits from "./lnbits.js";
import * as onchain from "./onchain.js";
import * as btcpay from "./btcpay.js";

export const PROVIDERS = { demo, "lightning-rest": lightningRest, blink: lightningRest, lnbits, onchain, btcpay };

export function getProvider(env) {
  const name = env.BTC_PROVIDER || "demo";
  const mod = PROVIDERS[name];
  if (!mod) throw new Error("Unknown BTC_PROVIDER: " + name);
  return { name, mod };
}

export function resolveProvider(env, rail) {
  const baseName = env.BTC_PROVIDER || "demo";
  if (rail === "onchain") {
    // Demo mode shows a labelled demo address; real mode uses the watch-only onchain module.
    if (baseName === "demo") return { name: "demo", mod: PROVIDERS.demo };
    return { name: "onchain", mod: PROVIDERS.onchain };
  }
  const mod = PROVIDERS[baseName];
  if (!mod) throw new Error("Unknown BTC_PROVIDER: " + baseName);
  return { name: baseName, mod };
}

export async function createInvoice(env, args, fetchImpl = fetch) {
  const rail = args.rail === "onchain" ? "onchain" : "lightning";
  const { name, mod } = resolveProvider(env, rail);
  const out = await mod.createInvoice(env, { ...args, rail }, fetchImpl);
  return { provider: name, rail, ...out };
}

export async function checkStatusByProvider(env, providerName, ref, fetchImpl = fetch) {
  const mod = PROVIDERS[providerName] || getProvider(env).mod;
  const out = await mod.checkStatus(env, ref, fetchImpl);
  return { provider: providerName, ...out };
}

export async function checkStatus(env, ref, fetchImpl = fetch) {
  const { name, mod } = getProvider(env);
  const out = await mod.checkStatus(env, ref, fetchImpl);
  return { provider: name, ...out };
}

export async function verifyWebhook(env, request, fetchImpl = fetch) {
  const { name, mod } = getProvider(env);
  if (!mod.verifyWebhook) return { ok: true, verified: false, poll: true, provider: name };
  return { provider: name, ...(await mod.verifyWebhook(env, request, fetchImpl)) };
}

