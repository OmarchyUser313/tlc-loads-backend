// Local escrow end-to-end against the mock node. No real money, no real node.
const BASE = "http://127.0.0.1:8788";
try { await fetch(BASE + "/api/config"); } catch { console.log("SKIP integration: local wrangler server not running"); process.exit(0); }
const SECRET = "local-test-secret";
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("PASS", name); }
  else { fail++; console.log("FAIL", name, extra === undefined ? "" : JSON.stringify(extra)); }
}
async function call(path, method, body, headers = {}) {
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  let j; try { j = await r.json(); } catch { j = {}; }
  return { status: r.status, body: j };
}

const cfg = await call("/api/config", "GET");
check("config: escrowLive true only with flag + creds", cfg.body.escrowLive === true && cfg.body.escrowMock === true, cfg.body);

const h1 = await call("/api/escrow/create", "POST", { amountSats: 160000, loadId: 1 });
check("hold invoice created with mock node", h1.status === 201 && h1.body.state === "created" && !!h1.body.id, h1);
check("preimage never returned to client", JSON.stringify(h1.body).indexOf("preimage") === -1, h1.body);
const id = h1.body.id;

const s1 = await call("/api/escrow/status/" + id, "GET");
check("status starts created", s1.body.state === "created", s1);

const noAudit = await call("/api/escrow/release", "POST", { id: id, decision: "release", secret: SECRET });
check("403: release refused with no human-release audit row", noAudit.status === 403, noAudit);
const noSecret = await call("/api/escrow/release", "POST", { id: id, decision: "release" });
check("release refused with no admin secret", noSecret.status === 401, noSecret);

const audit = await call("/api/escrow/audit", "POST", { id: id, decision: "release", approver: "the operator", note: "POD approved", secret: SECRET });
check("human release decision recorded first", audit.status === 201 && audit.body.recorded === true, audit);
const fund = await call("/api/escrow/mock-fund", "POST", { id: id });
check("mock node funds the hold (ACCEPTED)", fund.body.state === "funded", fund);
const s2 = await call("/api/escrow/status/" + id, "GET");
check("funded state visible, not paid", s2.body.state === "funded" && s2.body.lndState === "ACCEPTED", s2);

const rel = await call("/api/escrow/release", "POST", { id: id, decision: "release", secret: SECRET });
check("release executes only after audit row", rel.status === 200 && rel.body.state === "released" && rel.body.approver === "the operator", rel);
const s3 = await call("/api/escrow/status/" + id, "GET");
check("status now released", s3.body.state === "released", s3);
const replay = await call("/api/escrow/release", "POST", { id: id, decision: "release", secret: SECRET });
check("second release refused: audit row consumed", replay.status === 403, replay);

const h2 = await call("/api/escrow/create", "POST", { amountSats: 50000 });
const id2 = h2.body.id;
await call("/api/escrow/audit", "POST", { id: id2, decision: "refund", approver: "the reviewer", secret: SECRET });
const refund = await call("/api/escrow/release", "POST", { id: id2, decision: "refund", secret: SECRET });
check("refund executes with matching refund audit", refund.status === 200 && refund.body.state === "cancelled", refund);

const h3 = await call("/api/escrow/create", "POST", { amountSats: 70000 });
const id3 = h3.body.id;
const dispute = await call("/api/escrow/audit", "POST", { id: id3, decision: "dispute", approver: "the operator", secret: SECRET });
const frozen = await call("/api/escrow/release", "POST", { id: id3, decision: "release", secret: SECRET });
check("dispute freezes release", dispute.status === 201 && frozen.status === 403, { dispute, frozen });
const badAudit = await call("/api/escrow/audit", "POST", { id: id3, decision: "dispute", approver: "", secret: SECRET });
check("audit requires a named human", badAudit.status === 400, badAudit);

const exportRes = await call("/api/admin/escrow", "GET", null, { "x-admin-secret": SECRET });
const dump = JSON.stringify(exportRes.body);
check("admin export includes escrows, releases, ledger", exportRes.status === 200 && exportRes.body.escrows.length >= 3 && exportRes.body.releases.length >= 3 && exportRes.body.payments.length >= 3);
check("admin export omits preimage", dump.indexOf('"preimage"') === -1);
const noExport = await call("/api/admin/escrow", "GET");
check("admin export requires secret", noExport.status === 401);

console.log("RESULT", { pass, fail });
process.exit(fail ? 1 : 0);
