// A learner home from an earlier schema (0.2.0 wrote schema 3), brought to today's when learnctl or the tutor first opens it.
// All of it is one SQLite transaction in state.db itself: today's tables are created from schema.sql, everything the log
// cannot give back is copied over, today's catalog is installed, and the log is replayed. So there is one way for every
// earlier schema, not a step per version; a crash leaves the old file; other processes wait at the lock or read the old
// state; and state.db is never replaced by another file, which Windows refuses while it is open.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, existsSync, openSync, fsyncSync, closeSync } from 'node:fs';
import path from 'node:path';
import { SCHEMA_VERSION, BUSY_TIMEOUT_MS, HomeError, openDb, tx, schemaVersion, requireSchema, setMeta, isBusy } from './db.js';
import { SCHEMA_PATH } from './paths.js';
import { CATALOG_TABLES } from './catalog.js';
import { installAndRebuild, stamp } from './learnctl/ops.js';

/** How long to wait for another process, which may be doing this same upgrade. */
const WAIT_MS = 15_000;
const COPY = /^state-before-update-.*\.db$/;

/**
 * Bring the home to today's schema, if it has an earlier one.
 * @param {object} ctx the context makeCtx is building: {db, paths, params, paramsHash, now}
 * @returns {{from: number, backup: string, sessions: string[], rebuildError: string|null}|null} what was done just now;
 *   `sessions` had learn mode on until this ended it
 * @throws {HomeError} it could not be done, and nothing was changed
 */
export function upgradeHome(ctx) {
  const { db, paths } = ctx;
  const from = schemaVersion(db);
  if (from === 0 || from >= SCHEMA_VERSION) return null;
  let backup = null;
  try {
    db.exec(`PRAGMA busy_timeout = ${WAIT_MS}; PRAGMA foreign_keys = OFF`); // off while the tables are replaced; installCatalog checks every key
    return tx(db, () => {
      if (schemaVersion(db) >= SCHEMA_VERSION) { requireSchema(db); return null; } // another process did it while this one waited
      backup = backupOld(paths, ctx.now());
      replaceTables(db);
      return { from, backup, ...finish(ctx, from, backup) };
    });
  } catch (e) {
    if (e instanceof HomeError) throw e;
    throw new HomeError(isBusy(e) ? BUSY : failedText(e, paths, backup), { cause: e });
  } finally {
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  }
}

const BUSY = 'your learning record is in use by another leetcode-learn process. Nothing was changed. Try again in a minute; if this goes on, leave learn mode in your other sessions first';

const failedText = (e, paths, backup) => `your learning record could not be brought to this version of leetcode-learn (${String(e.message || e).slice(0, 300)}). `
  + `Nothing is lost: your record is still in ${paths.db}, unchanged${backup ? `, and a copy of it is ${backup}` : ''}. Learn mode cannot start until this works. `
  + `Try again, and free some disk space first if the disk is full. If it fails again, update leetcode-learn or report this message, and keep the folder ${paths.home}`;

/** What the learner reads after an upgrade. */
export const upgradedText = ({ backup }) => 'brought your learning record to this version of leetcode-learn: all your work and settings are kept, and levels and review dates follow the current rules. '
  + `A copy of the old record is ${backup}`;

/**
 * Copy the old file to backups/ and keep it: `learnctl backup` never counts or removes it. The caller holds the write
 * lock, so a second connection sees exactly what will be replaced. The copy gets its name when it is complete and on
 * disk. An equal copy from a failed try is used again.
 */
function backupOld({ db: file, backups }, nowMs) {
  mkdirSync(backups, { recursive: true, mode: 0o700 });
  const partial = path.join(backups, 'state-before-update.partial');
  const clear = () => { for (const end of ['', '-journal', '-wal', '-shm']) rmSync(partial + end, { force: true }); };
  clear(); // a killed try leaves one
  try {
    const old = openDb(file, { readOnly: true });
    try { old.prepare('VACUUM INTO ?').run(partial); } finally { old.close(); }
    const fd = openSync(partial, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    const bytes = readFileSync(partial);
    const same = readdirSync(backups).filter((f) => COPY.test(f)).map((f) => path.join(backups, f)).find((f) => readFileSync(f).equals(bytes));
    if (same) return same;
    let copy = path.join(backups, `state-before-update-${stamp(nowMs)}.db`);
    for (let k = 1; existsSync(copy); k++) copy = path.join(backups, `state-before-update-${stamp(nowMs)}-${k}.db`);
    renameSync(partial, copy);
    return copy;
  } finally { clear(); }
}

const columns = (db, table, schema) => db.prepare('SELECT name FROM pragma_table_info(?, ?)').all(table, schema).map((r) => `"${r.name}"`);

/**
 * Replace every table by today's. The catalog tables start empty. The others keep their rows, in the columns that still
 * exist; that includes the projections, which stay as they were if the log cannot be replayed.
 */
function replaceTables(db) {
  const objects = db.prepare("SELECT type, name FROM sqlite_schema WHERE type IN ('view', 'trigger', 'table') AND name NOT LIKE 'sqlite_%'").all();
  const kept = objects.filter((o) => o.type === 'table' && !CATALOG_TABLES.includes(o.name)).map((o) => o.name);
  for (const t of kept) db.exec(`CREATE TEMP TABLE "old_${t}" AS SELECT * FROM main."${t}"`);
  for (const type of ['view', 'trigger', 'table']) for (const o of objects) if (o.type === type) db.exec(`DROP ${type} main."${o.name}"`);
  db.exec(readFileSync(SCHEMA_PATH, 'utf8'));

  // The triggers judge what a program writes now, not what the log already holds.
  const triggers = db.prepare("SELECT name, sql FROM main.sqlite_schema WHERE type = 'trigger'").all();
  for (const t of triggers) db.exec(`DROP TRIGGER "${t.name}"`);
  for (const t of kept) {
    const today = columns(db, t, 'main');
    const cols = columns(db, `old_${t}`, 'temp').filter((c) => today.includes(c)).join(', ');
    // Today's event types win; one that only an old log has stays known.
    if (cols) db.exec(`INSERT OR ${t === 'event_types' ? 'IGNORE' : 'ABORT'} INTO main."${t}" (${cols}) SELECT ${cols} FROM temp."old_${t}" ORDER BY rowid`);
    db.exec(`DROP TABLE temp."old_${t}"`);
  }
  for (const t of triggers) db.exec(t.sql);
}

/** Today's catalog, the records by today's rules, and an end to the learn modes of the earlier version. */
function finish(ctx, from, backup) {
  const { db } = ctx;
  setMeta(db, 'schema_version', SCHEMA_VERSION);
  // The clock may be behind the last event, and the log takes no event from before it.
  const next = (db.prepare('SELECT MAX(ts_ms) AS t FROM events').get().t ?? 0) + 1;
  const { rebuildError } = installAndRebuild({ ...ctx, now: () => Math.max(ctx.now(), next) });
  // The earlier version cannot go on with this file. Its tutor now says that learn mode is off, and the next start
  // closes the problem that was open, as after any session that ended without a word.
  const open = db.prepare('SELECT launch_id, session_id FROM launches WHERE closed_ms IS NULL AND expires_ms > ?').all(ctx.now());
  for (const l of open) db.prepare('UPDATE launches SET closed_ms = ? WHERE launch_id = ?').run(ctx.now(), l.launch_id);
  setMeta(db, UPGRADED, JSON.stringify({ from, backup, at_ms: ctx.now() })); // for learn start to tell
  return { sessions: open.map((l) => l.session_id).filter(Boolean), rebuildError };
}

/** The `meta` key of an upgrade that the learner has not been told of: {from, backup, at_ms}. */
export const UPGRADED = 'upgraded';
