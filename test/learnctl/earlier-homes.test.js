// Learner homes of earlier versions, brought to today's schema when learnctl or the tutor first opens them, and homes of
// later versions, which are left alone (dist/lib/upgrade.js). home-0.2.0.sql is a home that 0.2.0 wrote: five sessions
// with the built-in core, three finished solves, two re-tests on the calendar, and a problem left open after a failed submit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { sandbox, listFiles, LEARNCTL, MOCK, ROOT } from './helpers.js';
import { makeCtx } from '../../dist/lib/session.js';
import { HomeError, NewSchemaError, SCHEMA_VERSION } from '../../dist/lib/db.js';
import { rebuildFailure, PROJECTOR_VERSION } from '../../dist/lib/projector.js';

const SQL = readFileSync(path.join(ROOT, 'test', 'learnctl', 'home-0.2.0.sql'), 'utf8').replaceAll('\r\n', '\n');
const HOOK = path.join(ROOT, 'dist', 'hook.js');
const SOURCES = ['launches', 'hook_attestations', 'foreign_scan', 'reference_fp', 'leak_audit_state'];
const RECORDS = ['episodes', 'cards', 'node_evidence', 'item_exposure', 'skill_state', 'sessions', 'plan_items'];
const TOLD = /brought your learning record to this version/;

/** The SQL that turns the 0.2.0 home into one of the other earlier schemas. */
const SCHEMAS = {
  1: `DROP TABLE foreign_scan; DELETE FROM events WHERE type = 'foreign_context'; DELETE FROM event_types WHERE type = 'foreign_context';
      ALTER TABLE launches DROP COLUMN mode; ALTER TABLE hook_attestations DROP COLUMN launch_id; ALTER TABLE episodes DROP COLUMN launch_mode; PRAGMA user_version = 1`,
  2: `DROP TABLE foreign_scan; DELETE FROM events WHERE type = 'foreign_context'; DELETE FROM event_types WHERE type = 'foreign_context'; PRAGMA user_version = 2`,
  3: '',
  // 4 also has learner_choice; and here an event of a type that today's list does not have.
  4: `INSERT INTO event_types SELECT 'learner_choice', allowed_sources, evidence_class, 0, '' FROM event_types WHERE type = 'commitment';
      INSERT INTO event_types SELECT 'an_old_type', allowed_sources, evidence_class, 0, '' FROM event_types WHERE type = 'settings_changed';
      INSERT INTO events (event_uuid, ts_ms, type, actor, source, capture, attested, payload_v, payload)
        SELECT 'old', MAX(ts_ms), 'an_old_type', 'learner', 'learnctl/0.2.5', 'observed', 1, 1, '{}' FROM events;
      PRAGMA user_version = 4`,
};

function sql(home, fn) {
  const db = new DatabaseSync(path.join(home, 'state.db'));
  try { return fn(db); } finally { db.close(); }
}
/** Rows of a table as plain objects, in the order they were written. */
const rows = (db, table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((r) => ({ ...r }));
/** Only the columns that `like` has too. */
const common = (list, like) => list.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => like.length && k in like[0])));
const snapshot = (home) => sql(home, (db) => ({
  schema: db.prepare('PRAGMA user_version').get().user_version,
  ...Object.fromEntries(['events', 'meta', 'settings', ...RECORDS, ...SOURCES].filter((t) => db.prepare('SELECT 1 FROM sqlite_schema WHERE name = ?').get(t)).map((t) => [t, rows(db, t)])),
}));
const backups = (home) => readdirSync(path.join(home, 'backups'));

/** A sandbox whose learner home an earlier version wrote; `now` is one hour after its last event. */
function earlierHome({ schema = 3, change = '', text = SQL } = {}) {
  const sb = sandbox();
  mkdirSync(path.join(sb.home, 'workspace', 'ep_x'), { recursive: true });
  mkdirSync(path.join(sb.home, 'backups'));
  writeFileSync(path.join(sb.home, 'workspace', 'ep_x', 'solution.py'), '# mine\n');
  writeFileSync(path.join(sb.home, 'catalog-audit.json'), '{"items":{}}');
  sb.now = sql(sb.home, (db) => {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(text);
    const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'events_no_delete'").get().sql;
    db.exec(`DROP TRIGGER events_no_delete; ${SCHEMAS[schema]}; ${guard}; ${change}`);
    return db.prepare('SELECT MAX(ts_ms) AS t FROM events').get().t + 3600_000;
  });
  const { run } = sb;
  sb.run = (args, extra = {}) => run(args, { LEARNCTL_NOW_MS: String(sb.now), ...extra });
  sb.open = (o = {}) => makeCtx({ home: sb.home, now: () => sb.now, ...o });
  sb.learn = (args) => JSON.parse(sb.run(['learn', ...args, '--json']).out.trim());
  sb.hook = (args, input) => {
    const r = spawnSync(process.execPath, [HOOK, ...args], { env: sb.env, input: JSON.stringify({ tool_use_id: 't', ...input }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  return sb;
}

test('a list of LeetCode problems that an earlier version read, without dates, changes no solve, level or re-test', () => {
  const items = [['two-sum', 'SOLVED'], ['contains-duplicate', 'ATTEMPTED'], ['3sum', 'SOLVED'], ['valid-anagram', 'ATTEMPTED']]
    .map(([slug, status]) => ({ slug, status, num_submitted: 2, last_submitted_s: null }));
  const sb = earlierHome({ change: `INSERT INTO events (event_uuid, ts_ms, type, actor, source, capture, attested, payload_v, payload)
    SELECT 'list', MAX(ts_ms), 'history_imported', 'judge', 'tutor/0.2.0', 'observed', 1, 1, '${JSON.stringify({ items })}' FROM events` });
  try {
    const old = snapshot(sb.home);
    const ctx = sb.open();
    assert.equal(ctx.rebuildError, null);
    ctx.close();
    const now = snapshot(sb.home);
    for (const t of RECORDS.filter((x) => x !== 'item_exposure')) assert.deepEqual(now[t], old[t], t);
    const status = Object.fromEntries(now.item_exposure.map((r) => [r.slug, r.history_status]));
    for (const it of items) assert.equal(status[it.slug], it.status, it.slug);
    assert.match(sb.run(['verify']).out, /verify: OK/);
  } finally { sb.cleanup(); }
});

for (const schema of [1, 2, 3, 4]) {
  test(`a home of schema ${schema}: the log, settings and records are kept in today's schema`, () => {
    const sb = earlierHome({ schema });
    try {
      const old = snapshot(sb.home);
      assert.equal(old.schema, schema);
      const ctx = sb.open();
      const { upgraded } = ctx;
      assert.deepEqual([upgraded.from, upgraded.rebuildError, ctx.rebuildError], [schema, null, null]);
      assert.equal(ctx.learnerUuid, old.meta.find((m) => m.key === 'learner_uuid').value);
      assert.equal(ctx.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
      ctx.close();

      const now = snapshot(sb.home);
      assert.equal(now.schema, SCHEMA_VERSION);
      assert.deepEqual(now.events.slice(0, old.events.length), old.events, 'every event, unchanged and in order');
      assert.deepEqual(now.events.slice(old.events.length).map((e) => e.type), ['catalog_version_changed']);
      for (const key of ['learner_uuid', 'created_at_ms']) assert.deepEqual(now.meta.find((m) => m.key === key), old.meta.find((m) => m.key === key));
      for (const t of SOURCES.filter((s) => old[s])) {
        const left = ({ closed_ms, ...r }) => r;
        assert.deepEqual(common(now[t], old[t]).map(left), common(old[t], now[t]).map(left), t);
      }
      const value = (s, key) => JSON.parse(s.settings.find((r) => r.key === key).value);
      for (const key of ['core', 'goal_skills', 'rung1_hints', 'max_diagnostics_per_session', 'site', 'lang']) assert.deepEqual(value(now, key), value(old, key), key);
      // These solves mean the same by today's rules. (Without its foreign_context events the log of 1 and 2 differs.)
      if (schema >= 3) for (const t of RECORDS) assert.deepEqual(now[t], old[t], t);
      assert.deepEqual(now.cards.map((c) => c.slug), ['two-sum', 'contains-duplicate']);
      assert.equal(now.episodes.length, 4);

      // Learn mode of the earlier version ends; its problem waits for the next start.
      assert.equal(old.launches.filter((l) => l.closed_ms === null).length, 1);
      assert.ok(now.launches.every((l) => l.closed_ms !== null));

      // The file is as one that this version creates.
      const objects = (db) => db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((o) => ({ ...o }));
      const fresh = sandbox();
      makeCtx({ home: fresh.home }).close();
      assert.deepEqual(sql(sb.home, objects), sql(fresh.home, objects));
      fresh.cleanup();
      assert.equal(sql(sb.home, (db) => db.prepare('PRAGMA foreign_key_check').all().length), 0);
      assert.equal(sql(sb.home, (db) => db.prepare('SELECT projector_version AS v FROM projection_state').get().v), PROJECTOR_VERSION);
      assert.throws(() => sql(sb.home, (db) => db.exec('DELETE FROM events')), /append-only/);

      // The copy is the home as it was; files outside state.db are untouched; nothing is left to do.
      assert.deepEqual(backups(sb.home), [path.basename(upgraded.backup)]);
      const copy = new DatabaseSync(upgraded.backup, { readOnly: true });
      assert.deepEqual([copy.prepare('PRAGMA user_version').get().user_version, rows(copy, 'events')], [schema, old.events]);
      copy.close();
      assert.equal(readFileSync(path.join(sb.home, 'workspace', 'ep_x', 'solution.py'), 'utf8'), '# mine\n');
      assert.ok(listFiles(sb.home).includes('catalog-audit.json'));
      const again = sb.open();
      assert.equal(again.upgraded, null);
      again.close();
      assert.deepEqual(snapshot(sb.home), now);
      assert.match(sb.run(['verify']).out, /verify: OK/);
    } finally { sb.cleanup(); }
  });
}

test('learn start after an update: the open problem is closed, the learner is told once, and practice goes on', () => {
  const sb = earlierHome();
  try {
    const d = sb.run(['doctor']);
    assert.match(d.out, /^WARN {2}database: your learning record is from an earlier version.*It is kept/m);
    assert.equal(snapshot(sb.home).schema, 3, 'doctor changes nothing');

    const first = sb.learn(['start', '--session', 'n1', '--upstream', MOCK]);
    assert.equal(first.ok, true, first.reason);
    assert.ok(first.notes.some((n) => TOLD.test(n) && n.includes(path.join('backups', 'state-before-update-'))), first.notes.join('\n'));
    assert.ok(first.notes.some((n) => /closed the problem that an earlier session left open/.test(n)));
    assert.ok(!first.notes.some((n) => /built-in core/.test(n)), 'the core chosen with 0.2.0 is still chosen');
    const ep = snapshot(sb.home).episodes.at(-1);
    assert.deepEqual([ep.slug, ep.phase, ep.outcome], ['longest-substring-without-repeating-characters', 'ABANDONED', 'abandoned']);
    assert.equal(sb.learn(['stop', '--session', 'n1']).stopped, true);
    assert.ok(!sb.learn(['start', '--session', 'n2', '--upstream', MOCK]).notes.some((n) => TOLD.test(n)));

    // `learnctl backup` keeps its own number of copies and leaves this one.
    for (let i = 0; i < 9; i++) assert.equal(sb.run(['backup'], { LEARNCTL_NOW_MS: String(sb.now + i * 1000) }).code, 0);
    assert.equal(backups(sb.home).filter((f) => f.startsWith('state-before-update-')).length, 1);
    assert.equal(backups(sb.home).length, 8);
  } finally { sb.cleanup(); }
});

test('a home of 0.2.0 without a chosen core gets the built-in one at the next start', () => {
  const sb = earlierHome({ text: SQL.split('\n').filter((l) => !/^INSERT INTO "(events|settings)" .*\b(core|rung1_hints|goal_skills)\b/.test(l)).join('\n') });
  try {
    const r = sb.learn(['start', '--session', 'n1', '--upstream', MOCK]);
    assert.equal(r.ok, true, r.reason);
    assert.ok(r.notes.some((n) => /chose the built-in core "arrays-strings"/.test(n)));
  } finally { sb.cleanup(); }
});

test('learn stop in the conversation where 0.2.0 had learn mode on closes its problem', () => {
  const sb = earlierHome();
  try {
    const sid = snapshot(sb.home).launches.at(-1).session_id;
    const r = sb.learn(['stop', '--session', sid]);
    assert.deepEqual([r.stopped, r.closed_episodes], [true, 1]);
    assert.equal(sb.learn(['stop', '--session', sid]).stopped, false);
  } finally { sb.cleanup(); }
});

test('commands that only read bring the home up to date first, and say so on stderr', () => {
  for (const args of [['status'], ['report'], ['core', 'list'], ['catalog', 'status'], ['init', '--upstream', MOCK]]) {
    const sb = earlierHome();
    try {
      const r = sb.run(args);
      assert.equal(r.code, 0, `${args.join(' ')}: ${r.err}`);
      assert.match(r.err, TOLD);
      assert.doesNotMatch(r.out, TOLD);
      assert.equal(snapshot(sb.home).schema, SCHEMA_VERSION);
    } finally { sb.cleanup(); }
  }
});

for (const schema of [3, SCHEMA_VERSION + 1]) {
  test(`hooks change nothing in a home of schema ${schema}; only the conversation that had learn mode on hears of it`, () => {
    const sb = earlierHome({ change: `UPDATE launches SET expires_ms = ${Date.now() + 3600_000} WHERE closed_ms IS NULL; PRAGMA user_version = ${schema}` });
    try {
      const before = snapshot(sb.home);
      const sid = before.launches.at(-1).session_id;
      for (const [event, input] of [['session-start', { source: 'resume' }], ['user-prompt-submit', { prompt: 'a hint please' }]]) {
        const r = sb.hook([event], { session_id: sid, ...input });
        assert.match(r.systemMessage, /was updated[\s\S]*\/clear[\s\S]*已更新/);
        assert.match(r.hookSpecificOutput.additionalContext, /learn mode is OFF/);
        assert.equal(sb.hook([event], { session_id: 'other', ...input }), null);
      }
      const gate = (tool_name) => sb.hook(['pre-tool-use', '--gate', 'gate'], { session_id: sid, tool_name, tool_input: {} });
      assert.equal(gate('Bash'), null, "the user's own tools work");
      assert.equal(gate('mcp__plugin_leetcode-learn_tutor__submit').hookSpecificOutput.permissionDecision, 'deny');
      assert.equal(sb.hook(['pre-tool-use', '--gate', 'tutor-attest'], { session_id: sid, tool_name: 'mcp__plugin_leetcode-learn_tutor__submit', tool_input: {} }), null);
      assert.equal(sb.hook(['pre-tool-use', '--gate', 'upstream-direct'], { session_id: sid, tool_name: 'mcp__leetcode__submit_solution', tool_input: {} }), null);
      for (const event of ['stop', 'pre-compact', 'session-end']) assert.equal(sb.hook([event], { session_id: sid }), null, event);
      assert.deepEqual(snapshot(sb.home), before);
      assert.deepEqual(backups(sb.home), []);
    } finally { sb.cleanup(); }
  });
}

test('when it cannot be done nothing changes, and the learner reads what happened, where the record is and what to do', () => {
  // A row that today's schema refuses, met after the old tables are gone.
  const sb = earlierHome({ change: "PRAGMA ignore_check_constraints = ON; UPDATE launches SET mode = 'other' WHERE rowid = 1; PRAGMA ignore_check_constraints = OFF" });
  try {
    const old = snapshot(sb.home);
    const r = sb.learn(['start', '--session', 'n1', '--simulation']);
    assert.equal(r.ok, false);
    assert.match(r.reason, /^your learning record could not be brought to this version of leetcode-learn \(.*CHECK constraint failed/);
    for (const part of ['Nothing is lost', path.join(sb.home, 'state.db'), path.join(sb.home, 'backups', backups(sb.home)[0]), 'Try again', `keep the folder ${sb.home}`]) assert.ok(r.reason.includes(part), part);
    assert.doesNotMatch(r.reason, /delete/);
    assert.deepEqual(snapshot(sb.home), old);
    assert.throws(() => sb.open(), HomeError);
    assert.equal(backups(sb.home).length, 1, 'a second try makes no second copy of the same record');

    sql(sb.home, (db) => db.exec("UPDATE launches SET mode = 'isolated' WHERE rowid = 1"));
    sb.open().close();
    assert.equal(snapshot(sb.home).schema, SCHEMA_VERSION);
    assert.equal(backups(sb.home).length, 2);
  } finally { sb.cleanup(); }
});

test('a crash in the middle leaves the old record, and the next opening does it', () => {
  const sb = earlierHome();
  try {
    const old = snapshot(sb.home);
    const kill = path.join(sb.dir, 'kill.mjs');
    for (const at of ['VACUUM INTO', 'CREATE TEMP TABLE', 'COMMIT']) {
      writeFileSync(kill, `import { DatabaseSync } from 'node:sqlite';
        for (const m of ['exec', 'prepare']) { const f = DatabaseSync.prototype[m]; DatabaseSync.prototype[m] = function (s) { const r = s.startsWith('COMMIT') ? null : f.call(this, s); if (s.startsWith('${at}')) process.kill(process.pid, 'SIGKILL'); return r ?? f.call(this, s); }; }`);
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(kill).href, LEARNCTL, 'due'], { env: { ...sb.env, LEARNCTL_NOW_MS: String(sb.now) }, encoding: 'utf8' });
      assert.notEqual(r.status, 0, at);
      assert.equal(r.stdout, '', at);
      assert.deepEqual(snapshot(sb.home), old, at);
    }
    writeFileSync(path.join(sb.home, 'backups', 'state-before-update.partial'), 'half a copy');
    assert.equal(sb.run(['due']).code, 0);
    const now = snapshot(sb.home);
    assert.deepEqual([now.schema, now.events.slice(0, old.events.length)], [SCHEMA_VERSION, old.events]);
    assert.equal(backups(sb.home).length, 1);
    assert.match(backups(sb.home)[0], /^state-before-update-\d{8}T\d{6}Z\.db$/);
  } finally { sb.cleanup(); }
});

test('several processes that open the home at once do it once', async () => {
  const sb = earlierHome();
  try {
    const old = snapshot(sb.home);
    const env = { ...sb.env, LEARNCTL_NOW_MS: String(sb.now) };
    const start = (args) => new Promise((resolve) => {
      const p = spawn(process.execPath, args, { env });
      let err = '';
      p.stderr.on('data', (c) => { err += c; });
      p.on('close', (code) => resolve({ code, err }));
      p.stdin.end(JSON.stringify({ session_id: 's', prompt: 'hello' }));
    });
    const all = await Promise.all([...Array(4).fill([LEARNCTL, 'due']), [LEARNCTL, 'status'], [HOOK, 'user-prompt-submit'], [HOOK, 'user-prompt-submit']].map(start));
    assert.deepEqual(all.map((r) => r.code), all.map(() => 0), all.map((r) => r.err).join('\n'));
    assert.equal(all.filter((r) => TOLD.test(r.err)).length, 1);
    const now = snapshot(sb.home);
    assert.deepEqual(now.events.slice(0, old.events.length), old.events);
    assert.equal(now.events.length, old.events.length + 1);
    assert.equal(backups(sb.home).length, 1);
    assert.equal(sql(sb.home, (db) => db.prepare('PRAGMA integrity_check').get().integrity_check), 'ok');
  } finally { sb.cleanup(); }
});

test("a log that today's rules cannot replay: the home still opens, with the records of the earlier version", () => {
  const sb = earlierHome({ change: `INSERT INTO events (event_uuid, ts_ms, type, actor, source, capture, attested, payload_v, payload)
    SELECT 'bad', MAX(ts_ms), 'settings_changed', 'learner', 'learnctl/0.2.0', 'observed', 1, 1, '{}' FROM events` });
  try {
    const old = snapshot(sb.home);
    const ctx = sb.open();
    assert.match(ctx.rebuildError, /^event \d+ \(settings_changed\): /);
    assert.equal(rebuildFailure(ctx.db).reason, ctx.rebuildError);
    ctx.close();
    const now = snapshot(sb.home);
    for (const t of ['events', ...RECORDS]) assert.deepEqual(now[t].slice(0, old[t].length), old[t], t);
    const r = sb.learn(['start', '--session', 'n1', '--upstream', MOCK]);
    assert.equal(r.ok, true, r.reason);
    assert.ok(r.notes.some((n) => TOLD.test(n)));
    assert.equal(r.notes.filter((n) => /could not be computed again/.test(n)).length, 1);
  } finally { sb.cleanup(); }
});

test('a home from a later version is refused everywhere and not changed', () => {
  const sb = earlierHome({ change: `PRAGMA user_version = ${SCHEMA_VERSION + 1}` });
  try {
    const before = snapshot(sb.home);
    const text = /last used by a newer version of leetcode-learn[\s\S]*Nothing was changed\. Update leetcode-learn/;
    for (const o of [{}, { readOnly: true }, { replay: false, upgrade: false }]) assert.throws(() => sb.open(o), (e) => e instanceof NewSchemaError && text.test(e.message));
    for (const args of [['due'], ['status'], ['rebuild'], ['init', '--upstream', MOCK], ['catalog', 'build'], ['finalize', '--sweep']]) {
      const r = sb.run(args);
      assert.equal(r.code, 1, args.join(' '));
      assert.match(r.err, text, args.join(' '));
    }
    assert.match(sb.learn(['start', '--session', 'n1', '--simulation']).reason, text);
    assert.match(sb.run(['doctor']).out, /^FAIL {2}database: .*newer version/m);
    assert.deepEqual(snapshot(sb.home), before);
    assert.deepEqual(backups(sb.home), []);
  } finally { sb.cleanup(); }
});
