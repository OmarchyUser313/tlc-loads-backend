// Watch-only on-chain detection. The operator supplies an explorer endpoint;
// when it is unset, this optional feature stays disabled. No key, no signing.
function explorerBase(env) {
  const base = String(env && env.MEMPOOL_API_URL || "").trim().replace(/\/+$/, "");
  return base ? base + "/address/" : "";
}

export function requiredConfirmations(env) {
  const configured = Number(env.BTC_ONCHAIN_CONFIRMATIONS);
  if (Number.isInteger(configured) && configured >= 1) return configured;
  return env.ONCHAIN_TEST_MODE === "true" ? 1 : 3;
}

export async function createInvoice(env, args) {
  const addr = String(env.ONCHAIN_ADDRESS || "").trim();
  if (!addr) throw new Error("ONCHAIN_ADDRESS is not configured");
  const btc = (Number(args.amountSats) / 1e8).toFixed(8);
  return {
    id: crypto.randomUUID ? crypto.randomUUID() : "onchain-" + Date.now(),
    hash: null, bolt11: null, address: addr, uri: "bitcoin:" + addr + "?amount=" + btc,
    amountSats: args.amountSats, rail: "onchain",
    expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  };
}

export async function checkStatus(env, ref, fetchImpl = fetch) {
  const addr = String(env.ONCHAIN_ADDRESS || "").trim();
  const api = explorerBase(env);
  if (!addr || !api) return { status: "pending" };
  const r = await fetchImpl(api + encodeURIComponent(addr) + "/txs");
  if (!r.ok) return { status: "pending", error: "explorer returned " + r.status };
  const txs = await r.json();
  if (!Array.isArray(txs)) return { status: "pending" };
  let tip = 0;
  for (const tx of txs) if (tx.status && tx.status.confirmed && tx.status.block_height > tip) tip = tx.status.block_height;
  for (const tx of txs) {
    const match = (tx.vout || []).find((o) => o.scriptpubkey_address === addr && o.value === Number(ref.amountSats));
    if (!match) continue;
    const confirmed = !!(tx.status && tx.status.confirmed);
    const conf = confirmed ? Math.max(1, tip - (tx.status.block_height || tip) + 1) : 0;
    if (conf >= requiredConfirmations(env)) return { status: "confirmed", txid: tx.txid, confirmations: conf };
    if (confirmed) return { status: "paid", txid: tx.txid, confirmations: conf };
    return { status: "pending", seenInMempool: true, txid: tx.txid, confirmations: 0 };
  }
  return { status: "pending" };
}
