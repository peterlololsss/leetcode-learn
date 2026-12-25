// A shell inside Claude Code can hold the CLAUDE_PLUGIN_* variables of another plugin (one whose hook exports them). The
// record must never land in that plugin's folder, and its options are not this plugin's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { learnHome, learnHomes, realHomeOf, PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { ofOtherPlugin, pluginOptions, simulationOn } from '../../dist/lib/inSession.js';
import { claudeEnv } from '../../dist/lib/learnctl/launch.js';
import { sessionHome } from '../../dist/lib/session.js';

const DEFAULT = path.join(homedir(), '.leetcode-learn');
const THEIRS = ['/u/.claude/plugins/data/codex-openai-codex', '/u/.claude/plugins/data/codex-openai-codex/', '/u/.claude/plugins//data/my-leetcode-learn', '/u/.claude/plugins/data/leetcode',
  'C:\\Users\\u\\.claude\\plugins\\data\\codex-openai-codex', 'C:\\Users\\u\\.claude\\Plugins\\Data\\Codex\\', 'C:/Users/u/.claude/plugins\\data/codex'];
const OURS = ['/u/.claude/plugins/data/leetcode-learn-local', '/u/.claude/plugins/data/leetcode-learn', '/u/.claude/plugins/data/leetcode-learn-local/',
  'C:\\Users\\u\\.claude\\plugins\\data\\leetcode-learn-local', 'C:\\Users\\u\\.CLAUDE\\PLUGINS\\DATA\\LeetCode-Learn-Local', '/p/data', '/srv/plugins/data-of-mine/x', '/u/plugins/data/other/deeper'];

test("another plugin's data folder is as good as none; this plugin's own, or a folder elsewhere, is used", () => {
  for (const dir of THEIRS) {
    const env = { CLAUDE_PLUGIN_DATA: dir };
    assert.equal(learnHome(env), DEFAULT, dir);
    assert.equal(learnHome(env, { simulation: true }), path.join(DEFAULT, 'simulation'), dir);
    assert.deepEqual(learnHomes(env), [DEFAULT, path.join(DEFAULT, 'simulation')], dir);
    assert.equal(realHomeOf(path.join(DEFAULT, 'simulation'), env), DEFAULT, dir);
    assert.equal(sessionHome(env, null).home, DEFAULT, dir);
    assert.equal(learnHome({ ...env, LEARN_HOME: '/a/home' }), path.resolve('/a/home'), 'LEARN_HOME still wins');
  }
  for (const dir of OURS) assert.equal(learnHome({ CLAUDE_PLUGIN_DATA: dir }), path.resolve(dir), dir);
  for (const dir of ['', ' ', '${CLAUDE_PLUGIN_DATA}']) assert.equal(learnHome({ CLAUDE_PLUGIN_DATA: dir }), DEFAULT, JSON.stringify(dir));
});

test("another plugin's options are not this plugin's", () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-other-'));
  try {
    mkdirSync(path.join(dir, '.claude-plugin'));
    writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), '{"name":"codex"}');
    const options = { CLAUDE_PLUGIN_OPTION_SIMULATION: 'true', CLAUDE_PLUGIN_OPTION_SITE: 'cn', CLAUDE_PLUGIN_OPTION_UPSTREAM_ENTRY: '/x.js', CLAUDE_PLUGIN_OPTION_LANGUAGE: 'go', CLAUDE_PLUGIN_OPTION_PREMIUM: 'true' };
    const none = { upstream_entry: null, site: null, lang: null, premium: false, simulation: false };
    for (const env of [{ CLAUDE_PLUGIN_DATA: THEIRS[0] }, { CLAUDE_PLUGIN_ROOT: dir }, { CLAUDE_PLUGIN_DATA: THEIRS[0], CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }]) {
      assert.equal(ofOtherPlugin(env), true);
      assert.deepEqual(pluginOptions({ ...env, ...options }), none);
      assert.equal(learnHome({ ...env, ...options }), DEFAULT, 'and no simulation');
      assert.equal(simulationOn({ ...env, LEARN_SIMULATION: '1' }), true, 'our own variable still counts');
    }
    // The skills of this plugin pass its own folder and option, whatever else the shell holds.
    for (const env of [{ CLAUDE_PLUGIN_DATA: OURS[0], CLAUDE_PLUGIN_ROOT: dir }, { CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }, { CLAUDE_PLUGIN_ROOT: path.join(dir, 'gone') }, {}]) {
      assert.equal(ofOtherPlugin(env), false);
      assert.deepEqual(pluginOptions({ ...env, ...options }), { upstream_entry: '/x.js', site: 'cn', lang: 'go', premium: true, simulation: true });
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a strict session does not inherit CLAUDE_PLUGIN_* from the shell', () => {
  const env = claudeEnv({ PATH: '/bin', CLAUDE_PLUGIN_DATA: THEIRS[0], CLAUDE_PLUGIN_ROOT: '/x', CLAUDE_PLUGIN_OPTION_SIMULATION: 'true', CLAUDE_CONFIG_DIR: '/c' }, { home: '/h', launchId: 'l', site: 'global' });
  assert.deepEqual(env, { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', LEARN_HOME: '/h', LEARN_LAUNCH_ID: 'l', LEETCODE_SITE: 'global' });
});

test("a plain learnctl in another plugin's shell keeps its record in the learner's own folder", () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-other-'));
  try {
    const user = path.join(dir, 'user'), theirs = path.join(user, '.claude', 'plugins', 'data', 'codex-openai-codex');
    mkdirSync(theirs, { recursive: true });
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, HOME: user, USERPROFILE: user, LEARNCTL_NO_KEYCHAIN: '1', LEARNCTL_CLAUDE_JSON: path.join(dir, 'c.json'),
      CLAUDE_PLUGIN_DATA: theirs, CLAUDE_PLUGIN_OPTION_SIMULATION: 'true' };
    for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
    const learnctl = (...args) => spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'learnctl.js'), ...args], { env, encoding: 'utf8' });
    const r = learnctl('init', '--upstream', path.join(PLUGIN_ROOT, 'test', 'mock', 'leetcode-mock.js'));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    learnctl('status');
    assert.deepEqual(readdirSync(theirs), []);
    assert.deepEqual([existsSync(path.join(user, '.leetcode-learn', 'state.db')), existsSync(path.join(user, '.leetcode-learn', 'simulation'))], [true, false]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("status and doctor name a record in another plugin's folder, and touch nothing", () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-other-'));
  try {
    const user = path.join(dir, 'user'), data = path.join(user, '.claude', 'plugins', 'data');
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, HOME: user, USERPROFILE: user, LEARNCTL_NO_KEYCHAIN: '1', LEARNCTL_CLAUDE_JSON: path.join(dir, 'c.json'), LEARNCTL_CLAUDE_BIN: path.join(dir, 'none') };
    for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
    const learnctl = (args, more = {}) => { const r = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'learnctl.js'), ...args], { env: { ...env, ...more }, encoding: 'utf8' }); return r.stdout + r.stderr; };
    const theirs = path.join(data, 'codex-openai-codex'), renamed = path.join(data, 'lc-tutor-acme');
    const init = ['init', '--upstream', path.join(PLUGIN_ROOT, 'test', 'mock', 'leetcode-mock.js')];
    for (const home of [theirs, renamed]) learnctl(init, { LEARN_HOME: home });
    for (const other of ['some-plugin', 'leetcode-learn-local']) mkdirSync(path.join(data, other), { recursive: true });
    writeFileSync(path.join(data, 'some-plugin', 'state.db'), 'its own'); // no home of ours
    const looks = () => [theirs, renamed].map((d) => readdirSync(d).sort().map((f) => [f, statSync(path.join(d, f)).mtimeMs]));
    const before = looks();
    for (const more of [{}, { CLAUDE_PLUGIN_DATA: theirs }, { CLAUDE_PLUGIN_DATA: path.join(data, 'leetcode-learn-local') }]) {
      for (const command of ['status', 'doctor']) {
        const said = learnctl([command], more);
        for (const d of [theirs, renamed]) assert.ok(said.includes(d), `${command}: ${said}`);
        assert.match(said, /It was not opened or changed\. To use it, set LEARN_HOME to that folder/);
        assert.doesNotMatch(said, /learnctl init|some-plugin/, command);
      }
    }
    assert.deepEqual(looks(), before);
    assert.equal(existsSync(path.join(user, '.leetcode-learn')), false);
    learnctl(init);
    for (const command of ['status', 'doctor']) assert.ok(learnctl([command]).includes(theirs), command); // and beside a record of their own
    assert.doesNotMatch(learnctl(['status'], { LEARN_HOME: theirs }), /another plugin's folder/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
