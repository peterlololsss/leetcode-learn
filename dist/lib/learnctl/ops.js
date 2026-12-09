// learnctl operations shared by several commands: catalog install, replay diff, backup, finalize,
// due counts, desktop notification, discovery of other LeetCode MCP servers, config.json.
// Environment knobs (tests and unusual installs; none of them weakens a guard):
//   LEARNCTL_NOW_MS       fixed clock
//   LEARNCTL_CLAUDE_BIN   the claude executable (default "claude")
//   LEARNCTL_CLAUDE_JSON  the Claude Code user config to scan read-only (default ~/.claude.json)
//   LEARNCTL_NO_KEYCHAIN  =1: do not read the OS keychain (doctor reports the cookie as unchecked)
//   LEARNCTL_NOTIFY_DRY   =1: print the notification instead of sending it
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, mkdtempSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { openDb, tx, getMeta, setMeta } from '../db.js';
import { readCatalog, installCatalog, catalogStatus } from '../catalog.js';
import { rebuild, derivedChecksum } from '../projector.js';
import { appendEvent, SRC } from '../events.js';
import { finalizeSession } from '../audit.js';
import { CATALOG_DIR } from '../paths.js';
import { readCookie } from '../secrets.js';
import { pj } from '../util.js';
import { servableDueNodes } from '../planner.js';

export const HOME_DIRS = ['workspace', 'run', 'backups', 'logs', 'map'];
export const NOTIFY_INTERVAL_MS = 12 * 3600_000;
export const BACKUP_KEEP = 7;
export const WEEK_MS = 7 * 86_400_000;

/** The clock learnctl uses. */
export function clock(env = process.env) {
  const fixed = env.LEARNCTL_NOW_MS ? Number(env.LEARNCTL_NOW_MS) : null;
  return Number.isFinite(fixed) && fixed !== null ? () => fixed : () => Date.now();
}

export const claudeBin = (env = process.env) => env.LEARNCTL_CLAUDE_BIN || 'claude';
export const claudeJsonPath = (env = process.env) => env.LEARNCTL_CLAUDE_JSON || path.join(os.homedir(), '.claude.json');

// ------------------------------------------------------------------ config.json

export function readConfig(paths) {
  if (!existsSync(paths.config)) return null;
  return JSON.parse(readFileSync(paths.config, 'utf8'));
}

export function writeConfig(paths, cfg) {
  writeFileSync(paths.config, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
}

// ------------------------------------------------------------------ catalog

/**
 * Read the catalog files and the audit overlay, install them, rebuild the projections from the event
 * log, and record catalog_version_changed when the version moved. One transaction.
 * @returns {{old: string|null, version: string, changed: boolean}}
 */
export function installAndRebuild(ctx, { catalogDir = CATALOG_DIR } = {}) {
  const { db } = ctx;
  const cat = readCatalog(catalogDir, ctx.paths.catalogAudit);
  return tx(db, () => {
    const prev = catalogStatus(db);
    const old = getMeta(db, 'catalog_version') ?? (prev ? prev.catalog_version : null);
    const oldFiles = old ? pj(db.prepare('SELECT files FROM catalog_versions WHERE catalog_version = ?').get(old)?.files, {}) : {};
    installCatalog(db, cat, { nowMs: ctx.now() });
    setMeta(db, 'catalog_version', cat.version);
    rebuild(db, ctx);
    const changed = old !== cat.version;
    if (changed) {
      const names = [...new Set([...Object.keys(oldFiles), ...Object.keys(cat.files)])].sort();
      const changedFiles = names.filter((f) => oldFiles[f] !== cat.files[f]);
      appendEvent(db, ctx, {
        type: 'catalog_version_changed', actor: 'harness', source: SRC.learnctl, capture: 'computed', attested: 1,
        payload: { old_hash: old, new_hash: cat.version, diff_summary: { changed_files: changedFiles } },
      });
    }
    return { old, version: cat.version, changed };
  });
}

/** Counts for `catalog status` and doctor. */
export function catalogCounts(db) {
  const st = catalogStatus(db);
  const n = (sql) => db.prepare(sql).get().n;
  const templates = db.prepare('SELECT spec FROM check_template').all().map((r) => pj(r.spec, {}));
  return {
    version: st ? st.catalog_version : null,
    audited: Boolean(st && st.audited),
    auditor: st ? st.auditor : null,
    audited_ms: st ? st.audited_ms : null,
    items: n('SELECT COUNT(*) AS n FROM items'),
    items_audited: n('SELECT COUNT(*) AS n FROM items WHERE audited = 1'),
    items_complete: n('SELECT COUNT(*) AS n FROM items WHERE approaches_complete = 1'),
    edges: n('SELECT COUNT(*) AS n FROM kc_edge'),
    edges_audited: n('SELECT COUNT(*) AS n FROM kc_edge WHERE audited = 1'),
    templates: templates.length,
    templates_audited: templates.filter((t) => t.audited).length,
  };
}

// ------------------------------------------------------------------ replay diff, backup

/**
 * Copy the live DB (VACUUM INTO, consistent under WAL), rebuild the copy from its events, and compare
 * projection checksums. Works on a read-only connection.
 * @returns {{ok: boolean, live: string, replay: string, events: number}}
 */
export function replayDiff(db, { params, paramsHash, now }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'learnctl-verify-'));
  const file = path.join(dir, 'replay.db');
  try {
    db.prepare('VACUUM INTO ?').run(file);
    const copy = openDb(file);
    try {
      const live = derivedChecksum(db);
      rebuild(copy, { params, paramsHash, now, simulation: false });
      const replay = derivedChecksum(copy);
      const events = copy.prepare('SELECT COUNT(*) AS n FROM events').get().n;
      return { ok: live === replay, live, replay, events };
    } finally {
      copy.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** Backups in backups/, oldest first. */
export function listBackups(paths) {
  if (!existsSync(paths.backups)) return [];
  return readdirSync(paths.backups).filter((f) => /^state-\d{8}T\d{6}Z(-\d+)?\.db$/.test(f)).sort()
    .map((f) => ({ file: path.join(paths.backups, f), mtimeMs: statSync(path.join(paths.backups, f)).mtimeMs }));
}

/** VACUUM INTO backups/state-<UTC>.db; keep the newest BACKUP_KEEP. @returns {{file, removed: string[]}} */
export function backup(db, paths, nowMs) {
  mkdirSync(paths.backups, { recursive: true });
  let file = path.join(paths.backups, `state-${stamp(nowMs)}.db`);
  for (let k = 1; existsSync(file); k++) file = path.join(paths.backups, `state-${stamp(nowMs)}-${k}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  const all = listBackups(paths);
  const removed = [];
  for (const b of all.slice(0, Math.max(0, all.length - BACKUP_KEEP))) {
    rmSync(b.file, { force: true });
    removed.push(b.file);
  }
  return { file, removed };
}

// ------------------------------------------------------------------ finalize

const hasSessionEnded = (db, sid) => Boolean(db.prepare(`SELECT 1 FROM events WHERE type = 'session_ended' AND session_id = ? LIMIT 1`).get(sid));

/**
 * finalizeSession for one session, then session_ended if no one wrote it. Idempotent.
 * @returns {Promise<{session_id, closed: string[], ended_written: boolean}>}
 */
export async function finalizeOne(ctx, sessionId, { reason = 'finalized' } = {}) {
  const { db } = ctx;
  const r = await finalizeSession(db, ctx, sessionId, { source: SRC.learnctl });
  let endedWritten = false;
  if (!hasSessionEnded(db, sessionId)) {
    appendEvent(db, ctx, { type: 'session_ended', actor: 'harness', source: SRC.learnctl, capture: 'computed', session_id: sessionId, attested: 1,
      payload: { reason } });
    endedWritten = true;
  }
  return { session_id: sessionId, closed: r.closed, ended_written: endedWritten };
}

/** Does the session exist anywhere (events or a launch binding)? */
export function sessionKnown(db, sessionId) {
  return Boolean(db.prepare('SELECT 1 FROM events WHERE session_id = ? LIMIT 1').get(sessionId)
    || db.prepare('SELECT 1 FROM launches WHERE session_id = ? LIMIT 1').get(sessionId));
}

/**
 * Sessions the sweep finalizes: those with an open episode whose launch is closed or expired, plus
 * sessions bound to a closed or expired launch that never got session_ended. A session with an open
 * episode and no launch row (a launch re-bound after clear/compact/fork) is finalized only when no
 * launch is open and unexpired, so a running session's episode is never abandoned under it.
 */
export function sweepTargets(db, nowMs) {
  const openLaunch = db.prepare('SELECT 1 FROM launches WHERE closed_ms IS NULL AND expires_ms > ? LIMIT 1').get(nowMs);
  const out = new Set();
  const rows = db.prepare(`SELECT DISTINCT e.session_id, l.launch_id, l.closed_ms, l.expires_ms FROM episodes e
                           LEFT JOIN launches l ON l.session_id = e.session_id
                           WHERE e.phase NOT IN ('CLOSED','ABANDONED')`).all();
  for (const r of rows) {
    if (!r.session_id) continue;
    if (r.launch_id) {
      if (r.closed_ms !== null || r.expires_ms <= nowMs) out.add(r.session_id);
    } else if (!openLaunch) out.add(r.session_id);
  }
  const ended = db.prepare(`SELECT l.session_id FROM launches l WHERE l.session_id IS NOT NULL AND (l.closed_ms IS NOT NULL OR l.expires_ms <= ?)
                            AND NOT EXISTS (SELECT 1 FROM events ev WHERE ev.type = 'session_ended' AND ev.session_id = l.session_id)`).all(nowMs);
  for (const r of ended) out.add(r.session_id);
  return [...out].sort();
}

// ------------------------------------------------------------------ due, notify

/** Due counts; never node names. */
export function dueCounts(db, nowMs, ctx) {
  const retests = db.prepare('SELECT COUNT(*) AS n FROM cards WHERE due_ms <= ?').get(nowMs).n;
  const checks = servableDueNodes(db, ctx, nowMs).length; // a node whose only check is embargoed is not announced
  return { retests, checks };
}

export const dueLine = ({ retests, checks }) =>
  `Due now: ${retests} re-test${retests === 1 ? '' : 's'} and ${checks} check${checks === 1 ? '' : 's'}.`;

/**
 * One desktop notification, at most every 12 h (marker file in logs/).
 * @returns {{sent: boolean, reason: string}}
 */
export function notify(paths, counts, nowMs, env = process.env) {
  if (!counts.retests && !counts.checks) return { sent: false, reason: 'nothing due' };
  const marker = path.join(paths.logs, 'notify-last');
  if (existsSync(marker)) {
    const last = Number(readFileSync(marker, 'utf8').trim());
    if (Number.isFinite(last) && nowMs - last < NOTIFY_INTERVAL_MS) return { sent: false, reason: 'rate-limited (one notification per 12 h)' };
  }
  const text = `${dueLine(counts)} Run: learnctl study`;
  let ok = false;
  let how;
  if (env.LEARNCTL_NOTIFY_DRY === '1') {
    ok = true;
    how = `dry run: ${text}`;
  } else if (process.platform === 'darwin') {
    const r = spawnSync('osascript', ['-e', `display notification ${JSON.stringify(text)} with title "leetcode-learn"`], { stdio: 'ignore', timeout: 10_000 });
    ok = r.status === 0;
    how = 'osascript';
  } else if (process.platform === 'linux') {
    const r = spawnSync('notify-send', ['leetcode-learn', text], { stdio: 'ignore', timeout: 10_000 });
    ok = r.status === 0;
    how = 'notify-send';
  } else {
    return { sent: false, reason: `no notifier on ${process.platform}` };
  }
  if (!ok) return { sent: false, reason: `${how} failed` };
  mkdirSync(paths.logs, { recursive: true });
  writeFileSync(marker, String(nowMs) + '\n');
  return { sent: true, reason: how };
}

// ------------------------------------------------------------------ other LeetCode servers, cookie

/**
 * Names (only; never commands or env values) of MCP servers in ~/.claude.json whose name contains
 * "leet". Read-only. @returns {{file: string, found: boolean, names: string[], error?: string}}
 */
export function leetServers(env = process.env) {
  const file = claudeJsonPath(env);
  if (!existsSync(file)) return { file, found: false, names: [] };
  let j;
  try {
    j = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return { file, found: true, names: [], error: 'unreadable JSON' };
  }
  const names = new Set();
  const scan = (servers) => {
    if (servers && typeof servers === 'object') for (const k of Object.keys(servers)) if (/leet/i.test(k)) names.add(k);
  };
  scan(j.mcpServers);
  if (j.projects && typeof j.projects === 'object') for (const p of Object.values(j.projects)) scan(p && p.mcpServers);
  return { file, found: true, names: [...names].sort() };
}

/**
 * Is a cookie stored? The value is dropped immediately; it is never returned or printed.
 * @returns {{checked: boolean, present: boolean}}
 */
export function cookiePresent(env = process.env) {
  if (env.LEARNCTL_NO_KEYCHAIN === '1') return { checked: false, present: false };
  return { checked: true, present: readCookie() !== null };
}
