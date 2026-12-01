import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  contentMatchesMimeType,
  createTimerQueue,
  decodeBase64,
  extensionsForMimeTypes,
  GENERIC_NOTIFICATION_BODY,
  GENERIC_NOTIFICATION_TITLE,
  MAX_TIMER_DELAY_MS,
  normalizeAccept,
  PlatformError,
  presentNotification,
  resolveAcceptedMimeType,
  sanitizeFileName,
  sniffMimeType,
  toPlatformError,
  validateNotification,
} from '@synclife/platform';
import { FakeTimers, JPEG_BYTES, PDF_BYTES, PNG_BYTES, toBase64 } from './helpers';

const notification = {
  id: 'shift-reminder-1',
  title: 'Synthetic early shift',
  body: 'Starts 07:00 at Example Ward',
  at: '2026-12-02T06:00:00Z',
  privacy: 'hide-details' as const,
};

test('normalizeAccept expands wildcards and extensions to supported MIME types', () => {
  assert.deepEqual(normalizeAccept(['application/pdf', '.PNG']), ['application/pdf', 'image/png']);
  const images = normalizeAccept(['image/*']);
  assert.ok(images.includes('image/jpeg') && images.includes('image/heic'));
  assert.ok(images.every((m) => m.startsWith('image/')));
});

test('normalizeAccept rejects empty, malformed and unsupported filters', () => {
  for (const bad of [[], 'image/*', [42], ['*/*'], ['javascript:alert(1)'], ['image/svg+xml'], ['.exe'], ['text/html']]) {
    assert.throws(() => normalizeAccept(bad), PlatformError, JSON.stringify(bad));
  }
  assert.throws(() => normalizeAccept(Array(21).fill('.pdf')), PlatformError);
});

test('extensionsForMimeTypes lists dialog extensions', () => {
  assert.deepEqual(extensionsForMimeTypes(['image/jpeg', 'application/pdf']), ['jpeg', 'jpg', 'pdf']);
});

test('resolveAcceptedMimeType requires agreement between name and reported type', () => {
  const accepted = normalizeAccept(['image/*', 'application/pdf']);
  assert.equal(resolveAcceptedMimeType('rota.pdf', 'application/pdf', accepted), 'application/pdf');
  assert.equal(resolveAcceptedMimeType('photo.HEIC', '', accepted), 'image/heic');
  assert.throws(() => resolveAcceptedMimeType('photo.pdf', 'image/png', accepted), PlatformError);
  assert.throws(() => resolveAcceptedMimeType('notes.csv', 'text/csv', accepted), PlatformError);
  assert.throws(() => resolveAcceptedMimeType('noextension', '', accepted), PlatformError);
});

test('content sniffing identifies formats and rejects renamed files', () => {
  assert.equal(sniffMimeType(PNG_BYTES), 'image/png');
  assert.equal(sniffMimeType(JPEG_BYTES), 'image/jpeg');
  assert.equal(sniffMimeType(PDF_BYTES), 'application/pdf');
  assert.equal(sniffMimeType(new TextEncoder().encode('<html>')), undefined);
  assert.equal(contentMatchesMimeType(PNG_BYTES, 'image/png'), true);
  assert.equal(contentMatchesMimeType(PDF_BYTES, 'image/png'), false);
  assert.equal(contentMatchesMimeType(new TextEncoder().encode('a,b\n1,2'), 'text/csv'), true);
  const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypheic')]);
  assert.equal(contentMatchesMimeType(heic, 'image/heic'), true);
});

test('sanitizeFileName strips paths and control characters', () => {
  assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFileName('C:\\Users\\x\\rota.pdf'), 'rota.pdf');
  assert.equal(sanitizeFileName('a\u0000b\u001f.png'), 'ab.png');
  assert.equal(sanitizeFileName(''), 'file');
  assert.ok(sanitizeFileName(`${'x'.repeat(300)}.pdf`).endsWith('.pdf'));
});

test('validateNotification returns a clean copy and rejects bad input', () => {
  const clean = validateNotification({ ...notification, role: 'owner', extra: { x: 1 } });
  assert.deepEqual(Object.keys(clean).sort(), ['at', 'body', 'id', 'privacy', 'title']);
  for (const patch of [
    { id: '' },
    { id: 'bad id with spaces' },
    { title: '   ' },
    { title: 'x'.repeat(201) },
    { body: 5 },
    { at: '2026-12-02T06:00:00+01:00' },
    { at: '2026-13-40T06:00:00Z' },
    { privacy: 'public' },
  ]) {
    assert.throws(() => validateNotification({ ...notification, ...patch }), PlatformError, JSON.stringify(patch));
  }
  assert.throws(() => validateNotification(null), PlatformError);
});

test('presentNotification hides details unless privacy is explicitly show', () => {
  assert.deepEqual(presentNotification(notification), { title: GENERIC_NOTIFICATION_TITLE, body: GENERIC_NOTIFICATION_BODY });
  assert.deepEqual(presentNotification({ ...notification, privacy: 'show' }), {
    title: notification.title,
    body: notification.body,
  });
  // Fail closed for anything unexpected.
  assert.equal(presentNotification({ ...notification, privacy: 'SHOW' as never }).title, GENERIC_NOTIFICATION_TITLE);
});

test('toPlatformError never forwards foreign error messages', () => {
  const e = toPlatformError(new Error('token=abc123'));
  assert.equal(e.code, 'internal');
  assert.ok(!e.message.includes('abc123'));
});

test('timer queue fires on time, replaces, cancels and re-arms long delays', () => {
  const timers = new FakeTimers(Date.parse('2026-12-01T10:00:00Z'));
  const queue = createTimerQueue(timers);
  const fired: string[] = [];
  queue.schedule('a', timers.now() + 5_000, () => fired.push('a'));
  queue.schedule('b', timers.now() + 10_000, () => fired.push('b'));
  queue.schedule('a', timers.now() + 20_000, () => fired.push('a2')); // replaces a
  queue.cancel('b');
  timers.advance(15_000);
  assert.equal(fired.length, 0);
  timers.advance(5_000);
  assert.deepEqual(fired, ['a2']);
  assert.deepEqual(queue.pendingIds(), []);

  const far = timers.now() + 40 * 24 * 60 * 60 * 1000; // 40 days
  queue.schedule('far', far, () => fired.push('far'));
  assert.equal(timers.delays.at(-1), MAX_TIMER_DELAY_MS);
  timers.advance(MAX_TIMER_DELAY_MS);
  assert.deepEqual(queue.pendingIds(), ['far']);
  timers.advance(far - timers.now());
  assert.deepEqual(fired, ['a2', 'far']);
});

test('timer queue rejects past times, bounds pending count and survives throwing callbacks', () => {
  const timers = new FakeTimers(1_000_000_000);
  const queue = createTimerQueue(timers, 2);
  assert.throws(() => queue.schedule('old', timers.now() - 120_000, () => {}), PlatformError);
  queue.schedule('late', timers.now() - 30_000, () => {
    throw new Error('boom');
  });
  queue.schedule('x', timers.now() + 1, () => {});
  assert.throws(() => queue.schedule('y', timers.now() + 1, () => {}), PlatformError);
  timers.advance(10);
  assert.deepEqual(queue.pendingIds(), []);
  queue.schedule('z', timers.now() + 5, () => {});
  queue.cancelAll();
  assert.equal(timers.size, 0);
});

test('decodeBase64 round-trips and rejects malformed input', () => {
  assert.deepEqual(decodeBase64(toBase64(PNG_BYTES)), PNG_BYTES);
  assert.throws(() => decodeBase64('not base64!'), PlatformError);
});
