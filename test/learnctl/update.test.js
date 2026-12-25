// An update of the plugin that keeps the schema: two real copies of the plugin, in folders named after their versions as
// Claude Code installs them, share one learner home. Hooks and learnctl run as processes; no model, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { sha256 } from '../../dist/lib/util.js';
import { catalogStatus } from '../../dist/lib/catalog.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { makeCtx } from '../../dist/lib/session.js';
import { ROOT, MOCK } from './helpers.js';

const CORE = 'arrays-strings';
const editJson = (file, fn) => { const d = JSON.parse(readFileSync(file, 'utf8')); fn(d); writeFileSync(file, JSON.stringify(d, null, 2) + '\n'); };

/** Not cpSync: on Windows it fails for a target with Chinese characters. */
function copy(from, to) {
  if (!statSync(from).isDirectory()) { mkdirSync(path.dirname(to), { recursive: true }); copyFileSync(from, to); return; }
  for (const f of readdirSync(from)) copy(path.join(from, f), path.join(to, f));
}

/** A computer with a learner home and any number of installed versions. */
function computer() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'll 更新-'));
  const home = path.join(dir, 'learn home', 'simulation');
  const base = {
    PATH: process.env.PATH, HOME: path.join(dir, 'user-home'), USERPROFILE: path.join(dir, 'user-home'), LEARNCTL_NO_KEYCHAIN: '1', LEARNCTL_CLAUDE_JSON: path.join(dir, 'claude.json'),
    LEARNCTL_CLAUDE_BIN: path.join(dir, 'no-claude'), LEARN_JUDGE_CLAUDE: path.join(dir, 'no-claude'), LEARNCTL_NOTIFY_DRY: '1',
  };
  const node = (args, env, input) => {
    const r = spawnSync(process.execPath, args, { env: { ...base, ...env }, input, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  return {
    dir, home, node,
    /** Install a version; `change(root)` makes it differ from this source. */
    install(version, { folder = version, change } = {}) {
      const root = path.join(dir, 'cache', folder);
      for (const f of ['.claude-plugin', '.mcp.json', 'package.json', 'dist', 'hooks', 'skills', 'server', 'catalog', path.join('test', 'mock')]) copy(path.join(ROOT, f), path.join(root, f));
      editJson(path.join(root, '.claude-plugin', 'plugin.json'), (d) => { d.version = version; });
      change?.(root);
      const env = { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: path.dirname(home), CLAUDE_PLUGIN_OPTION_SIMULATION: 'true' };
      return {
        root,
        hook(args, input) {
          const r = node([path.join(root, 'dist', 'hook.js'), ...args], env, JSON.stringify({ cwd: dir, ...input }));
          assert.equal(r.code, 0, r.err);
          return r.out.trim() ? JSON.parse(r.out) : null;
        },
        prompt(sid, prompt, { replied = false } = {}) {
          const transcript = path.join(dir, `${sid}.jsonl`);
          writeFileSync(transcript, replied ? JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } }) + '\n' : '');
          return this.hook(['user-prompt-submit'], { session_id: sid, prompt, transcript_path: transcript, permission_mode: 'default' });
        },
        tool(sid, tool_name) { return this.hook(['pre-tool-use', '--gate', 'gate'], { session_id: sid, tool_name, tool_input: {}, tool_use_id: 't1' }); },
        learnctl: (...args) => node([path.join(root, 'dist', 'learnctl.js'), ...args], { LEARN_HOME: home }),
        start(sid) { return JSON.parse(this.learnctl('learn', 'start', '--session', sid, '--upstream', MOCK, '--json').out.trim()); },
      };
    },
    q(sql, ...p) {
      const db = new DatabaseSync(path.join(home, 'state.db'), { readOnly: true });
      try { return db.prepare(sql).all(...p); } finally { db.close(); }
    },
    setting(key) { return JSON.parse(this.q('SELECT value FROM settings WHERE key = ?', key)[0].value); },
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

const LEARN = '/leetcode-learn:learn';
const TUTOR = 'mcp__plugin_leetcode-learn_tutor__session_plan';
const told = (r) => {
  assert.match(r?.systemMessage ?? '', /was updated, so learn mode is no longer on .*\/clear.*已更新.*\/clear/s);
  assert.match(r.hookSpecificOutput.additionalContext, /learn mode is OFF/);
};
const openLaunches = (c) => c.q('SELECT session_id, plugin_version FROM launches WHERE closed_ms IS NULL').map((l) => `${l.session_id} ${l.plugin_version}`);

test('an update while learn mode is on: that conversation is told, its tutor tools are denied, and others hear nothing', () => {
  const c = computer();
  try {
    const old = c.install('7.0.0');
    const now = c.install('7.0.1');
    assert.match(old.prompt('s1', LEARN).systemMessage, /learn mode on/);
    assert.doesNotMatch(JSON.stringify(old.prompt('s1', 'hello', { replied: true })), /was updated/, 'nothing is said before the update');

    told(now.hook(['session-start'], { session_id: 's1', source: 'resume' }));
    told(now.prompt('s1', 'go on', { replied: true }));
    assert.equal(now.tool('s1', TUTOR).hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(now.tool('s1', 'Bash'), null, 'learn mode is off: other tools are free');
    assert.equal(now.hook(['stop'], { session_id: 's1' }), null);
    assert.equal(now.prompt('s2', 'hello'), null, 'another conversation hears nothing');
    assert.equal(now.hook(['session-start'], { session_id: 's2', source: 'startup' }), null);

    // Typed again there, learn mode does not claim to be on already.
    const again = JSON.stringify(now.prompt('s1', LEARN, { replied: true }));
    assert.doesNotMatch(again, /already on/);
    assert.match(again, /\/clear/);

    // /clear ends the old launch; the next conversation starts under the new version.
    now.hook(['session-end'], { session_id: 's1', reason: 'clear' });
    assert.deepEqual(openLaunches(c), []);
    assert.equal(now.prompt('s1', 'hello', { replied: true }), null, 'over: nothing more is said');
    assert.match(now.prompt('s3', LEARN).systemMessage, /learn mode on/);
    assert.deepEqual(openLaunches(c), ['s3 7.0.1']);
  } finally { c.cleanup(); }
});

test('an update in place, as with a marketplace folder, is noticed by the version alone', () => {
  const c = computer();
  try {
    const it = c.install('7.0.0', { folder: 'market' });
    it.prompt('s1', LEARN);
    editJson(path.join(it.root, '.claude-plugin', 'plugin.json'), (d) => { d.version = '7.0.1'; });
    told(it.prompt('s1', 'go on', { replied: true }));
    assert.equal(it.tool('s1', TUTOR).hookSpecificOutput.permissionDecision, 'deny');
    assert.match(it.prompt('s2', LEARN).systemMessage, /learn mode on/);
  } finally { c.cleanup(); }
});

test('learn typed again before Claude replied: learn mode starts under the new version, with one launch', () => {
  const c = computer();
  try {
    const old = c.install('7.0.0');
    const now = c.install('7.0.1');
    old.prompt('s1', LEARN);
    assert.match(now.prompt('s1', LEARN).systemMessage, /learn mode on/);
    assert.deepEqual(openLaunches(c), ['s1 7.0.1']);
    assert.doesNotMatch(JSON.stringify(now.prompt('s1', 'hello')), /was updated/);
  } finally { c.cleanup(); }
});

test('a second copy of the same version is not an update, unless the folder of the first is gone', () => {
  const c = computer();
  try {
    const one = c.install('7.0.0', { folder: 'one' });
    const two = c.install('7.0.0', { folder: 'two' });
    one.prompt('s1', LEARN);
    assert.equal(two.prompt('s1', 'hello', { replied: true }), null);
    assert.equal(two.tool('s1', TUTOR).hookSpecificOutput.permissionDecision, 'deny', 'INV-21 holds either way');
    rmSync(one.root, { recursive: true });
    told(two.prompt('s1', 'hello', { replied: true }));
  } finally { c.cleanup(); }
});

/** A release that changes the built-in core; `reviewed`: with a review that covers the new file. */
const newCore = (reviewed) => (root) => {
  const file = path.join(root, 'catalog', 'cores', `${CORE}.json`);
  editJson(file, (d) => { d.skills = d.skills.slice().reverse(); });
  if (!reviewed) return;
  // The review's digests, computed by the release's own code.
  const code = `const c = await import(${JSON.stringify(pathToFileURL(path.join(root, 'dist', 'lib', 'learnctl', 'core.js')).href)});
    const { db } = c.catalogDb(); const rec = c.readCore('${CORE}'); console.log(c.rowsDigest(db, rec, c.validateCore(db, rec.core), { contracts: c.referenceContracts() }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  editJson(path.join(root, 'catalog', 'cores', 'reviews', `${CORE}.json`), (d) => { d.core_sha256 = sha256(readFileSync(file)); d.rows_sha256 = r.stdout.trim(); });
};
const coreSha = (v) => sha256(readFileSync(path.join(v.root, 'catalog', 'cores', `${CORE}.json`)));

test('a release with a changed built-in core: learn start and study go on with the new file and record it', () => {
  const c = computer();
  try {
    const old = c.install('7.0.0');
    const now = c.install('7.0.1', { change: newCore(true) });
    assert.equal(old.start('s1').ok, true);
    old.learnctl('learn', 'stop', '--session', 's1');
    const goal = c.setting('goal_skills');

    const r = now.start('s2');
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.notes.filter((n) => /built-in core .* has a new version/.test(n)).length, 1);
    assert.deepEqual(c.setting('core'), { id: CORE, sha256: coreSha(now) });
    assert.deepEqual(c.setting('goal_skills'), goal.slice().reverse(), 'the other settings of the core follow');
    const [e] = c.q(`SELECT actor, capture FROM events WHERE type = 'settings_changed' AND json_extract(payload, '$.key') = 'core' ORDER BY event_id DESC LIMIT 1`);
    assert.deepEqual({ ...e }, { actor: 'harness', capture: 'computed' }, 'recorded as the program\'s change, not the learner\'s');
    now.learnctl('learn', 'stop', '--session', 's2');
    assert.ok(!now.start('s3').notes.some((n) => /new version/.test(n)), 'said once');
    now.learnctl('learn', 'stop', '--session', 's3');

    const next = c.install('7.0.2'); // the first file again: for this home a changed one
    const study = next.learnctl('study', '--dry-run');
    assert.equal(study.code, 0, study.err);
    assert.deepEqual(c.setting('core'), { id: CORE, sha256: coreSha(next) });
  } finally { c.cleanup(); }
});

test('a changed core that no review covers is refused, and another core is never replaced', () => {
  const c = computer();
  try {
    const old = c.install('7.0.0');
    const bad = c.install('7.0.1', { change: newCore(false) });
    old.start('s1');
    old.learnctl('learn', 'stop', '--session', 's1');
    const before = c.setting('core');
    const r = bad.start('s2');
    assert.equal(r.ok, false);
    assert.match(r.reason, /model review does not cover/);
    assert.deepEqual(c.setting('core'), before);

    // The learner chose a core that this release does not ship.
    const own = { id: 'my-core', sha256: 'a'.repeat(64) };
    const ctx = makeCtx({ home: c.home });
    appendEvent(ctx.db, ctx, { type: 'settings_changed', actor: 'learner', source: SRC.learnctl, capture: 'observed', attested: 1, payload: { key: 'core', value: own } });
    ctx.close();
    const good = c.install('7.0.2', { change: newCore(true) });
    assert.equal(good.start('s3').ok, false);
    assert.deepEqual(c.setting('core'), own);
  } finally { c.cleanup(); }
});

test('the installed catalog is the one installed last, also when the clock was set back in between', () => {
  const c = computer();
  try {
    const old = c.install('7.0.0');
    old.start('s1');
    old.learnctl('learn', 'stop', '--session', 's1');
    const db = new DatabaseSync(path.join(c.home, 'state.db'));
    try {
      const first = catalogStatus(db).catalog_version;
      db.prepare('UPDATE catalog_versions SET loaded_at_ms = loaded_at_ms + 86400000').run(); // loaded while the clock was a day ahead
      const now = c.install('7.0.1', { change: newCore(true) });
      const r = now.start('s2');
      assert.equal(r.ok, true, r.reason);
      assert.notEqual(catalogStatus(db).catalog_version, first);
      assert.equal(catalogStatus(db).catalog_version, db.prepare("SELECT value FROM meta WHERE key = 'catalog_version'").get().value);
    } finally { db.close(); }
  } finally { c.cleanup(); }
});

test('skills status after an update names the earlier version; changed skills of the same version stay DRIFT', () => {
  const c = computer();
  const change = (root) => {
    const f = path.join(root, 'skills', 'tutor-session', 'SKILL.md');
    const text = readFileSync(f, 'utf8');
    const at = text.indexOf('\n', text.indexOf('protected:'));
    assert.ok(at > 0, 'the skill has a protected block');
    writeFileSync(f, `${text.slice(0, at)}\nAn earlier wording.${text.slice(at)}`);
  };
  try {
    const old = c.install('7.0.0', { change });
    const now = c.install('7.0.1');
    old.start('s1');
    assert.equal(old.learnctl('skills', 'status').code, 1);
    const r = now.learnctl('skills', 'status');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /the last session used leetcode-learn 7\.0\.0, and this is 7\.0\.1/);
    assert.doesNotMatch(r.out, /DRIFT/);

    const same = c.install('7.0.0', { folder: 'clean' }).learnctl('skills', 'status');
    assert.equal(same.code, 1);
    assert.match(same.out, /^DRIFT newest launch copy/m);
  } finally { c.cleanup(); }
});

test('the scheduler entry names a file in the learner home that follows the plugin', () => {
  const c = computer();
  try {
    const old = c.install('7.0.0');
    const tick = path.join(c.home, 'tick.mjs');
    const r = old.learnctl('init', '--upstream', MOCK);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes(tick), 'init suggests the file in the learner home');
    assert.ok(!r.out.slice(r.out.indexOf('Suggested')).includes(old.root), 'and nothing in the folder of this version');
    const run = () => c.node([tick], {});
    assert.equal(run().code, 0, run().err);
    assert.match(run().out, /Due now/);

    const now = c.install('7.0.1');
    rmSync(old.root, { recursive: true });
    assert.equal(run().code, 1);
    assert.match(run().err, /Start learn mode once/);
    assert.equal(now.start('s1').ok, true);
    const after = run();
    assert.equal(after.code, 0, after.err);
    assert.match(after.out, /Due now/);
    assert.ok(existsSync(tick));
  } finally { c.cleanup(); }
});
