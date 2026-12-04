import { isMock, lookup, settle, cancel } from "../functions/escrow/lnd.js";
const mod = await import(new URL("../functions/api/escrow/status/[id].js", import.meta.url).href);
const onRequestGet = mod.onRequestGet;
let pass=0, fail=0;
const check=(n,c)=>{ if(c){pass++;console.log("PASS",n);}else{fail++;console.log("FAIL",n);} };
check("isMock false when nothing configured", isMock({})===false);
check("isMock false when URL set but no MOCK", isMock({LND_REST_URL:"https://x"})===false);
check("isMock true only with LND_MOCK=true", isMock({LND_MOCK:"true"})===true);
for (const [name,fn] of [["lookup",()=>lookup({},{paymentHash:"a"})],["settle",()=>settle({},{preimageHex:"00".repeat(32)})],["cancel",()=>cancel({},{paymentHash:"a"})]]) {
  let threw=false; try{ await fn(); }catch(e){ threw=true; }
  check(name+" throws when LND not configured (fail closed)", threw);
}
const realFetch=globalThis.fetch;
globalThis.fetch=async()=>({ok:true,json:async()=>({state:"SETTLED",settle_index:7,value:1000})});
const r=await lookup({LND_REST_URL:"https://node",LND_MACAROON:"ab"},{paymentHash:"a"});
check("lookup SETTLED -> released (canonical)", r.status==="released");
globalThis.fetch=realFetch;
function stubEnv(row,updates){ return { LND_REST_URL:"https://node", LND_MACAROON:"ab", DB:{ prepare:(sql)=>({ bind:(...a)=>({ first:async()=>row, run:async()=>{updates.push(sql);return {};} }) }) } }; }
async function runStatus(row,nodeState){ const updates=[]; const env=stubEnv(row,updates); const f=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>({state:nodeState,value:row.amount_sats})});
  const res=await onRequestGet({env,params:{id:row.id}}); globalThis.fetch=f; return {body:await res.json(),updates}; }
let d=await runStatus({id:"1",load_id:1,payment_hash:"h",amount_sats:1000,state:"disputed"},"ACCEPTED");
check("disputed stays disputed on node ACCEPTED", d.body.state==="disputed");
check("disputed triggers no DB write", d.updates.length===0);
let rel=await runStatus({id:"2",load_id:1,payment_hash:"h",amount_sats:1000,state:"released"},"ACCEPTED");
check("released stays released (no downgrade)", rel.body.state==="released" && rel.updates.length===0);
let cr=await runStatus({id:"3",load_id:1,payment_hash:"h",amount_sats:1000,state:"created"},"ACCEPTED");
check("created -> funded on node ACCEPTED", cr.body.state==="funded" && cr.updates.length>0);
let st=await runStatus({id:"4",load_id:1,payment_hash:"h",amount_sats:1000,state:"funded"},"SETTLED");
check("funded -> released on node SETTLED", st.body.state==="released");
console.log("RESULT",{pass,fail});
process.exit(fail?1:0);
