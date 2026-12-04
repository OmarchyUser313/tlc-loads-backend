// TLC Loads earlier revision — ad orders (PREVIEW). Prices are_server_side only.
// No payment/settle/cancel code lives here; this module only builds records and
// reuses the existing auto-release alert outbox for the "order paid" alert.
import { formatUnits } from "./usdc/base.js";

// Fixed prices from the live ad card. Never read an amount from the browser.
export const AD_PRICES_USD = Object.freeze({ banner: 199, rectangle: 99 });

export function priceFor(placement) {
  const key = String(placement == null ? "" : placement).toLowerCase();
  return Object.prototype.hasOwnProperty.call(AD_PRICES_USD, key) ? AD_PRICES_USD[key] : null;
}

// Reuse the earlier revision alert OUTBOX exactly: the external poller turns one row into
// one board line + one email to the operator. audit_id 0 is the sentinel for a
// non-escrow event (there is no escrow audit row for an ad).
// earlier revision fix 5: never route an amount through a JS float. For a USDC quote the
// exact integer micro-units are formatted with BigInt; legacy USD text is padded
// with string arithmetic only.
function exactUsdText(v) {
  const s = String(v == null ? "" : v).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return s;
  const [whole, frac] = s.split(".");
  return whole + "." + ((frac || "") + "00").slice(0, 2);
}

export async function alertAdPaid(env, row) {
  const now = new Date().toISOString();
  const amount = (row && row.amount_units != null)
    ? formatUnits(row.amount_units)
    : exactUsdText(row.amount_usd);
  const line = "AD PAID | order " + row.id + " | " + row.placement +
    " | $" + amount +
    " | " + row.company + " | category " + row.category +
    " | " + row.email + " | invoice " + row.invoice_id + " | " + now;
  await env.DB.prepare("INSERT INTO auto_release_alerts (audit_id,line,created_at) VALUES (?,?,?)")
    .bind(0, line, now).run();
  return { alerted: true, line };
}
