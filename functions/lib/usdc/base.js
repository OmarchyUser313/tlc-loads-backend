// TLC Ops earlier revision + 36 + 37 + 38 — READ-ONLY watcher for native USDC on Base (PREVIEW).
// No signing, no wallet, no key material, no token transfer of any kind.
// The ONLY chain calls are eth_chainId / eth_blockNumber / eth_getLogs /
// eth_getTransactionReceipt. 0 value moves. This module never writes to D1;
// routes own the ledger.
//
// earlier revision: BASE_RPC_URL_PRIMARY (a keyed Pages SECRET) is tried FIRST; label-only
// error text so the keyed URL/key can never reach a response or a log.
//
// earlier revision changes (from the reviewer's review):
//  - A quote is PAID only when the KEYED PRIMARY has itself confirmed the exact
//    transfer (success receipt; log at that index with the USDC contract, the
//    recipient, the exact amount and block; 30 confirmations by the PRIMARY's
//    own block number) AND a second source agrees: a watcher sighting, or a
//    receipt from a DIFFERENT provider. No public-RPC fallback in the primary
//    check. Primary unset/failing => pending; the sighting is left in D1.
//  - The old one-source watcher override was removed entirely. One source never
//    pays (earlier revision fix 3).
//  - Transfers carry a non-secret rpcLabel, never the raw rpcUrl.
//  - A paid result records which two sources agreed (sources), written to the
//    usdc_quotes.sources column by activate.js. Note text is unchanged.

export const USDC_CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const BASE_CHAIN_ID = "0x2105"; // 8453
export const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const DEFAULT_RPC_URLS = [
  "https://base-rpc.publicnode.com",
  "https://mainnet.base.org", // fallback only (429s on getLogs from Workers)
];
export const DEFAULT_CONFIRMATIONS = 30;
export const QUOTE_TTL_MS = 60 * 60 * 1000;
// earlier revision: measured limit from the keyed endpoint's own error:
// "Under the Free tier plan, you can make eth_getLogs requests with up to a
//  10 block range." (-32600). Do not guess a larger value.
export const DEFAULT_LOG_CHUNK = 10;
export const MAX_GETLOGS_CALLS_PER_STATUS = 3; // cap per status request
export const MAX_TAIL_RETRIES = 12; // bounded conflict retries

// Scrub any URL, /v2/<key> path form or long token from text before it can be
// placed in a note, a JSON body or a log line. Defence in depth: callers also
// name RPCs by label only.
export function safeMsg(value) {
  let t = String(value == null ? "" : value);
  t = t.replace(/https?:\/\/[^\s"'<>\\]+/gi, "[redacted-url]");
  t = t.replace(/\/v2\/[A-Za-z0-9_.\-]+/g, "[key-path-redacted]");
  t = t.replace(/alchemy/gi, "[redacted-provider]");
  t = t.replace(/[A-Za-z0-9_\-]{24,}/g, "[redacted-token]");
  return t;
}

export function configured(env) {
  return !!(env && typeof env.USDC_BASE_ADDRESS === "string" && env.USDC_BASE_ADDRESS.trim());
}

function primaryUrl(env) {
  const p = env && env.BASE_RPC_URL_PRIMARY;
  return (typeof p === "string" && p.trim()) ? p.trim() : null;
}

// Keyed secret first, then the configured/public list, deduplicated.
export function rpcUrls(env) {
  const primary = primaryUrl(env);
  const raw = env && env.BASE_RPC_URLS;
  const list = (typeof raw === "string" && raw.trim())
    ? raw.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_RPC_URLS.slice();
  const base = list.filter((u) => u !== primary);
  if (primary) return [primary, ...base];
  return base.length ? base : DEFAULT_RPC_URLS.slice();
}

// Stable, non-secret provider label. Never returns a URL or any part of a key.
export function rpcLabel(url, env) {
  const primary = primaryUrl(env);
  if (primary && url === primary) return "primary";
  const base = rpcUrls(env).filter((u) => u !== primary);
  const i = base.indexOf(url);
  return i >= 0 ? "public-" + (i + 1) : "rpc";
}

export function confirmationsFor(env, deps = {}) {
  // Test-only override may be 0 to isolate the parser from the confirmation gate;
  // it is never read from a request or query string by any production caller.
  if (deps.confirmations != null) {
    const d = Number(deps.confirmations);
    return Number.isInteger(d) && d >= 0 ? d : DEFAULT_CONFIRMATIONS;
  }
  const n = Number(env && env.USDC_BASE_CONFIRMATIONS);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_CONFIRMATIONS;
}

// Exact decimal USD -> micro-USDC units, BigInt only. No float in the amount path.
export function usdToUnits(usd) {
  const s = String(usd == null ? "" : usd).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error("bad usd amount");
  const parts = s.split(".");
  const micro = ((parts[1] || "") + "000000").slice(0, 6);
  return BigInt(parts[0]) * 1000000n + BigInt(micro);
}

export function formatUnits(units) {
  let u = BigInt(units);
  const neg = u < 0n;
  if (neg) u = -u;
  const whole = (u / 1000000n).toString();
  const frac = (u % 1000000n).toString().padStart(6, "0").replace(/0+$/, "");
  return (neg ? "-" : "") + whole + (frac ? "." + frac : "");
}

function randomTail(deps, attempt) {
  if (Array.isArray(deps.randomTails)) {
    const n = Number(deps.randomTails[attempt]);
    if (!Number.isInteger(n) || n < 1 || n > 9999) throw new Error("bad test random tail sequence");
    return n;
  }
  if (deps.randomTail != null) {
    const n = Number(deps.randomTail);
    if (!Number.isInteger(n) || n < 1 || n > 9999) throw new Error("bad test random tail");
    return n;
  }
  const a = new Uint32Array(1);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(a);
  else a[0] = Math.floor(Math.random() * 4294967296);
  return (a[0] % 9999) + 1;
}

function getFetch(deps) {
  const f = deps.fetch || (typeof fetch !== "undefined" ? fetch : null);
  if (!f) throw new Error("no fetch available");
  return f;
}

// Every error that can reach a note is label-scoped and URL-scrubbed.
async function rpcCall(url, method, params, fetchImpl, label) {
  const who = label || "rpc";
  const r = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params || [] }),
  });
  if (!r.ok) throw new Error(who + " RPC " + method + " HTTP " + r.status);
  const j = await r.json();
  if (j.error) throw new Error(who + " RPC " + method + " error: " + safeMsg(j.error.message || j.error.code));
  if (j.result === undefined || j.result === null) throw new Error(who + " RPC " + method + " empty result");
  return j.result;
}

async function withRpc(env, deps, fn) {
  const f = getFetch(deps);
  let lastErr = null;
  for (const url of (deps.rpcUrls || rpcUrls(env))) {
    const who = rpcLabel(url, env);
    try {
      const cid = await rpcCall(url, "eth_chainId", [], f, who);
      if (String(cid).toLowerCase() !== BASE_CHAIN_ID) {
        lastErr = new Error("wrong chain id at " + who + ": " + safeMsg(cid));
        continue;
      }
      return await fn(url, f, who);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("no RPC available");
}

export async function currentBlock(env, deps = {}) {
  if (deps.latestBlock != null) {
    const n = Number(deps.latestBlock);
    if (!Number.isSafeInteger(n)) throw new Error("bad test block");
    return n;
  }
  const hex = await withRpc(env, deps, (url, f, who) => rpcCall(url, "eth_blockNumber", [], f, who));
  const n = Number(BigInt(hex));
  if (!Number.isSafeInteger(n)) throw new Error("bad block number");
  return n;
}

function topicAddress(addr) {
  return "0x" + "0".repeat(24) + String(addr).replace(/^0x/i, "").toLowerCase();
}

// Read Transfer logs of the USDC contract to the watch address. Chunked to the
// measured limit and capped at MAX_GETLOGS_CALLS_PER_STATUS calls per scan.
// Chain id is checked once per RPC per scan. earlier revision: each hit carries a
// non-secret provider LABEL (never the raw URL) so it cannot flow into a log
// or a response (the reviewer base.js:235).
export async function scanTransfers(env, fromBlock, toBlock, deps = {}) {
  if (!configured(env)) throw new Error("not configured");
  const lo0 = Math.max(0, Math.floor(Number(fromBlock)));
  const hi0 = Math.max(lo0, Math.floor(Number(toBlock)));
  const chunk = Number(deps.chunk) > 0 ? Math.floor(Number(deps.chunk)) : DEFAULT_LOG_CHUNK;
  const maxCalls = Number(deps.maxGetLogsCalls) > 0
    ? Math.floor(Number(deps.maxGetLogsCalls)) : MAX_GETLOGS_CALLS_PER_STATUS;
  const span = hi0 - lo0 + 1;
  const wanted = Math.ceil(span / chunk);
  // Fail closed by scanning the MOST RECENT bounded window; an older transfer
  // is left for the external watcher, never invented as paid on one source.
  let lo = lo0;
  if (wanted > maxCalls) lo = Math.max(lo0, hi0 - maxCalls * chunk + 1);
  const f = getFetch(deps);
  const out = [];
  const chainOk = new Set();
  for (let startBlock = lo; startBlock <= hi0; startBlock += chunk) {
    const hi = Math.min(startBlock + chunk - 1, hi0);
    let logs = null, usedLabel = "rpc", lastErr = null;
    for (const url of (deps.rpcUrls || rpcUrls(env))) {
      const who = rpcLabel(url, env);
      try {
        if (!chainOk.has(url)) {
          const cid = await rpcCall(url, "eth_chainId", [], f, who);
          if (String(cid).toLowerCase() !== BASE_CHAIN_ID) {
            lastErr = new Error("wrong chain id at " + who);
            continue;
          }
          chainOk.add(url);
        }
        logs = await rpcCall(url, "eth_getLogs", [{
          address: USDC_CONTRACT,
          fromBlock: "0x" + startBlock.toString(16),
          toBlock: "0x" + hi.toString(16),
          topics: [TRANSFER_TOPIC, null, topicAddress(env.USDC_BASE_ADDRESS)],
        }], f, who);
        usedLabel = who;
        break;
      } catch (e) { lastErr = e; }
    }
    if (!logs) throw lastErr || new Error("no RPC available");
    if (!Array.isArray(logs)) throw new Error("bad getLogs result");
    for (const log of logs) {
      if (String(log.address || "").toLowerCase() !== USDC_CONTRACT.toLowerCase()) continue;
      const data = String(log.data || "");
      if (!/^0x[0-9a-fA-F]{64,}$/.test(data)) continue;
      out.push({
        txHash: log.transactionHash || null,
        logIndex: Number(BigInt(log.logIndex || "0x0")),
        blockNumber: Number(log.blockNumber || "0x0"),
        amountUnits: BigInt("0x" + data.slice(2, 66)).toString(),
        recipient: String(env.USDC_BASE_ADDRESS).trim().toLowerCase(),
        rpcLabel: usedLabel,
      });
    }
  }
  return out;
}

function sameTransfer(a, b) {
  return !!a && !!b &&
    String(a.txHash || "").toLowerCase() === String(b.txHash || "").toLowerCase() &&
    Number(a.logIndex) === Number(b.logIndex) &&
    Number(a.blockNumber) === Number(b.blockNumber) &&
    String(a.amountUnits) === String(b.amountUnits);
}

function logMatches(m, receipt, env) {
  return receipt && Array.isArray(receipt.logs) && receipt.logs.some((l) =>
    String(l.address || "").toLowerCase() === USDC_CONTRACT.toLowerCase() &&
    Number(BigInt(l.logIndex || "0x0")) === Number(m.logIndex) &&
    Number(l.blockNumber || "0x0") === Number(m.blockNumber) &&
    String(l.transactionHash || "").toLowerCase() === String(m.txHash || "").toLowerCase() &&
    String((l.topics || [])[2] || "").toLowerCase() === topicAddress(env.USDC_BASE_ADDRESS) &&
    BigInt("0x" + String(l.data || "").slice(2, 66)).toString() === String(m.amountUnits)
  );
}

function receiptStatusOk(receipt) {
  const s = receipt && receipt.status;
  return s === "0x1" || s === "0x01" || s === "1" || s === 1;
}

// SOURCE 1. The KEYED PRIMARY alone confirms a sighting: ONE receipt read on
// BASE_RPC_URL_PRIMARY (no log scan), success status, exact log (contract,
// recipient, amount, block, tx hash), and confirmations by the PRIMARY's OWN
// block number. earlier revision: there is NO public-RPC fallback here. If the primary
// is unset or failing, {ok:false} and the sighting stays pending in D1.
export async function verifyOnPrimaryReceipt(env, m, deps = {}) {
  const primary = deps.primaryUrl || primaryUrl(env);
  if (!primary) return { ok: false, note: "keyed RPC not configured" };
  const f = getFetch(deps);
  const who = "primary";
  try {
    const cid = await rpcCall(primary, "eth_chainId", [], f, who);
    if (String(cid).toLowerCase() !== BASE_CHAIN_ID)
      return { ok: false, note: "wrong chain id at " + who };
    const receipt = await rpcCall(primary, "eth_getTransactionReceipt", [m.txHash], f, who);
    if (!receipt || !Array.isArray(receipt.logs))
      return { ok: false, note: "keyed RPC unavailable: bad receipt from " + who };
    if (!receiptStatusOk(receipt))
      return { ok: false, note: "keyed RPC did not confirm the watcher transfer" };
    if (!logMatches(m, receipt, env))
      return { ok: false, note: "keyed RPC did not confirm the watcher transfer" };
    const need = confirmationsFor(env, deps);
    const pb = deps.primaryBlock != null ? Number(deps.primaryBlock)
      : Number(BigInt(await rpcCall(primary, "eth_blockNumber", [], f, who)));
    if (!Number.isSafeInteger(pb))
      return { ok: false, note: "keyed RPC unavailable: bad primary block number" };
    const confs = Math.max(0, pb - Number(m.blockNumber) + 1);
    if (confs < need)
      return { ok: false, note: "seen, awaiting confirmations (" + confs + "/" + need + ")" };
    return { ok: true, label: "primary", confirmations: confs };
  } catch (e) {
    return { ok: false, note: "keyed RPC unavailable: " + safeMsg(e.message) };
  }
}

// SOURCE 2 (when there is no watcher sighting). A DIFFERENT provider — never
// the primary — independently re-reads the receipt. This is a second source,
// not a fallback for the primary check above.
async function verifyOnDifferentProvider(env, m, deps) {
  const others = (deps.rpcUrls || rpcUrls(env)).filter((u) => rpcLabel(u, env) !== "primary");
  if (!others.length) return { ok: false, note: "second RPC unavailable" };
  const f = getFetch(deps);
  let lastErr = null;
  let mismatch = false;
  for (const url of others) {
    const who = rpcLabel(url, env);
    try {
      const cid = await rpcCall(url, "eth_chainId", [], f, who);
      if (String(cid).toLowerCase() !== BASE_CHAIN_ID) {
        lastErr = new Error("wrong chain id at second RPC " + who);
        continue;
      }
      const receipt = await rpcCall(url, "eth_getTransactionReceipt", [m.txHash], f, who);
      if (!receipt || !Array.isArray(receipt.logs)) throw new Error("bad receipt from second RPC " + who);
      if (!receiptStatusOk(receipt)) throw new Error("receipt status not success at second RPC " + who);
      if (!logMatches(m, receipt, env)) { mismatch = true; continue; }
      return { ok: true, label: who };
    } catch (e) { lastErr = e; }
  }
  if (mismatch && !lastErr) return { ok: false, note: "second RPC did not confirm the same transfer" };
  return { ok: false, note: "second RPC unavailable: " + safeMsg(lastErr && lastErr.message) };
}

// Watcher sightings are stored by POST /api/admin/usdc/report. Absent table or
// DB (older installs, offline tests) simply yields no sightings.
export async function watcherSightings(env, quoteId, deps = {}) {
  if (Array.isArray(deps.watcherSightings)) return deps.watcherSightings;
  if (!env || !env.DB || quoteId == null) return [];
  try {
    const rs = await env.DB.prepare(
      "SELECT tx_hash,log_index,block_number,amount_units FROM usdc_watcher_sightings WHERE quote_id=? ORDER BY id"
    ).bind(String(quoteId)).all();
    return (rs.results || []).map((r) => ({
      txHash: r.tx_hash, logIndex: Number(r.log_index),
      blockNumber: Number(r.block_number), amountUnits: String(r.amount_units),
    }));
  } catch (e) { return []; }
}

function isAmountConflict(e) {
  const s = String((e && e.message) || e || "");
  return /UNIQUE constraint failed[^\n]*amount_units/i.test(s) ||
         /amount_units[^\n]*unique/i.test(s);
}

export async function createQuote(env, usd, deps = {}, insert = null) {
  if (!configured(env)) throw new Error("not configured");
  const baseUnits = usdToUnits(usd);
  const max = (Number.isInteger(Number(deps.maxTailRetries)) && Number(deps.maxTailRetries) >= 1
    && Number(deps.maxTailRetries) <= 50) ? Number(deps.maxTailRetries) : MAX_TAIL_RETRIES;
  let lastErr = null;
  for (let attempt = 0; attempt < max; attempt++) {
    const amountUnits = (baseUnits + BigInt(randomTail(deps, attempt))).toString();
    const startBlock = await currentBlock(env, deps);
    const quote = {
      usd: String(usd),
      amountUnits,
      startBlock,
      address: String(env.USDC_BASE_ADDRESS).trim(),
    };
    if (!insert) return quote;
    try {
      await insert(quote);
      return quote;
    } catch (e) {
      if (!isAmountConflict(e)) throw e;
      lastErr = e;
    }
  }
  throw new Error("could not allocate a unique USDC amount after " + max + " attempts"
    + (lastErr ? ": " + lastErr.message : ""));
}

// Check a stored quote against TWO independent sources. EXACT amount match only.
// earlier revision: source 1 is ALWAYS the keyed primary receipt; source 2 is a watcher
// sighting or a different provider. Expired quotes are NEVER auto-marked paid.
// Any failure fails closed to pending. Note strings are unchanged from earlier revision.
export async function checkPaid(env, quote, deps = {}) {
  const base = {
    status: "pending", txHash: null, logIndex: null, blockNumber: null,
    confirmations: 0, latestBlock: null, matchedUnits: null, note: null, sources: null,
  };
  if (!configured(env)) return { ...base, note: "not configured" };
  if (!quote) return { ...base, note: "bad quote" };
  const units = quote.amountUnits != null ? quote.amountUnits : quote.amount_units;
  const start = quote.startBlock != null ? quote.startBlock : quote.start_block;
  if (units == null || start == null || !/^\d+$/.test(String(units)))
    return { ...base, note: "bad quote" };
  const need = confirmationsFor(env, deps);
  try {
    const latest = await currentBlock(env, deps);
    base.latestBlock = latest;
    const now = deps.now != null ? deps.now() : Date.now();
    const created = quote.created_at ? Date.parse(quote.created_at) : now;
    const expired = Number.isFinite(created) && (now - created) > QUOTE_TTL_MS;
    const from = Math.max(0, Number(start)) + 1;
    const transfers = await scanTransfers(env, from, latest, deps); // throws on RPC failure
    const hits = transfers.filter((t) => t.amountUnits === String(units)).map((t) => ({ ...t, source: "rpc" }));
    const sightings = await watcherSightings(env, quote.id, deps);
    const watchHits = sightings
      .filter((s) => String(s.amountUnits) === String(units) &&
        Number(s.blockNumber) >= from && Number(s.blockNumber) <= latest)
      .map((s) => ({ ...s, source: "watcher" }));

    if (!hits.length && !watchHits.length) {
      return { ...base, note: expired ? "no exact transfer; quote expired" : "no exact transfer yet" };
    }
    const candidates = [...hits, ...watchHits].sort((a, b) =>
      a.blockNumber - b.blockNumber || a.logIndex - b.logIndex || (a.source === "watcher" ? 1 : -1));
    const m = candidates[0];
    const found = {
      txHash: m.txHash, logIndex: m.logIndex, blockNumber: m.blockNumber,
      confirmations: Math.max(0, latest - m.blockNumber + 1), matchedUnits: m.amountUnits,
    };
    if (expired) {
      return { ...base, ...found, status: "expired", note: "quote expired; late transfer listed for a human" };
    }
    if (found.confirmations < need) {
      return { ...base, ...found, note: "seen, awaiting confirmations (" + found.confirmations + "/" + need + ")" };
    }

    // SOURCE 1 — keyed primary only. No public fallback (earlier revision fix 1/4).
    const primary = await verifyOnPrimaryReceipt(env, m, deps);
    if (!primary.ok) {
      return { ...base, ...found, status: "pending",
        note: watchHits.length ? "seen by watcher" : primary.note };
    }

    const sources = ["primary"];
    if (sightings.some((s) => sameTransfer(s, m))) {
      sources.push("watcher"); // SOURCE 2 — independent watcher sighting
    } else {
      const second = await verifyOnDifferentProvider(env, m, deps);
      if (!second.ok) return { ...base, ...found, status: "pending", note: second.note };
      sources.push(second.label); // SOURCE 2 — a different provider
    }

    return {
      ...base, ...found, status: "paid", sources,
      note: "exact amount, " + found.confirmations + " confirmations",
    };
  } catch (e) {
    // Every RPC failed (or wrong chain): pending, never paid. URL/key scrubbed.
    return { ...base, note: "RPC unavailable: " + safeMsg(e.message) };
  }
}
