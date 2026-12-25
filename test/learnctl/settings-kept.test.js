// config.json: a run changes only the settings it is about.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, cpSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { sandbox, initHome, MOCK, ROOT } from './helpers.js';
import { upstreamHash } from '../../dist/lib/integrity.js';

const cfgOf = (sb) => JSON.parse(readFileSync(path.join(sb.home, 'config.json'), 'utf8'));
const add = (sb, o) => writeFileSync(path.join(sb.home, 'config.json'), JSON.stringify({ ...cfgOf(sb), ...o }));
/** Another build of the server, as after a change of the plugin's option. */
function server(sb, name) {
  const file = path.join(sb.dir, name, 'build', 'index.js');
  mkdirSync(path.dirname(file), { recursive: true });
  copyFileSync(MOCK, file);
  return file;
}

test('init keeps every setting it does not set, unknown keys too', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    add(sb, { leak_judge: false, later_setting: [1, { a: 2 }] });
    assert.equal(sb.run(['init', '--site', 'cn', '--upstream', MOCK]).code, 0);
    assert.deepEqual(cfgOf(sb), { site: 'cn', lang: 'python3', premium: false, upstream_entry: MOCK, upstream_sha256: upstreamHash(MOCK), leak_judge: false, later_setting: [1, { a: 2 }] });
  } finally { sb.cleanup(); }
});

test('a plain init keeps the chosen server', () => {
  const sb = sandbox();
  try {
    const own = server(sb, 'my server');
    assert.equal(sb.run(['init', '--upstream', own]).code, 0);
    assert.equal(sb.run(['init', '--lang', 'cpp']).code, 0);
    assert.equal(cfgOf(sb).upstream_entry, own);
    assert.equal(cfgOf(sb).lang, 'cpp');
  } finally { sb.cleanup(); }
});

test('learn mode keeps leak_judge and unknown keys when the site, language, Premium or server changes', () => {
  const sb = sandbox();
  try {
    let n = 0;
    const start = (...flags) => {
      const r = JSON.parse(sb.run(['learn', 'start', '--session', `s${++n}`, '--json', ...flags]).out.trim());
      assert.equal(r.ok, true, JSON.stringify(r));
      sb.run(['learn', 'stop', '--session', `s${n}`]);
    };
    start('--upstream', MOCK);
    add(sb, { leak_judge: false, later_setting: 'x' });
    const other = server(sb, 'other');
    for (const [flags, key, value] of [
      [['--upstream', MOCK, '--site', 'cn'], 'site', 'cn'],
      [['--upstream', MOCK, '--site', 'cn', '--lang', 'java'], 'lang', 'java'],
      [['--upstream', MOCK, '--premium'], 'premium', true],
      [['--upstream', other], 'upstream_entry', other],
    ]) {
      start(...flags);
      const c = cfgOf(sb);
      assert.equal(c[key], value);
      assert.equal(c.leak_judge, false, `after a changed ${key}`);
      assert.equal(c.later_setting, 'x');
    }
  } finally { sb.cleanup(); }
});

test('a plain init keeps the learner\'s own server when the plugin folder ships one, and follows a shipped one to this version', () => {
  const sb = sandbox();
  try {
    const plugin = (name) => {
      const root = path.join(sb.dir, name);
      for (const f of ['.claude-plugin', 'dist', 'hooks', 'skills', 'server', 'catalog']) cpSync(path.join(ROOT, f), path.join(root, f), { recursive: true });
      const entry = path.join(root, 'upstream', 'leetcode', 'build', 'index.js');
      mkdirSync(path.dirname(entry), { recursive: true });
      copyFileSync(MOCK, entry);
      const init = (...args) => { const r = spawnSync(process.execPath, [path.join(root, 'dist', 'learnctl.js'), 'init', ...args], { env: sb.env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
      return { entry, init };
    };
    const [one, two] = [plugin('1'), plugin('2')];
    one.init();
    assert.equal(cfgOf(sb).upstream_entry, realpathSync(one.entry));
    two.init();
    assert.equal(cfgOf(sb).upstream_entry, realpathSync(two.entry));
    const own = server(sb, 'own');
    two.init('--upstream', own);
    two.init('--lang', 'cpp');
    assert.equal(cfgOf(sb).upstream_entry, own);
  } finally { sb.cleanup(); }
});
