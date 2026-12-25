// Process context and INV-21 (inert outside learnctl): launch lookup, session binding, attestation.
import { realpathSync, existsSync } from 'node:fs';
import { openDb, migrate, requireSchema, getMeta } from './db.js';
import { homePaths, learnHome, learnHomes, pluginVersion, PLUGIN_ROOT } from './paths.js';
import { loadParams, paramsHash } from './params.js';
import { rebuildIfOutdated } from './projector.js';
import { upgradeHome } from './upgrade.js';

/**
 * Open $LEARN_HOME and build the context every writer passes around. Records that another version of the plugin built are
 * computed again first, unless `replay` is false. A home from an earlier schema is brought to this one first, unless
 * `upgrade` is false. Hooks have seconds, so they set both to false and leave the work to learnctl and the tutor.
 * `ctx.rebuildError` says why computing again failed just now, and `ctx.upgraded` what an upgrade just did.
 * @param {{home: string, now?: () => number, env?: object, readOnly?: boolean, replay?: boolean, upgrade?: boolean}} o
 * @throws {HomeError} the home has another schema and cannot be used now; nothing in it was changed
 */
export function makeCtx({ home, now = () => Date.now(), env = process.env, readOnly = false, replay = !readOnly, upgrade = !readOnly, busyMs }) {
  const paths = homePaths(home);
  const db = openDb(paths.db, { readOnly, busyMs });
  try {
    const params = loadParams(paths.params);
    const ctx = {
      home, paths, db, params, paramsHash: paramsHash(params), now, env,
      simulation: false, launch: null,
      close() { try { db.close(); } catch { /* closed */ } },
    };
    ctx.upgraded = upgrade ? upgradeHome(ctx) : null;
    if (readOnly) requireSchema(db);
    else migrate(db, { nowMs: now() });
    ctx.learnerUuid = getMeta(db, 'learner_uuid', 'anonymous');
    ctx.rebuildError = ctx.upgraded?.rebuildError ?? (replay ? rebuildIfOutdated(db, ctx) : null);
    return ctx;
  } catch (e) {
    db.close();
    throw e;
  }
}

const real = (p) => { try { return realpathSync(p); } catch { return p; } };

/**
 * INV-21: LEARN_LAUNCH_ID must name an open, unexpired launch whose plugin root equals pluginRoot.
 * @returns {{ok: boolean, launch?: object, reason?: string}}
 */
export function validateLaunch(db, launchId, { pluginRoot, now }) {
  if (!launchId) return { ok: false, reason: 'no LEARN_LAUNCH_ID' };
  let row;
  try { row = db.prepare('SELECT * FROM launches WHERE launch_id = ?').get(launchId); } catch (e) { return { ok: false, reason: 'lookup failed: ' + e.message, lookupFailed: true }; }
  if (!row) return { ok: false, reason: 'unknown launch' };
  if (row.closed_ms !== null) return { ok: false, reason: 'launch closed' };
  if (row.expires_ms <= now) return { ok: false, reason: 'launch expired' };
  if (pluginRoot && real(row.plugin_root) !== real(pluginRoot)) return { ok: false, reason: 'plugin root mismatch' };
  return { ok: true, launch: row };
}

/**
 * In-session learn mode: the open, unexpired in_session launch bound to this agent session, whose plugin root
 * equals pluginRoot. There is no LEARN_LAUNCH_ID: the learner's own /leetcode-learn:learn created the launch
 * and bound it to the session at once, so the session id is the only key.
 * @returns {{ok: boolean, launch?: object, reason?: string}}
 */
export function findInSessionLaunch(db, sessionId, { pluginRoot, now }) {
  if (!sessionId) return { ok: false, reason: 'no session id' };
  let row;
  try {
    row = db.prepare(`SELECT * FROM launches WHERE mode = 'in_session' AND session_id = ? AND closed_ms IS NULL AND expires_ms > ?
                      ORDER BY created_ms DESC LIMIT 1`).get(sessionId, now);
  } catch (e) { return { ok: false, reason: 'lookup failed: ' + e.message, lookupFailed: true }; }
  if (!row) return { ok: false, reason: 'learn mode is off in this session' };
  if (pluginRoot && real(row.plugin_root) !== real(pluginRoot)) return { ok: false, reason: 'plugin root mismatch' };
  return { ok: true, launch: row };
}

/**
 * Did an update of the plugin end learn mode in this agent session? Its launch is still open, but another version of the
 * plugin made it, or one whose folder is gone. (A second copy of this same version is not an update.) The launch does not
 * go on under the new version: the conversation holds the skills and rules of the old one, and its results would be filed
 * under a version that did not produce them.
 */
export function endedByUpdate(db, sessionId, { pluginRoot, now }) {
  const { launch } = findInSessionLaunch(db, sessionId, { now });
  // The folder alone does not tell: a plugin that runs from a marketplace folder is updated in place.
  return Boolean(launch) && (launch.plugin_version !== pluginVersion(pluginRoot || PLUGIN_ROOT) || !existsSync(launch.plugin_root));
}

/**
 * The learner home of an agent session, with the launch that is open there for it. The open launch decides, not the
 * simulation option: a conversation goes on in the home where it began when the option changes under it. Without one it
 * is the option's home. With `pluginRoot` a launch that an update of the plugin ended does not count.
 * @returns {{home: string, launch: object|null}}
 */
export function sessionHome(env, sessionId, { pluginRoot = null, now = Date.now() } = {}) {
  let found = null;
  for (const home of sessionId ? learnHomes(env) : []) {
    const file = homePaths(home).db;
    if (!existsSync(file)) continue;
    let db;
    try {
      db = openDb(file, { readOnly: true });
      const { launch } = findInSessionLaunch(db, String(sessionId), { now });
      if (!launch || (pluginRoot && endedByUpdate(db, String(sessionId), { pluginRoot, now }))) continue;
      if (!found || launch.created_ms > found.launch.created_ms) found = { home, launch };
    } catch { /* a home that cannot be read has no say; the caller finds the reason when it opens the one it needs */
    } finally { db?.close(); }
  }
  return found ?? { home: learnHome(env), launch: null };
}

/**
 * The launch of a hook or tutor call: LEARN_LAUNCH_ID (an isolated `learnctl study` launch, INV-21 unchanged),
 * else the in_session launch bound to the session.
 */
export function resolveLaunch(db, { launchId, sessionId, pluginRoot, now }) {
  if (launchId) return validateLaunch(db, launchId, { pluginRoot, now });
  return findInSessionLaunch(db, sessionId, { pluginRoot, now });
}

/**
 * Bind a launch to the agent session on first use; re-bind only for clear, compact or fork.
 * @returns {{ok: boolean, reason?: string, rebound?: boolean}}
 */
export function bindSession(db, launchId, sessionId, source) {
  const row = db.prepare('SELECT session_id FROM launches WHERE launch_id = ?').get(launchId);
  if (!row) return { ok: false, reason: 'unknown launch' };
  if (!row.session_id) {
    db.prepare('UPDATE launches SET session_id = ? WHERE launch_id = ? AND session_id IS NULL').run(sessionId, launchId);
    return { ok: true };
  }
  if (row.session_id === sessionId) return { ok: true };
  if (['clear', 'compact', 'fork'].includes(source)) {
    db.prepare('UPDATE launches SET session_id = ? WHERE launch_id = ?').run(sessionId, launchId);
    return { ok: true, rebound: true };
  }
  return { ok: false, reason: 'launch is bound to another session' };
}

/** Record a hook-written nonce (H3b). */
export function writeAttestation(db, { nonce, sessionId, toolUseId, nowMs, launchId = null }) {
  db.prepare('INSERT INTO hook_attestations (nonce, session_id, tool_use_id, created_ms, launch_id) VALUES (?, ?, ?, ?, ?)').run(nonce, sessionId, toolUseId, nowMs, launchId);
}

/**
 * Verify and consume an `_attest` object. A call without a valid nonce still works, but its events
 * are written attested=0 and never satisfy a mastery gate.
 */
export function consumeAttestation(db, attest, { nowMs, maxAgeS }) {
  const no = { attested: false, sessionId: null, launchId: null };
  if (!attest || typeof attest !== 'object' || !attest.nonce) return no;
  const r = db.prepare('SELECT * FROM hook_attestations WHERE nonce = ?').get(String(attest.nonce));
  if (!r || r.consumed_ms !== null) return no;
  if (r.session_id !== attest.session_id || r.tool_use_id !== attest.tool_use_id) return no;
  if (nowMs - r.created_ms > maxAgeS * 1000) return no;
  db.prepare('UPDATE hook_attestations SET consumed_ms = ? WHERE nonce = ? AND consumed_ms IS NULL').run(nowMs, r.nonce);
  // launch_id comes from the hook's row, never from the call's arguments.
  return { attested: true, sessionId: r.session_id, launchId: r.launch_id ?? null, at: r.created_ms };
}

/** Does a path exist? (small helper for doctor-style checks) */
export const exists = (p) => existsSync(p);
