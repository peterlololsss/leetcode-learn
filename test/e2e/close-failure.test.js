// A close whose cards and levels cannot be updated: the problem is closed all the same, the learner is told, doctor
// fails, and the next replay that works puts everything right. A replay itself never accepts such a close.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { setup, DAY, MIN, HASH_TWO_SUM } from './harness.js';
import { derivedChecksum, rebuild, rebuildFailure, outdated } from '../../dist/lib/projector.js';
import { makeCtx } from '../../dist/lib/session.js';
import { PLUGIN_ROOT, pluginVersion } from '../../dist/lib/paths.js';

const extract = async () => ({ ok: true, extractor_version: 'fake', features: ['hash_map'], reachable: ['Solution.solve'] });
const card = (s) => s.db.prepare("SELECT * FROM cards WHERE slug = 'two-sum'").get();
/** Stands in for a defect: the ordinary card of a solve is refused. */
const breakCards = (s) => s.db.exec("CREATE TRIGGER broken BEFORE INSERT ON cards WHEN NEW.last_outcome <> 'lapse' BEGIN SELECT RAISE(ABORT, 'a defect'); END");
const learnctl = (s, ...args) => spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'learnctl.js'), ...args], { env: { ...s.env, LEARN_HOME: s.home, LEARNCTL_CLAUDE_JSON: path.join(s.home, 'c.json'), SystemRoot: process.env.SystemRoot }, encoding: 'utf8', timeout: 60_000 });

/** Solve two-sum up to Accepted and the learner's own explanation. */
async function solve(s, item = 'two-sum') {
  s.say('I want to do two sum');
  const id = (await s.call('start_episode', { item })).episode_id;
  s.say('I would remember each number I have seen');
  await s.call('record', { episode_id: id, kind: 'plan', text: 'I would remember each number I have seen' });
  s.write(id, HASH_TWO_SUM + `# ${id}\n`);
  assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
  s.say('It works because the other half was seen before');
  await s.call('record', { episode_id: id, kind: 'self_explanation', text: 'It works because the other half was seen before' });
  return id;
}

/** What must hold after a failed close of a solved problem, and that nothing is wrong once the defect is gone. */
async function check(s, id) {
  assert.deepEqual([s.ep(id).phase, s.ep(id).outcome, s.ep(id).provenance], ['CLOSED', 'solved', 'independent'], 'what happened is stored');
  const f = rebuildFailure(s.db);
  assert.equal(f.version, pluginVersion());
  assert.match(f.reason, /^event \d+ \(episode_closed\): a defect$/);
  assert.equal(outdated(s.db), true, 'the next version replays the log');
  assert.ok(card(s).due_ms > s.now() && card(s).due_ms <= s.now() + DAY, 'no due date is lost: it comes back tomorrow, never later than it should');
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM node_evidence').get().n, 0, 'cards and levels change together or not at all');

  // A replay does not accept it: it would replace right records by such a close.
  const kept = derivedChecksum(s.db);
  assert.throws(() => rebuild(s.db, s.ctx), /a defect/);
  assert.equal(derivedChecksum(s.db), kept);
  const d = learnctl(s, 'doctor');
  assert.match(d.stdout, /^FAIL {2}replay: .*could not be updated.*a defect.*learnctl rebuild/m);
  for (const command of ['status', 'due', 'report', 'map']) assert.match(learnctl(s, command).stderr, /could not be updated/, command);

  // The next plugin version, without the defect.
  s.db.exec('DROP TRIGGER broken');
  s.db.exec("UPDATE meta SET value = json_set(value, '$.version', '0.0.1') WHERE key = 'rebuild_failed'");
  const ctx = makeCtx({ home: s.home, now: s.now });
  try {
    assert.equal(rebuildFailure(ctx.db), null);
    assert.equal(outdated(ctx.db), false);
    assert.equal(card(s).last_outcome, 'timed_indep');
    assert.ok(card(s).due_ms > s.now() + DAY);
    assert.ok(s.db.prepare('SELECT COUNT(*) AS n FROM node_evidence').get().n > 0);
  } finally { ctx.close(); }
  assert.doesNotMatch(learnctl(s, 'status').stderr, /could not be updated/);
}

test('close_episode closes the problem, says what is missing once, and the learner can go on', async () => {
  const s = setup({ extract });
  try {
    const id = await solve(s);
    breakCards(s);
    const r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(r.ok, true);
    assert.match(r.notice, /could not be updated.*a defect/);
    assert.match(r.learner_summary, /comes back in about 1 day,/);
    const next = await s.call('session_plan', {});
    assert.equal(next.ok, true);
    assert.equal(next.notice, undefined, 'said once');
    await check(s, id);
  } finally { s.cleanup(); }
});

test('a problem that the clock closes does not stop the later calls', async () => {
  const s = setup({ extract });
  try {
    const id = await solve(s);
    breakCards(s);
    s.advance(180 * MIN);
    const r = await s.call('session_plan', {});
    assert.equal(r.ok, true);
    assert.match(r.notice, /could not be updated/);
    await check(s, id);
  } finally { s.cleanup(); }
});

test('the end of a session closes it too, and the next learn start says so', async () => {
  const s = setup({ extract });
  try {
    const id = await solve(s);
    breakCards(s);
    assert.equal(learnctl(s, 'finalize', '--session', s.sessionId).status, 0);
    assert.equal(s.ep(id).phase, 'CLOSED');
    const start = JSON.parse(learnctl(s, 'learn', 'start', '--session', 'next', '--simulation', '--json').stdout);
    assert.equal(start.ok, true);
    assert.match(start.notes.join('\n'), /could not be updated.*a defect/);
  } finally { s.cleanup(); }
});

test('help in a problem that is set aside is not forgotten', async () => {
  const s = setup({ extract });
  try {
    s.say('I want to do two sum');
    const id = (await s.call('start_episode', { item: 'two-sum' })).episode_id;
    s.say('I would remember each number I have seen');
    await s.call('record', { episode_id: id, kind: 'plan', text: 'I would remember each number I have seen' });
    s.say('Give me a hint please.');
    assert.equal((await s.call('request_hint', { episode_id: id, asked: 'Give me a hint please.' })).ok, true);
    s.db.exec("CREATE TRIGGER broken BEFORE INSERT ON node_evidence BEGIN SELECT RAISE(ABORT, 'a defect'); END");
    s.say('Park it please.');
    const parked = await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'Park it please.' });
    assert.equal(parked.ok, true, JSON.stringify(parked));
    assert.equal(s.ep(id).outcome, 'parked');
    assert.equal(card(s), undefined, 'a problem set aside has no due date');
    s.say('I want to do two sum');
    const again = await s.call('start_episode', { item: 'two-sum' });
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(s.events('episode_started').at(-1).payload.carried.provenance, 'hinted');
  } finally { s.cleanup(); }
});

test('an error of the disk is no defect of the records: the call fails and the next one closes the problem', async () => {
  const s = setup({ extract });
  try {
    const id = await solve(s);
    const pages = s.db.prepare('PRAGMA page_count').get().page_count;
    s.db.exec(`PRAGMA max_page_count = ${pages}`);
    s.db.exec("CREATE TEMP TRIGGER full AFTER INSERT ON main.cards BEGIN INSERT INTO meta (key, value) VALUES ('big', hex(randomblob(4000000))); END");
    await assert.rejects(s.call('close_episode', { episode_id: id, reason: 'ac' }), /full/);
    assert.equal(rebuildFailure(s.db), null);
    assert.notEqual(s.ep(id).phase, 'CLOSED');
    s.db.exec('DROP TRIGGER full; PRAGMA max_page_count = 1000000');
    const r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(r.ok, true);
    assert.equal(card(s).last_outcome, 'timed_indep');
  } finally { s.cleanup(); }
});
