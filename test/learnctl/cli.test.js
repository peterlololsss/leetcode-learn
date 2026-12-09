import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox, initHome, MOCK } from './helpers.js';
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

test('catalog audit updates the overlay, reinstalls, and changes the audited counts', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const before = sb.run(['catalog', 'status']);
    assert.match(before.out, /items audited 0\/\d+/);
    assert.match(before.out, /NOT audited/);
    const v0 = q(sb.home, `SELECT value FROM meta WHERE key = 'catalog_version'`)[0].value;

    assert.equal(sb.run(['catalog', 'audit', '--items', 'two-sum']).code, 2, 'auditor required');
    assert.equal(sb.run(['catalog', 'audit', '--auditor', 'A']).code, 2, 'nothing selected');
    assert.equal(sb.run(['catalog', 'audit', '--auditor', 'A', '--items', 'no-such-slug']).code, 2);
    assert.equal(sb.run(['catalog', 'audit', '--auditor', 'A', '--edges', 'requires:x:y']).code, 2);

    const edges = q(sb.home, 'SELECT type, from_kc, to_kc FROM kc_edge WHERE audited = 0 LIMIT 2');
    const edgeArg = edges.map((e) => `${e.type}:${e.from_kc}:${e.to_kc}`).join(',');
    const tpl = q(sb.home, 'SELECT template_id FROM check_template ORDER BY template_id LIMIT 1')[0].template_id;
    const r = sb.run(['catalog', 'audit', '--auditor', 'Test Auditor', '--items', 'two-sum,climbing-stairs', '--complete', '--edges', edgeArg, '--templates', tpl]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /WARNING: this records that Test Auditor reviewed/);

    const ov = JSON.parse(readFileSync(path.join(sb.home, 'catalog-audit.json'), 'utf8'));
    assert.equal(ov.auditor, 'Test Auditor');
    assert.equal(typeof ov.audited_ms, 'number');
    assert.equal(ov.catalog_audited, false);
    assert.deepEqual(ov.items['two-sum'], { audited: true, approaches_complete: true });
    assert.equal(ov.edges.length, 2);
    assert.deepEqual(Object.keys(ov.edges[0]).sort(), ['from', 'to', 'type']);
    assert.deepEqual(ov.templates, [tpl]);

    assert.equal(q(sb.home, 'SELECT COUNT(*) AS n FROM items WHERE audited = 1')[0].n, 2);
    assert.equal(q(sb.home, 'SELECT COUNT(*) AS n FROM items WHERE approaches_complete = 1')[0].n, 2);
    assert.equal(q(sb.home, 'SELECT COUNT(*) AS n FROM kc_edge WHERE audited = 1')[0].n, 2);
    const ch = q(sb.home, `SELECT json_extract(payload, '$.old_hash') AS o, json_extract(payload, '$.new_hash') AS n FROM events WHERE type = 'catalog_version_changed' ORDER BY event_id DESC LIMIT 1`)[0];
    assert.equal(ch.o, v0);
    assert.notEqual(ch.n, v0);

    // a second audit merges (no duplicate edges) and sets the catalog flag
    const r2 = sb.run(['catalog', 'audit', '--auditor', 'Test Auditor', '--items', 'two-sum', '--edges', edgeArg, '--catalog']);
    assert.equal(r2.code, 0, r2.err);
    const ov2 = JSON.parse(readFileSync(path.join(sb.home, 'catalog-audit.json'), 'utf8'));
    assert.equal(ov2.edges.length, 2);
    assert.equal(ov2.items['two-sum'].approaches_complete, true, 'an earlier --complete is kept');
    assert.equal(ov2.catalog_audited, true);
    const st = sb.run(['catalog', 'status']);
    assert.match(st.out, /audited by Test Auditor/);
    assert.match(st.out, /items audited 2\//);
    assert.match(st.out, /edges audited 2\//);
    assert.match(st.out, /templates audited 1\//);
  } finally {
    sb.cleanup();
  }
});
