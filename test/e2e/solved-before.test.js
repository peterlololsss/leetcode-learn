// A learner comes back to a problem they solved before, and hands nothing in: they look at the solution, set it aside or
// leave. What they reached stays. The due re-test is different: there it is a miss, as always.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, DAY, MIN } from './harness.js';
import { ALL, historyLearner, row } from './history-learner.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const SLUG = 'kth-largest-element-in-an-array';
const CODE = 'class Solution:\n    def solve(self, nums):\n        nums.sort()\n        return nums[-1]\n';
const LANGS = {
  en: { code: 'what does the version with a heap look like? show me the code', stop: 'leave it for now', thanks: 'ok thanks' },
  zh: { code: '用堆的写法也给我看看呗', stop: '先放着吧', thanks: '好，谢了' },
};

async function learner(fn, make = () => setup({ simulation: false })) {
  const s = make();
  s.open = async (said = 'I want ' + SLUG, slug = SLUG) => {
    s.advance(3000);
    s.say(said);
    const r = await s.call('start_episode', { item: slug, asked: said });
    assert.equal(r.ok, true, JSON.stringify(r));
    s.advance(1000);
    return r.episode_id;
  };
  s.plan = async (id) => { s.say('sort it first'); assert.equal((await s.call('record', { episode_id: id, kind: 'plan', text: 'sort it first', confidence: null })).ok, true); s.advance(MIN); };
  s.solve = async (code = CODE) => {
    const id = await s.open();
    await s.plan(id);
    s.write(id, code);
    s.say('submit');
    assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
    s.say('the last one is the largest');
    await s.call('record', { episode_id: id, kind: 'self_explanation', text: 'the last one is the largest' });
    await s.call('close_episode', { episode_id: id, reason: 'ac' });
    return id;
  };
  s.card = (slug = SLUG) => { const c = s.db.prepare('SELECT * FROM cards WHERE slug = ?').get(slug); return c && { ...c }; };
  s.kept = () => ({ card: s.card(), levels: s.db.prepare("SELECT kc_id, level FROM v_node_level WHERE level <> 'unseen' ORDER BY 1").all().map((r) => `${r.kc_id} ${r.level}`), ability: s.db.prepare('SELECT * FROM ability ORDER BY component').all().map((r) => JSON.stringify([r.component, r.mu, r.var])) });
  try {
    await fn(s);
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'a replay gives the same');
  } finally { s.cleanup(); }
}

for (const [lang, t] of Object.entries(LANGS)) {
  test(`solved here, then the answer once more: at once, and nothing they reached changes (${lang})`, () => learner(async (s) => {
    const first = await s.solve();
    s.advance(2 * DAY + MIN);
    await s.solve();
    const before = s.kept();
    s.advance(DAY + MIN); // not due yet
    s.newSession();
    const id = await s.open(t.code);
    assert.equal(s.ep(id).mode, 'acquisition');
    const r = await s.call('reveal', { episode_id: id, asked: t.code });
    assert.ok(r.solution?.content, JSON.stringify(r));
    assert.equal(s.lastBox, 'Show the solution to Kth Largest Element in an Array? You solved this problem before, and that result stays. / 现在看 Kth Largest Element in an Array 的答案吗？这道题你以前做出来过，成绩不变。');
    assert.doesNotMatch(r.next, /comes back in a day|blank/);
    s.say(t.thanks);
    const c = await s.call('close_episode', { episode_id: id, reason: 'revealed' });
    assert.deepEqual([c.outcome, c.level_changes], ['revealed', []]);
    assert.match(c.learner_summary, /^You looked at the solution\. You had solved this one before, and that result stays\. It comes back in about \d+ days?, to redo from a blank file\.$/);
    assert.deepEqual(s.kept(), before);
    const e = s.ep(id);
    assert.deepEqual([e.outcome_x, e.evidence_w, e.is_lapse, e.timed_indep_ac, e.next_interval_days, s.ep(first).provenance], [null, 0, 0, null, null, 'independent']);
  }));

  test(`due within the day, and the answer seen: it comes back a day later, with the same interval (${lang})`, () => learner(async (s) => {
    await s.solve();
    const before = s.card();
    s.advance(before.due_ms - s.now() - MIN * 60);
    const id = await s.open(t.code);
    await s.call('reveal', { episode_id: id, asked: t.code });
    s.say(t.thanks);
    await s.call('close_episode', { episode_id: id, reason: 'revealed' });
    assert.deepEqual(s.card(), { ...before, due_ms: s.now() + DAY });
    // A solve the same day still shows what they just read.
    s.advance(60 * MIN);
    assert.equal(s.ep(await s.solve()).evidence_w, 0);
  }));

  test(`set aside, or the session ends: nothing changes (${lang})`, () => learner(async (s) => {
    await s.solve();
    s.advance(DAY + MIN);
    const before = s.kept();
    for (const planned of [false, true]) {
      const id = await s.open();
      if (planned) await s.plan(id);
      s.say(t.stop);
      assert.equal((await s.call('close_episode', { episode_id: id, reason: 'parked', asked: t.stop })).ok, true);
      assert.deepEqual(s.kept(), before);
    }
  }));

  test(`the due re-test: the answer is a miss, also when it was set aside and goes on (${lang})`, () => learner(async (s) => {
    for (const aside of [false, true]) {
      const before = s.card() ?? (await s.solve(), s.card());
      s.advance(before.due_ms - s.now() + MIN);
      let id = await s.open();
      assert.equal(s.ep(id).mode, 'retrieval');
      if (aside) {
        s.say(t.stop);
        await s.call('close_episode', { episode_id: id, reason: 'parked', asked: t.stop });
        id = await s.open();
        assert.equal(s.ep(id).mode, 'acquisition');
      } else assert.equal((await s.call('reveal', { episode_id: id, asked: 'I want ' + SLUG })).code, 'ask_plan_first', 'one question first');
      s.say(t.code);
      const r = await s.call('reveal', { episode_id: id, asked: t.code });
      assert.ok(r.solution?.content, JSON.stringify(r));
      assert.match(s.lastBox, /comes back in a day to redo from a blank file/);
      s.say(t.thanks);
      await s.call('close_episode', { episode_id: id, reason: 'revealed' });
      const card = s.card();
      assert.deepEqual([card.interval_days, card.last_outcome, card.lapses, card.reps], [1, 'reveal', before.lapses + 1, before.reps + 1]);
    }
  }));

  test(`handed in and not passed, then the answer: today's rule stays (${lang})`, () => learner(async (s) => {
    await s.solve();
    s.advance(DAY + MIN);
    const id = await s.open();
    await s.plan(id);
    s.write(id, CODE + '# verdict: WA 3/10');
    s.say('submit');
    assert.equal((await s.call('submit', { episode_id: id })).verdict, 'WA');
    s.say(t.code);
    assert.ok((await s.call('reveal', { episode_id: id, asked: t.code })).solution);
    assert.match(s.lastBox, /comes back in a day/);
    s.say(t.thanks);
    await s.call('close_episode', { episode_id: id, reason: 'revealed' });
    assert.deepEqual([s.card().interval_days, s.card().last_outcome], [1, 'reveal']);
  }));

  test(`solved on LeetCode only: nothing they reached changes, and no card appears; the first question stays (${lang})`, () => learner(async (s) => {
    s.say('hello');
    await s.call('session_plan', {});
    const id = await s.open(t.code, 'climbing-stairs');
    assert.equal((await s.call('reveal', { episode_id: id, asked: t.code })).code, 'ask_plan_first');
    s.say('no idea');
    assert.ok((await s.call('reveal', { episode_id: id, asked: t.code })).solution);
    assert.match(s.lastBox, /You solved this problem before, and that result stays/);
    s.say(t.thanks);
    const c = await s.call('close_episode', { episode_id: id, reason: 'revealed' });
    assert.equal(c.learner_summary, 'You looked at the solution. You had solved this one before, and that result stays.');
    assert.deepEqual([s.card('climbing-stairs'), c.next_retest_days, s.ep(id).is_lapse, s.ep(id).evidence_w], [undefined, null, 0, 0]);
  }, () => historyLearner(() => [row('climbing-stairs')])));
}

test('left open until the time or the session is over: nothing changes either', () => learner(async (s) => {
  await s.solve();
  s.advance(3 * DAY); // long enough for an idle close, and the card is due by then
  await s.solve();
  const before = s.kept();
  let id = await s.open();
  await s.plan(id);
  s.advance(60 * MIN);
  s.say('that was too long');
  assert.equal((await s.call('close_episode', { episode_id: id, reason: 'timeout' })).outcome, 'timeout');
  assert.deepEqual(s.kept(), before);
  id = await s.open();
  await s.plan(id);
  s.advance(DAY);
  await s.call('session_plan', {}); // closes what was left
  assert.equal(s.ep(id).outcome, 'abandoned');
  assert.deepEqual(s.kept(), before);
}));

test('a problem never solved: the answer is recorded as before', () => learner(async (s) => {
  const id = await s.open();
  s.say('no idea, show me');
  await s.call('reveal', { episode_id: id, asked: 'no idea, show me' });
  assert.match(s.lastBox, /recorded as 'saw the solution' and comes back in a day/);
  s.say('ok');
  const c = await s.call('close_episode', { episode_id: id, reason: 'revealed' });
  assert.deepEqual([s.card().interval_days, s.card().last_outcome], [1, 'reveal']);
  assert.equal(c.learner_summary, 'You saw the solution, so this one does not count as solved on your own. It comes back in about 1 day, to redo from a blank file.');
}));

test('looking at a solved problem says nothing about the pattern: the opening help of the next one stays', () => learner(async (s) => {
  await s.solve();
  s.advance(DAY + MIN);
  const e0 = async () => { const id = await s.open('top k frequent please', 'top-k-frequent-elements'); const p = s.events('episode_started').at(-1).payload.e0; s.say('stop'); await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'stop' }); return p; };
  const id = await s.open();
  assert.ok((await s.call('reveal', { episode_id: id, asked: 'I want ' + SLUG })).solution);
  s.say('ok');
  await s.call('close_episode', { episode_id: id, reason: 'revealed' });
  assert.equal(await e0(), 0);
}));

test('solved on LeetCode and only looked at here: it still comes back by itself, but not the next day', () => learner(async (s) => {
  const slug = ALL[0];
  s.db.prepare('UPDATE items SET excluded = 1 WHERE slug <> ?').run(slug); // nothing else to offer
  const offered = async () => { s.say('hello'); await s.call('session_plan', {}); return s.planned().map((x) => [x.slug, x.mode, x.reason.split(':')[0]]); };
  const again = [[slug, 'retrieval', 'history']];
  assert.deepEqual(await offered(), again);
  const asked = `show me the code of ${slug}`;
  const id = await s.open(asked, slug);
  assert.equal(s.ep(id).mode, 'acquisition');
  s.say('no idea');
  assert.ok((await s.call('reveal', { episode_id: id, asked })).solution);
  s.say('ok');
  await s.call('close_episode', { episode_id: id, reason: 'revealed' });
  assert.equal(s.card(slug), undefined);
  s.advance(DAY);
  s.newSession();
  assert.deepEqual(await offered(), []);
  s.advance(2 * DAY);
  s.newSession();
  assert.deepEqual(await offered(), again);
}, () => historyLearner(() => ALL.map((x) => row(x)))));
