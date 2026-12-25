// learnctl operations shared by several commands: catalog install, replay diff, backup, finalize,
// due counts, desktop notification, discovery of other LeetCode MCP servers, config.json.
// Environment knobs (tests and unusual installs; none of them weakens a guard):
//   LEARNCTL_NOW_MS       fixed clock
//   LEARNCTL_CLAUDE_BIN   the claude executable (default: see claude-program.js)
//   LEARNCTL_CLAUDE_JSON  the Claude Code user config to scan read-only (default ~/.claude.json)
//   LEARNCTL_NO_KEYCHAIN  =1: do not use the system's credential store (doctor reports the cookie as unchecked)
//   LEARNCTL_NOTIFY_DRY   =1: print the notification instead of sending it
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, mkdtempSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { openDb, tx, getMeta, setMeta } from '../db.js';
import { installCatalog, catalogStatus } from '../catalog.js';
import { loadCatalog } from './core.js';
import { rebuild, rebuildOrKeep, derivedChecksum, outdated, rebuildFailure, lastSwitch, isSimulationRecord, simulatedProblems } from '../projector.js';
import { appendEvent, SRC } from '../events.js';
import { finalizeSession } from '../audit.js';
import { CATALOG_DIR } from '../paths.js';
import { hasCookie } from '../secrets.js';
import { pj } from '../util.js';
import { servableDueNodes } from '../planner.js';
import { claudeProgram } from '../claude-program.js';
import { launchEnded } from '../host-process.js';

export const HOME_DIRS = ['workspace', 'run', 'backups', 'logs', 'map'];
export const NOTIFY_INTERVAL_MS = 12 * 3600_000;
export const BACKUP_KEEP = 7;
export const WEEK_MS = 7 * 86_400_000;

/** The clock learnctl uses. */
export function clock(env = process.env) {
  const fixed = env.LEARNCTL_NOW_MS ? Number(env.LEARNCTL_NOW_MS) : null;
  return Number.isFinite(fixed) && fixed !== null ? () => fixed : () => Date.now();
}

/** The claude program, or null when it is not found. */
export const claudeBin = (env = process.env) => claudeProgram(env);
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
 * Read the catalog files and their review coverage, install them, rebuild the projections from the event
 * log, and record catalog_version_changed when the version moved. One transaction. A log that cannot be replayed does
 * not keep the catalog out: the records then stay as they were, and `rebuildError` says why.
 * @returns {{old: string|null, version: string, changed: boolean, rebuildError: string|null}}
 */
export function installAndRebuild(ctx, { catalogDir = CATALOG_DIR } = {}) {
  const { db } = ctx;
  const cat = loadCatalog(catalogDir);
  return tx(db, () => {
    const prev = catalogStatus(db);
    const old = getMeta(db, 'catalog_version') ?? (prev ? prev.catalog_version : null);
    const oldFiles = old ? pj(db.prepare('SELECT files FROM catalog_versions WHERE catalog_version = ?').get(old)?.files, {}) : {};
    installCatalog(db, cat, { nowMs: ctx.now() });
    setMeta(db, 'catalog_version', cat.version);
    const rebuildError = rebuildOrKeep(db, ctx);
    const changed = old !== cat.version;
    if (changed) {
      const names = [...new Set([...Object.keys(oldFiles), ...Object.keys(cat.files)])].sort();
      const changedFiles = names.filter((f) => oldFiles[f] !== cat.files[f]);
      appendEvent(db, ctx, {
        type: 'catalog_version_changed', actor: 'harness', source: SRC.learnctl, capture: 'computed', attested: 1,
        payload: { old_hash: old, new_hash: cat.version, diff_summary: { changed_files: changedFiles } },
      });
    }
    return { old, version: cat.version, changed, rebuildError };
  });
}

/** Counts for `catalog status` and doctor. */
export function catalogCounts(db) {
  const st = catalogStatus(db);
  const n = (sql) => db.prepare(sql).get().n;
  const templates = db.prepare('SELECT spec FROM check_template').all().map((r) => pj(r.spec, {}));
  return {
    version: st ? st.catalog_version : null,
    reviewed_cores: st ? st.reviewed_cores : [],
    items: n('SELECT COUNT(*) AS n FROM items'),
    items_reviewed: n('SELECT COUNT(*) AS n FROM items WHERE reviewed = 1'),
    edges: n('SELECT COUNT(*) AS n FROM kc_edge'),
    edges_live: n('SELECT COUNT(*) AS n FROM v_kc_edge'),
    templates: templates.length,
    templates_reviewed: templates.filter((t) => t.reviewed).length,
  };
}

// ------------------------------------------------------------------ the simulation's record and the real one

/** Does the record still have to be made the simulation's (`simulation`) or the learner's own before it is used as that? */
export const unsettled = (db, simulation) => (simulation ? !lastSwitch(db)?.simulation : lastSwitch(db)?.simulation !== false && simulatedProblems(db) > 0);

/**
 * Make the record the simulation's or the learner's own, before a session starts in it or it is shown as that. The log
 * keeps every event; which ones count follows from this one (projector.js). While a session of the other kind is open
 * nothing changes, because its open problem would leave the records.
 * @returns {{busy?: true, dropped?: number, rebuildError?: string|null}} dropped: simulated problems that do not count
 */
export function settleRecord(ctx, simulation, { me = null } = {}) {
  const { db } = ctx;
  if (!unsettled(db, simulation)) return {};
  closeEndedLaunches(ctx, { me });
  const other = db.prepare('SELECT 1 FROM launches WHERE closed_ms IS NULL AND expires_ms > ? AND session_id IS NOT NULL AND simulation <> ? LIMIT 1');
  if (other.get(ctx.now(), simulation ? 1 : 0)) return { busy: true };
  return tx(db, () => {
    const replay = simulatedProblems(db) > 0 && isSimulationRecord(db) !== simulation;
    appendEvent(db, ctx, { type: 'settings_changed', actor: 'harness', source: SRC.learnctl, capture: 'computed', attested: 1, payload: { key: 'simulation', value: simulation } });
    return { ...(simulation ? {} : { dropped: simulatedProblems(db) }), rebuildError: replay ? rebuildOrKeep(db, ctx) : null };
  });
}

/** What the learner reads of it, once. */
export const droppedText = (n) => `${n} simulated problem${n === 1 ? '' : 's'} in this record no longer count${n === 1 ? 's' : ''}: the mock judge accepts everything. A simulation now keeps a record of its own`;

/** Above everything that shows a simulation's record. */
export const SIMULATION_RECORD = "This is the simulation's record, not your real one: its mock judge accepts everything.";

// ------------------------------------------------------------------ replay diff, backup

/**
 * Copy the live DB (VACUUM INTO, consistent under WAL), rebuild the copy from its events and hand it to `fn`. Works on a
 * read-only connection. `countSimulation`: with the simulated problems, whosever record it is.
 */
export function withReplay(db, { params, paramsHash, now, countSimulation }, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'learnctl-verify-'));
  const file = path.join(dir, 'replay.db');
  try {
    db.prepare('VACUUM INTO ?').run(file);
    const copy = openDb(file);
    try {
      rebuild(copy, { params, paramsHash, now, simulation: false, countSimulation });
      return fn(copy);
    } finally {
      copy.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Do the live projections equal a replay of the log?
 * @returns {{ok: boolean, live: string, replay: string, events: number}}
 */
export function replayDiff(db, { params, paramsHash, now }) {
  return withReplay(db, { params, paramsHash, now }, (copy) => {
    const [live, replay] = [db, copy].map(derivedChecksum);
    return { ok: live === replay, live, replay, events: copy.prepare('SELECT COUNT(*) AS n FROM events').get().n };
  });
}

/** The one command that puts the LeetCode server where installedServer looks. npm itself reads the ~, also on Windows. */
export const INSTALL_SERVER = 'npm install --prefix ~/leetcode-mcp-server @jinzcdev/leetcode-mcp-server@1.5.1';

/**
 * The LeetCode server that this command installed in the user's home folder, for when no path is configured.
 * @returns {{entry?: string, problem?: string}} problem: it is there in a version that upstream.js was not written for
 */
export function installedServer() {
  const pkg = path.join(os.homedir(), 'leetcode-mcp-server', 'node_modules', '@jinzcdev', 'leetcode-mcp-server');
  const entry = path.join(pkg, 'build', 'index.js');
  if (!existsSync(entry)) return {};
  let version = null;
  try { version = JSON.parse(readFileSync(path.join(pkg, 'package.json'), 'utf8')).version; } catch { /* not a package that npm installed */ }
  if (/^1\.(4\.0|5\.\d+)$/.test(version)) return { entry };
  return { problem: `the LeetCode server in ${pkg} is version ${version ?? 'unknown'}, and leetcode-learn works with 1.4.0 or 1.5.x` };
}

/** What to say when the records could not be computed again after an update. */
export const rebuildFailedText = (reason) => `your records could not be computed again after an update of leetcode-learn (${reason}). They stay as they were, and you can go on practising`;

/** What to say about a stored failure (projector.js rebuildFailure). */
export const failureText = (f) => (f.close
  ? `a problem was closed and its result is saved, but your levels and due dates could not be updated with it (${f.reason}). Until that works they can be out of date; nothing is lost, and you can go on practising`
  : rebuildFailedText(f.reason));

/**
 * Why the live records may differ from a replay without a projector bug: another version built them.
 * @returns {{failed: boolean, text: string}|null}
 */
export function otherVersion(db) {
  const f = rebuildFailure(db);
  if (f) return { failed: true, text: `${failureText(f)}. This was tried once, by version ${f.version}. To try again, run learnctl rebuild; if that fails too, update the plugin or report this message, and keep the learner home` };
  return outdated(db) ? { failed: false, text: 'the records were built by an earlier version of leetcode-learn. They are computed again at the next start of learn mode or study, or with learnctl rebuild' } : null;
}

/** A time as the backups' file names give it. */
export const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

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
 * Close the open launches whose Claude Code has ended without its SessionEnd hook (killed, a crash, a power cut), so that
 * the sweep finalizes them. With `sessionId` only that session's: a process that still runs costs a lookup. A session of a
 * launch that was re-bound after clear, compact or fork has no launch of its own, so then every open one counts.
 */
export function closeEndedLaunches({ db, now }, { sessionId = null, me = null } = {}) {
  const open = db.prepare('SELECT launch_id, session_id FROM launches WHERE closed_ms IS NULL AND expires_ms > ?').all(now());
  const own = open.filter((l) => l.session_id === sessionId);
  for (const l of own.length ? own : open) {
    if (launchEnded(db, l.launch_id, me)) db.prepare('UPDATE launches SET closed_ms = ? WHERE launch_id = ? AND closed_ms IS NULL').run(now(), l.launch_id);
  }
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
export function cookiePresent(env = process.env, site = 'global') {
  if (env.LEARNCTL_NO_KEYCHAIN === '1') return { checked: false, present: false };
  return { checked: true, present: hasCookie(site) };
}
