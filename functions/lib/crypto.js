// earlier revision — AES-GCM at-rest encryption of escrow preimages. WebCrypto only.
// Stored format in escrow.preimage: "v1.<b64url IV 12 bytes>.<b64url ciphertext+tag>".
// Fresh random IV per row. The key never leaves the Worker env; plaintext never
// touches D1, logs, responses, or error messages.
const TE = new TextEncoder();
const TD = new TextDecoder();

function b64uToBytes(s) {
  if (typeof s !== "string" || !s) throw new Error("bad base64url field");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
  const bin = atob(b64 + pad);          // throws on invalid characters
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64u(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function keyFromEnv(env) {
  if (!env || !env.ESCROW_PREIMAGE_KEY) throw new Error("ESCROW_PREIMAGE_KEY not configured");
  const raw = b64uToBytes(String(env.ESCROW_PREIMAGE_KEY).trim());
  if (raw.length !== 32) throw new Error("ESCROW_PREIMAGE_KEY must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// Returns the opaque ciphertext string safe to store in D1.
export async function encryptPreimage(plaintextHex, env) {
  if (!/^[0-9a-fA-F]{64}$/.test(String(plaintextHex || "")))
    throw new Error("preimage is not 32 bytes of hex");
  const key = await keyFromEnv(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, TE.encode(String(plaintextHex)));
  return "v1." + bytesToB64u(iv) + "." + bytesToB64u(new Uint8Array(ct));
}

// Decrypts to the plaintext hex in memory only. Throws on any bad input/key.
export async function decryptPreimage(payload, env) {
  if (typeof payload !== "string" || !payload.startsWith("v1."))
    throw new Error("preimage ciphertext missing or bad format");
  const parts = payload.split(".");
  if (parts.length !== 3 || !parts[1] || !parts[2])
    throw new Error("preimage ciphertext malformed");
  const key = await keyFromEnv(env);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64uToBytes(parts[1]) }, key, b64uToBytes(parts[2]));
  return TD.decode(pt);
}
