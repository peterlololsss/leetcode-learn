// `learnctl doctor`: read-only PASS/WARN/FAIL lines, each with its evidence (DESIGN §3.6).
// Never writes to state.db (it is opened read-only; the replay runs on a VACUUM INTO copy in a temp dir).
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { openDb, requireSchema, HomeError, OldSchemaError } from '../db.js';
import { pj } from '../util.js';
import { homePaths, learnHomes, PLUGIN_ROOT, MOCK_UPSTREAM } from '../paths.js';
import { elsewhereText } from '../inSession.js';
import { loadParams, paramsHash } from '../params.js';
import { checkSkills, upstreamHash } from '../integrity.js';
import { isSimulationRecord } from '../projector.js';
import { catalogCounts, replayDiff, otherVersion, readConfig, leetServers, cookiePresent, claudeBin, SIMULATION_RECORD, INSTALL_SERVER } from './ops.js';
import { readCore, coreProblem } from './core.js';
import { findPython } from '../attribution.js';
import { unknownKinds } from '../foreign.js';

const DAY_MS = 86_400_000;

/**
 * Run every check. @returns {{lines: Array<{level: 'PASS'|'WARN'|'FAIL', name: string, evidence: string}>, failed: boolean}}
 */
export function doctor({ home, env = process.env, now = () => Date.now(), pluginRoot = PLUGIN_ROOT }) {
  const lines = [];
  const add = (level, name, evidence) => lines.push({ level, name, evidence });
  const paths = homePaths(home);

  // Node
  const [maj, min] = process.versions.node.split('.').map(Number);
  add(maj > 22 || (maj === 22 && min >= 13) ? 'PASS' : 'FAIL', 'node', `v${process.versions.node} (need >= 22.13 for node:sqlite)`);

  // python3 + ast
  const py = spawnSync(process.platform === 'win32' ? findPython(env) : 'python3', ['-I', '-c', 'import ast, sys; ast.parse("x = 1"); print(sys.version.split()[0])'], { encoding: 'utf8', timeout: 10_000 });
  if (py.error) add('FAIL', 'python3', `not runnable: ${py.error.code || py.error.message}`);
  else if (py.status !== 0) add('FAIL', 'python3', `python3 -I -c "import ast" exited ${py.status}`);
  else {
    const [pmaj, pmin] = py.stdout.trim().split('.').map(Number);
    add(pmaj > 3 || (pmaj === 3 && pmin >= 9) ? 'PASS' : 'FAIL', 'python3', `${py.stdout.trim()} with ast (need >= 3.9)`);
  }

  // The interpreter the feature extractor runs under (attribution.js findPython): learners write for LeetCode's 3.11+.
  pythonCheck(env, add);

  // Database
  let db = null;
  let simulation = false;
  const elsewhere = learnHomes(env).includes(path.resolve(home)) ? elsewhereText(env) : null;
  if (elsewhere) add('WARN', 'other record', elsewhere);
  if (!existsSync(paths.db)) add('FAIL', 'database', `${paths.db} does not exist${elsewhere ? '' : '; run learnctl init'}`);
  else {
    try {
      db = openDb(paths.db, { readOnly: true });
    } catch (e) {
      add('FAIL', 'database', `cannot open ${paths.db}: ${e.message}`);
    }
  }
  if (db) {
    try {
      requireSchema(db);
      simulation = isSimulationRecord(db);
      if (simulation) add('PASS', 'record', SIMULATION_RECORD);
      dbChecks(db, { add, paths, now });
      judgeCheck(db, { add, paths });
      kindsCheck(db, add);
    } catch (e) {
      if (!(e instanceof HomeError)) throw e;
      add(e instanceof OldSchemaError ? 'WARN' : 'FAIL', 'database', e.message);
    } finally {
      db.close();
    }
  }

  // Skills
  try {
    const s = checkSkills(path.join(pluginRoot, 'skills'));
    if (s.ok) add('PASS', 'skills', `${s.checked} protected blocks match dist/protected-blocks.json`);
    else add('FAIL', 'skills', `${s.mismatches.length} protected-block mismatch(es): ${s.mismatches.slice(0, 5).join('; ')}`);
  } catch (e) {
    add('FAIL', 'skills', `integrity check failed: ${e.message}`);
  }

  // Upstream
  const cfg = (() => { try { return readConfig(paths); } catch { return undefined; } })();
  if (cfg === undefined) add('FAIL', 'config', `${paths.config} is not valid JSON`);
  else if (!cfg) add('FAIL', 'config', `${paths.config} missing${elsewhere ? '' : '; run learnctl init'}`);
  else {
    add('PASS', 'config', `site=${cfg.site} lang=${cfg.lang} premium=${Boolean(cfg.premium)}`);
    const entry = cfg.upstream_entry;
    // A simulation runs the mock judge of this version, whatever the configuration names.
    if (simulation) add(existsSync(MOCK_UPSTREAM) ? 'PASS' : 'FAIL', 'upstream', `the mock judge at ${MOCK_UPSTREAM}`);
    else if (!entry || !existsSync(entry)) add('FAIL', 'upstream', `entry ${entry || '(none)'} does not exist; to install the server: ${INSTALL_SERVER} (learn mode then finds it, unless another path is configured)`);
    else {
      let h = null;
      try { h = upstreamHash(entry); } catch (e) { add('FAIL', 'upstream', `cannot hash ${path.dirname(entry)}: ${e.message}`); }
      if (h !== null) {
        if (h === cfg.upstream_sha256) add('PASS', 'upstream', `${entry}; tree hash ${h.slice(0, 12)}… matches config`);
        else add('FAIL', 'upstream', `${entry}; tree hash ${h.slice(0, 12)}… differs from pinned ${String(cfg.upstream_sha256).slice(0, 12)}… (re-run learnctl init --upstream to re-pin)`);
      }
    }
  }

  // Cookie (presence only; the value is never read into the report)
  const c = cookiePresent(env, cfg?.site);
  if (!c.checked) add('WARN', 'cookie', 'saved sign-in not checked (LEARNCTL_NO_KEYCHAIN=1)');
  else if (c.present) add('PASS', 'cookie', 'a LeetCode sign-in is saved on this computer (validity: learnctl auth check)');
  else add('WARN', 'cookie', 'no LeetCode sign-in is saved on this computer; run learnctl auth set (simulation works without it)');

  // Other LeetCode MCP servers
  const ls = leetServers(env);
  if (!ls.found) add('PASS', 'other servers', `${ls.file} not found; no other LeetCode MCP servers`);
  else if (ls.error) add('WARN', 'other servers', `${ls.file}: ${ls.error}`);
  else if (ls.names.length) add('WARN', 'other servers', `${ls.names.join(', ')} in ${ls.file}; learner sessions use --strict-mcp-config and deny them, but they are reachable in your other sessions`);
  else add('PASS', 'other servers', `none whose name contains "leet" in ${ls.file}`);

  // Hooks
  hooksCheck(pluginRoot, add);

  // claude
  const bin = claudeBin(env);
  const cl = bin && spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  if (!cl) add('WARN', 'claude', 'program not found; learnctl study and the leak judge start it. Install Claude Code for the terminal, or set LEARNCTL_CLAUDE_BIN to its full path');
  else if (cl.error) add('WARN', 'claude', `${bin} --version: ${cl.error.code || cl.error.message} (needed for learnctl study and the leak judge)`);
  else if (cl.status !== 0) add('WARN', 'claude', `${bin} --version exited ${cl.status}`);
  else add('PASS', 'claude', `${cl.stdout.trim().split('\n')[0].slice(0, 120)} (${bin})`);

  return { lines, failed: lines.some((l) => l.level === 'FAIL') };
}

/** Kinds of transcript entries that Claude Code wrote and this version does not know (sources.js): a next release can sort them. */
function kindsCheck(db, add) {
  const kinds = unknownKinds(db);
  const list = (l) => l.slice(0, 12).map((k) => `${k.where} ${k.name}`).join(', ') + (l.length > 12 ? ` and ${l.length - 12} more` : '');
  const inside = kinds.filter((k) => k.conversation);
  if (inside.length) add('WARN', 'transcript', `Claude Code wrote kinds of conversation entries that this version does not know: ${list(inside)}. In them only the solution itself counts as help; an update may sort them better`);
  else add('PASS', 'transcript', kinds.length ? `new kinds of bookkeeping lines, which never count: ${list(kinds)}` : 'no unknown kinds of entries on record');
}

function dbChecks(db, { add, paths, now }) {
  const ic = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
  add(ic.length === 1 && ic[0] === 'ok' ? 'PASS' : 'FAIL', 'integrity', `PRAGMA integrity_check: ${ic.slice(0, 3).join('; ')}`);

  try {
    const params = loadParams(paths.params);
    const other = otherVersion(db);
    const r = other?.failed ? null : replayDiff(db, { params, paramsHash: paramsHash(params), now });
    if (other && !r?.ok) add(other.failed ? 'FAIL' : 'WARN', 'replay', other.text);
    else add(r.ok ? 'PASS' : 'FAIL', 'replay', r.ok
      ? `rebuilt a copy from ${r.events} events; projection checksum ${r.live.slice(0, 12)}… matches`
      : `live ${r.live.slice(0, 12)}… != replay ${r.replay.slice(0, 12)}… over ${r.events} events (run learnctl verify; learnctl rebuild repairs)`);
  } catch (e) {
    add('FAIL', 'replay', `replay failed: ${e.message}`);
  }

  try {
    const c = catalogCounts(db);
    if (!c.version) add('FAIL', 'catalog', 'no catalog installed; run learnctl catalog build');
    else {
      const ev = `version ${c.version}; items reviewed ${c.items_reviewed}/${c.items}, edges live ${c.edges_live}/${c.edges}, templates reviewed ${c.templates_reviewed}/${c.templates}`;
      if (c.reviewed_cores.length) add('PASS', 'catalog', `${ev}; reviewed cores: ${c.reviewed_cores.join(', ')}`);
      else add('WARN', 'catalog', `${ev}; no shipped core is covered by its model review: learnctl study refuses to start (only --simulation runs)`);
    }
  } catch (e) {
    add('FAIL', 'catalog', e.message);
  }

  // The chosen core (learnctl core use): its file is unchanged and its model review covers its rows.
  try {
    const applied = pj(db.prepare("SELECT value FROM settings WHERE key = 'core'").get()?.value, null);
    if (applied) {
      const problem = coreProblem(db);
      if (problem) add('WARN', 'core', problem);
      else add('PASS', 'core', `${applied.id}, sha256 ${String(applied.sha256).slice(0, 12)}…, covered by its model review`);
    }
  } catch (e) {
    add('WARN', 'core', e.message);
  }

  const since = now() - 30 * DAY_MS;
  const a = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(attested), 0) AS att FROM events
                        WHERE source LIKE 'tutor/%' AND type != 'guard_denied' AND ts_ms >= ?`).get(since);
  if (!a.n) add('PASS', 'attestation', 'no tutor events in the last 30 days');
  else {
    const ratio = a.att / a.n;
    add(ratio >= 1 ? 'PASS' : 'WARN', 'attestation', `${a.att}/${a.n} tutor events attested in the last 30 days (ratio ${ratio.toFixed(3)}${ratio < 1 ? '; < 1.0 means hooks did not run for some calls' : ''})`);
  }

  const open = db.prepare('SELECT COUNT(*) AS n FROM launches WHERE closed_ms IS NULL AND expires_ms > ?').get(now()).n;
  const stale = db.prepare(`SELECT COUNT(*) AS n FROM episodes e WHERE e.phase NOT IN ('CLOSED','ABANDONED')
                            AND NOT EXISTS (SELECT 1 FROM launches l WHERE l.session_id = e.session_id AND l.closed_ms IS NULL AND l.expires_ms > ?)`).get(now()).n;
  add(stale ? 'WARN' : 'PASS', 'sessions', `${open} open launch(es); ${stale} open episode(s) without a live launch${stale ? ' (learnctl finalize --sweep closes them)' : ''}`);
}

/** How the last leak-judge call ended. Doctor's own environment is not a hook's, so only the record can tell. */
function judgeCheck(db, { add, paths }) {
  const cfg = (() => { try { return readConfig(paths); } catch { return null; } })();
  if (cfg?.leak_judge === false) { add('PASS', 'leak judge', 'turned off in config.json'); return; }
  const last = db.prepare(`SELECT ts_ms, json_extract(payload, '$.ok') AS ok, json_extract(payload, '$.not_started') AS why FROM events
                           WHERE type = 'model_call' AND json_extract(payload, '$.purpose') = 'leak_judge' ORDER BY event_id DESC LIMIT 1`).get();
  if (!last) add('PASS', 'leak judge', 'no calls yet');
  else {
    const how = last.ok ? 'gave a verdict' : last.why ? `could not start claude (${last.why}); only the built-in rules checked that turn` : 'gave no verdict; only the built-in rules checked that turn';
    add(last.ok ? 'PASS' : 'WARN', 'leak judge', `the last call (${new Date(last.ts_ms).toISOString()}) ${how}`);
  }
}

function pythonCheck(env, add) {
  const exe = findPython(env);
  const how = env.LEARNCTL_PYTHON ? 'from LEARNCTL_PYTHON' : 'found on PATH, /opt/homebrew/bin or /usr/local/bin';
  const r = spawnSync(exe, ['-I', '-c', 'import ast, sys; ast.parse("x = 1"); print(sys.version.split()[0])'],
    { encoding: 'utf8', timeout: 10_000, env: { PATH: env.PATH ?? '' } });
  if (r.error || r.status !== 0) {
    add('FAIL', 'python', `${exe} (${how}) does not run: ${r.error ? r.error.code || r.error.message : `exit ${r.status}`}; solutions cannot be attributed (set LEARNCTL_PYTHON to a Python 3.10+ interpreter)`);
    return;
  }
  const version = r.stdout.trim();
  const [maj, min] = version.split('.').map(Number);
  if (maj > 3 || (maj === 3 && min >= 10)) add('PASS', 'python', `${exe} ${version} (${how}) runs the feature extractor (need >= 3.10)`);
  else {
    add('WARN', 'python', `${exe} ${version} (${how}) is older than 3.10: solutions with newer syntax (match/case, 3.12 f-strings) fail to parse and are attributed UNKNOWN. `
      + 'Install Python 3.10+ or set LEARNCTL_PYTHON to its path (for example LEARNCTL_PYTHON=/opt/homebrew/bin/python3.12)');
  }
}

function hooksCheck(pluginRoot, add) {
  const file = path.join(pluginRoot, 'hooks', 'hooks.json');
  let j;
  try {
    j = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    add('FAIL', 'hooks', `${file}: ${e.code === 'ENOENT' ? 'missing' : 'does not parse: ' + e.message}`);
    return;
  }
  const entries = [];
  for (const [event, groups] of Object.entries(j.hooks || {})) {
    for (const g of Array.isArray(groups) ? groups : []) for (const h of g.hooks || []) entries.push({ event, h });
  }
  const bad = entries.filter(({ h }) => ![h.command, ...(Array.isArray(h.args) ? h.args : [])].some((s) => typeof s === 'string' && s.includes('/dist/hook.js')));
  const missing = !existsSync(path.join(pluginRoot, 'dist', 'hook.js'));
  if (!entries.length) add('FAIL', 'hooks', `${file} defines no hooks`);
  else if (bad.length || missing) add('FAIL', 'hooks', `${bad.length} hook(s) do not point at dist/hook.js${missing ? '; dist/hook.js is missing' : ''} (${bad.map((b) => b.event).join(', ')})`);
  else add('PASS', 'hooks', `${entries.length} hooks over ${new Set(entries.map((e) => e.event)).size} events, all pointing at dist/hook.js`);
}
