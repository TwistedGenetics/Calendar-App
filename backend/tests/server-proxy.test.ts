// SL-SEC-002 (ISS-039): forwarded headers are honoured only from configured proxy
// addresses; X-Forwarded-For is walked from the right; malformed values fall back
// to the peer; a direct client can never choose its rate-limit identity.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalIp, parseCidr, rateLimitKey } from '../server/ip';
import { MAX_FORWARDED_HOPS, createTrustedProxies, forwardedProtoIsHttps, resolveClientAddress } from '../server/proxy';
import type { TrustedProxies } from '../server/proxy';
import { MINUTE, api, errOf, signUp, startTestServer } from './server-helpers';
import type { TestServer } from './server-helpers';

const trusted = (...entries: string[]): TrustedProxies => {
  const t = createTrustedProxies(entries);
  if (!t.ok) assert.fail(t.errors.join(' '));
  return t.value;
};

describe('IP parsing', () => {
  test('canonical forms: IPv4, compressed IPv6, IPv4-mapped (dotted and hex) become IPv4', () => {
    const cases: [string, string | null][] = [
      ['203.0.113.7', '203.0.113.7'],
      ['2001:DB8:0:0:0:0:0:1', '2001:db8::1'],
      ['2001:db8::0:1', '2001:db8::1'],
      ['::1', '::1'],
      ['::', '::'],
      ['2001:db8:1:0:0:1:0:0', '2001:db8:1::1:0:0'],
      ['::ffff:198.51.100.4', '198.51.100.4'],
      ['::ffff:c633:6404', '198.51.100.4'],
      ['0:0:0:0:0:ffff:7f00:1', '127.0.0.1'],
      // not addresses
      ['01.2.3.4', null],
      ['256.1.1.1', null],
      ['1.2.3', null],
      ['1.2.3.4:80', null],
      ['[2001:db8::1]', null],
      ['fe80::1%eth0', null],
      ['2001:db8::1::2', null],
      ['1:2:3:4:5:6:7:8:9', null],
      ['12345::', null],
      ['', null],
      ['localhost', null],
      [' 1.2.3.4', null],
    ];
    for (const [input, expected] of cases) assert.equal(canonicalIp(input), expected, input);
  });

  test('CIDR ranges: host bits, prefixes, mapped ranges in IPv4 terms; /0 refused by the proxy list', () => {
    assert.deepEqual(parseCidr('10.0.0.0/8'), { family: 4, base: 10n << 24n, prefix: 8 });
    assert.deepEqual(parseCidr('::ffff:10.0.0.0/104'), { family: 4, base: 10n << 24n, prefix: 8 });
    assert.ok('error' in parseCidr('10.0.0.1/8'), 'host bits set');
    assert.ok('error' in parseCidr('10.0.0.0/33'));
    assert.ok('error' in parseCidr('2001:db8::/129'));
    assert.ok('error' in parseCidr('::ffff:0:0/64'), 'mapped prefix shorter than /96');
    assert.ok('error' in parseCidr('10.0.0.0/8/9'));
    assert.ok('error' in parseCidr('proxy.example'));
    const bad = createTrustedProxies(['0.0.0.0/0', '::/0', 'nonsense', '192.0.2.1']);
    assert.equal(bad.ok, false);
    assert.equal(!bad.ok && bad.errors.length, 3);
    assert.deepEqual(trusted('192.0.2.0/24', '2001:DB8::/32', '::ffff:198.51.100.7').ranges, ['192.0.2.0/24', '2001:db8::/32', '198.51.100.7/32']);
  });

  test('peer matching: IPv4, IPv6, IPv4-mapped peers and zone IDs', () => {
    const t = trusted('10.0.0.0/8', '2001:db8:aa::/48', 'fe80::/10', '::1');
    for (const yes of ['10.1.2.3', '::ffff:10.1.2.3', '2001:db8:aa:1::5', 'fe80::1%eth0', '::1']) assert.equal(t.has(yes), true, yes);
    for (const no of ['11.0.0.1', '::ffff:11.0.0.1', '2001:db8:ab::1', '127.0.0.1', undefined, '', 'garbage']) assert.equal(t.has(no), false, String(no));
  });

  test('rate-limit identity groups an IPv6 client by its /64', () => {
    assert.equal(rateLimitKey('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
    assert.equal(rateLimitKey('2001:db8:1:2:ffff:ffff:ffff:ffff'), '2001:db8:1:2::/64');
    assert.notEqual(rateLimitKey('2001:db8:1:3::1'), rateLimitKey('2001:db8:1:2::1'));
    assert.equal(rateLimitKey('::ffff:192.0.2.9'), '192.0.2.9');
    assert.equal(rateLimitKey('unknown'), 'unknown');
  });
});

describe('client address resolution', () => {
  const proxies = trusted('10.0.0.1', '10.0.0.2', '2001:db8:ff::/64');
  const resolve = (peer: string | undefined, xff?: string | string[]) => resolveClientAddress(peer, xff, proxies);

  test('an untrusted peer is the client, whatever it claims', () => {
    for (const xff of ['198.51.100.1', '10.0.0.1', 'garbage', '1.1.1.1, 2.2.2.2'] as const) {
      assert.deepEqual(resolve('203.0.113.5', xff), { ip: '203.0.113.5', viaTrustedProxy: false, malformed: false }, xff);
    }
    assert.equal(resolve('::ffff:203.0.113.5', '198.51.100.1').ip, '203.0.113.5', 'mapped peer canonicalised');
    assert.equal(resolve(undefined, '198.51.100.1').ip, 'unknown');
  });

  test('from a trusted proxy: the right-most untrusted hop, skipping trusted hops', () => {
    assert.equal(resolve('10.0.0.1').ip, '10.0.0.1', 'no header: the proxy itself');
    assert.equal(resolve('10.0.0.1', '198.51.100.7').ip, '198.51.100.7');
    assert.equal(resolve('10.0.0.1', '198.51.100.7, 10.0.0.2').ip, '198.51.100.7', 'two proxies');
    assert.equal(resolve('10.0.0.1', '6.6.6.6, 198.51.100.7').ip, '198.51.100.7', 'a value the client prepended is ignored');
    assert.equal(resolve('10.0.0.1', ['6.6.6.6', '198.51.100.7']).ip, '198.51.100.7', 'repeated headers');
    assert.equal(resolve('2001:db8:ff::9', '2001:DB8:1::0:7').ip, '2001:db8:1::7', 'IPv6 proxy and client');
    assert.equal(resolve('::ffff:10.0.0.1', '::ffff:198.51.100.7').ip, '198.51.100.7', 'IPv4-mapped on both sides');
    assert.equal(resolve('10.0.0.1', '10.0.0.2, 10.0.0.1').ip, '10.0.0.2', 'every hop trusted: the first one');
    assert.equal(resolve('10.0.0.1', 'garbage, 198.51.100.7').malformed, false, 'garbage left of the client is never read');
  });

  test('malformed forwarded values from a trusted proxy fall back to the peer', () => {
    const malformed = ['198.51.100.7:4711', '[2001:db8::7]', 'fe80::7%eth0', 'unknown', '198.51.100.7,,', ' , ', '01.2.3.4', 'x'.repeat(3000), Array(MAX_FORWARDED_HOPS + 1).fill('10.0.0.2').join(',')];
    for (const xff of malformed) {
      const r = resolve('10.0.0.1', xff);
      assert.deepEqual([r.ip, r.malformed], ['10.0.0.1', true], xff.slice(0, 40));
    }
  });

  test('X-Forwarded-Proto counts as HTTPS only when every hop says https', () => {
    for (const yes of ['https', 'HTTPS', 'https, https', ['https', 'https']]) assert.equal(forwardedProtoIsHttps(yes), true, String(yes));
    for (const no of [undefined, '', 'http', 'https, http', 'http, https', 'wss', 'https;', 'h'.repeat(300)]) assert.equal(forwardedProtoIsHttps(no), false, String(no));
  });
});

describe('rate-limit identity over HTTP', () => {
  const limits = { signInPerIp: { max: 3, windowMs: 15 * MINUTE }, signInFailuresPerAccount: { max: 100, windowMs: 15 * MINUTE } };
  const signIn = (t: TestServer, n: number, xff?: string) =>
    api(t.url, 'POST', '/v1/auth/sign-in', { body: { email: `nobody${n}@example.test`, password: 'wrong password here' }, ...(xff ? { headers: { 'x-forwarded-for': xff } } : {}) });

  describe('direct client (the test client is not a configured proxy)', () => {
    let t: TestServer;
    before(async () => {
      t = await startTestServer({ seed: false, trustedProxies: ['192.0.2.1'], rateLimits: limits });
    });
    after(async () => {
      await t.stop();
    });
    test('rotating a spoofed X-Forwarded-For does not escape the per-IP limit', async () => {
      for (let i = 0; i < 3; i++) errOf(await signIn(t, i, `198.51.100.${i + 1}`), 401);
      const blocked = await signIn(t, 9, '198.51.100.200');
      assert.equal(errOf(blocked, 429).reason, 'rate_limited');
      assert.equal(errOf(await signIn(t, 10, '10.0.0.1, 198.51.100.201'), 429).reason, 'rate_limited');
    });
  });

  describe('behind a configured proxy (the test client acts as the proxy on 127.0.0.1)', () => {
    let t: TestServer;
    before(async () => {
      t = await startTestServer({ seed: false, trustedProxies: ['127.0.0.1'], rateLimits: limits });
    });
    after(async () => {
      await t.stop();
    });
    test('each forwarded client has its own bucket; IPv6 clients share their /64; malformed values use the proxy’s bucket', async () => {
      for (let i = 0; i < 3; i++) errOf(await signIn(t, i, '198.51.100.1'), 401);
      errOf(await signIn(t, 3, '198.51.100.1'), 429);
      errOf(await signIn(t, 4, '198.51.100.2'), 401, undefined, 'another client is unaffected');
      // One IPv6 home rotating its interface identifier is still one client.
      for (let i = 0; i < 3; i++) errOf(await signIn(t, 10 + i, `2001:db8:5:6::${i + 1}`), 401);
      errOf(await signIn(t, 13, '2001:db8:5:6:dead:beef::1'), 429, undefined, 'same /64');
      errOf(await signIn(t, 14, '2001:db8:5:7::1'), 401, undefined, 'another /64');
      // Malformed: counted against the proxy's own address, never against a value the client picked.
      for (let i = 0; i < 3; i++) errOf(await signIn(t, 20 + i, `not-an-ip-${i}`), 401);
      errOf(await signIn(t, 23, 'still-not-an-ip'), 429);
      errOf(await signIn(t, 24), 429, undefined, 'no header: the proxy itself, same bucket');
    });
  });

  test('sign-up helpers still work through a trusted proxy', async () => {
    const t = await startTestServer({ seed: false, trustedProxies: ['127.0.0.0/8'] });
    try {
      await signUp(t.url, 'proxy@example.test', 'Proxy', undefined, '2001:db8::1');
    } finally {
      await t.stop();
    }
  });
});
