import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { openDb, tx } from './db.js';

const TTL_MS = 10 * 60_000;
/** Saving is short, and one stuck `updating` row would hold up every session of the site. */
const UPDATING_MS = 3 * 60_000;
/** How long a helper may stay silent before the next blocked call starts another. */
const HELPER_MS = 30_000;
const CAN_SIGN_IN = "('waiting_for_user', 'rejected', 'unavailable')";
const ACTIVE = "('waiting_for_user', 'updating', 'stored', 'rejected', 'unavailable')";
const CAN_RECEIVE_UPDATE = "('waiting_for_user', 'updating', 'stored', 'rejected', 'unavailable', 'later')";
const authDb = (home) => path.join(home, 'auth-refresh.db');

function withRequests(home, fn, { create = false, write = false } = {}) {
  const file = authDb(home);
  if (!create && !existsSync(file)) return undefined;
  const db = openDb(file, { readOnly: !create && !write });
  try {
    // notified: until when the helper of the last blocked call holds the request (HELPER_MS); 0 when none does.
    if (create) db.exec(`
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY, launch TEXT NOT NULL, session TEXT NOT NULL, site TEXT NOT NULL,
        state TEXT NOT NULL, expires INTEGER NOT NULL, notified INTEGER NOT NULL DEFAULT 0,
        UNIQUE (launch, session, site)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_update_per_site ON requests(site) WHERE state IN ('updating', 'stored');
    `);
    return fn(db);
  } finally { db.close(); }
}

export function requestRefresh(home, scope, now = Date.now()) {
  return withRequests(home, (db) => {
    db.prepare("DELETE FROM requests WHERE expires <= ?").run(now);
    if (hasTable(db, 'attempts')) db.exec('DELETE FROM attempts WHERE request_id NOT IN (SELECT id FROM requests)');
    db.prepare(`INSERT INTO requests (id, launch, session, site, state, expires)
      VALUES (?, ?, ?, ?, 'waiting_for_user', ?)
      ON CONFLICT (launch, session, site) DO UPDATE SET
        id = excluded.id, state = excluded.state, expires = excluded.expires, notified = 0
      WHERE requests.state = 'verified'`).run(randomUUID(), scope.launch, scope.session, scope.site, now + TTL_MS);
    return db.prepare('SELECT * FROM requests WHERE launch = ? AND session = ? AND site = ?')
      .get(scope.launch, scope.session, scope.site);
  }, { create: true });
}

export function pendingRefresh(home, scope, now = Date.now()) {
  return withRequests(home, (db) => db.prepare(`SELECT * FROM requests
    WHERE launch = ? AND session = ? AND site = ? AND expires > ? AND state IN ${ACTIVE}`)
    .get(scope.launch, scope.session, scope.site, now));
}

export function pendingForSite(home, site, now = Date.now()) {
  return withRequests(home, (db) => db.prepare(`SELECT * FROM requests
    WHERE site = ? AND expires > ? AND state IN ${ACTIVE}`).all(site, now)) ?? [];
}

export function getRefresh(home, id, now = Date.now()) {
  return withRequests(home, (db) => db.prepare('SELECT * FROM requests WHERE id = ? AND expires > ?').get(id, now));
}

export function moveRefresh(home, id, from, to, now = Date.now()) {
  return Boolean(withRequests(home, (db) => {
    // An expired `updating` row would still hold the site's one update.
    db.prepare('DELETE FROM requests WHERE expires <= ?').run(now);
    return db.prepare('UPDATE OR IGNORE requests SET state = ?, expires = ? WHERE id = ? AND state = ?')
      .run(to, now + (to === 'updating' ? UPDATING_MS : TTL_MS), id, from).changes;
  }, { write: true }));
}

export function recordCredentialUpdate(home, site, now = Date.now()) {
  withRequests(home, (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS credential_updates (
      request_id TEXT PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
      revision TEXT NOT NULL
    )`);
    db.prepare(`INSERT INTO credential_updates (request_id, revision)
      SELECT id, ? FROM requests WHERE site = ? AND expires > ? AND state IN ${CAN_RECEIVE_UPDATE}
      ON CONFLICT(request_id) DO UPDATE SET revision = excluded.revision`).run(randomUUID(), site, now);
  }, { write: true });
}

const hasTable = (db, name) => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ? AND type = 'table'").get(name));

function credentialRevision(db, id) {
  if (!hasTable(db, 'credential_updates')) return null;
  return db.prepare('SELECT revision FROM credential_updates WHERE request_id = ?').get(id)?.revision ?? null;
}

function finishCredentialUpdate(home, request, revision, state, now = Date.now()) {
  return withRequests(home, (db) => tx(db, () => {
    if (credentialRevision(db, request.id) !== revision) return false;
    const updated = db.prepare(`UPDATE requests
      SET state = ? WHERE id = ? AND state = ? AND expires > ?`)
      .run(state, request.id, request.state, now).changes;
    if (updated && revision) db.prepare('DELETE FROM credential_updates WHERE request_id = ?').run(request.id);
    return Boolean(updated);
  }), { write: true });
}

// One sign-in attempt at a time. The blocked call claims the request for a helper; the helper takes it over with a
// token, renews the claim while it runs, and says how it ended. A helper that dies stops renewing, and one that lost
// its token stops, so a request never has two.
function withAttempts(home, fn) {
  return withRequests(home, (db) => {
    db.exec('CREATE TABLE IF NOT EXISTS attempts (request_id TEXT PRIMARY KEY, helper TEXT, problem TEXT)');
    return tx(db, () => fn(db));
  }, { write: true });
}

const putAttempt = (db, id, helper, problem) => db.prepare('INSERT OR REPLACE INTO attempts (request_id, helper, problem) VALUES (?, ?, ?)')
  .run(id, helper, problem);

/** May this blocked call start a helper? Also gives the learner the full time again. */
export function claimAttempt(home, id, now = Date.now()) {
  return Boolean(withAttempts(home, (db) => {
    const claimed = db.prepare(`UPDATE requests SET notified = ?, expires = ?
      WHERE id = ? AND expires > ? AND notified <= ? AND state IN ${CAN_SIGN_IN}`)
      .run(now + HELPER_MS, now + TTL_MS, id, now, now).changes;
    if (claimed) putAttempt(db, id, null, null);
    return claimed;
  }));
}

/** The helper takes the request over, also after a rejected or unavailable check. @returns {{helper, expires}|null} */
export function beginAttempt(home, id, now = Date.now()) {
  return withAttempts(home, (db) => {
    const held = db.prepare(`SELECT 1 FROM requests JOIN attempts ON request_id = id
      WHERE id = ? AND helper IS NOT NULL AND notified > ?`).get(id, now);
    const attempt = { helper: randomUUID(), expires: now + TTL_MS };
    if (held || !db.prepare(`UPDATE requests SET state = 'waiting_for_user', notified = ?, expires = ?
      WHERE id = ? AND expires > ? AND state IN ${CAN_SIGN_IN}`)
      .run(now + HELPER_MS, attempt.expires, id, now).changes) return null;
    putAttempt(db, id, attempt.helper, null);
    return attempt;
  }) ?? null;
}

/** Renew the claim. False when the request ended, moved on, or belongs to another helper. */
export function holdAttempt(home, id, helper, now = Date.now()) {
  return Boolean(withAttempts(home, (db) => db.prepare(`UPDATE requests SET notified = ?
    WHERE id = ? AND expires > ? AND state = 'waiting_for_user'
      AND EXISTS (SELECT 1 FROM attempts WHERE request_id = id AND helper = ?)`)
    .run(now + HELPER_MS, id, now, helper).changes));
}

/** Release the request. `problem` (a fixed name, never free text) is what the next notice reports, or null. */
export function endAttempt(home, id, helper, problem = null, now = Date.now()) {
  withAttempts(home, (db) => {
    if (!db.prepare('SELECT 1 FROM attempts WHERE request_id = ? AND helper = ?').get(id, helper)) return;
    putAttempt(db, id, null, problem);
    db.prepare(`UPDATE requests SET notified = 0, expires = CASE WHEN state IN ${CAN_SIGN_IN} THEN ? ELSE expires END
      WHERE id = ? AND expires > ?`).run(now + TTL_MS, id, now);
  });
}

export function attemptProblem(home, id) {
  return withRequests(home, (db) => hasTable(db, 'attempts')
    ? db.prepare('SELECT problem FROM attempts WHERE request_id = ?').get(id)?.problem : null) ?? null;
}

export function createAuthRecovery({ home, site, verify, isActive }) {
  const calls = new AsyncLocalStorage();
  const watched = new Map();

  function watch(request) {
    if (!request || watched.has(request.id)) return;
    watched.set(request.id, calls.exit(() => watchRefresh({
      home, request, verify,
      isActive: () => isActive(request),
      onStop: () => watched.delete(request.id),
    })));
  }

  function failed() {
    const scope = calls.getStore();
    if (!scope || !isActive(scope)) return;
    try { watch(requestRefresh(home, scope)); }
    catch { /* the original upstream result remains available */ }
  }

  return {
    failed,
    /** Check the waiting requests once with the credential this tutor started with. */
    checkOnce() {
      recordCredentialUpdate(home, site);
      for (const request of pendingForSite(home, site)) watch(request);
    },
    async run(launch, session, fn) {
      if (!launch || launch.simulation) return fn();
      const scope = { launch: launch.launch_id, session, site };
      if (!isActive(scope)) return fn();
      return calls.run(scope, async () => {
        watch(pendingRefresh(home, scope));
        const result = await fn();
        const request = pendingRefresh(home, scope);
        return request ? {
          ...result,
          reauth: { state: request.state, request_id: request.id },
        } : result;
      });
    },
    close() { for (const stop of watched.values()) stop(); },
  };
}

// A persistent tutor verifies the update independently of further Claude calls.
export function watchRefresh({ home, request, isActive, verify, onStop = () => {}, intervalMs = 1000 }) {
  let stopped = false;
  let timer;
  let retries = 0;
  let lastRevision = null;
  const stop = () => { stopped = true; clearTimeout(timer); onStop(); };
  function schedule(delay) {
    if (!stopped) timer = setTimeout(tick, delay).unref();
  }
  async function tick() {
    let current;
    let revision = null;
    const finish = (state) => current && finishCredentialUpdate(home, current, revision, state);
    try {
      if (!isActive()) return stop();
      current = getRefresh(home, request.id);
      if (!current || current.state === 'verified') return stop();
      if (current.state !== 'updating') revision = withRequests(home, (db) => credentialRevision(db, request.id)) ?? null;
      if (revision !== lastRevision) {
        retries = 0;
        lastRevision = revision;
      }
      if (current.state !== 'stored' && !revision) {
        retries = 0;
        return schedule(intervalMs);
      }
      const signedIn = await verify();
      if (stopped || !isActive()) return stop();
      const updated = finish(signedIn ? 'verified' : 'rejected');
      if (signedIn && updated) stop();
      else schedule(intervalMs);
    } catch (error) {
      if (stopped) return;
      if (error?.code !== 'auth' && ++retries <= 3) return schedule(intervalMs * 2 ** retries);
      if (current?.state !== 'stored' && !revision) return stop();
      try { finish(error?.code === 'auth' ? 'rejected' : 'unavailable'); }
      catch { return stop(); }
      schedule(intervalMs);
    }
  }
  schedule(intervalMs);
  return stop;
}
