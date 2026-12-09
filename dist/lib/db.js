// state.db: open, migrate, transactions. One writer at a time (SQLite lock); WAL for readers.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { SCHEMA_PATH } from './paths.js';
import { uuid } from './util.js';

export const SCHEMA_VERSION = 3;

const FOREIGN_CONTEXT_TYPE = `INSERT OR IGNORE INTO event_types (type, allowed_sources, evidence_class, enters_mastery, description) VALUES
  ('foreign_context', '["hook:UserPromptSubmit","hook:Stop","tutor","learnctl"]', 'process', 0,
   'in-session learn mode transcript audit: kind=source (content from another source; origin, unit_hash, relevance, mentioned_slugs, embargo_slugs; never the content) or kind=unauditable (reason, launch_id)')`;

/**
 * v1 → v2: in-session learn mode (launches.mode, hook_attestations.launch_id, episodes.launch_mode).
 * v2 → v3: the in-session transcript source audit (foreign_context events, leak_detected from UserPromptSubmit, the
 * foreign_scan progress table, assisted_reason 'unaudited_context'). A step is SQL text or a function of the db.
 */
const MIGRATIONS = {
  2: [
    "ALTER TABLE launches ADD COLUMN mode TEXT NOT NULL DEFAULT 'isolated' CHECK (mode IN ('isolated','in_session'))",
    'ALTER TABLE hook_attestations ADD COLUMN launch_id TEXT',
    "ALTER TABLE episodes ADD COLUMN launch_mode TEXT NOT NULL DEFAULT 'isolated' CHECK (launch_mode IN ('isolated','in_session'))",
  ],
  3: [
    FOREIGN_CONTEXT_TYPE,
    `UPDATE event_types SET allowed_sources = '["hook:Stop","hook:UserPromptSubmit","tutor","learnctl"]' WHERE type = 'leak_detected'`,
    `CREATE TABLE IF NOT EXISTS foreign_scan (
      session_id TEXT PRIMARY KEY, launch_id TEXT, transcript_path TEXT, nonce TEXT, started_ms INTEGER NOT NULL,
      byte_offset INTEGER NOT NULL DEFAULT 0, scans INTEGER NOT NULL DEFAULT 0,
      nonce_seen INTEGER NOT NULL DEFAULT 0 CHECK (nonce_seen IN (0,1)), unauditable INTEGER NOT NULL DEFAULT 0 CHECK (unauditable IN (0,1)),
      swept_episode TEXT, tool_uses TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tool_uses)),
      pending TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pending)), updated_ms INTEGER) STRICT`,
    widenAssistedReason,
  ],
};

/**
 * SQLite cannot alter a CHECK constraint: rebuild episodes with 'unaudited_context' allowed in assisted_reason
 * (the documented create-copy-drop-rename procedure; legacy_alter_table keeps the views that name episodes as they are).
 */
function widenAssistedReason(db) {
  const row = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'episodes'").get();
  const target = "assisted_reason IN ('reveal','agent_code','contrast')";
  const widened = "assisted_reason IN ('reveal','agent_code','contrast','unaudited_context')";
  if (!row || row.sql.includes(widened)) return;
  if (!row.sql.includes(target)) throw new Error('migration v3: unexpected episodes.assisted_reason constraint');
  const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'episodes' AND sql IS NOT NULL").all().map((r) => r.sql);
  const createNew = row.sql.replace(/^CREATE TABLE\s+"?episodes"?/, 'CREATE TABLE episodes_v3')
    .replace(target, widened);
  db.exec('PRAGMA legacy_alter_table = ON');
  try {
    db.exec(createNew);
    db.exec('INSERT INTO episodes_v3 SELECT * FROM episodes');
    db.exec('DROP TABLE episodes');
    db.exec('ALTER TABLE episodes_v3 RENAME TO episodes');
    for (const sql of indexes) db.exec(sql);
  } finally {
    db.exec('PRAGMA legacy_alter_table = OFF');
  }
}

/**
 * Open state.db with the connection settings the schema requires.
 * @param {string} file path, or ':memory:'
 * @param {{readOnly?: boolean}} [opts]
 */
export function openDb(file, { readOnly = false } = {}) {
  if (file !== ':memory:' && !readOnly) mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { readOnly });
  if (!readOnly && file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000; PRAGMA trusted_schema = OFF;');
  return db;
}

/** Create the schema if the file is new, or migrate an older file in place. Returns true when it created it. */
export function migrate(db, { nowMs = Date.now() } = {}) {
  const v = db.prepare('PRAGMA user_version').get().user_version;
  if (v >= SCHEMA_VERSION) return false;
  if (v > 0) {
    tx(db, () => {
      for (let to = v + 1; to <= SCHEMA_VERSION; to++) for (const step of MIGRATIONS[to] || []) (typeof step === 'function' ? step(db) : db.exec(step));
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION));
    });
    return false;
  }
  db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  const put = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
  put.run('schema_version', String(SCHEMA_VERSION));
  put.run('learner_uuid', uuid());
  put.run('created_at_ms', String(nowMs));
  return true;
}

/** Run fn inside BEGIN IMMEDIATE … COMMIT; rolls back and rethrows on error. Re-entrant. */
export function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw e;
  }
}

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
