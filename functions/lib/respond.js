export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}
export function bad(error, status = 400, details) {
  return json({ ok: false, error, ...(details ? { details } : {}) }, status);
}
export async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}
export function clientIp(request) {
  const h = request.headers;
  return (h.get("cf-connecting-ip") || h.get("x-forwarded-for") || "").split(",")[0].trim() || "local";
}
