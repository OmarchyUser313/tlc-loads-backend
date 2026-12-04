// TLC Ops earlier revision — PHASE 1 on-chain carrier payout from the DEDICATED
// operator-held escrow wallet (single-sig).
//
// HARD BOUNDARIES:
//  - This module NEVER generates, creates or stores a key. The spend credential
//    is read ONLY from the Worker environment (env.ESCROW_ONCHAIN_KEY) and the
//    process fails CLOSED (throws) when it is absent or malformed. The value is
//    never logged, returned, or placed in an error message.
//  - All secp256k1 / RIPEMD160 / bech32 / ECDSA math here is offline and pure
//    (WebCrypto SHA-256/HMAC + BigInt). Nothing in buildSignedPayout() touches
//    the network. Broadcasting is a SEPARATE function gated OFF by default.
//  - It NEVER contacts a carrier/broker, never sets a public wording string,
//    and does not touch the Lightning hold path (lnd.js / release.js).
//
// The key is expected as a WIF string or 64-hex-char 32-byte scalar. A key-file
// PATH is not usable inside a Pages Function; the canonical secret name is
// ESCROW_ONCHAIN_KEY (report this to CoS/the reviewer).

import { evaluateApproval } from "../autorelease.js";

// ---------------------------------------------------------------------------
// 0. small byte/hex utilities
// ---------------------------------------------------------------------------
const TE = new TextEncoder();
const hexChars = "0123456789abcdef";
export function toHex(bytes) {
  let s = "";
  for (const b of bytes) s += hexChars[b >> 4] + hexChars[b & 15];
  return s;
}
export function fromHex(hex) {
  const h = String(hex || "").trim();
  if (h.length % 2 || !/^[0-9a-fA-F]*$/.test(h)) throw new Error("bad hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
const concat = (...arrs) => {
  const n = arrs.reduce((a, x) => a + x.length, 0);
  const out = new Uint8Array(n); let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};
const bytesToBig = (b) => {
  let x = 0n; for (const v of b) x = (x << 8n) | BigInt(v); return x;
};
const bigToBytes32 = (x) => {
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(x & 255n); x >>= 8n; }
  return out;
};
const u32le = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b; };
const u64le = (n) => {
  const b = new Uint8Array(8); let v = BigInt(n);
  for (let i = 0; i < 8; i++) { b[i] = Number(v & 255n); v >>= 8n; } return b;
};
const varint = (n) => {
  if (n < 0xfd) return new Uint8Array([n]);
  if (n <= 0xffff) return new Uint8Array([0xfd, n & 255, n >> 8]);
  throw new Error("varint too large");
};

// ---------------------------------------------------------------------------
// 1. WebCrypto hashing (SHA-256 / double-SHA-256 / HMAC-SHA256)
// ---------------------------------------------------------------------------
const subtle = () => crypto.subtle;
export async function sha256(bytes) { return new Uint8Array(await subtle().digest("SHA-256", bytes)); }
export async function dsha256(bytes) { return sha256(await sha256(bytes)); }
async function hmac(key, data) {
  const k = await subtle().importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle().sign("HMAC", k, data));
}

// ---------------------------------------------------------------------------
// 2. RIPEMD-160 (pure JS) -> HASH160 = RIPEMD160(SHA256(x))
// ---------------------------------------------------------------------------
const R = [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,7,4,13,1,10,6,15,3,12,0,9,5,2,14,11,8,3,10,14,4,9,15,8,1,2,7,0,6,13,11,5,12,1,9,11,10,0,8,12,4,13,3,7,15,14,5,6,2,4,0,5,9,7,12,2,10,14,1,3,8,11,6,15,13];
const RP = [5,14,7,0,9,2,11,4,13,6,15,8,1,10,3,12,6,11,3,7,0,13,5,10,14,15,8,12,4,9,1,2,15,5,1,3,7,14,6,9,11,8,12,2,10,0,4,13,8,6,4,1,3,11,15,0,5,12,2,13,9,7,10,14,12,15,10,4,1,5,8,7,6,2,13,14,0,3,9,11];
const S = [11,14,15,12,5,8,7,9,11,13,14,15,6,7,9,8,7,6,8,13,11,9,7,15,7,12,15,9,11,7,13,12,11,13,6,7,14,9,13,15,14,8,13,6,5,12,7,5,11,12,14,15,14,15,9,8,9,14,5,6,8,6,5,12,9,15,5,11,6,8,13,12,5,12,13,14,11,8,5,6];
const SP = [8,9,9,11,13,15,15,5,7,7,8,11,14,14,12,6,9,13,15,7,12,8,9,11,7,7,12,7,6,15,13,11,9,7,15,11,8,6,6,14,12,13,5,14,13,13,7,5,15,5,8,11,14,14,6,14,6,9,12,9,12,5,15,8,8,5,12,9,12,5,14,6,8,13,6,5,15,13,11,11];
const K = [0x00000000,0x5A827999,0x6ED9EBA1,0x8F1BBCDC,0xA953FD4E];
const KP = [0x50A28BE6,0x5C4DD124,0x6D703EF3,0x7A6D76E9,0x00000000];
const rotl = (x, n) => (((x << n) | (x >>> (32 - n))) >>> 0);
function rmdF(j, x, y, z) {
  if (j < 16) return (x ^ y ^ z) >>> 0;
  if (j < 32) return ((x & y) | (~x & z)) >>> 0;
  if (j < 48) return ((x | ~y) ^ z) >>> 0;
  if (j < 64) return ((x & z) | (y & ~z)) >>> 0;
  return (x ^ (y | ~z)) >>> 0;
}
export function ripemd160(bytes) {
  const msg = new Uint8Array(bytes);
  const bitLen = BigInt(msg.length) * 8n;
  const padded = new Uint8Array((((msg.length + 9) >> 6) + 1) << 6);
  padded.set(msg);
  padded[msg.length] = 0x80;
  let bl = bitLen;
  // RIPEMD-160 stores the 64-bit message length LITTLE-endian (MSB last).
  for (let i = 0; i < 8; i++) { padded[padded.length - 8 + i] = Number(bl & 255n); bl >>= 8n; }
  let h0=0x67452301, h1=0xefcdab89, h2=0x98badcfe, h3=0x10325476, h4=0xc3d2e1f0;
  const dv = new DataView(padded.buffer);
  for (let off = 0; off < padded.length; off += 64) {
    const X = new Array(16);
    for (let i = 0; i < 16; i++) X[i] = dv.getUint32(off + i * 4, true);
    let A=h0,B=h1,C=h2,D=h3,E=h4, Ap=h0,Bp=h1,Cp=h2,Dp=h3,Ep=h4;
    for (let j = 0; j < 80; j++) {
      let T = (rotl((A + rmdF(j,B,C,D) + X[R[j]] + K[j >> 4]) >>> 0, S[j]) + E) >>> 0;
      A = E; E = D; D = rotl(C,10); C = B; B = T;
      T = (rotl((Ap + rmdF(79-j,Bp,Cp,Dp) + X[RP[j]] + KP[j >> 4]) >>> 0, SP[j]) + Ep) >>> 0;
      Ap = Ep; Ep = Dp; Dp = rotl(Cp,10); Cp = Bp; Bp = T;
    }
    const T = (h1 + C + Dp) >>> 0;
    h1 = (h2 + D + Ep) >>> 0; h2 = (h3 + E + Ap) >>> 0;
    h3 = (h4 + A + Bp) >>> 0; h4 = (h0 + B + Cp) >>> 0; h0 = T;
  }
  const out = new Uint8Array(20); const odv = new DataView(out.buffer);
  [h0,h1,h2,h3,h4].forEach((h,i)=>odv.setUint32(i*4,h,true));
  return out;
}
export async function hash160(bytes) { return ripemd160(await sha256(bytes)); }

// ---------------------------------------------------------------------------
// 3. WIF / raw-scalar key decode — READS FROM ENV ONLY, FAILS CLOSED
// ---------------------------------------------------------------------------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export async function decodeWIF(wif) {
  const s = String(wif || "").trim();
  let x = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error("bad WIF"); x = x * 58n + BigInt(i); }
  let full = []; let y = x; while (y > 0n) { full.unshift(Number(y & 255n)); y >>= 8n; }
  const lead = s.length - s.replace(/^1+/, "").length;
  const payload = new Uint8Array(lead + full.length);
  for (let i = 0; i < lead; i++) payload[i] = 0;
  payload.set(full, lead);
  if (payload.length < 37) throw new Error("bad WIF length");
  const chk = payload.slice(-4);
  const body = payload.slice(0, -4);
  const d = await dsha256(body);
  for (let i = 0; i < 4; i++) if (chk[i] !== d[i]) throw new Error("bad WIF checksum");
  const version = body[0];
  if (version !== 0x80 && version !== 0xef) throw new Error("bad WIF version");
  const key = body.slice(1, 33);
  if (key.length !== 32 || (body.length === 34 && body[33] !== 0x01)) throw new Error("bad WIF payload");
  if (bytesToBig(key) === 0n || bytesToBig(key) >= N) throw new Error("bad WIF scalar");
  return key;
}

export async function keyFromEnv(env) {
  const raw = env && env.ESCROW_ONCHAIN_KEY;
  if (!raw) throw new Error("ESCROW_ONCHAIN_KEY not configured — refusing on-chain release (fail closed)");
  const s = String(raw).trim();
  let key;
  if (/^[0-9a-fA-F]{64}$/.test(s)) key = fromHex(s);
  else key = await decodeWIF(s);
  if (key.length !== 32) throw new Error("ESCROW_ONCHAIN_KEY invalid length — refusing (fail closed)");
  const d = bytesToBig(key);
  if (d === 0n || d >= N) throw new Error("ESCROW_ONCHAIN_KEY invalid scalar — refusing (fail closed)");
  return key;
}

// ---------------------------------------------------------------------------
// 4. secp256k1 (BigInt, Jacobian) — derive pubkey + ECDSA sign
// ---------------------------------------------------------------------------
const P  = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2Fn;
const N  = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
const GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798n;
const GY = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8n;
const mod = (a, m = P) => ((a % m) + m) % m;
function modInv(a, m) {
  let [old_r, r] = [mod(a, m), m], [old_s, s] = [1n, 0n];
  while (r !== 0n) { const q = old_r / r; [old_r, r] = [r, old_r - q * r]; [old_s, s] = [s, old_s - q * s]; }
  if (old_r !== 1n) throw new Error("no modular inverse");
  return mod(old_s, m);
}
const jDouble = (X, Y, Z) => {
  if (Y === 0n || Z === 0n) return [0n, 1n, 0n];
  const S = mod(4n * X * Y * Y), M = mod(3n * X * X);
  const X3 = mod(M * M - 2n * S);
  const Y3 = mod(M * (S - X3) - 8n * Y * Y * Y * Y);
  const Z3 = mod(2n * Y * Z);
  return [X3, Y3, Z3];
};
const jAdd = (X1, Y1, Z1, X2, Y2, Z2) => {
  if (Z1 === 0n) return [X2, Y2, Z2];
  if (Z2 === 0n) return [X1, Y1, Z1];
  const Z1Z1 = mod(Z1*Z1), Z2Z2 = mod(Z2*Z2);
  const U1 = mod(X1*Z2Z2), U2 = mod(X2*Z1Z1);
  const S1 = mod(Y1*Z2*Z2Z2), S2 = mod(Y2*Z1*Z1Z1);
  const H = mod(U2-U1), I = mod((2n*H)*(2n*H));
  if (H === 0n) {
    if (S1 !== S2) return [0n, 1n, 0n];
    return jDouble(X1, Y1, Z1);
  }
  const J = mod(H*I), rr = mod(2n*(S2-S1)), V = mod(U1*I);
  const X3 = mod(rr*rr - J - 2n*V);
  const Y3 = mod(rr*(V - X3) - 2n*S1*J);
  const Z3 = mod(((Z1+Z2)*(Z1+Z2) - Z1Z1 - Z2Z2) * H);
  return [X3, Y3, Z3];
};
function jMul(k, px = GX, py = GY) {
  let R = [0n, 1n, 0n], Q = [px, py, 1n];
  let n = k;
  while (n > 0n) {
    if (n & 1n) R = jAdd(R[0],R[1],R[2], Q[0],Q[1],Q[2]);
    Q = jDouble(Q[0],Q[1],Q[2]);
    n >>= 1n;
  }
  const [X,Y,Z] = R;
  const zi = modInv(Z, P);
  return [mod(X*zi*zi), mod(Y*zi*zi*zi)];
}
export function privToPub(privBytes, compressed = true) {
  const d = bytesToBig(privBytes);
  if (d === 0n || d >= N) throw new Error("invalid private scalar");
  const [x, y] = jMul(d);
  if (compressed) {
    const out = new Uint8Array(33); out[0] = (y & 1n) ? 0x03 : 0x02;
    out.set(bigToBytes32(x), 1); return out;
  }
  return concat(new Uint8Array([0x04]), bigToBytes32(x), bigToBytes32(y));
}

// RFC6979 deterministic ECDSA. Returns 64-byte r||s (low-s normalized).
export async function signEcdsa(msgHash32, privBytes) {
  const d = bytesToBig(privBytes);
  if (d === 0n || d >= N) throw new Error("invalid private scalar");
  const h1 = msgHash32;
  const z1 = bytesToBig(h1) % N;
  const bx = bigToBytes32(d), bh = bigToBytes32(z1);
  let V = new Uint8Array(32).fill(1), Kc = new Uint8Array(32);
  Kc = await hmac(Kc, concat(V, new Uint8Array([0]), bx, bh));
  V = await hmac(Kc, V);
  Kc = await hmac(Kc, concat(V, new Uint8Array([1]), bx, bh));
  V = await hmac(Kc, V);
  const z = bytesToBig(h1);
  for (let attempt = 0; attempt < 16; attempt++) {
    let T = new Uint8Array(0);
    while (T.length < 32) { V = await hmac(Kc, V); T = concat(T, V); }
    let k = bytesToBig(T.slice(0, 32));
    if (k >= 1n && k < N) {
      const [Rx] = jMul(k);
      const r = Rx % N;
      if (r !== 0n) {
        let s = mod(modInv(k, N) * (z + r * d), N);
        if (s === 0n) { /* retry */ }
        else {
          if (s > N / 2n) s = N - s; // low-s (BIP62)
          return concat(bigToBytes32(r), bigToBytes32(s));
        }
      }
    }
    Kc = await hmac(Kc, concat(V, new Uint8Array([0])));
    V = await hmac(Kc, V);
  }
  throw new Error("RFC6979 failed to produce a signature");
}
function derEncode(rs, sighashType = 1) {
  const r = rs.slice(0,32), s = rs.slice(32,64);
  const strip = (b) => { let i = 0; while (i < b.length-1 && b[i] === 0) i++; return b.slice(i); };
  const rr = strip(r), ss = strip(s);
  const padR = (rr[0] & 0x80) ? concat(new Uint8Array([0]), rr) : rr;
  const padS = (ss[0] & 0x80) ? concat(new Uint8Array([0]), ss) : ss;
  const body = concat(new Uint8Array([0x02, padR.length]), padR, new Uint8Array([0x02, padS.length]), padS);
  return concat(new Uint8Array([0x30, body.length]), body, new Uint8Array([sighashType]));
}

// ---------------------------------------------------------------------------
// 5. bech32 address decode / validation (P2WPKH only) + scriptPubKey
// ---------------------------------------------------------------------------
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    const G = [0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3];
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= G[i];
  }
  return chk >>> 0;
}
function hrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}
const convertBits = (data, from, to, pad) => {
  let acc = 0, bits = 0; const ret = [], maxv = (1 << to) - 1;
  for (const v of data) {
    if (v < 0 || v >> from) throw new Error("bad bech32 data");
    acc = (acc << from) | v; bits += from;
    while (bits >= to) { bits -= to; ret.push((acc >> bits) & maxv); }
  }
  if (pad) { if (bits) ret.push((acc << (to - bits)) & maxv); }
  else if (bits >= from || ((acc << (to - bits)) & maxv)) throw new Error("bad bech32 padding");
  return ret;
};
export function decodeBech32(addr) {
  const s = String(addr || "").trim();
  if (s.length > 90) throw new Error("address too long");
  const lower = s.toLowerCase(), upper = s.toUpperCase();
  if (s !== lower && s !== upper) throw new Error("mixed case address");
  const str = lower;
  const pos = str.lastIndexOf("1");
  if (pos < 1 || pos + 7 > str.length) throw new Error("bad bech32 separator");
  const hrp = str.slice(0, pos);
  const data = [];
  for (let i = pos + 1; i < str.length; i++) { const v = CHARSET.indexOf(str[i]); if (v < 0) throw new Error("bad bech32 char"); data.push(v); }
  if (polymod(hrpExpand(hrp).concat(data)) !== 1) throw new Error("bad bech32 checksum");
  const version = data[0];
  const program = convertBits(data.slice(1, -6), 5, 8, false);
  return { hrp, version, program: new Uint8Array(program) };
}
export function p2wpkhScript(address) {
  const d = decodeBech32(address);
  if (d.version !== 0 || d.program.length !== 20) throw new Error("address is not a 20-byte P2WPKH (v0) address");
  return concat(new Uint8Array([0x00, 0x14]), d.program);
}

// ---------------------------------------------------------------------------
// 6. BIP143 signature hash + P2WPKH transaction build/sign (NO NETWORK)
// ---------------------------------------------------------------------------
export async function bip143Sighash({ utxos, index, scriptCode, valueSats, carrier, depositReturn, change, feeSats }) {
  const hashPrevouts = await dsha256(concat(...utxos.map(u => concat(fromHex(u.txid).reverse(), u32le(u.vout)))));
  const hashSequence = await dsha256(concat(...utxos.map(() => u32le(0xffffffff))));
  const outs = [carrier, depositReturn, change];
  const hashOutputs = await dsha256(concat(...outs.map(o => concat(u64le(o.amountSats), varint(o.script.length), o.script))));
  const u = utxos[index];
  const preimage = concat(
    u32le(2), hashPrevouts, hashSequence,
    fromHex(u.txid).reverse(), u32le(u.vout),
    varint(scriptCode.length), scriptCode,
    u64le(valueSats), u32le(0xffffffff),
    hashOutputs, u32le(0), u32le(1)
  );
  return dsha256(preimage);
}
export async function buildSignedPayout({
  utxos, carrierAddress, carrierSats, depositReturnAddress, depositReturnSats,
  changeAddress, feeRateSatsPerVb = 2, keyBytes,
}) {
  if (!Array.isArray(utxos) || utxos.length === 0) throw new Error("no UTXOs to spend");
  const pub = privToPub(keyBytes, true);
  // NOTE: Bitcoin hashes the full 33-byte compressed pubkey for HASH160.
  const pkHash = await hash160(pub);
  // scriptCode = 0x76a914 <20-byte pubkey hash> 88ac
  const scriptCode = concat(new Uint8Array([0x76,0xa9,0x14]), pkHash, new Uint8Array([0x88,0xac]));
  const changeScript = p2wpkhScript(changeAddress);
  if (toHex(changeScript.slice(2)) !== toHex(pkHash)) throw new Error("change address does not belong to the escrow spend key — refusing");
  for (const u of utxos) {
    const sp = fromHex(u.scriptPubKey);
    if (sp.length !== 22 || sp[0] !== 0x00 || sp[1] !== 0x14 || toHex(sp.slice(2)) !== toHex(pkHash))
      throw new Error("UTXO is not a P2WPKH of the escrow spend key — refusing");
  }
  const carrier = { amountSats: Number(carrierSats), script: p2wpkhScript(carrierAddress) };
  const depositReturn = { amountSats: Number(depositReturnSats), script: p2wpkhScript(depositReturnAddress) };
  if (!Number.isInteger(carrier.amountSats) || carrier.amountSats <= 0) throw new Error("invalid carrier amount");
  if (!Number.isInteger(depositReturn.amountSats) || depositReturn.amountSats <= 0) throw new Error("invalid deposit return amount");
  const totalIn = utxos.reduce((a,u)=>a+Number(u.amountSats),0);
  // Conservative vsize estimate from exact output script lengths + witness
  // upper bound (DER sig <= 73 bytes incl. sighash byte, compressed pubkey 33).
  const outScriptBytes = carrier.script.length + depositReturn.script.length + changeScript.length;
  const nonWitnessSize = 10 + utxos.length*41 + 3*9 + outScriptBytes;
  const witnessSize = utxos.length*(1+1+73+1+34);
  const estVsize = Math.ceil((nonWitnessSize*3 + (nonWitnessSize+2+witnessSize))/4) + 4;
  const feeSats = estVsize * Number(feeRateSatsPerVb);
  const changeSats = totalIn - carrier.amountSats - depositReturn.amountSats - feeSats;
  if (changeSats < 0) throw new Error("insufficient escrow UTXO value to pay carrier + deposit return + fee");
  const change = { amountSats: changeSats, script: changeScript };
  const witnesses = [];
  for (let i = 0; i < utxos.length; i++) {
    const sighash = await bip143Sighash({ utxos, index: i, scriptCode, valueSats: Number(utxos[i].amountSats), carrier, depositReturn, change, feeSats });
    const rs = await signEcdsa(sighash, keyBytes);
    witnesses.push(derEncode(rs, 1)); // stack item 1 = DER signature + sighash byte
  }
  const txIn = utxos.map(u => concat(fromHex(u.txid).reverse(), u32le(u.vout), new Uint8Array([0]), u32le(0xffffffff)));
  const txOut = [carrier, depositReturn, change].map(o => concat(u64le(o.amountSats), varint(o.script.length), o.script));
  const witnessStack = (w) => concat(new Uint8Array([0x02]), varint(w.length), w, varint(pub.length), pub);
  const segwitTx = concat(
    u32le(2), new Uint8Array([0x00,0x01]),
    varint(utxos.length), ...txIn,
    varint(txOut.length), ...txOut,
    ...witnesses.map(witnessStack),
    u32le(0)
  );
  const noWitnessTx = concat(u32le(2), varint(utxos.length), ...txIn, varint(txOut.length), ...txOut, u32le(0));
  const txid = toHex((await dsha256(noWitnessTx)).reverse());
  const actualVsize = Math.ceil((noWitnessTx.length*3 + segwitTx.length)/4);
  if (actualVsize > estVsize) throw new Error("fee underestimate — refusing to build (safety)");
  return { rawHex: toHex(segwitTx), txid, vsize: actualVsize, feeSats, carrierSats: carrier.amountSats,
    depositReturnSats: depositReturn.amountSats, changeSats, inputs: utxos.length };
}

// ---------------------------------------------------------------------------
// 7. UTXO fetch + GATED broadcast (never called in this brief's tests/mainnet)
// ---------------------------------------------------------------------------
export async function fetchUtxos(address, env = {}, fetchImpl = fetch) {
  const base = String(env && env.MEMPOOL_API_URL || "").trim().replace(/\/+$/, "");
  if (!base) throw new Error("MEMPOOL_API_URL is not configured");
  const r = await fetchImpl(base + "/api/address/" + encodeURIComponent(address) + "/utxo");
  if (!r.ok) throw new Error("failed to fetch escrow UTXOs: " + r.status);
  const arr = await r.json();
  return arr.map(u => ({ txid: u.txid, vout: u.vout, amountSats: u.value, scriptPubKey: u.scriptpubkey }));
}
// Broadcast is DISABLED unless an operator explicitly sets ONCHAIN_BROADCAST_ENABLED=true
// AND injects the key. This brief never sets either; nothing is ever broadcast here.
export async function broadcast(rawHex, env, fetchImpl = fetch) {
  if (env.ONCHAIN_BROADCAST_ENABLED !== "true")
    return { broadcast: false, reason: "on-chain broadcast disabled (default) — no transaction was sent" };
  if (!env.ESCROW_ONCHAIN_KEY) return { broadcast: false, reason: "spend key absent — refusing" };
  const base = String(env.MEMPOOL_API_URL || "").trim().replace(/\/+$/, "");
  if (!base) return { broadcast: false, reason: "MEMPOOL_API_URL is not configured" };
  const r = await fetchImpl(base + "/api/tx", { method: "POST", body: rawHex });
  const text = await r.text();
  return { broadcast: r.ok, status: r.status, txid: r.ok ? text.trim() : null };
}

// ---------------------------------------------------------------------------
// 8. Gate wrapper: earlier revision gates + on-chain-specific checks. NO money movement.
// ---------------------------------------------------------------------------
export async function evaluateOnchainApproval(env, tokenHash) {
  const base = await evaluateApproval(env, tokenHash); // earlier revision gates, byte-identical module
  if (base.decision !== "release") return base;
  // On-chain specific enablement: default OFF, defense-in-depth alongside the
  // earlier revision kill switch. A named human turns this on only after key injection.
  let enabled = "false";
  try { const c = await env.DB.prepare("SELECT key,value FROM auto_release_config").all(); for (const r of (c.results||[])) if (r.key === "onchain_release_enabled") enabled = r.value; } catch (e) {}
  if (env.ONCHAIN_RELEASE_ENABLED != null && env.ONCHAIN_RELEASE_ENABLED !== "") enabled = String(env.ONCHAIN_RELEASE_ENABLED);
  if (enabled !== "true") return { decision: "held", reason: "on-chain release disabled (default) — held for named human", cfg: base.cfg };
  const t = base.ctx.t, esc = base.ctx.esc;
  const tok = await env.DB.prepare("SELECT rail FROM approval_tokens WHERE token_hash=?").bind(tokenHash).first();
  if (!tok || tok.rail !== "onchain") return { decision: "held", reason: "approval token is not an on-chain token", cfg: base.cfg };
  const oe = await env.DB.prepare("SELECT rail,carrier_address,return_address,change_address FROM escrow WHERE id=?").bind(esc.id).first();
  if (!oe || oe.rail !== "onchain") return { decision: "held", reason: "escrow row is not an on-chain escrow", cfg: base.cfg };
  try { await keyFromEnv(env); } catch (e) { return { decision: "held", reason: "escrow spend key not configured — held (fail closed)", cfg: base.cfg }; }
  let carrierScript, returnScript, changeScript;
  try {
    carrierScript = toHex(p2wpkhScript(oe.carrier_address));
    returnScript = toHex(p2wpkhScript(oe.return_address));
    changeScript = toHex(p2wpkhScript(oe.change_address));
  } catch (e) { return { decision: "held", reason: "on-chain payout address failed P2WPKH validation — held for human", cfg: base.cfg }; }
  const carrierSats = Number(esc.amount_sats);
  const dep = base.ctx.dep;
  const depositReturnSats = dep ? Number(dep.amount_sats) : 0;
  if (!Number.isInteger(carrierSats) || carrierSats <= 0 || depositReturnSats < 0)
    return { decision: "held", reason: "invalid payout amounts — held for human", cfg: base.cfg };
  return { decision: "release", cfg: base.cfg,
    ctx: { ...base.ctx, onchain: { carrierAddress: oe.carrier_address, carrierSats,
      depositReturnAddress: oe.return_address, depositReturnSats, changeAddress: oe.change_address } } };
}
