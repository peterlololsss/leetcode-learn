import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox, initHome, MOCK, ROOT } from './helpers.js';
import { COMMANDS } from '../../dist/lib/learnctl/args.js';
import { upstreamHash } from '../../dist/lib/integrity.js';

const q = (home, sql, ...p) => {
  const db = new DatabaseSync(path.join(home, 'state.db'), { readOnly: true });
  try { return db.prepare(sql).all(...p); } finally { db.close(); }
};

test('--help works for every command; usage errors exit 2', () => {
  const sb = sandbox();
  try {
    assert.equal(sb.run(['--help']).code, 0);
    assert.equal(sb.run([]).code, 0);
    for (const name of Object.keys(COMMANDS)) {
      const r = sb.run([...name.split(' '), '--help']);
      assert.equal(r.code, 0, name);
      assert.match(r.out, /usage: learnctl/, name);
    }
    assert.equal(sb.run(['bogus']).code, 2);
    assert.equal(sb.run(['catalog']).code, 2);
    assert.equal(sb.run(['due', '--loud']).code, 2);
    assert.equal(sb.run(['map', '--out']).code, 2);
    assert.equal(sb.run(['finalize', '--session', 'x', '--sweep']).code, 2);
    // nothing was created by help or usage errors
    assert.equal(existsSync(sb.home), false);
  } finally {
    sb.cleanup();
  }
});

test('commands other than init refuse a missing home; not-in-v1 commands exit 0', () => {
  const sb = sandbox();
  try {
    for (const c of [['due'], ['status'], ['map'], ['verify'], ['study', '--dry-run', '--simulation']]) {
      const r = sb.run(c);
      assert.equal(r.code, 1, c.join(' '));
      assert.match(r.err, /learnctl init/);
    }
    assert.equal(existsSync(sb.home), false);
    for (const c of [['skills', 'maintain'], ['skills', 'promote'], ['export'], ['purge', '--text']]) {
      const r = sb.run(c);
      assert.equal(r.code, 0, c.join(' '));
      assert.match(r.out, /not in v1/);
    }
  } finally {
    sb.cleanup();
  }
});

test('init without an upstream stops with a clear message and creates nothing', () => {
  const sb = sandbox();
  try {
    const r = sb.run(['init']);
    assert.equal(r.code, 1);
    assert.match(r.err, /No upstream LeetCode MCP server found/);
    assert.match(r.err, /--upstream/);
    assert.equal(existsSync(sb.home), false);
  } finally {
    sb.cleanup();
  }
});

test('init creates the home, the DB, the catalog and config.json; re-init is idempotent; ~/.claude.json is only read', () => {
  const sb = sandbox();
  try {
    const claudeJson = JSON.stringify({
      mcpServers: { leetcode: { command: 'npx', env: { LEETCODE_SESSION: 'SECRET-VALUE-1' } }, other: { command: 'x' } },
      projects: { '/p': { mcpServers: { 'my-LeetCode-cn': { command: 'y', env: { TOKEN: 'SECRET-VALUE-2' } } } } },
    });
    writeFileSync(sb.env.LEARNCTL_CLAUDE_JSON, claudeJson);
    const r = initHome(sb, ['--site', 'cn', '--premium']);
    for (const d of ['workspace', 'run', 'backups', 'logs', 'map']) assert.ok(existsSync(path.join(sb.home, d)), d);
    assert.ok(existsSync(path.join(sb.home, 'state.db')));
    const cfg = JSON.parse(readFileSync(path.join(sb.home, 'config.json'), 'utf8'));
    assert.deepEqual(Object.keys(cfg).sort(), ['lang', 'premium', 'site', 'upstream_entry', 'upstream_sha256']);
    assert.equal(cfg.site, 'cn');
    assert.equal(cfg.lang, 'python3');
    assert.equal(cfg.premium, true);
    assert.equal(cfg.upstream_entry, MOCK);
    assert.equal(cfg.upstream_sha256, upstreamHash(MOCK));

    // other LeetCode servers: names only, never env values; the file is untouched
    assert.match(r.out, /leetcode/);
    assert.match(r.out, /my-LeetCode-cn/);
    assert.doesNotMatch(r.out + r.err, /SECRET-VALUE/);
    assert.doesNotMatch(r.out, /\bother\b,/);
    assert.equal(readFileSync(sb.env.LEARNCTL_CLAUDE_JSON, 'utf8'), claudeJson);
    // a suggested scheduler entry is printed, not installed
    assert.match(r.out, /tick/);
    assert.equal(existsSync(path.join(sb.env.HOME, 'Library', 'LaunchAgents')), false);

    const settings = q(sb.home, `SELECT source, json_extract(payload, '$.key') AS k, json_extract(payload, '$.value') AS v FROM events WHERE type = 'settings_changed' ORDER BY event_id`);
    assert.deepEqual(settings.map((s) => s.k), ['site', 'lang', 'premium']);
    assert.ok(settings.every((s) => s.source.startsWith('learnctl/')));
    assert.equal(q(sb.home, 'SELECT COUNT(*) AS n FROM items')[0].n > 0, true);
    assert.equal(q(sb.home, `SELECT value FROM meta WHERE key = 'catalog_version'`).length, 1);

    // re-init keeps settings and writes no new settings events
    initHome(sb);
    const cfg2 = JSON.parse(readFileSync(path.join(sb.home, 'config.json'), 'utf8'));
    assert.equal(cfg2.site, 'cn');
    assert.equal(cfg2.premium, true);
    assert.equal(q(sb.home, `SELECT COUNT(*) AS n FROM events WHERE type = 'settings_changed'`)[0].n, 3);
    // a change is recorded
    initHome(sb, ['--no-premium']);
    assert.equal(q(sb.home, `SELECT COUNT(*) AS n FROM events WHERE type = 'settings_changed'`)[0].n, 4);
    assert.equal(q(sb.home, `SELECT value FROM settings WHERE key = 'premium'`)[0].value, 'false');

    assert.equal(sb.run(['init', '--upstream', MOCK, '--site', 'mars']).code, 2);
  } finally {
    sb.cleanup();
  }
});

test('catalog build validates, reinstalls and prints the validator summary', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const r = sb.run(['catalog', 'build']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /errors: 0, warnings: \d+/);
    assert.match(r.out, /unchanged/);
    // init installed the first version; an unchanged rebuild writes no new version event
    assert.equal(q(sb.home, `SELECT COUNT(*) AS n FROM events WHERE type = 'catalog_version_changed'`)[0].n, 1);
  } finally {
    sb.cleanup();
  }
});

test('catalog status reports what the shipped model reviews cover; core use records only which core', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const st = sb.run(['catalog', 'status']);
    assert.equal(st.code, 0, st.err);
    assert.match(st.out, /reviewed cores arrays-strings/);
    const core = JSON.parse(readFileSync(path.join(ROOT, 'catalog', 'cores', 'arrays-strings.json'), 'utf8'));
    const covered = core.items.length + (core.transfer_reserve || []).length;
    assert.match(st.out, new RegExp(`items reviewed ${covered}/\\d+`));
    assert.match(st.out, new RegExp(`templates reviewed ${core.templates.length}/\\d+`));
    assert.match(st.out, /edges live 12\/\d+/, 'model-proposed edges stay inert');
    assert.equal(q(sb.home, 'SELECT COUNT(*) AS n FROM items WHERE reviewed = 1')[0].n, covered);
    assert.ok(!existsSync(path.join(sb.home, 'catalog-audit.json')), 'no audit overlay');

    assert.equal(sb.run(['core', 'use']).code, 2, '--id required');
    assert.equal(sb.run(['core', 'use', '--id', 'no-such-core']).code, 1);
    assert.equal(sb.run(['catalog', 'audit']).code, 2, 'catalog audit is gone');
    assert.equal(sb.run(['core', 'apply', '--id', 'arrays-strings']).code, 2, 'core apply is gone');
    const r = sb.run(['core', 'use', '--id', 'arrays-strings']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Core arrays-strings in use/);
    assert.doesNotMatch(r.err, /refuses/);
    const set = Object.fromEntries(q(sb.home, `SELECT key, value FROM settings WHERE key IN ('core', 'goal_skills', 'rung1_hints')`).map((x) => [x.key, JSON.parse(x.value)]));
    assert.deepEqual(Object.keys(set.core).sort(), ['id', 'sha256']);
    assert.deepEqual(set.goal_skills, core.skills);
    assert.match(sb.run(['core', 'list']).out, /\[in use\]/);
    assert.match(sb.run(['core', 'list']).out, /covers the current rows/);
  } finally {
    sb.cleanup();
  }
});
