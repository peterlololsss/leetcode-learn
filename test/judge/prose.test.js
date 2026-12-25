// A message that only reads like a solution. In the turn that opens the problem, which describes it, and in the one that
// takes up the learner's plan, which repeats it, it waits for the judge. Everywhere else it counts also without one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { HOOKS } from '../../dist/lib/hooks.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { setup, HASH_TWO_SUM } from '../e2e/harness.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');
const TEXTS = {
  en: { walk: 'For each number, look up the target minus it in a map. If it is there, return the stored index and the current one. Otherwise store the number with its index and move on. At the end return an empty list.',
    faster: 'There is a faster way. ', plan: 'look up the rest of each number', hm: 'hm, go on', ok: 'Noted. Go ahead.' },
  zh: { walk: '从左到右遍历数组，对每个数先查目标减去它的值，如果找到就返回两个下标，否则把这个数和它的下标存起来，最后返回空数组。',
    faster: '还有更快的办法。', plan: '每个数都去查另一半', hm: '嗯，继续', ok: '记下了，写吧。' },
};

/** One attempt: the walk-through is said in this turn, the judge answers (or not), then they solve it. */
async function attempt(t, turn, { mode = 'acquisition', verdict = null, late = false } = {}) {
  const s = setup();
  process.env.LEARN_JUDGE_CLAUDE = FAKE;
  try {
    s.advance(1000);
    s.say('the next one please');
    const id = 'ep_prose';
    s.advance(1000);
    appendEvent(s.db, s.ctx, { type: 'episode_started', actor: 'agent', source: SRC.tutor, capture: 'observed', session_id: s.sessionId, episode_id: id, item_slug: 'two-sum', attested: 1,
      payload: { planned_item_id: null, mode, format: 'solve', goal: 'solve', slug: 'two-sum', primary_skill: 'hashing', sanitized: 1, labels_shown: 0, unseen_at_start: 1, e0: 0, time_box_s: 1800,
        simulation: 1, lang: 'python3', plan_reason: 'learner_choice', target_signature: [] } });
    mkdirSync(path.join(s.home, 'workspace', id), { recursive: true });
    s.advance(1000);
    let said;
    const say = (text) => { said = text; return s.assistant(text); };
    if (turn === 'opening') say(t.walk); else s.assistant('Go ahead.');
    s.advance(1000);
    const planned = async () => {
      s.say(t.plan);
      s.advance(1000);
      assert.equal((await s.call('record', { episode_id: id, kind: 'plan', text: t.plan })).ok, true);
      s.advance(1000);
    };
    if (turn !== 'opening') {
      await planned();
      if (turn === 'plan') say(t.walk); else if (turn === 'faster') say(t.faster + t.walk); else s.assistant(t.ok);
      if (turn === 'later') { s.advance(1000); s.say(t.hm); s.advance(1000); say(t.walk); }
    }
    const judge = () => HOOKS['stop:judge'](s.ctx, { session_id: s.sessionId, transcript_path: s.transcript, last_assistant_message: said, stop_hook_active: false }, s.env);
    assert.ok(s.events('leak_detected').some((e) => e.payload.severity === 'full' && e.payload.kind === 'insight' && e.payload.needs_judge), 'the word rule asks');
    if (verdict === 'fails') process.env.FAKE_JUDGE_FAIL = '1'; else process.env.FAKE_JUDGE_SEVERITY = verdict ?? 'none';
    let pending;
    if (late) { // the call begins now and answers only once the problem is closed
      process.env.FAKE_JUDGE_WAIT = path.join(s.home, 'answer-now');
      pending = judge();
    } else if (verdict) await judge();
    s.advance(1000);
    if (turn === 'opening') await planned();
    s.write(id, HASH_TWO_SUM);
    assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
    await s.call('close_episode', { episode_id: id, reason: 'ac' });
    if (late) { writeFileSync(process.env.FAKE_JUDGE_WAIT, ''); await pending; }
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'a replay gives the same');
    return s.ep(id).provenance;
  } finally {
    for (const k of ['LEARN_JUDGE_CLAUDE', 'FAKE_JUDGE_SEVERITY', 'FAKE_JUDGE_FAIL', 'FAKE_JUDGE_WAIT']) delete process.env[k];
    s.cleanup();
  }
}

for (const [lang, t] of Object.entries(TEXTS)) {
  for (const mode of ['acquisition', 'retrieval']) {
    test(`without a judge a walk-through counts only outside the opening turn and the plan's turn (${lang}, ${mode})`, async () => {
      const got = {};
      for (const turn of ['opening', 'plan', 'faster', 'later']) for (const verdict of [null, 'fails']) got[`${turn}, ${verdict ?? 'off'}`] = await attempt(t, turn, { mode, verdict });
      assert.deepEqual(got, { 'opening, off': 'independent', 'opening, fails': 'independent', 'plan, off': 'independent', 'plan, fails': 'independent',
        'faster, off': 'contaminated', 'faster, fails': 'contaminated', 'later, off': 'contaminated', 'later, fails': 'contaminated' });
    });
  }
  test(`with a judge its verdict counts in every turn, and one that comes after the close never spoils the two (${lang})`, async () => {
    for (const turn of ['opening', 'plan', 'later']) {
      assert.equal(await attempt(t, turn, { verdict: 'full' }), 'contaminated', turn);
      assert.equal(await attempt(t, turn, { verdict: 'none' }), 'independent', turn);
      assert.equal(await attempt(t, turn, { verdict: 'none', late: true }), 'independent', turn);
    }
    for (const turn of ['opening', 'plan']) assert.equal(await attempt(t, turn, { verdict: 'full', late: true }), 'independent', turn);
    assert.equal(await attempt(t, 'later', { verdict: 'full', late: true }), 'contaminated');
  });
}
