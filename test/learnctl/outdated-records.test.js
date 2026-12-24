// Records that another version of the plugin built: computed again once, by learnctl or the tutor, and never at the
// price of a home that cannot be opened (projector.js rebuildIfOutdated).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox, initHome, ROOT, MOCK } from './helpers.js';
import { makeCtx } from '../../dist/lib/session.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { derivedChecksum, outdated, rebuildFailure, PROJECTOR_VERSION } from '../../dist/lib/projector.js';
import { pluginVersion } from '../../dist/lib/paths.js';

const T = Date.now();

/** Run fn on the home's database, opened directly. */
function sql(home, fn) {
  const db = new DatabaseSync(path.join(home, 'state.db'));
  try { return fn(db); } finally { db.close(); }
}
const builtBy = (home) => sql(home, (db) => db.prepare('SELECT projector_version AS v FROM projection_state').get().v);
const setting = (ctx, key, value) => appendEvent(ctx.db, ctx, { type: 'settings_changed', actor: 'learner', source: SRC.learnctl, capture: 'observed', attested: 1, payload: { key, value } });

/** A home whose records an earlier version built: one row differs from what a replay gives. */
function oldHome({ broken = false } = {}) {
  const sb = sandbox();
  initHome(sb);
  sql(sb.home, (db) => {
    db.exec(`INSERT INTO settings (key, value) VALUES ('from_the_old_version', '1'); UPDATE projection_state SET projector_version = '0.1.0'`);
    // An event that today's projector cannot handle.
    if (broken) db.prepare(`INSERT INTO events (event_uuid, ts_ms, type, actor, source, capture, attested, payload_v, payload) VALUES ('bad', ?, 'settings_changed', 'learner', 'learnctl/0.0.9', 'observed', 1, 1, '{}')`).run(Date.now());
  });
  return sb;
}
/** Open the home as learnctl and the tutor do; what the opening found. */
function open(home, o = {}) {
  const ctx = makeCtx({ home, now: () => T, ...o });
  try {
    return { error: ctx.rebuildError, old: Boolean(ctx.db.prepare(`SELECT 1 FROM settings WHERE key = 'from_the_old_version'`).get()), outdated: outdated(ctx.db), failure: rebuildFailure(ctx.db), sum: derivedChecksum(ctx.db) };
  } finally { ctx.close(); }
}

test('a replay that fails leaves the old records in use, is tried once per plugin version, and doctor says why', () => {
  const sb = oldHome({ broken: true });
  try {
    const before = open(sb.home, { replay: false });
    const first = open(sb.home);
    assert.match(first.error, /^event \d+ \(settings_changed\): /);
    assert.deepEqual(first.failure, { version: pluginVersion(), reason: first.error, at_ms: T });
    assert.deepEqual([first.old, first.outdated, first.sum], [true, true, before.sum], 'the old records are untouched');

    // Not tried again, also after new events; those are applied to the old records.
    const again = open(sb.home, { now: () => T + 1000 });
    assert.deepEqual([again.error, again.failure.at_ms], [null, T]);
    const ctx = makeCtx({ home: sb.home }); // the real clock: T is older than the events by now
    setting(ctx, 'daily_goal', 3);
    assert.equal(ctx.db.prepare(`SELECT value FROM settings WHERE key = 'daily_goal'`).get().value, '3');
    ctx.close();
    const later = open(sb.home, { now: () => T + 3000 });
    assert.deepEqual([later.error, later.outdated, later.failure.at_ms], [null, true, T]);

    const d = sb.run(['doctor']);
    assert.equal(d.code, 1);
    assert.match(d.out, /^FAIL {2}replay: .*could not be computed again after an update.*event \d+ \(settings_changed\).*run learnctl rebuild/m);
    const v = sb.run(['verify']);
    assert.equal(v.code, 1);
    assert.match(v.out, /could not be computed again/);
    assert.doesNotMatch(v.out, /projector bug/);
    assert.equal(sb.run(['due']).code, 0, 'the other commands work');

    // learnctl rebuild always tries.
    const r = sb.run(['rebuild']);
    assert.equal(r.code, 1);
    assert.match(r.err, /could not be replayed: event \d+ \(settings_changed\)[\s\S]*Nothing was changed/);

    // Learn start works, and tells the learner once.
    const start = (sid) => { const s = sb.run(['learn', 'start', '--session', sid, '--simulation', '--json']); assert.equal(s.code, 0, s.err + s.out); return JSON.parse(s.out.trim()); };
    assert.equal(start('s1').notes.filter((n) => /could not be computed again/.test(n)).length, 1);
    assert.equal(sb.run(['learn', 'stop', '--session', 's1']).code, 0);
    assert.equal(start('s2').notes.filter((n) => /could not be computed again/.test(n)).length, 0);

    // Another plugin version tries again.
    sql(sb.home, (db) => db.exec(`UPDATE meta SET value = json_set(value, '$.version', '0.0.1') WHERE key = 'rebuild_failed'`));
    assert.match(open(sb.home).error, /settings_changed/);

    // When the replay works again, learnctl rebuild ends it.
    sql(sb.home, (db) => db.exec(`DROP TRIGGER events_no_delete; DELETE FROM events WHERE event_uuid = 'bad'`));
    assert.equal(open(sb.home).old, true, 'still not by itself');
    assert.equal(sb.run(['rebuild']).code, 0);
    const fixed = open(sb.home);
    assert.deepEqual([fixed.old, fixed.outdated, fixed.failure], [false, false, null]);
    assert.match(sb.run(['doctor']).out, /^PASS {2}replay: /m);
  } finally { sb.cleanup(); }
});

test('init, a new catalog and changed options go through when the log cannot be replayed; the old records stay', () => {
  const sb = oldHome({ broken: true });
  try {
    const before = open(sb.home, { replay: false });
    const kept = (what) => {
      const now = open(sb.home, { replay: false });
      assert.deepEqual([now.old, now.outdated, now.sum], [true, true, before.sum], what);
      assert.match(now.failure.reason, /^event \d+ \(settings_changed\)/, what);
    };
    for (const args of [['init', '--upstream', MOCK], ['catalog', 'build']]) {
      sql(sb.home, (db) => db.exec("UPDATE meta SET value = 'another' WHERE key = 'catalog_version'"));
      const r = sb.run(args);
      assert.equal(r.code, 0, r.err);
      assert.match(r.err, /could not be computed again.*learnctl doctor/);
      kept(args.join(' '));
    }
    assert.match(sb.run(['catalog', 'build']).out, /projections kept/);
    // Learn start runs init when the plugin options have changed.
    const start = sb.run(['learn', 'start', '--session', 's1', '--upstream', MOCK, '--site', 'cn', '--json']);
    const r = JSON.parse(start.out.trim());
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.notes.filter((n) => /could not be computed again/.test(n)).length, 1);
    assert.equal(JSON.parse(readFileSync(path.join(sb.home, 'config.json'), 'utf8')).site, 'cn');
    // Told once, also after the next init meets the same failure.
    assert.equal(sb.run(['learn', 'stop', '--session', 's1']).code, 0);
    const again = JSON.parse(sb.run(['learn', 'start', '--session', 's2', '--upstream', MOCK, '--site', 'global', '--json']).out.trim());
    assert.deepEqual([again.ok, again.notes.filter((n) => /could not be computed again/.test(n)).length], [true, 0]);
  } finally { sb.cleanup(); }
});

test('while another process writes, opening does not wait and nothing counts as a failure', () => {
  const sb = oldHome();
  const other = new DatabaseSync(path.join(sb.home, 'state.db'));
  try {
    other.exec('BEGIN IMMEDIATE');
    const t = performance.now();
    const r = open(sb.home);
    assert.ok(performance.now() - t < 1500, 'less than the busy timeout');
    assert.deepEqual([r.error, r.old, r.failure], [null, true, null]);
    other.exec('COMMIT');
    assert.deepEqual([open(sb.home).old, builtBy(sb.home)], [false, PROJECTOR_VERSION], 'the next opening does it');
    const ctx = makeCtx({ home: sb.home });
    assert.equal(ctx.db.prepare('PRAGMA busy_timeout').get().timeout, 2000);
    ctx.close();
  } finally { other.close(); sb.cleanup(); }
});

test('hooks and readers leave old records alone; an event applied to them does not make them look current', () => {
  const sb = oldHome();
  try {
    const hook = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'hook.js'), 'session-start'], { env: sb.env, input: JSON.stringify({ session_id: 's', source: 'startup' }), encoding: 'utf8' });
    assert.equal(hook.status, 0, hook.stderr);
    assert.equal(open(sb.home, { readOnly: true }).old, true);
    assert.equal(builtBy(sb.home), '0.1.0');
    const ctx = makeCtx({ home: sb.home, replay: false }); // as a hook opens it
    setting(ctx, 'daily_goal', 3);
    ctx.close();
    assert.equal(builtBy(sb.home), 'mixed');
    assert.deepEqual([open(sb.home).old, builtBy(sb.home)], [false, PROJECTOR_VERSION]);
    // The earlier version writes once more and stamps its own number: the next opening replays again.
    sql(sb.home, (db) => db.exec(`UPDATE projection_state SET projector_version = '0.1.0'`));
    open(sb.home);
    assert.equal(builtBy(sb.home), PROJECTOR_VERSION);
  } finally { sb.cleanup(); }
});

test('before the first opening after an update, verify and doctor name the earlier version, not a projector bug', () => {
  const sb = oldHome();
  try {
    const v = sb.run(['verify']);
    assert.equal(v.code, 0, v.out + v.err);
    assert.match(v.out, /built by an earlier version.*learnctl rebuild/);
    assert.doesNotMatch(v.out, /MISMATCH|projector bug/);
    const d = sb.run(['doctor']);
    assert.equal(d.code, 0, d.out);
    assert.match(d.out, /^WARN {2}replay: the records were built by an earlier version/m);
    assert.equal(sb.run(['due']).code, 0);
    assert.match(sb.run(['verify']).out, /verify: OK/);

    // The same difference in records that this version built is one.
    sql(sb.home, (db) => db.exec(`INSERT INTO settings (key, value) VALUES ('stray', '1')`));
    const bug = sb.run(['verify']);
    assert.equal(bug.code, 1);
    assert.match(bug.out, /MISMATCH.*projector bug/);
    assert.match(sb.run(['doctor']).out, /^FAIL {2}replay: live/m);
  } finally { sb.cleanup(); }
});
