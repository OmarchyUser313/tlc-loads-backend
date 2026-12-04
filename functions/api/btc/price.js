import { json } from "../../lib/respond.js";
import { getBtcPrice } from "../../lib/btc/price.js";
export async function onRequestGet({ env }) {
  try { return json({ ok: true, ...(await getBtcPrice(env)) }); }
  catch (e) { return json({ ok: false, error: e.message }, 502); }
}
