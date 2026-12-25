// Records in which 0.2.0 or 0.3.0 stored simulated problems next to real ones, and explicit homes used for both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, copyFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandbox, MOCK } from './helpers.js';
import { setup, HASHING_SOLUTIONS, HASH_TWO_SUM, MIN, DAY } from '../e2e/harness.js';
import { derivedChecksum, rebuild, isSimulationRecord } from '../../dist/lib/projector.js';
import { replayDiff } from '../../dist/lib/learnctl/ops.js';

/** Solve what the learner names, alone, up to the close. */
async function solve(s, slug) {
  s.say(`I want to practise ${slug}`);
  await s.call('session_plan', {});
  const st = await s.call('start_episode', { item: slug });
  assert.equal(st.ok, true, JSON.stringify(st));
  const plan = 'I will keep what I have seen in a map and look each value up.';
  s.say(plan + ' 80% sure');
  await s.call('record', { episode_id: st.episode_id, kind: 'plan', text: plan, confidence: 0.8 });
  s.write(st.episode_id, HASHING_SOLUTIONS[slug] ?? HASH_TWO_SUM);
  s.advance(5 * MIN);
  const sub = await s.call('submit', { episode_id: st.episode_id });
  assert.equal(sub.ok, true, JSON.stringify(sub));
  await s.call('close_episode', { episode_id: st.episode_id, reason: 'ac' });
  s.advance(MIN);
  return st.episode_id;
}

/** A home as 0.3.0 left it: a simulated solve, then a real one. */
async function mixed({ real = true } = {}) {
  const s = setup({ simulation: true });
  const ids = { sim: await solve(s, 'contains-duplicate') };
  if (real) {
    s.newSession();
    s.ctx.simulation = false;
    ids.real = await solve(s, 'two-sum');
  }
  s.db.prepare('UPDATE launches SET closed_ms = ? WHERE closed_ms IS NULL').run(s.now());
  return { s, ids };
}

/** The projections, table by table, without what only names sessions. */
function records(db) {
  return Object.fromEntries(['episodes', 'ability', 'skill_state', 'cards', 'item_exposure', 'hypotheses', 'kc_state', 'learner_link', 'node_evidence']
    .map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all()]));
}

test('a replay leaves the simulated problems of a mixed record out, and the real evidence is as if they had never been', async () => {
  const { s, ids } = await mixed();
  try {
    const events = s.db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
    rebuild(s.db, s.ctx);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM events').get().n, events, 'the log keeps everything');
    const got = records(s.db);
    assert.deepEqual(got.episodes.map((e) => e.episode_id), [ids.real]);
    assert.deepEqual(got.cards.map((c) => c.slug), ['two-sum']);
    assert.deepEqual(got.item_exposure.map((c) => c.slug), ['two-sum']);
    assert.equal(replayDiff(s.db, s.ctx).ok, true);

    // The same log without the simulated session's events.
    const file = path.join(s.home, 'pruned.db');
    s.db.prepare('VACUUM INTO ?').run(file);
    const pruned = new DatabaseSync(file);
    for (const t of pruned.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all()) pruned.exec(`DROP TRIGGER ${t.name}`);
    pruned.exec('PRAGMA foreign_keys = OFF');
    pruned.prepare('DELETE FROM events WHERE session_id = (SELECT session_id FROM events WHERE episode_id = ? LIMIT 1)').run(ids.sim);
    rebuild(pruned, s.ctx);
    assert.deepEqual(records(pruned), got);
    pruned.close();
  } finally { s.cleanup(); }
});

test('a record that holds only simulated problems keeps counting them, and live equals replay', async () => {
  const { s, ids } = await mixed({ real: false });
  try {
    assert.equal(isSimulationRecord(s.db), true);
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live);
    assert.deepEqual(records(s.db).episodes.map((e) => e.episode_id), [ids.sim]);
  } finally { s.cleanup(); }
});

/** Put a scripted record where learnctl finds it, as the default home (no LEARN_HOME) or an explicit one. */
async function home(sb, o) {
  const { s, ids } = await mixed(o);
  const dir = o?.explicit ? sb.home : path.join(sb.env.HOME, '.leetcode-learn');
  mkdirSync(dir, { recursive: true });
  s.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  copyFileSync(path.join(s.home, 'state.db'), path.join(dir, 'state.db'));
  const env = { ...(o?.explicit ? {} : { LEARN_HOME: '' }), LEARNCTL_NOW_MS: String(s.now() + 2 * DAY) };
  s.cleanup();
  const q = (sql) => { const db = new DatabaseSync(path.join(dir, 'state.db'), { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };
  return { dir, env, ids, q, run: (args, extra) => sb.run(args, { ...env, ...extra }) };
}
const start = (h, sid, ...flags) => JSON.parse(h.run(['learn', 'start', '--session', sid, '--json', ...flags]).out.trim());

test('the default home of someone who only tried Simulation: nothing of it counts for real practice', async () => {
  const sb = sandbox();
  try {
    const h = await home(sb, { real: false });
    const before = h.q('SELECT COUNT(*) AS n FROM events')[0].n;
    const st = h.run(['status']);
    assert.match(st.out, /no evidence yet/);
    assert.match(st.out, /0 re-tests/);
    assert.match(st.err, /1 simulated problem.* no longer count/);
    assert.doesNotMatch(h.run(['status']).err, /no longer count/, 'told once');
    assert.match(h.run(['report']).out, /0 study, 1 simulation \(not counted/);
    assert.match(h.run(['report', '--include-simulation']).out, /Episodes: 1, of which 1 simulation/);
    assert.ok(h.q('SELECT COUNT(*) AS n FROM events')[0].n >= before);
    const r = start(h, 'r1', '--upstream', MOCK);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(h.q('SELECT COUNT(*) AS n FROM cards')[0].n, 0);
    assert.equal(h.run(['verify']).code, 0);
  } finally { sb.cleanup(); }
});

test('the first real start tells how many simulated problems stopped counting, once', async () => {
  const sb = sandbox();
  try {
    const h = await home(sb);
    const r = start(h, 'r1', '--upstream', MOCK);
    assert.match(r.notes.join('\n'), /1 simulated problem.* no longer count/);
    assert.deepEqual(h.q('SELECT slug FROM cards').map((c) => c.slug), ['two-sum']);
    h.run(['learn', 'stop', '--session', 'r1']);
    assert.doesNotMatch(start(h, 'r2', '--upstream', MOCK).notes.join('\n'), /no longer count/);
  } finally { sb.cleanup(); }
});

test('an explicit home used for both: in simulation everything counts, outside it only what is real', async () => {
  const sb = sandbox();
  try {
    const h = await home(sb, { explicit: true });
    const slugs = () => h.q('SELECT slug FROM cards ORDER BY slug').map((c) => c.slug);
    assert.equal(start(h, 's1', '--simulation').ok, true);
    assert.deepEqual(slugs(), ['contains-duplicate', 'two-sum']);
    assert.match(h.run(['report']).out, /simulation's record/i);
    const busy = start(h, 'r1', '--upstream', MOCK);
    assert.equal(busy.code, 'busy', 'one home cannot be both at a time');
    assert.match(busy.reason, /simulation/);
    h.run(['learn', 'stop', '--session', 's1']);
    assert.equal(start(h, 'r1', '--upstream', MOCK).ok, true);
    assert.deepEqual(slugs(), ['two-sum']);
    assert.equal(h.run(['verify']).code, 0);
  } finally { sb.cleanup(); }
});

test('a simulation in the default place begins a record of its own and names the earlier one', async () => {
  const sb = sandbox();
  try {
    const h = await home(sb, { real: false });
    const r = h.run(['study', '--simulation', '--dry-run']);
    assert.equal(r.code, 0, r.err);
    assert.ok(existsSync(path.join(h.dir, 'simulation', 'state.db')));
    assert.match(r.err, /1 simulated problem.*earlier/);
    assert.deepEqual(h.q("SELECT COUNT(*) AS n FROM events WHERE type = 'settings_changed' AND payload LIKE '%simulation%'"), [{ n: 0 }].map((x) => Object.assign(Object.create(null), x)));
  } finally { sb.cleanup(); }
});
