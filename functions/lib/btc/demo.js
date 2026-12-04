// DEMONSTRATION ONLY. Creates no invoice and moves no money.
export async function createInvoice(env, args) {
  const hash = (crypto.randomUUID ? crypto.randomUUID() : "demo-" + Date.now()).replace(/-/g, "");
  const rail = args.rail === "onchain" ? "onchain" : "lightning";
  const base = {
    id: hash, hash: rail === "onchain" ? null : hash,
    amountSats: args.amountSats, memo: args.memo || "TLC Loads demonstration",
    demo: true, rail,
  };
  if (rail === "onchain") {
    const address = "bc1q-DEMONSTRATION-" + hash + "-not-a-real-address";
    const btc = (Number(args.amountSats) / 1e8).toFixed(8);
    return { ...base, bolt11: null, address, uri: "bitcoin:" + address + "?amount=" + btc,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString() };
  }
  return { ...base, bolt11: "lnbc-DEMONSTRATION-" + hash + "-not-a-real-invoice", address: null, uri: null,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString() };
}
export async function checkStatus() {
  // The status route reads the D1 row for demo mode; this never contacts a network.
  return { status: "pending", demo: true };
}
