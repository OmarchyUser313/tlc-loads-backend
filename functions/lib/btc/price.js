// Optional price endpoint. The operator supplies MEMPOOL_API_URL; when it is
// unset, price-dependent payment features stay unavailable.
export async function getBtcPrice(env = {}, fetchImpl = fetch) {
  const base = String(env && env.MEMPOOL_API_URL || "").trim().replace(/\/+$/, "");
  if (!base) throw new Error("MEMPOOL_API_URL is not configured");
  const url = base + "/v1/prices";
  const r = await fetchImpl(url);
  if (!r.ok) throw new Error("price API returned " + r.status);
  const j = await r.json();
  const usd = Number(j.USD);
  if (!Number.isFinite(usd) || usd <= 0) throw new Error("price API returned no USD rate");
  return { usdPerBtc: usd, asOf: j.time ? new Date(j.time * 1000).toISOString() : new Date().toISOString(), source: url };
}
export function usdToSats(usd, usdPerBtc) {
  return Math.round((Number(usd) / Number(usdPerBtc)) * 100000000);
}
