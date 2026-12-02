// "Demo (on this device)": the REAL sync stack from @synclife/sync running in-process
// (authoritative memory backend + one sync client per signed-in device), seeded with
// the synthetic demo household. Nothing is simulated in the UI any more: permissions,
// revisions, idempotency, the offline queue, conflicts and pairing are enforced by
// packages/sync exactly as for a server.
//
// The memory backend has no password sign-in (identity is an issued token), so this
// file adds a small in-memory DEMO identity provider: salted SHA-256 password checks
// for synthetic accounts, never persisted. A real household server does its own
// authentication; tokens go to PlatformServices.secureStorage either way.
import { err, ok, PASSWORD_MIN_LENGTH } from '@synclife/contracts';
import type { AccountInfo, AuthAdapter, AuthSession, ContractError, Instant, PairingAdapter, Result, SecureStorage, Session, UserId } from '@synclife/contracts';
import { HOUSEHOLD, IDS } from '@synclife/contracts/fixtures';
import { createFixtureSeed, createInProcessTransport, createMemoryBackend, createMemoryKeyValueStore, createSyncClient } from '@synclife/sync';
import type { AccessToken, InProcessTransport, MemoryBackend, SyncClient } from '@synclife/sync';
import { sha256Hex } from '@synclife/rota-import';
import { randomUuid } from '../domain/ids';
import { toInstant } from '../domain/zoned';
import { buildSeedEvents } from '../data/seed';
import { DEMO_LABEL, type AppConnection, type DemoControls } from './connection';
import { reasonOf, upgradeRepository, type UiRepository } from './repositoryV2';

/** Synthetic sign-in details of the seeded demo household (shown on the sign-in screen). */
export const DEMO_PASSWORD = 'demo-password-1';
export const DEMO_EMAILS: Record<string, string> = { [IDS.jamie]: 'jamie@demo.synclife.invalid', [IDS.sam]: 'sam@demo.synclife.invalid' };
const TOKEN_KEY = 'synclife.demo.session';
const FAMILY_SETUP = { name: 'Family', color: '#32B99B' };
const SESSION_DAYS = 30;

interface Credential {
  userId: UserId;
  email: string;
  salt: string;
  hash: string;
}

interface Device {
  userId: UserId;
  token: AccessToken | null;
  transport: InProcessTransport;
  client: SyncClient;
  repo: UiRepository;
  started: boolean;
}

export interface DemoConnectionOptions {
  now?: () => Date;
  newId?: () => string;
  /** Where the session token is kept (PlatformServices.secureStorage). */
  secureStorage?: SecureStorage;
}

export interface DemoConnection extends AppConnection {
  readonly mode: 'demo';
  readonly demo: DemoControls;
  /** Test/inspection access to the in-process server (bypasses nothing in the UI). */
  readonly backend: MemoryBackend;
}

function memorySecureStorage(): SecureStorage {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
    clear: async () => m.clear(),
  };
}

const initialsOf = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .map((w) => w[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase() || '?';

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/** v0.1 sync reports invite/auth reasons as issues; expose them as v0.2 `reason`. */
function withReason<T>(r: Result<T>): Result<T> {
  if (r.ok) return r;
  const reason = reasonOf(r.error);
  const error: ContractError = { code: r.error.code, message: r.error.message };
  if (r.error.issues) error.issues = r.error.issues;
  if (reason) error.reason = reason;
  return { ok: false, error };
}

/** Same JSON hop as the in-process transport, so nothing is shared by reference. */
const wire = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

export function createDemoConnection(options: DemoConnectionOptions = {}): DemoConnection {
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUuid;
  const secure = options.secureStorage ?? memorySecureStorage();
  const clock = (): Instant => toInstant(now());

  // The shared fixture household, with the synthetic demo schedule instead of the fixture events.
  const seed = createFixtureSeed();
  seed.events = [...seed.events.filter((e) => e.householdId !== HOUSEHOLD.id), ...buildSeedEvents(now())];
  const backend = createMemoryBackend({ seed, clock });

  const credentials = new Map<string, Credential>();
  const register = (userId: UserId, email: string, password: string) => {
    const salt = newId();
    credentials.set(email.toLowerCase(), { userId, email, salt, hash: sha256Hex(`${salt}:${password}`) });
  };
  const members = HOUSEHOLD.memberIds.map((id) => ({ userId: id, displayName: seed.users.find((u) => u.id === id)?.displayName ?? 'Member', email: DEMO_EMAILS[id]! }));
  for (const m of members) register(m.userId, m.email, DEMO_PASSWORD);

  let token: AccessToken | null = null;
  let currentUser: UserId | null = null;
  const devices = new Map<UserId, Device>();

  const persistToken = async () => {
    if (token) await secure.set(TOKEN_KEY, token);
    else await secure.delete(TOKEN_KEY);
  };

  function deviceFor(userId: UserId): Device {
    let d = devices.get(userId);
    if (!d) {
      const holder = { token: null as AccessToken | null };
      const transport = createInProcessTransport(backend, { getToken: () => holder.token });
      const client = createSyncClient({ transport, store: createMemoryKeyValueStore(), clock, newOperationId: newId });
      const device: Device = {
        userId,
        get token() {
          return holder.token;
        },
        set token(t) {
          holder.token = t;
        },
        transport,
        client,
        repo: upgradeRepository(client, { now }),
        started: false,
      };
      d = device;
      devices.set(userId, d);
    }
    return d;
  }

  async function signInAs(userId: UserId): Promise<AuthSession> {
    token = backend.auth.issueToken(userId);
    currentUser = userId;
    await persistToken();
    deviceFor(userId).token = token;
    return { userId, expiresAt: toInstant(now().getTime() + SESSION_DAYS * 86_400_000) };
  }

  const needToken = (): Result<AccessToken> => (token ? ok(token) : err('unauthorized', 'Sign in first.', { reason: 'invalid_token' }));

  function accountInfo(t: AccessToken): Result<AccountInfo> {
    const acc = backend.getAccount(t);
    if (!acc.ok) return withReason(acc);
    const user = seed.users.find((u) => u.id === acc.value.userId);
    let partnerName: string | null = null;
    if (acc.value.household?.status === 'active') {
      const s = backend.getSession(t);
      if (s.ok) partnerName = s.value.members.find((m) => m.userId !== acc.value.userId)?.displayName ?? null;
    }
    return ok({
      userId: acc.value.userId,
      displayName: acc.value.displayName,
      initials: user?.initials ?? initialsOf(acc.value.displayName),
      householdId: acc.value.household?.id ?? null,
      partnerName,
    });
  }

  const auth: AuthAdapter = {
    async signUp(input) {
      const email = String(input?.email ?? '').trim();
      const name = String(input?.displayName ?? '').trim();
      const password = String(input?.password ?? '');
      const issues: { path: string; message: string }[] = [];
      if (name.length < 1 || name.length > 40) issues.push({ path: 'displayName', message: 'Enter your name (up to 40 characters).' });
      if (!EMAIL_RE.test(email)) issues.push({ path: 'email', message: 'Enter an email address, e.g. name@example.com.' });
      if (password.length < PASSWORD_MIN_LENGTH) issues.push({ path: 'password', message: `Use at least ${PASSWORD_MIN_LENGTH} characters.` });
      if (issues.length) return err('invalid', issues[0]!.message, { issues });
      if (credentials.has(email.toLowerCase())) return err('invalid', 'An account with this email already exists. Sign in instead.', { reason: 'email_taken', issues: [{ path: 'email', message: 'An account with this email already exists. Sign in instead.' }] });
      const userId = newId();
      const user = { id: userId, displayName: name, initials: initialsOf(name) };
      backend.auth.registerUser(user);
      seed.users.push(user);
      register(userId, email, password);
      return ok(await signInAs(userId));
    },
    async signIn(input) {
      const cred = credentials.get(String(input?.email ?? '').trim().toLowerCase());
      if (!cred || cred.hash !== sha256Hex(`${cred.salt}:${String(input?.password ?? '')}`)) {
        return err('unauthorized', 'The email or password isn’t right.', { reason: 'invalid_credentials' });
      }
      return ok(await signInAs(cred.userId));
    },
    async signOut() {
      const userId = currentUser;
      const t = token;
      token = null;
      currentUser = null;
      await persistToken();
      const d = userId ? devices.get(userId) : undefined;
      if (d) {
        // Revokes the token on the server, then wipes this device's cache and queue.
        await d.client.signOut();
        d.client.dispose();
        devices.delete(d.userId);
      } else if (t) backend.signOut(t);
      return ok(null);
    },
    async currentAccount() {
      if (!token) return ok(null);
      const r = accountInfo(token);
      if (!r.ok && reasonOf(r.error) === 'invalid_token') return ok(null);
      return r;
    },
  };

  const pairing: PairingAdapter = {
    async createHousehold(input) {
      const t = needToken();
      if (!t.ok) return t;
      const r = withReason(backend.createHousehold(t.value, wire({ name: input?.name, workCalendar: input?.workCalendar, familyCalendar: FAMILY_SETUP })));
      return r.ok ? accountInfo(t.value) : r;
    },
    async createInvite(input) {
      const t = needToken();
      if (!t.ok) return t;
      return withReason(backend.createInvite(t.value, input === undefined ? undefined : wire(input)));
    },
    async acceptInvite(input) {
      const t = needToken();
      if (!t.ok) return t;
      return withReason(backend.acceptInvite(t.value, wire({ code: String(input?.code ?? '').trim(), workCalendar: input?.workCalendar }))) as Result<Session>;
    },
    async revokeInvite(code) {
      const t = needToken();
      if (!t.ok) return t;
      return withReason(backend.revokeInvite(t.value, { code }));
    },
    async leaveHousehold() {
      const t = needToken();
      if (!t.ok) return t;
      const r = withReason(backend.leaveHousehold(t.value));
      if (r.ok && currentUser) await devices.get(currentUser)?.client.clear();
      return r;
    },
    async removePartner() {
      const t = needToken();
      if (!t.ok) return t;
      return withReason(backend.removePartner(t.value));
    },
  };

  const demo: DemoControls = {
    members,
    password: DEMO_PASSWORD,
    isDemoHousehold: (id) => id === HOUSEHOLD.id,
    async signInAsMember(userId) {
      if (!members.some((m) => m.userId === userId)) return err('unauthorized', 'Not a demo household member.');
      if (currentUser !== userId) await signInAs(userId);
      return accountInfo(token!);
    },
    async setOnline(online) {
      if (!currentUser) return;
      const d = deviceFor(currentUser);
      d.transport.setOnline(online);
      if (online) await d.client.whenIdle();
    },
    isOnline: () => (currentUser ? deviceFor(currentUser).transport.isOnline() : true),
    async asPartner(fn) {
      if (!currentUser) return err('unauthorized', 'Sign in first.');
      const partner = members.find((m) => m.userId !== currentUser);
      if (!partner || !members.some((m) => m.userId === currentUser)) return err('unauthorized', 'The partner simulation only works in the demo household.');
      const holder = { token: backend.auth.issueToken(partner.userId) as AccessToken | null };
      const transport = createInProcessTransport(backend, { getToken: () => holder.token });
      const client = createSyncClient({ transport, store: createMemoryKeyValueStore(), clock, newOperationId: newId, realtime: false });
      const repo = upgradeRepository(client, { now });
      try {
        await repo.start();
        return ok(await fn(repo));
      } finally {
        backend.signOut(holder.token!);
        holder.token = null;
        client.dispose();
      }
    },
  };

  return {
    mode: 'demo',
    label: DEMO_LABEL,
    auth,
    pairing,
    demo,
    backend,
    async openRepository() {
      const t = needToken();
      if (!t.ok || !currentUser) return err('unauthorized', 'Sign in first.', { reason: 'invalid_token' });
      const d = deviceFor(currentUser);
      d.token = t.value;
      if (!d.started) {
        d.started = true;
        await d.repo.start();
      } else if (d.transport.isOnline()) await d.client.sync();
      const session = await d.repo.getSession();
      if (!session.ok) {
        d.started = false;
        return withReason(session);
      }
      return ok(d.repo);
    },
    close() {
      for (const d of devices.values()) d.client.dispose();
      devices.clear();
    },
  };
}
