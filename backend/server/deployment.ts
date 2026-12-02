// Deployment modes (SL-SEC-001). The server refuses to start on any insecure or
// inconsistent configuration (fail closed):
//
//   local       Synthetic/local use. Plain HTTP on this machine only (loopback),
//               unless --insecure-local-network says, explicitly, that plain HTTP on
//               the local network is wanted for testing. No TLS, no HSTS.
//   production  Every request must have arrived over HTTPS, and HSTS is sent. Exactly one of:
//                 - TLS terminated here: --tls-cert and --tls-key (node:https), or
//                 - a TLS-terminating reverse proxy: --trusted-proxy <address or range>
//                   (one or more). Only requests whose TCP peer is such a proxy and
//                   whose X-Forwarded-Proto is https are served.
import { readFileSync, statSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { createSecureContext } from 'node:tls';
import { isLoopback, isWildcard, parseIp } from './ip';
import { NO_TRUSTED_PROXIES, createTrustedProxies } from './proxy';
import type { TrustedProxies } from './proxy';

export type DeploymentMode = 'local' | 'production';
export type Edge = 'loopback-http' | 'local-network-http' | 'tls' | 'trusted-proxy';

export interface DeploymentOptions {
  /** Default 'local'. */
  mode?: string;
  /** Bind address: an IP literal or `localhost`. Default 127.0.0.1. */
  host?: string;
  /** Local mode only: allow plain HTTP beyond this machine (testing on a home network). */
  insecureLocalNetwork?: boolean;
  /** Production with TLS here: PEM files (the key must not be readable by group or others). */
  tlsCertFile?: string;
  tlsKeyFile?: string;
  /** Production with TLS here: PEM contents (programmatic use and tests). */
  tls?: { cert: string | Buffer; key: string | Buffer };
  /** Addresses or CIDR ranges of TLS-terminating proxies (IPv4, IPv6, IPv4-mapped). */
  trustedProxies?: readonly string[];
  /** Exact browser origins for CORS. */
  allowedOrigins?: readonly string[];
  /** Clock for the certificate validity check (tests). */
  now?: () => Date;
}

export interface Deployment {
  mode: DeploymentMode;
  host: string;
  edge: Edge;
  tls: { cert: Buffer; key: Buffer } | null;
  trustedProxies: TrustedProxies;
  /** Refuse requests that did not arrive over HTTPS (production). */
  requireHttps: boolean;
  /** Send Strict-Transport-Security (production). */
  hsts: boolean;
  allowedOrigins: string[];
  warnings: string[];
}

export class DeploymentError extends Error {
  constructor(readonly problems: string[]) {
    super(`Refusing to start (insecure or inconsistent configuration): ${problems.join(' ')}`);
    this.name = 'DeploymentError';
  }
}

const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/\s]+$/i;
const LOCAL_HTTP_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

function checkOrigins(origins: readonly string[], mode: DeploymentMode, errors: string[]): string[] {
  const out: string[] = [];
  for (const o of origins) {
    if (typeof o !== 'string' || o === '*' || o === 'null' || !ORIGIN.test(o)) {
      errors.push(`--allow-origin needs an exact origin such as https://calendar.example or capacitor://localhost (got ${JSON.stringify(o)}).`);
      continue;
    }
    if (mode === 'production' && /^http:/i.test(o) && !LOCAL_HTTP_ORIGIN.test(o)) {
      errors.push(`--allow-origin ${o}: a plain-HTTP page on another machine cannot be trusted in production; serve it over HTTPS.`);
      continue;
    }
    out.push(o);
  }
  return out;
}

function loadTls(options: DeploymentOptions, now: Date, errors: string[]): { cert: Buffer; key: Buffer } | null {
  let cert: Buffer;
  let key: Buffer;
  if (options.tls) {
    cert = Buffer.from(options.tls.cert);
    key = Buffer.from(options.tls.key);
  } else {
    if (!options.tlsCertFile || !options.tlsKeyFile) {
      errors.push('TLS needs both --tls-cert <file> and --tls-key <file>.');
      return null;
    }
    try {
      cert = readFileSync(options.tlsCertFile);
    } catch {
      errors.push(`--tls-cert: cannot read ${options.tlsCertFile}.`);
      return null;
    }
    try {
      if (process.platform !== 'win32' && (statSync(options.tlsKeyFile).mode & 0o077) !== 0) {
        errors.push(`--tls-key: ${options.tlsKeyFile} can be read by other users; restrict it (chmod 600) first.`);
        return null;
      }
      key = readFileSync(options.tlsKeyFile);
    } catch {
      errors.push(`--tls-key: cannot read ${options.tlsKeyFile}.`);
      return null;
    }
  }
  try {
    createSecureContext({ cert, key, minVersion: 'TLSv1.2' });
  } catch {
    errors.push('The TLS certificate and key are not valid PEM, or do not belong together.');
    return null;
  }
  try {
    const x509 = new X509Certificate(cert);
    if (Date.parse(x509.validTo) <= now.getTime()) errors.push(`The TLS certificate expired on ${x509.validTo}.`);
    else if (Date.parse(x509.validFrom) > now.getTime()) errors.push(`The TLS certificate is not valid until ${x509.validFrom}.`);
  } catch {
    errors.push('The TLS certificate cannot be read.');
  }
  return errors.length > 0 ? null : { cert, key };
}

/** Checks a configuration. Every problem is reported at once; any problem means the server must not start. */
export function resolveDeployment(options: DeploymentOptions): { ok: true; value: Deployment } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const mode = options.mode ?? 'local';
  if (mode !== 'local' && mode !== 'production') {
    return { ok: false, errors: [`--mode must be "local" or "production" (got ${JSON.stringify(mode)}).`] };
  }
  const host = options.host ?? '127.0.0.1';
  if (host !== 'localhost' && !parseIp(host) && !isWildcard(host)) {
    errors.push(`--host must be an IP address (for example 127.0.0.1, ::1, 0.0.0.0 or a LAN address) or localhost (got ${JSON.stringify(host)}).`);
  }
  const loopback = isLoopback(host);
  const proxies = createTrustedProxies(options.trustedProxies ?? []);
  if (!proxies.ok) errors.push(...proxies.errors);
  const trustedProxies = proxies.ok ? proxies.value : NO_TRUSTED_PROXIES;
  const wantsTls = !!(options.tls || options.tlsCertFile || options.tlsKeyFile);
  const allowedOrigins = checkOrigins(options.allowedOrigins ?? [], mode, errors);

  if (mode === 'local') {
    if (wantsTls) errors.push('--tls-cert/--tls-key are production settings: add --mode production (which then refuses plain HTTP and sends HSTS).');
    if (!loopback && !options.insecureLocalNetwork) {
      errors.push(
        `Local mode serves plain HTTP, so it only listens on this machine. To listen on ${host}: either use --mode production with TLS (--tls-cert/--tls-key) or a TLS proxy (--trusted-proxy), or, for testing with synthetic data only, add --insecure-local-network.`,
      );
    }
    if (loopback && options.insecureLocalNetwork) errors.push(`--insecure-local-network has no effect on ${host}; leave it out.`);
    if (!loopback && options.insecureLocalNetwork) {
      warnings.push(`Plain HTTP on ${host}: anyone on the network can read session tokens and calendars. Synthetic data and testing only.`);
    }
    if (errors.length > 0) return { ok: false, errors };
    return {
      ok: true,
      value: { mode, host, edge: loopback ? 'loopback-http' : 'local-network-http', tls: null, trustedProxies, requireHttps: false, hsts: false, allowedOrigins, warnings },
    };
  }

  // production
  if (options.insecureLocalNetwork) errors.push('--insecure-local-network is for --mode local only; production never serves plain HTTP to clients.');
  const wantsProxy = (options.trustedProxies ?? []).length > 0;
  if (wantsTls && wantsProxy) errors.push('Choose one HTTPS edge: TLS here (--tls-cert/--tls-key) or a TLS-terminating proxy (--trusted-proxy), not both.');
  if (!wantsTls && !wantsProxy) {
    errors.push('Production mode needs HTTPS: give --tls-cert and --tls-key, or --trusted-proxy <address> for the TLS-terminating proxy in front of this server.');
  }
  let tls: { cert: Buffer; key: Buffer } | null = null;
  if (wantsTls && !wantsProxy) tls = loadTls(options, options.now?.() ?? new Date(), errors);
  if (wantsProxy && !wantsTls && isWildcard(host)) {
    warnings.push(`Listening on every interface (${host}) behind a proxy: requests that do not come from ${trustedProxies.ranges.join(', ')} with X-Forwarded-Proto: https are refused. Prefer the address the proxy connects to.`);
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { mode, host, edge: tls ? 'tls' : 'trusted-proxy', tls, trustedProxies, requireHttps: true, hsts: true, allowedOrigins, warnings },
  };
}
