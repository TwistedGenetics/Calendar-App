// IP address parsing for trusted-proxy matching and rate-limit identity (SL-SEC-002).
// Pure TypeScript (no Node APIs), so the Web handler can use it on any runtime.
// IPv4-mapped IPv6 addresses (::ffff:a.b.c.d, also in hex) are treated as the IPv4
// address they carry, both in configuration and when matching a peer.

export interface ParsedIp {
  family: 4 | 6;
  /** 32-bit (IPv4) or 128-bit (IPv6) value. */
  value: bigint;
}

export interface Cidr {
  family: 4 | 6;
  base: bigint;
  prefix: number;
}

const BITS = { 4: 32, 6: 128 } as const;

function parseIPv4(text: string): bigint | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  let value = 0n;
  for (let i = 1; i <= 4; i++) {
    const part = m[i]!;
    if (part.length > 1 && part.startsWith('0')) return null; // no octal-looking octets
    const n = Number(part);
    if (n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function parseIPv6(text: string): bigint | null {
  if (text.length > 45 || text.includes('%')) return null; // zone IDs are not addresses
  let s = text;
  const lastColon = s.lastIndexOf(':');
  if (lastColon < 0) return null;
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail);
    if (v4 === null) return null;
    s = `${s.slice(0, lastColon + 1)}${((v4 >> 16n) & 0xffffn).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const groups = (part: string): string[] | null => {
    if (part === '') return [];
    const g = part.split(':');
    return g.every((x) => /^[0-9a-fA-F]{1,4}$/.test(x)) ? g : null;
  };
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  if (!head || !rest) return null;
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && head.length + rest.length > 7) return null;
  const all = [...head, ...Array<string>(8 - head.length - rest.length).fill('0'), ...rest];
  let value = 0n;
  for (const g of all) value = (value << 16n) | BigInt(parseInt(g, 16));
  return value;
}

/** Parses an IPv4 or IPv6 literal (no ports, brackets or zone IDs). IPv4-mapped IPv6 becomes IPv4. */
export function parseIp(text: string): ParsedIp | null {
  if (typeof text !== 'string' || text.length === 0 || text.length > 45) return null;
  if (text.includes(':')) {
    const v6 = parseIPv6(text);
    if (v6 === null) return null;
    if (v6 >> 32n === 0xffffn) return { family: 4, value: v6 & 0xffffffffn };
    return { family: 6, value: v6 };
  }
  const v4 = parseIPv4(text);
  return v4 === null ? null : { family: 4, value: v4 };
}

/** Canonical text: dotted quad, or RFC 5952 lower-case IPv6 with the longest zero run compressed. */
export function formatIp(ip: ParsedIp): string {
  if (ip.family === 4) {
    const v = ip.value;
    return [24n, 16n, 8n, 0n].map((s) => ((v >> s) & 0xffn).toString()).join('.');
  }
  const groups: number[] = [];
  for (let i = 7; i >= 0; i--) groups.push(Number((ip.value >> BigInt(i * 16)) & 0xffffn));
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen && j - i > 1) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestStart < 0) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`;
}

/** Canonical form of an address, or null if it is not one. */
export function canonicalIp(text: string): string | null {
  const ip = parseIp(text);
  return ip ? formatIp(ip) : null;
}

/** Parses `addr` or `addr/prefix`. Host bits must be zero; `/0` (everyone) is refused by the caller. */
export function parseCidr(text: string): Cidr | { error: string } {
  const [addr, prefixText, extra] = text.trim().split('/');
  if (extra !== undefined || !addr) return { error: `"${text}" is not an IP address or CIDR range` };
  const isV6Literal = addr.includes(':');
  const raw = isV6Literal ? parseIPv6(addr) : parseIPv4(addr);
  if (raw === null) return { error: `"${text}" is not an IP address or CIDR range` };
  let family: 4 | 6 = isV6Literal ? 6 : 4;
  let prefix: number = BITS[family];
  if (prefixText !== undefined) {
    if (!/^\d{1,3}$/.test(prefixText) || Number(prefixText) > BITS[family]) return { error: `"${text}" has an invalid prefix length` };
    prefix = Number(prefixText);
  }
  let base = raw;
  if (family === 6 && raw >> 32n === 0xffffn) {
    // IPv4-mapped range: express it in IPv4 terms so it matches mapped peers.
    if (prefix < 96) return { error: `"${text}" covers more than the IPv4-mapped range; list IPv4 and IPv6 ranges separately` };
    family = 4;
    base = raw & 0xffffffffn;
    prefix -= 96;
  }
  const bits = BigInt(BITS[family]);
  const hostBits = bits - BigInt(prefix);
  if (hostBits > 0n && (base & ((1n << hostBits) - 1n)) !== 0n) return { error: `"${text}" has host bits set; use the network address of the range` };
  return { family, base, prefix };
}

export function cidrContains(cidr: Cidr, ip: ParsedIp): boolean {
  if (cidr.family !== ip.family) return false;
  const shift = BigInt(BITS[cidr.family] - cidr.prefix);
  return ip.value >> shift === cidr.base >> shift;
}

/** Loopback: 127.0.0.0/8 and ::1 (and their IPv4-mapped forms). */
export function isLoopback(text: string): boolean {
  if (text === 'localhost') return true;
  const ip = parseIp(text);
  if (!ip) return false;
  return ip.family === 4 ? ip.value >> 24n === 127n : ip.value === 1n;
}

/** 0.0.0.0 or :: (every interface). */
export function isWildcard(text: string): boolean {
  return text.includes(':') ? parseIPv6(text) === 0n : parseIPv4(text) === 0n;
}

/**
 * Rate-limit identity of a client address. IPv6 clients are grouped by their /64
 * (one home or device usually controls a whole /64, so a single address per bucket
 * would let one client rotate through 2^64 identities). Unparsable values pass through.
 */
export function rateLimitKey(address: string): string {
  const ip = parseIp(address);
  if (!ip) return address;
  if (ip.family === 4) return formatIp(ip);
  return `${formatIp({ family: 6, value: (ip.value >> 64n) << 64n })}/64`;
}
