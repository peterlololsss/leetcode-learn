// Process context and INV-21 (inert outside learnctl): launch lookup, session binding, attestation.
import { realpathSync, existsSync } from 'node:fs';
import { openDb, migrate, getMeta } from './db.js';
import { homePaths } from './paths.js';
import { loadParams, paramsHash } from './params.js';

/**
 * Open $LEARN_HOME and build the context every writer passes around.
 * @param {{home: string, now?: () => number, env?: object, readOnly?: boolean}} o
 */
export function makeCtx({ home, now = () => Date.now(), env = process.env, readOnly = false }) {
  const paths = homePaths(home);
  const db = openDb(paths.db, { readOnly });
  if (!readOnly) migrate(db, { nowMs: now() });
  const params = loadParams(paths.params);
  return {
    home, paths, db, params, paramsHash: paramsHash(params), now, env,
    simulation: false, launch: null,
    learnerUuid: getMeta(db, 'learner_uuid', 'anonymous'),
    close() { try { db.close(); } catch { /* closed */ } },
  };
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
  return { attested: true, sessionId: r.session_id, launchId: r.launch_id ?? null };
}

/** Does a path exist? (small helper for doctor-style checks) */
export const exists = (p) => existsSync(p);
