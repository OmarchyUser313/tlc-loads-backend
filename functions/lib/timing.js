// TLC Ops earlier revision — constant-time watcher-secret comparison (PREVIEW).
// Both sides are hashed to a fixed 32-byte SHA-256 digest, then compared with
// a length-independent XOR/OR loop. No secret is logged or returned.
// WebCrypto (crypto.subtle) is available in Pages Functions and Node 18+.

export async function safeEqual(supplied, expected) {
  if (typeof crypto === "undefined" || !crypto || !crypto.subtle)
    throw new Error("no WebCrypto available for constant-time compare");
  const enc = new TextEncoder();
  const a = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(String(supplied == null ? "" : supplied))));
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(String(expected == null ? "" : expected))));
  if (a.length !== b.length) return false; // both are 32, but keep the guard explicit
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
