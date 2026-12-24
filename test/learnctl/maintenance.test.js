import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox, initHome } from './helpers.js';
import { makeCtx } from '../../dist/lib/session.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { findPython } from '../../dist/lib/attribution.js';

const q = (home, sql, ...p) => {
  const db = new DatabaseSync(path.join(home, 'state.db'), { readOnly: true });
  try { return db.prepare(sql).all(...p); } finally { db.close(); }
};

/** A launch bound to a session with one open solve episode, written the way the hooks and tutor write it. */
function scriptEpisode(home, { closeLaunch = true, expired = false } = {}) {
  const ctx = makeCtx({ home });
  try {
    const now = Date.now();
    const sid = 'sess-' + Math.random().toString(16).slice(2, 10);
    const launchId = 'launch-' + sid;
    ctx.db.prepare(`INSERT INTO launches (launch_id, created_ms, agent, model_id, plugin_version, skill_tree_hash, session_id, plugin_root, expires_ms, closed_ms, simulation)
                    VALUES (?, ?, 'claude-code', 'm', '0.1.0', 'h', ?, ?, ?, ?, 1)`)
      .run(launchId, now - 1000, sid, path.join(home, 'run', launchId, 'plugin'), expired ? now - 10 : now + 3600_000, closeLaunch ? now - 5 : null);
    appendEvent(ctx.db, ctx, { type: 'session_started', actor: 'hook', source: 'hook:SessionStart/0.1.0', capture: 'observed', session_id: sid, attested: 1,
      payload: { agent: 'claude-code', launch_id: launchId, source: 'startup', enforcement: 'full' } });
    appendEvent(ctx.db, ctx, { type: 'episode_started', actor: 'harness', source: SRC.tutor, capture: 'computed', session_id: sid, episode_id: 'ep-' + sid,
      item_slug: 'two-sum', attested: 1,
      payload: { mode: 'acquisition', format: 'solve', slug: 'two-sum', sanitized: false, labels_shown: true, time_box_s: 1200, lang: 'python3', simulation: true } });
    return { sid, launchId, episodeId: 'ep-' + sid };
  } finally {
    ctx.close();
  }
}

test('finalize closes an open episode of a finished launch, writes session_ended, and is idempotent', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const live = scriptEpisode(sb.home, { closeLaunch: false });
    const done = scriptEpisode(sb.home, { closeLaunch: true });
    const expired = scriptEpisode(sb.home, { closeLaunch: false, expired: true });

    const r = sb.run(['finalize', '--sweep']);
    assert.equal(r.code, 0, r.err);
    const phase = (e) => q(sb.home, 'SELECT phase FROM episodes WHERE episode_id = ?', e)[0].phase;
    assert.equal(phase(done.episodeId), 'ABANDONED');
    assert.equal(phase(expired.episodeId), 'ABANDONED');
    assert.equal(phase(live.episodeId), 'PRESENTED', 'a running launch is left alone');
    const closes = () => q(sb.home, `SELECT session_id, source, json_extract(payload, '$.by') AS by FROM events WHERE type = 'episode_closed'`);
    assert.equal(closes().length, 2);
    assert.ok(closes().every((c) => c.source.startsWith('learnctl/') && c.by === 'finalize'));
    const ended = () => q(sb.home, `SELECT session_id, source FROM events WHERE type = 'session_ended' ORDER BY session_id`);
    assert.deepEqual(ended().map((e) => e.session_id).sort(), [done.sid, expired.sid].sort());
    assert.ok(ended().every((e) => e.source.startsWith('learnctl/')));

    // idempotent
    const before = q(sb.home, 'SELECT COUNT(*) AS n FROM events')[0].n;
    const r2 = sb.run(['finalize', '--sweep']);
    assert.equal(r2.code, 0);
    assert.match(r2.out, /nothing to finalize/);
    assert.equal(sb.run(['finalize', '--session', done.sid]).code, 0);
    assert.equal(q(sb.home, 'SELECT COUNT(*) AS n FROM events')[0].n, before);

    // an explicit --session finalizes even a live launch's session; unknown sessions fail
    const r3 = sb.run(['finalize', '--session', live.sid]);
    assert.equal(r3.code, 0, r3.err);
    assert.equal(phase(live.episodeId), 'ABANDONED');
    assert.equal(sb.run(['finalize', '--session', live.sid]).code, 0);
    assert.equal(q(sb.home, `SELECT COUNT(*) AS n FROM events WHERE type = 'session_ended' AND session_id = ?`, live.sid)[0].n, 1);
    assert.equal(sb.run(['finalize', '--session', 'no-such-session']).code, 1);

    // projections still equal a replay
    assert.equal(sb.run(['verify']).code, 0);
  } finally {
    sb.cleanup();
  }
});

test('map writes a self-contained HTML file and records map_viewed', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const r = sb.run(['map']);
    assert.equal(r.code, 0, r.err);
    const file = r.out.trim();
    assert.equal(file, path.join(sb.home, 'map', 'index.html'));
    const html = readFileSync(file, 'utf8');
    assert.match(html, /^<!doctype html>/i);
    assert.doesNotMatch(html, /<script[^>]+src=/i);
    assert.doesNotMatch(html, /<link[^>]+href=/i);
    assert.doesNotMatch(html, /(src|href)\s*=\s*["']?https?:/i);
    assert.doesNotMatch(html, /@import|url\(\s*["']?https?:/i);
    const ev = q(sb.home, `SELECT source, actor, json_extract(payload, '$.view') AS view FROM events WHERE type = 'map_viewed'`);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].view, 'html');
    assert.ok(ev[0].source.startsWith('learnctl/'));

    const out = path.join(sb.dir, 'elsewhere', 'm.html');
    const r2 = sb.run(['map', '--out', out]);
    assert.equal(r2.code, 0, r2.err);
    assert.equal(r2.out.trim(), out);
    assert.ok(existsSync(out));
  } finally {
    sb.cleanup();
  }
});

test('rebuild and verify pass; backup keeps the newest 7', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    scriptEpisode(sb.home);
    assert.equal(sb.run(['rebuild']).code, 0);
    const v = sb.run(['verify']);
    assert.equal(v.code, 0, v.out + v.err);
    assert.match(v.out, /verify: OK/);
    const t0 = Date.parse('2026-11-01T00:00:00Z');
    for (let i = 0; i < 9; i++) {
      const b = sb.run(['backup'], { LEARNCTL_NOW_MS: String(t0 + i * 86_400_000) });
      assert.equal(b.code, 0, b.err);
    }
    const files = readdirSync(path.join(sb.home, 'backups')).sort();
    assert.equal(files.length, 7);
    assert.equal(files[0], 'state-20261103T000000Z.db');
    const db = new DatabaseSync(path.join(sb.home, 'backups', files[6]), { readOnly: true });
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM events').get().n > 0);
    db.close();
  } finally {
    sb.cleanup();
  }
});

test('doctor runs offline with no keychain cookie: WARN, not crash; reports other LeetCode servers by name only', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    writeFileSync(sb.env.LEARNCTL_CLAUDE_JSON, JSON.stringify({ mcpServers: { leetcode: { command: 'npx', env: { LEETCODE_SESSION: 'SECRET-VALUE' } } } }));
    const r = sb.run(['doctor']);
    assert.equal(r.code, 0, r.out + r.err);
    const lines = r.out.trim().split('\n');
    const line = (name) => lines.find((l) => l.includes(` ${name}: `)) || '';
    assert.match(line('cookie'), /^WARN/);
    assert.match(line('integrity'), /^PASS .*ok/);
    assert.match(line('replay'), /^PASS/);
    assert.match(line('catalog'), /^PASS .*reviewed cores: arrays-strings/);
    assert.equal(line('core'), '', 'no core chosen yet: no core line');
    assert.match(line('skills'), /^PASS/);
    assert.match(line('upstream'), /^PASS/);
    assert.match(line('hooks'), /^PASS/);
    assert.match(line('attestation'), /^PASS/);
    assert.match(line('node'), /^PASS/);
    assert.match(line('python3'), /^PASS/);
    assert.match(line('python'), /^(PASS|WARN) /);
    assert.match(line('claude'), /^WARN .*ENOENT/);
    assert.match(line('other servers'), /^WARN .*leetcode/);
    assert.doesNotMatch(r.out + r.err, /SECRET-VALUE/);
    for (const l of lines.slice(0, -1)) assert.match(l, /^(PASS|WARN|FAIL) {1,2}[a-z0-9 ]+: \S/);

    // attestation ratio below 1.0 is a WARN with its evidence (guard_denied is excluded)
    const ctx = makeCtx({ home: sb.home });
    const tev = (attested, type = 'model_call') => appendEvent(ctx.db, ctx, { type, actor: 'harness', source: SRC.tutor, capture: 'computed', session_id: 's', attested,
      payload: { purpose: 'test', model: 'none', tokens: {} } });
    tev(1);
    tev(0);
    tev(0, 'guard_denied');
    ctx.close();
    const r2 = sb.run(['doctor']);
    assert.equal(r2.code, 0);
    assert.match(r2.out, /^WARN  attestation: 1\/2 tutor events attested .*ratio 0\.500/m);

    // a damaged config is a FAIL and a non-zero exit
    writeFileSync(path.join(sb.home, 'config.json'), '{not json');
    const r3 = sb.run(['doctor']);
    assert.equal(r3.code, 1);
    assert.match(r3.out, /^FAIL  config:/m);
  } finally {
    sb.cleanup();
  }
});

test('doctor python line: the extractor interpreter is PASS at 3.10+, WARN when older, FAIL when it does not run (SEE-14)', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const fake = (name, version) => {
      const p = path.join(sb.dir, name);
      writeFileSync(p, `#!/bin/sh\necho ${version}\n`);
      chmodSync(p, 0o755);
      return p;
    };
    const line = (r) => r.out.split('\n').find((l) => l.includes(' python: ')) || '';
    const windows = process.platform === 'win32'; // no scripts to stand in for Python there: the real one
    const newer = windows ? findPython() : fake('py312', '3.12.4');
    let r = sb.run(['doctor'], { LEARNCTL_PYTHON: newer });
    assert.match(line(r), /^PASS  python: /);
    assert.ok(line(r).includes(`${newer} 3.1${windows ? '' : '2.4'}`), line(r));
    assert.match(line(r), /LEARNCTL_PYTHON/);

    if (!windows) {
      const older = fake('py39', '3.9.6');
      r = sb.run(['doctor'], { LEARNCTL_PYTHON: older });
      assert.equal(r.code, 0, 'a WARN does not fail doctor');
      assert.match(line(r), /^WARN  python: .*3\.9\.6.*older than 3\.10.*UNKNOWN.*LEARNCTL_PYTHON/);
    }

    r = sb.run(['doctor'], { LEARNCTL_PYTHON: path.join(sb.dir, 'no-such-python') });
    assert.equal(r.code, 1);
    assert.match(line(r), /^FAIL  python: .*no-such-python.*does not run/);
  } finally {
    sb.cleanup();
  }
});

test('due counts only; --notify is rate-limited to once per 12 h', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const now = Date.parse('2026-11-20T12:00:00Z');
    const db = new DatabaseSync(path.join(sb.home, 'state.db'));
    db.prepare(`INSERT INTO cards (slug, interval_days, last_review_ms, due_ms, last_outcome) VALUES ('two-sum', 2, ?, ?, 'timed_indep')`).run(now - 3 * 86_400_000, now - 86_400_000);
    db.close();
    const env = (ms) => ({ LEARNCTL_NOW_MS: String(ms) });
    const r = sb.run(['due'], env(now));
    assert.equal(r.code, 0);
    assert.equal(r.out.trim(), 'Due now: 1 re-test and 0 checks.');
    assert.doesNotMatch(r.out, /two-sum|Two Sum/);
    const n1 = sb.run(['due', '--notify'], env(now));
    assert.match(n1.out, /notification sent \(dry run: Due now: 1 re-test/);
    assert.doesNotMatch(n1.out, /two-sum|Two Sum/);
    const n2 = sb.run(['due', '--notify'], env(now + 3600_000));
    assert.match(n2.out, /rate-limited/);
    const n3 = sb.run(['due', '--notify'], env(now + 13 * 3600_000));
    assert.match(n3.out, /notification sent/);
    assert.ok(existsSync(path.join(sb.home, 'logs', 'notify-last')));
  } finally {
    sb.cleanup();
  }
});

test('tick runs due, the sweep and the weekly backup; status prints levels and due counts', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const s = scriptEpisode(sb.home);
    const r = sb.run(['tick']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Due now:/);
    assert.match(r.out, /swept 1 session/);
    assert.match(r.out, /backup: /);
    assert.equal(q(sb.home, 'SELECT phase FROM episodes WHERE episode_id = ?', s.episodeId)[0].phase, 'ABANDONED');
    const r2 = sb.run(['tick']);
    assert.match(r2.out, /newest is less than 7 days old/);
    assert.equal(readdirSync(path.join(sb.home, 'backups')).length, 1);
    const st = sb.run(['status']);
    assert.equal(st.code, 0);
    assert.match(st.out, /Skills: no evidence yet/);
    assert.match(st.out, /Due now: 0 re-tests and 0 checks/);
  } finally {
    sb.cleanup();
  }
});

test('auth check without a keychain cookie says "not signed in" and starts nothing; skills status passes', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const r = sb.run(['auth', 'check']);
    assert.equal(r.code, 1);
    assert.equal(r.out.trim(), 'not signed in');
    const s = sb.run(['skills', 'status']);
    assert.equal(s.code, 0, s.out);
    assert.match(s.out, /^OK/);
  } finally {
    sb.cleanup();
  }
});
