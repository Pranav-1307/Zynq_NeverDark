// Web Crypto (ECDSA P-256 / SHA-256): same messages, signatures and hash chain
// as edge/neverdark_edge/crypto.py, so either side can verify the other.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const ALG = { name: "ECDSA", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", hash: "SHA-256" };

function intsOnly(v) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") {
    if (!Number.isInteger(v)) throw new Error(`non-integer number in signed message: ${v}`);
    return v;
  }
  if (Array.isArray(v)) return v.map(intsOnly);
  if (typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = intsOnly(v[k]);
    return out;
  }
  throw new Error(`unsupported type in signed message: ${typeof v}`);
}

export function canonical(obj) { return JSON.stringify(intsOnly(obj)); }

export function b64u(buf) {
  const b = new Uint8Array(buf); let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64u(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export async function sha256Hex(text) {
  const d = await subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export class KeyPair {
  constructor(label, keys, jwk) { this.label = label; this.keys = keys; this.jwk = jwk; }
  static async generate(label) {
    const keys = await subtle.generateKey(ALG, true, ["sign", "verify"]);
    const j = await subtle.exportKey("jwk", keys.publicKey);
    return new KeyPair(label, keys, { kty: "EC", crv: "P-256", x: j.x, y: j.y });
  }
  publicJwk() { return this.jwk; }
  async sign(payload) {
    return b64u(await subtle.sign(SIGN, this.keys.privateKey, enc.encode(canonical(payload))));
  }
}

const keyCache = new Map();
async function importPub(jwk) {
  const id = jwk.x + jwk.y;
  if (!keyCache.has(id)) keyCache.set(id, await subtle.importKey("jwk", { ...jwk, ext: true }, ALG, true, ["verify"]));
  return keyCache.get(id);
}

export async function verify(jwk, payload, sig) {
  try {
    const raw = unb64u(sig || "");
    if (raw.length !== 64) return false;
    return await subtle.verify(SIGN, await importPub(jwk), raw, enc.encode(canonical(payload)));
  } catch { return false; }
}

export const GENESIS = "0".repeat(64);

export class Ledger {
  constructor() { this.entries = []; }
  get head() { return this.entries.length ? this.entries[this.entries.length - 1].hash : GENESIS; }
  async append(t, kind, data) {
    const body = { seq: this.entries.length, t, kind, data, prev: this.head };
    const entry = { ...body, hash: await sha256Hex(canonical(body)) };
    this.entries.push(entry);
    return entry;
  }
  static async verifyChain(entries) {
    let prev = GENESIS;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const body = { seq: e.seq, t: e.t, kind: e.kind, data: e.data, prev: e.prev };
      if (e.prev !== prev || e.seq !== i || (await sha256Hex(canonical(body))) !== e.hash) return { ok: false, bad: i };
      prev = e.hash;
    }
    return { ok: true, bad: null };
  }
}
