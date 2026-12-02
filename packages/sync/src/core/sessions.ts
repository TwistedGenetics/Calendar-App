// Persistent sign-in (ADR-020): the parts of the protocol both sides need. Browser-
// safe (WebCrypto only), so the self-hosted server, the in-process backend and the
// client share one implementation. The protocol is in docs/sync/SESSIONS.md.
//
//  - A sign-in creates a session FAMILY bound to the device's public key (ES256,
//    P-256; the private key is a non-extractable WebCrypto key on the device).
//  - Access tokens are short-lived bearer tokens. The family's refresh token is
//    single-use: each refresh rotates it. Presenting a used one outside a short
//    race window revokes the family (theft signal).
//  - Every refresh carries a PROOF: a compact JWS signed by the device key with
//    { jti, iat, htm: 'POST', htu: <refresh URL>, rth: SHA-256(refresh token) }.
//    A refresh token without the device key is useless.
import { base64Url } from './crypto';

/** Session lifetimes and protocol windows. Server-configurable; the defaults are an owner decision (ADR-020). */
export interface SessionPolicy {
  /** Access token lifetime. */
  accessTtlMinutes: number;
  /** "Stay signed in": renewable while used at least this often ... */
  persistentIdleDays: number;
  /** ... and never longer than this after the password was entered. */
  persistentAbsoluteDays: number;
  /** Not persistent (this app run only): idle limit ... */
  sessionIdleHours: number;
  /** ... and absolute limit. */
  sessionAbsoluteHours: number;
  /** A just-rotated refresh token presented again with a valid proof within this window is a race (two tabs), not theft. */
  refreshGraceSeconds: number;
  /** A proof's `iat` may be at most this old ... */
  proofMaxAgeSeconds: number;
  /** ... and at most this far in the future (clock skew). */
  proofMaxFutureSeconds: number;
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  accessTtlMinutes: 15,
  persistentIdleDays: 14,
  persistentAbsoluteDays: 30,
  sessionIdleHours: 12,
  sessionAbsoluteHours: 24,
  refreshGraceSeconds: 30,
  proofMaxAgeSeconds: 120,
  proofMaxFutureSeconds: 60,
};

const BOUNDS: Record<keyof SessionPolicy, [number, number]> = {
  accessTtlMinutes: [1, 60],
  persistentIdleDays: [1, 90],
  persistentAbsoluteDays: [1, 365],
  sessionIdleHours: [1, 48],
  sessionAbsoluteHours: [1, 168],
  refreshGraceSeconds: [0, 120],
  proofMaxAgeSeconds: [30, 600],
  proofMaxFutureSeconds: [0, 300],
};

/** Problems with a policy (empty when it is acceptable). Idle limits may not exceed absolute limits. */
export function checkSessionPolicy(policy: SessionPolicy): string[] {
  const errors: string[] = [];
  for (const [key, [min, max]] of Object.entries(BOUNDS) as [keyof SessionPolicy, [number, number]][]) {
    const v = policy[key];
    if (!Number.isInteger(v) || v < min || v > max) errors.push(`${key} must be a whole number from ${min} to ${max}`);
  }
  if (policy.persistentIdleDays > policy.persistentAbsoluteDays) errors.push('persistentIdleDays may not exceed persistentAbsoluteDays');
  if (policy.sessionIdleHours > policy.sessionAbsoluteHours) errors.push('sessionIdleHours may not exceed sessionAbsoluteHours');
  return errors;
}

/** The public half of a device key (EC P-256). Never carries a private component. */
export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

const B64URL_32 = /^[A-Za-z0-9_-]{43}$/;

/** Accepts exactly { kty: 'EC', crv: 'P-256', x, y } (optional `ext`, `key_ops` and `alg` are dropped). A private `d` is refused. */
export function parsePublicJwk(value: unknown): PublicJwk | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if ('d' in v) return null;
  if (Object.keys(v).some((k) => !['kty', 'crv', 'x', 'y', 'ext', 'key_ops', 'alg'].includes(k))) return null;
  if (v.kty !== 'EC' || v.crv !== 'P-256' || typeof v.x !== 'string' || typeof v.y !== 'string') return null;
  if (!B64URL_32.test(v.x) || !B64URL_32.test(v.y)) return null;
  return { kty: 'EC', crv: 'P-256', x: v.x, y: v.y };
}

const subtle = (): SubtleCrypto => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('WebCrypto is not available here');
  return s;
};
const utf8 = (text: string) => new TextEncoder().encode(text);

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return base64Url(out) === text ? out : null;
  } catch {
    return null;
  }
}

/** base64url(SHA-256(text)). */
export async function sha256Base64Url(text: string): Promise<string> {
  return base64Url(new Uint8Array(await subtle().digest('SHA-256', utf8(text))));
}

/** RFC 7638 thumbprint of a P-256 public key (base64url SHA-256 of the canonical JSON). */
export function jwkThumbprint(jwk: PublicJwk): Promise<string> {
  return sha256Base64Url(`{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`);
}

export const REFRESH_PROOF_TYPE = 'synclife-refresh+jwt';

export interface RefreshProofClaims {
  /** Unique per proof (at least 16 characters). */
  jti: string;
  /** Seconds since the epoch, by the server's clock as the client estimates it. */
  iat: number;
  htm: 'POST';
  /** The refresh endpoint's URL. */
  htu: string;
  /** base64url SHA-256 of the refresh token this proof goes with. */
  rth: string;
}

/** Client: signs a proof with the device key. */
export async function createRefreshProof(privateKey: CryptoKey, publicJwk: PublicJwk, claims: RefreshProofClaims): Promise<string> {
  const header = base64Url(utf8(JSON.stringify({ typ: REFRESH_PROOF_TYPE, alg: 'ES256', jwk: publicJwk })));
  const payload = base64Url(utf8(JSON.stringify(claims)));
  const signature = new Uint8Array(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, utf8(`${header}.${payload}`)));
  return `${header}.${payload}.${base64Url(signature)}`;
}

export type ProofCheck =
  | { ok: true; thumbprint: string; jti: string; iatMs: number }
  /** malformed: not a proof; signature: does not verify, or another key; binding: wrong method, URL or token; stale: iat outside the window. */
  | { ok: false; why: 'malformed' | 'signature' | 'binding' | 'stale' };

export interface ProofExpectation {
  /** The family's key thumbprint. */
  thumbprint: string;
  refreshToken: string;
  /** The refresh endpoint's path; `htu` must end with it. */
  path: string;
  nowMs: number;
  maxAgeMs: number;
  maxFutureMs: number;
}

/** Server: verifies a proof against the family's key, the request and the clock. Never throws. */
export async function verifyRefreshProof(proof: unknown, expect: ProofExpectation): Promise<ProofCheck> {
  if (typeof proof !== 'string' || proof.length > 2048) return { ok: false, why: 'malformed' };
  const parts = proof.split('.');
  if (parts.length !== 3) return { ok: false, why: 'malformed' };
  const [h, p, s] = parts as [string, string, string];
  const hb = fromBase64Url(h);
  const pb = fromBase64Url(p);
  const sig = fromBase64Url(s);
  if (!hb || !pb || !sig || sig.length !== 64) return { ok: false, why: 'malformed' };
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(hb)) as Record<string, unknown>;
    claims = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pb)) as Record<string, unknown>;
  } catch {
    return { ok: false, why: 'malformed' };
  }
  if (typeof header !== 'object' || header === null || typeof claims !== 'object' || claims === null) return { ok: false, why: 'malformed' };
  if (header.typ !== REFRESH_PROOF_TYPE || header.alg !== 'ES256') return { ok: false, why: 'malformed' };
  const jwk = parsePublicJwk(header.jwk);
  if (!jwk) return { ok: false, why: 'malformed' };
  if (typeof claims.jti !== 'string' || claims.jti.length < 16 || claims.jti.length > 128) return { ok: false, why: 'malformed' };
  if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat)) return { ok: false, why: 'malformed' };
  if (typeof claims.htu !== 'string' || typeof claims.rth !== 'string' || typeof claims.htm !== 'string') return { ok: false, why: 'malformed' };
  // The key must be the family's, and the signature must verify with it.
  if ((await jwkThumbprint(jwk)) !== expect.thumbprint) return { ok: false, why: 'signature' };
  let verified = false;
  try {
    const key = await subtle().importKey('jwk', { ...jwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    verified = await subtle().verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, utf8(`${h}.${p}`));
  } catch {
    verified = false;
  }
  if (!verified) return { ok: false, why: 'signature' };
  // Bound to this request and this token.
  let htuPath: string;
  try {
    htuPath = new URL(claims.htu).pathname;
  } catch {
    return { ok: false, why: 'binding' };
  }
  if (claims.htm !== 'POST' || !htuPath.endsWith(expect.path) || claims.rth !== (await sha256Base64Url(expect.refreshToken))) return { ok: false, why: 'binding' };
  const iatMs = claims.iat * 1000;
  if (iatMs < expect.nowMs - expect.maxAgeMs || iatMs > expect.nowMs + expect.maxFutureMs) return { ok: false, why: 'stale' };
  return { ok: true, thumbprint: expect.thumbprint, jti: claims.jti, iatMs };
}

/** Remembers proof IDs for the proof window, so a proof cannot be used twice. Bounded. */
export function createProofReplayCache(maxEntries = 10_000): { seen(key: string, expiresAtMs: number, nowMs: number): boolean } {
  const entries = new Map<string, number>();
  return {
    seen(key, expiresAtMs, nowMs) {
      for (const [k, exp] of entries) {
        if (exp > nowMs) break; // insertion order ~ expiry order
        entries.delete(k);
      }
      if (entries.has(key)) return true;
      if (entries.size >= maxEntries) entries.delete(entries.keys().next().value as string);
      entries.set(key, expiresAtMs);
      return false;
    },
  };
}
