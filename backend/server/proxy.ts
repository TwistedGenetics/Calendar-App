// Trusted reverse proxies (SL-SEC-002). Forwarded headers are honoured ONLY when the
// direct TCP peer is one of the configured proxy addresses or ranges. The client
// address is found by walking X-Forwarded-For from the right, skipping trusted
// hops, and taking the first untrusted address, which must be a valid IP
// (net.isIP). Anything malformed falls back to the peer address, so a client
// can never choose its own rate-limit identity.
import { isIP } from 'node:net';
import { canonicalIp, cidrContains, formatIp, parseCidr, parseIp } from './ip';
import type { Cidr } from './ip';

export interface TrustedProxies {
  /** True when `address` (peer form: may be IPv4-mapped or carry a zone ID) is a configured proxy. */
  has(address: string | undefined): boolean;
  /** The configured ranges, canonical (for logs and tests). */
  readonly ranges: readonly string[];
  readonly size: number;
}

/** Longest X-Forwarded-For value we read, and most hops. Beyond: malformed (falls back to the peer). */
export const MAX_FORWARDED_LENGTH = 2048;
export const MAX_FORWARDED_HOPS = 32;

const stripZone = (address: string): string => {
  const i = address.indexOf('%');
  return i < 0 ? address : address.slice(0, i);
};

export function createTrustedProxies(entries: readonly string[]): { ok: true; value: TrustedProxies } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const cidrs: Cidr[] = [];
  const ranges: string[] = [];
  for (const raw of entries) {
    const entry = typeof raw === 'string' ? raw.trim() : '';
    const parsed = parseCidr(entry);
    if ('error' in parsed) {
      errors.push(`--trusted-proxy ${parsed.error}`);
      continue;
    }
    if (parsed.prefix === 0) {
      errors.push(`--trusted-proxy "${entry}" would trust every client to set its own address; list only your proxy's address`);
      continue;
    }
    cidrs.push(parsed);
    ranges.push(`${formatIp({ family: parsed.family, value: parsed.base })}/${parsed.prefix}`);
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      has(address) {
        if (typeof address !== 'string') return false;
        const ip = parseIp(stripZone(address));
        return !!ip && cidrs.some((c) => cidrContains(c, ip));
      },
      ranges,
      size: cidrs.length,
    },
  };
}

export const NO_TRUSTED_PROXIES: TrustedProxies = { has: () => false, ranges: [], size: 0 };

export interface ClientAddress {
  /** Canonical client address used for rate limits ('unknown' if the socket has none). */
  ip: string;
  /** The direct peer is a configured proxy (its forwarded headers were considered). */
  viaTrustedProxy: boolean;
  /** A forwarded header from a trusted proxy was unusable, so the peer address was used. */
  malformed: boolean;
}

/** Resolves the client address from the socket peer and (only from a trusted peer) X-Forwarded-For. */
export function resolveClientAddress(peer: string | undefined, forwardedFor: string | string[] | undefined, trusted: TrustedProxies): ClientAddress {
  const peerIp = peer ? (canonicalIp(stripZone(peer)) ?? 'unknown') : 'unknown';
  if (!trusted.has(peer)) return { ip: peerIp, viaTrustedProxy: false, malformed: false };
  const header = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor;
  if (header === undefined || header.trim() === '') return { ip: peerIp, viaTrustedProxy: true, malformed: false };
  const fallback = { ip: peerIp, viaTrustedProxy: true, malformed: true };
  if (header.length > MAX_FORWARDED_LENGTH) return fallback;
  const hops = header.split(',').map((h) => h.trim());
  if (hops.length > MAX_FORWARDED_HOPS) return fallback;
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i]!;
    // net.isIP is the gate; zone IDs (accepted by isIP) and anything our parser rejects are malformed too.
    if (hop.length > 45 || isIP(hop) === 0 || hop.includes('%')) return fallback;
    const ip = canonicalIp(hop);
    if (ip === null) return fallback;
    if (!trusted.has(ip)) return { ip, viaTrustedProxy: true, malformed: false };
  }
  // Every hop is one of our proxies: the request started at the first of them.
  return { ip: canonicalIp(hops[0]!)!, viaTrustedProxy: true, malformed: false };
}

/**
 * X-Forwarded-Proto from a trusted proxy says the client used HTTPS. Every listed
 * value must be `https` (a chain where any hop was plain HTTP does not count).
 */
export function forwardedProtoIsHttps(value: string | string[] | undefined): boolean {
  const header = Array.isArray(value) ? value.join(',') : value;
  if (typeof header !== 'string' || header.length === 0 || header.length > 256) return false;
  const protos = header.split(',').map((p) => p.trim().toLowerCase());
  return protos.length <= MAX_FORWARDED_HOPS && protos.every((p) => p === 'https');
}
