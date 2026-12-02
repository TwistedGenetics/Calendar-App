// SyncStore on node:sqlite (built into Node 22; no third-party code). Every
// statement is prepared with `?` parameters: no SQL is ever built from values.
// Events and calendars are stored as validated JSON (the core validates them with
// the contract schemas) next to the indexed columns the queries need.
import { chmodSync, closeSync, existsSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';
import type { Calendar, CalendarEvent } from '@synclife/contracts';
import type {
  CalendarRecord,
  EventRecord,
  HouseholdRow,
  InviteRow,
  MemberRow,
  OperationLogRow,
  PurgedEventRow,
  RefreshTokenRow,
  SessionFamilyRow,
  SessionRow,
  SyncStore,
  UserRow,
} from '@synclife/sync';

/**
 * Schema versions (PRAGMA user_version):
 *  1  sprint 2: accounts, sessions, households, calendars, events (JSON), invites, operation log.
 *  2  sprint 4 (contract v0.3): session families and rotating refresh tokens (ADR-020),
 *     purge markers and households.purged_seq (ADR-021). Additive. Event JSON is
 *     validated by the contract, so v0.3 event fields (`leaveCoversWork`,
 *     `source.type: 'ics-import'`) need no column change.
 * Upgrades write a backup copy of the old database first, run in one transaction,
 * are idempotent, keep every row, and a database newer than the server is refused.
 */
export const SCHEMA_VERSION = 2;

/** The sprint 2 schema, exactly as shipped (kept for new databases and upgrade tests). */
export const SCHEMA_V1 = `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
  initials TEXT NOT NULL CHECK (length(initials) BETWEEN 1 AND 4),
  password_hash TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
  user_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
) STRICT;
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE households (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  status TEXT NOT NULL CHECK (status IN ('pending', 'active')),
  seq INTEGER NOT NULL CHECK (seq >= 0),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE members (
  household_id TEXT NOT NULL REFERENCES households (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  joined_at TEXT NOT NULL,
  revoked_at TEXT,
  PRIMARY KEY (household_id, user_id)
) STRICT;
CREATE UNIQUE INDEX members_one_active ON members (user_id) WHERE revoked_at IS NULL;
CREATE TRIGGER members_at_most_two BEFORE INSERT ON members
WHEN (SELECT count(*) FROM members WHERE household_id = NEW.household_id) >= 2
BEGIN SELECT RAISE(ABORT, 'a household has at most two members'); END;

CREATE TABLE calendars (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households (id),
  kind TEXT NOT NULL CHECK (kind IN ('work', 'family')),
  owner_id TEXT REFERENCES users (id),
  seq INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  CHECK ((kind = 'work') = (owner_id IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX calendars_one_family ON calendars (household_id) WHERE kind = 'family';
CREATE UNIQUE INDEX calendars_one_work_per_owner ON calendars (household_id, owner_id) WHERE kind = 'work';
CREATE INDEX calendars_feed ON calendars (household_id, seq);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households (id),
  calendar_id TEXT NOT NULL REFERENCES calendars (id),
  seq INTEGER NOT NULL,
  deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
  data TEXT NOT NULL CHECK (json_valid(data))
) STRICT;
CREATE INDEX events_feed ON events (household_id, seq);
CREATE INDEX events_calendar ON events (calendar_id, deleted);

CREATE TABLE invites (
  code_hash TEXT PRIMARY KEY CHECK (length(code_hash) = 64),
  household_id TEXT NOT NULL REFERENCES households (id),
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by TEXT REFERENCES users (id),
  revoked_at TEXT
) STRICT;
CREATE INDEX invites_household ON invites (household_id);

CREATE TABLE operation_log (
  user_id TEXT NOT NULL REFERENCES users (id),
  operation_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, operation_id)
) STRICT;
CREATE INDEX operation_log_created ON operation_log (created_at);
`;

/** v1 -> v2. Additive only. */
const MIGRATION_V2 = `
CREATE TABLE session_families (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  idle_expires_at TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  persistent INTEGER NOT NULL CHECK (persistent IN (0, 1)),
  device_key_thumbprint TEXT NOT NULL CHECK (length(device_key_thumbprint) = 43),
  revoked_at TEXT,
  revoked_reason TEXT
) STRICT;
CREATE INDEX session_families_user ON session_families (user_id);

CREATE TABLE refresh_tokens (
  token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
  family_id TEXT NOT NULL REFERENCES session_families (id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK (generation >= 1),
  created_at TEXT NOT NULL,
  used_at TEXT
) STRICT;
CREATE INDEX refresh_tokens_family ON refresh_tokens (family_id);

ALTER TABLE sessions ADD COLUMN family_id TEXT REFERENCES session_families (id) ON DELETE SET NULL;
CREATE INDEX sessions_family ON sessions (family_id);

ALTER TABLE households ADD COLUMN purged_seq INTEGER NOT NULL DEFAULT 0 CHECK (purged_seq >= 0);

CREATE TABLE purged_events (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households (id),
  purged_at TEXT NOT NULL
) STRICT;
`;

const MIGRATIONS: Record<number, string> = { 2: MIGRATION_V2 };

type Row = Record<string, unknown>;
const str = (v: unknown): string => v as string;
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : (v as string));

const toUser = (r: Row): UserRow => ({
  id: str(r.id),
  email: strOrNull(r.email),
  displayName: str(r.display_name),
  initials: str(r.initials),
  passwordHash: strOrNull(r.password_hash),
  createdAt: str(r.created_at),
});
const toSession = (r: Row): SessionRow => ({
  tokenHash: str(r.token_hash),
  userId: str(r.user_id),
  createdAt: str(r.created_at),
  expiresAt: str(r.expires_at),
  revokedAt: strOrNull(r.revoked_at),
  familyId: strOrNull(r.family_id),
});
const toHousehold = (r: Row): HouseholdRow => ({
  id: str(r.id),
  name: str(r.name),
  status: str(r.status) as HouseholdRow['status'],
  seq: Number(r.seq),
  createdAt: str(r.created_at),
  purgedSeq: Number(r.purged_seq ?? 0),
});
const toFamily = (r: Row): SessionFamilyRow => ({
  id: str(r.id),
  userId: str(r.user_id),
  createdAt: str(r.created_at),
  lastUsedAt: str(r.last_used_at),
  idleExpiresAt: str(r.idle_expires_at),
  absoluteExpiresAt: str(r.absolute_expires_at),
  persistent: Number(r.persistent) === 1,
  deviceKeyThumbprint: str(r.device_key_thumbprint),
  revokedAt: strOrNull(r.revoked_at),
  revokedReason: strOrNull(r.revoked_reason),
});
const toRefresh = (r: Row): RefreshTokenRow => ({
  tokenHash: str(r.token_hash),
  familyId: str(r.family_id),
  generation: Number(r.generation),
  createdAt: str(r.created_at),
  usedAt: strOrNull(r.used_at),
});
const toMember = (r: Row): MemberRow => ({ householdId: str(r.household_id), userId: str(r.user_id), joinedAt: str(r.joined_at), revokedAt: strOrNull(r.revoked_at) });
const toCalendar = (r: Row): CalendarRecord => ({ calendar: JSON.parse(str(r.data)) as Calendar, seq: Number(r.seq) });
const toEvent = (r: Row): EventRecord => ({ event: JSON.parse(str(r.data)) as CalendarEvent, seq: Number(r.seq) });
const toInvite = (r: Row): InviteRow => ({
  codeHash: str(r.code_hash),
  householdId: str(r.household_id),
  createdBy: str(r.created_by),
  createdAt: str(r.created_at),
  expiresAt: str(r.expires_at),
  usedAt: strOrNull(r.used_at),
  usedBy: strOrNull(r.used_by),
  revokedAt: strOrNull(r.revoked_at),
});
const toOperation = (r: Row): OperationLogRow => ({
  userId: str(r.user_id),
  operationId: str(r.operation_id),
  fingerprint: str(r.fingerprint),
  result: str(r.result),
  createdAt: str(r.created_at),
});

export interface SqliteStore extends SyncStore {
  readonly db: DatabaseSync;
  /** Consistent online copy of the whole database (VACUUM INTO). The target must not exist. */
  backupTo(path: string): void;
  close(): void;
}

export interface OpenOptions {
  /** Clock for backup file names (tests). */
  now?: () => Date;
  /** Told about each upgrade backup written (path). */
  onBackup?: (file: string) => void;
}

/** The file an upgrade from `from` writes before changing anything: next to the database, never overwriting. */
export function upgradeBackupPath(dbPath: string, from: number, at: Date): string {
  const stamp = at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  let candidate = path.join(path.dirname(dbPath), `${path.basename(dbPath)}.schema-v${from}-${stamp}.bak`);
  for (let n = 2; existsSync(candidate); n++) candidate = path.join(path.dirname(dbPath), `${path.basename(dbPath)}.schema-v${from}-${stamp}-${n}.bak`);
  return candidate;
}

function migrate(db: DatabaseSync, dbPath: string, options: OpenOptions): void {
  const version = Number((db.prepare('PRAGMA user_version').get() as Row).user_version);
  if (version > SCHEMA_VERSION) throw new Error(`Database schema ${version} is newer than this server (${SCHEMA_VERSION}); refusing to downgrade. Use a newer server or restore a backup.`);
  if (version === SCHEMA_VERSION) return;
  const fresh = version === 0 && Number((db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get() as Row).n) === 0;
  if (version === 0 && !fresh) throw new Error('Database has tables but no schema version; refusing to touch it');
  if (!fresh && dbPath !== ':memory:') {
    // Backup first: a consistent copy of the old database, owner-only, never overwriting.
    const file = upgradeBackupPath(dbPath, version, options.now?.() ?? new Date());
    db.prepare('VACUUM INTO ?').run(file);
    chmodSync(file, 0o600);
    options.onBackup?.(file);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    // Re-read inside the write lock: another process may have upgraded meanwhile (idempotent).
    const current = Number((db.prepare('PRAGMA user_version').get() as Row).user_version);
    if (current === 0) db.exec(SCHEMA_V1);
    for (let v = Math.max(current, 1) + 1; v <= SCHEMA_VERSION; v++) db.exec(MIGRATIONS[v]!);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Opens (creating if needed, with owner-only file permissions) and migrates the database. */
export function openSqliteStore(dbPath: string, options: OpenOptions = {}): SqliteStore {
  if (dbPath !== ':memory:' && !existsSync(dbPath)) closeSync(openSync(dbPath, 'a', 0o600));
  if (dbPath !== ':memory:') chmodSync(dbPath, 0o600);
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF;`);
  if (dbPath !== ':memory:') db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;`);
  try {
    migrate(db, dbPath, options);
  } catch (e) {
    db.close();
    throw e;
  }

  const cache = new Map<string, StatementSync>();
  const q = (sql: string): StatementSync => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  const one = (sql: string, ...params: (string | number | null)[]): Row | undefined => q(sql).get(...params) as Row | undefined;
  const all = (sql: string, ...params: (string | number | null)[]): Row[] => q(sql).all(...params) as Row[];
  const run = (sql: string, ...params: (string | number | null)[]): number => Number(q(sql).run(...params).changes);

  let depth = 0;

  const store: SqliteStore = {
    db,
    transaction<T>(fn: () => T): T {
      if (depth > 0) {
        depth++;
        try {
          return fn();
        } finally {
          depth--;
        }
      }
      db.exec('BEGIN IMMEDIATE');
      depth = 1;
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally {
        depth = 0;
      }
    },

    getUser: (id) => {
      const r = one('SELECT * FROM users WHERE id = ?', id);
      return r ? toUser(r) : undefined;
    },
    getUserByEmail: (email) => {
      const r = one('SELECT * FROM users WHERE email = ?', email);
      return r ? toUser(r) : undefined;
    },
    insertUser: (u) => {
      run('INSERT INTO users (id, email, display_name, initials, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)', u.id, u.email, u.displayName, u.initials, u.passwordHash, u.createdAt);
    },
    updateUser: (u) => {
      run('UPDATE users SET email = ?, display_name = ?, initials = ?, password_hash = ? WHERE id = ?', u.email, u.displayName, u.initials, u.passwordHash, u.id);
    },

    insertSession: (s) => {
      run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, revoked_at, family_id) VALUES (?, ?, ?, ?, ?, ?)', s.tokenHash, s.userId, s.createdAt, s.expiresAt, s.revokedAt, s.familyId ?? null);
    },
    getSession: (hash) => {
      const r = one('SELECT * FROM sessions WHERE token_hash = ?', hash);
      return r ? toSession(r) : undefined;
    },
    updateSession: (s) => {
      run('UPDATE sessions SET expires_at = ?, revoked_at = ? WHERE token_hash = ?', s.expiresAt, s.revokedAt, s.tokenHash);
    },
    revokeUserSessions: (userId, at) => {
      run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', at, userId);
    },
    purgeSessions: (before) => run('DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)', before, before),

    insertFamily: (f) => {
      run(
        `INSERT INTO session_families (id, user_id, created_at, last_used_at, idle_expires_at, absolute_expires_at, persistent, device_key_thumbprint, revoked_at, revoked_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        f.id,
        f.userId,
        f.createdAt,
        f.lastUsedAt,
        f.idleExpiresAt,
        f.absoluteExpiresAt,
        f.persistent ? 1 : 0,
        f.deviceKeyThumbprint,
        f.revokedAt,
        f.revokedReason,
      );
    },
    getFamily: (id) => {
      const r = one('SELECT * FROM session_families WHERE id = ?', id);
      return r ? toFamily(r) : undefined;
    },
    updateFamily: (f) => {
      run('UPDATE session_families SET last_used_at = ?, idle_expires_at = ?, revoked_at = ?, revoked_reason = ? WHERE id = ?', f.lastUsedAt, f.idleExpiresAt, f.revokedAt, f.revokedReason, f.id);
    },
    listFamiliesOfUser: (userId) => all('SELECT * FROM session_families WHERE user_id = ? ORDER BY created_at', userId).map(toFamily),
    revokeFamilySessions: (familyId, at) => {
      run('UPDATE sessions SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL', at, familyId);
    },
    insertRefreshToken: (t) => {
      run('INSERT INTO refresh_tokens (token_hash, family_id, generation, created_at, used_at) VALUES (?, ?, ?, ?, ?)', t.tokenHash, t.familyId, t.generation, t.createdAt, t.usedAt);
    },
    getRefreshToken: (hash) => {
      const r = one('SELECT * FROM refresh_tokens WHERE token_hash = ?', hash);
      return r ? toRefresh(r) : undefined;
    },
    updateRefreshToken: (t) => {
      run('UPDATE refresh_tokens SET used_at = ? WHERE token_hash = ?', t.usedAt, t.tokenHash);
    },
    purgeFamilies: (before) =>
      run('DELETE FROM session_families WHERE absolute_expires_at < ? OR idle_expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)', before, before, before),

    getHousehold: (id) => {
      const r = one('SELECT * FROM households WHERE id = ?', id);
      return r ? toHousehold(r) : undefined;
    },
    insertHousehold: (h) => {
      run('INSERT INTO households (id, name, status, seq, created_at, purged_seq) VALUES (?, ?, ?, ?, ?, ?)', h.id, h.name, h.status, h.seq, h.createdAt, h.purgedSeq ?? 0);
    },
    updateHousehold: (h) => {
      run('UPDATE households SET name = ?, status = ?, seq = ?, purged_seq = ? WHERE id = ?', h.name, h.status, h.seq, h.purgedSeq ?? 0, h.id);
    },
    listMembers: (householdId) => all('SELECT * FROM members WHERE household_id = ? ORDER BY joined_at, rowid', householdId).map(toMember),
    listMembershipsOfUser: (userId) => all('SELECT * FROM members WHERE user_id = ? ORDER BY joined_at', userId).map(toMember),
    insertMember: (m) => {
      run('INSERT INTO members (household_id, user_id, joined_at, revoked_at) VALUES (?, ?, ?, ?)', m.householdId, m.userId, m.joinedAt, m.revokedAt);
    },
    updateMember: (m) => {
      run('UPDATE members SET revoked_at = ? WHERE household_id = ? AND user_id = ?', m.revokedAt, m.householdId, m.userId);
    },

    getCalendar: (id) => {
      const r = one('SELECT seq, data FROM calendars WHERE id = ?', id);
      return r ? toCalendar(r) : undefined;
    },
    listCalendars: (householdId) => all('SELECT seq, data FROM calendars WHERE household_id = ? ORDER BY seq', householdId).map(toCalendar),
    putCalendar: ({ calendar: c, seq }) => {
      const changed = run(
        `INSERT INTO calendars (id, household_id, kind, owner_id, seq, data) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET seq = excluded.seq, data = excluded.data
         WHERE calendars.household_id = excluded.household_id AND calendars.kind = excluded.kind AND calendars.owner_id IS excluded.owner_id`,
        c.id,
        c.householdId,
        c.kind,
        c.ownerId,
        seq,
        JSON.stringify(c),
      );
      if (changed !== 1) throw new Error('calendar identity, kind and owner are immutable');
    },

    getEvent: (id) => {
      const r = one('SELECT seq, data FROM events WHERE id = ?', id);
      return r ? toEvent(r) : undefined;
    },
    putEvent: ({ event: e, seq }) => {
      const changed = run(
        `INSERT INTO events (id, household_id, calendar_id, seq, deleted, data) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET seq = excluded.seq, deleted = excluded.deleted, data = excluded.data
         WHERE events.household_id = excluded.household_id AND events.calendar_id = excluded.calendar_id`,
        e.id,
        e.householdId,
        e.calendarId,
        seq,
        e.deletedAt ? 1 : 0,
        JSON.stringify(e),
      );
      if (changed !== 1) throw new Error('event household and calendar are immutable');
    },
    listEvents: (householdId, filter) => {
      const ids = filter.calendarIds ?? null;
      const inList = ids ? ` AND calendar_id IN (${ids.map(() => '?').join(', ')})` : '';
      const deleted = filter.includeDeleted ? '' : ' AND deleted = 0';
      const sql = `SELECT seq, data FROM events WHERE household_id = ?${deleted}${inList} ORDER BY seq`;
      return all(sql, householdId, ...(ids ?? [])).map((r) => toEvent(r).event);
    },
    eventsSince: (householdId, since, limit) => all('SELECT seq, data FROM events WHERE household_id = ? AND seq > ? ORDER BY seq LIMIT ?', householdId, since, limit).map(toEvent),
    calendarsSince: (householdId, since, limit) =>
      all('SELECT seq, data FROM calendars WHERE household_id = ? AND seq > ? ORDER BY seq LIMIT ?', householdId, since, limit).map(toCalendar),
    countEvents: (householdId) =>
      Number((householdId ? one('SELECT count(*) AS n FROM events WHERE household_id = ?', householdId) : one('SELECT count(*) AS n FROM events'))!.n),
    purgeTombstones: (before) => {
      // Series still named by an event that stays (live or a newer tombstone) are kept.
      const rows = all(
        `SELECT e.id, e.household_id, e.seq FROM events e
         WHERE e.deleted = 1 AND json_extract(e.data, '$.deletedAt') < ?
           AND NOT EXISTS (
             SELECT 1 FROM events o
             WHERE o.id <> e.id AND json_extract(o.data, '$.recurrenceOf.seriesId') = e.id
               AND NOT (o.deleted = 1 AND json_extract(o.data, '$.deletedAt') < ?))`,
        before,
        before,
      ).map((r) => ({
        id: str(r.id),
        householdId: str(r.household_id),
        seq: Number(r.seq),
      }));
      for (const r of rows) run('DELETE FROM events WHERE id = ? AND deleted = 1', r.id);
      return rows;
    },
    insertPurgedEvent: (p: PurgedEventRow) => {
      run('INSERT INTO purged_events (id, household_id, purged_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING', p.id, p.householdId, p.purgedAt);
    },
    getPurgedEvent: (id) => {
      const r = one('SELECT * FROM purged_events WHERE id = ?', id);
      return r ? { id: str(r.id), householdId: str(r.household_id), purgedAt: str(r.purged_at) } : undefined;
    },

    getInvite: (hash) => {
      const r = one('SELECT * FROM invites WHERE code_hash = ?', hash);
      return r ? toInvite(r) : undefined;
    },
    insertInvite: (i) => {
      run(
        'INSERT INTO invites (code_hash, household_id, created_by, created_at, expires_at, used_at, used_by, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        i.codeHash,
        i.householdId,
        i.createdBy,
        i.createdAt,
        i.expiresAt,
        i.usedAt,
        i.usedBy,
        i.revokedAt,
      );
    },
    updateInvite: (i) => {
      run('UPDATE invites SET used_at = ?, used_by = ?, revoked_at = ? WHERE code_hash = ?', i.usedAt, i.usedBy, i.revokedAt, i.codeHash);
    },
    listInvites: (householdId) => all('SELECT * FROM invites WHERE household_id = ? ORDER BY created_at', householdId).map(toInvite),

    getOperation: (userId, operationId) => {
      const r = one('SELECT * FROM operation_log WHERE user_id = ? AND operation_id = ?', userId, operationId);
      return r ? toOperation(r) : undefined;
    },
    insertOperation: (o) => {
      run('INSERT INTO operation_log (user_id, operation_id, fingerprint, result, created_at) VALUES (?, ?, ?, ?, ?)', o.userId, o.operationId, o.fingerprint, o.result, o.createdAt);
    },
    countOperations: () => Number(one('SELECT count(*) AS n FROM operation_log')!.n),
    purgeOperations: (before) => run('DELETE FROM operation_log WHERE created_at < ?', before),

    backupTo(target) {
      if (existsSync(target)) throw new Error('Backup target already exists');
      q('VACUUM INTO ?').run(target);
      chmodSync(target, 0o600);
    },
    close() {
      cache.clear();
      db.close();
    },
  };
  return store;
}

/** How far to move a household's change sequence when the replaced database cannot be read. */
const RESTORE_FENCE_JUMP = 1_000_000;

/**
 * After a whole-database restore (the server stopped, an older copy put back): devices still
 * hold cursors issued by the replaced database, which may be ahead of the restored one. A
 * cursor that later becomes valid again would skip changes and keep events the restore
 * removed. So every household's sequence moves past anything the replaced database issued,
 * and `purged_seq` moves with it: every earlier cursor is then `cursor_expired` (ADR-021), and
 * each device pulls everything again and drops what the server no longer has.
 */
export function fenceRestoredDatabase(dbPath: string, replacedPath?: string): { households: number; fencedAt: Record<string, number> } {
  const previous = new Map<string, number>();
  if (replacedPath && existsSync(replacedPath)) {
    try {
      const old = new DatabaseSync(replacedPath, { readOnly: true });
      for (const r of old.prepare('SELECT id, seq FROM households').all() as Row[]) previous.set(str(r.id), Number(r.seq));
      old.close();
    } catch {
      // Unreadable: fall back to a jump that no realistic gap reaches.
    }
  }
  const store = openSqliteStore(dbPath);
  try {
    const fencedAt: Record<string, number> = {};
    store.db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of store.db.prepare('SELECT id, seq FROM households').all() as Row[]) {
        const id = str(r.id);
        const seq = Number(r.seq);
        const next = Math.max(seq, previous.get(id) ?? seq + RESTORE_FENCE_JUMP) + 1;
        store.db.prepare('UPDATE households SET seq = ?, purged_seq = ? WHERE id = ?').run(next, next, id);
        fencedAt[id] = next;
      }
      store.db.exec('COMMIT');
    } catch (e) {
      store.db.exec('ROLLBACK');
      throw e;
    }
    return { households: Object.keys(fencedAt).length, fencedAt };
  } finally {
    store.close();
  }
}
