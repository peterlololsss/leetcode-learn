// state.db: open, create, transactions. upgrade.js brings a file from an earlier schema to this one. One writer at a time (SQLite lock); WAL for readers.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { SCHEMA_PATH } from './paths.js';
import { uuid } from './util.js';

export const SCHEMA_VERSION = 5;
export const BUSY_TIMEOUT_MS = 2000;
/** The hook that stores the learner's message waits longer: a lost message makes the tutor refuse their own words. */
export const MESSAGE_WAIT_MS = 10_000;

/** A learner home that this program cannot use as it is. The message is written for the learner. */
export class HomeError extends Error {}
/** Its state.db has an earlier schema and has not been brought to this one yet (upgrade.js does that). */
export class OldSchemaError extends HomeError {}
/** Its state.db has a later schema than this program knows, so nothing may be written to it. */
export class NewSchemaError extends HomeError {}

/**
 * Open state.db with the connection settings the schema requires.
 * @param {string} file path, or ':memory:'
 * @param {{readOnly?: boolean, busyMs?: number}} [opts] busyMs: how long a statement waits for another process's lock
 */
export function openDb(file, { readOnly = false, busyMs = BUSY_TIMEOUT_MS } = {}) {
  if (file !== ':memory:' && !readOnly) mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { readOnly });
  db.exec(`PRAGMA busy_timeout = ${busyMs}`);
  if (!readOnly && file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;');
  return db;
}

/** The schema a file was written with; 0 for a new one. */
export const schemaVersion = (db) => db.prepare('PRAGMA user_version').get().user_version;

/** Throw unless the file has today's schema or is new. */
export function requireSchema(db) {
  const v = schemaVersion(db);
  if (v > SCHEMA_VERSION) {
    throw new NewSchemaError(`your learning record was last used by a newer version of leetcode-learn (its schema is ${v}, this version knows ${SCHEMA_VERSION}). Nothing was changed. Update leetcode-learn, restart Claude Code, and try again`);
  }
  if (v > 0 && v < SCHEMA_VERSION) {
    throw new OldSchemaError(`your learning record is from an earlier version of leetcode-learn (its schema is ${v}, now ${SCHEMA_VERSION}). It is kept, and the next start of learn mode or study brings it to this version`);
  }
}

/** Create the schema if the file is new; refuse a file with another schema. Returns true when it created it. */
export function migrate(db, { nowMs = Date.now() } = {}) {
  requireSchema(db);
  if (schemaVersion(db) === SCHEMA_VERSION) return false;
  return tx(db, () => {
    if (schemaVersion(db) !== 0) return false; // another process created it while this one waited
    db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
    setMeta(db, 'schema_version', SCHEMA_VERSION);
    setMeta(db, 'learner_uuid', uuid());
    setMeta(db, 'created_at_ms', nowMs);
    return true;
  });
}

/** The connections with a transaction of `tx` open. DatabaseSync.isTransaction says it too, but only from Node 22.16 on. */
const inside = new WeakSet();

/** Run fn inside BEGIN IMMEDIATE … COMMIT; rolls back and rethrows on error. Re-entrant. Nothing else begins a transaction. */
export function tx(db, fn) {
  if (inside.has(db)) return fn();
  db.exec('BEGIN IMMEDIATE');
  inside.add(db);
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw e;
  } finally { inside.delete(db); }
}

/**
 * Inside a `tx`: run fn, and when it fails undo what it wrote and hand the error to `failed`, so that the transaction can
 * go on. Throws the error itself when SQLite gave up the whole transaction, as on a full disk: then the savepoint is gone too.
 */
export function attempt(db, fn, failed) {
  db.exec('SAVEPOINT attempt');
  let r;
  try {
    r = fn();
    db.exec('RELEASE attempt');
  } catch (e) {
    try { db.exec('ROLLBACK TO attempt; RELEASE attempt'); } catch { throw e; }
    return failed(e);
  }
  return r;
}

/** Did it fail because another connection holds the lock (SQLITE_BUSY and its extended codes)? */
export const isBusy = (e) => (e?.errcode & 0xff) === 5;

export const all = (db, sql, ...params) => db.prepare(sql).all(...params);
export const get = (db, sql, ...params) => db.prepare(sql).get(...params);
export const run = (db, sql, ...params) => db.prepare(sql).run(...params);

export function getMeta(db, key, fallback = null) {
  const r = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return r ? r.value : fallback;
}

export function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, String(value));
}
