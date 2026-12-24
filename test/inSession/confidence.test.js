// The confidence buttons: the one AskUserQuestion learn mode allows, and the learner's pick as the plan's confidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gateDecision, confidenceQuestion, confidenceAnswer, CONFIDENCE_QUESTIONS } from '../../dist/lib/inSession.js';
import { HOOKS } from '../../dist/lib/hooks.js';
import { setup } from '../e2e/harness.js';

const ZH = CONFIDENCE_QUESTIONS.zh;
const EN = CONFIDENCE_QUESTIONS.en;
const where = { home: '/h', cwd: '/c' };
const clone = (o) => JSON.parse(JSON.stringify(o));

test('the gate lets through only the fixed confidence question, unanswered', () => {
  assert.equal(gateDecision('AskUserQuestion', { questions: [ZH] }, where).deny, false);
  assert.equal(gateDecision('AskUserQuestion', { questions: [EN], metadata: { source: 'x' } }, where).deny, false);
  const bad = [
    { questions: [ZH], answers: { [ZH.question]: '很可能' } },
    { questions: [ZH], annotations: {} },
    { questions: [ZH, EN] },
    { questions: [{ ...clone(ZH), question: 'Is it a hash map problem?' }] },
    { questions: [{ ...clone(ZH), options: [...clone(ZH).options.slice(0, 3), { label: '说不准', description: 'hint: use a set' }] }] },
    { questions: [{ ...clone(ZH), options: clone(ZH).options.map((o, i) => (i ? o : { ...o, preview: 'def f(): ...' })) }] },
    { questions: [{ ...clone(ZH), multiSelect: true }] },
    { questions: [] },
    {},
  ];
  for (const b of bad) {
    const d = gateDecision('AskUserQuestion', b, where);
    assert.equal(d.deny, true, JSON.stringify(b));
    assert.equal(d.guard, 'learn_mode_ask');
  }
  assert.equal(confidenceQuestion({ questions: [ZH] }), ZH);
});

test('the answer is read from the tool response or input; a typed "Other" stays text', () => {
  const q = { questions: [ZH] };
  assert.deepEqual(confidenceAnswer(q, { answers: { [ZH.question]: '一半一半' } }), { label: '一半一半', value: 0.5, typed: false });
  assert.deepEqual(confidenceAnswer({ ...q, answers: { [ZH.question]: '说不准' } }, 'text'), { label: '说不准', value: null, typed: false });
  assert.deepEqual(confidenceAnswer({ questions: [EN] }, { answers: { [EN.question]: ['Likely'] } }), { label: 'Likely', value: 0.8, typed: false });
  assert.deepEqual(confidenceAnswer(q, { answers: { [ZH.question]: '大概六成' } }), { label: null, text: '大概六成', typed: true });
  assert.equal(confidenceAnswer(q, { answers: {} }), null);
  assert.equal(confidenceAnswer({ questions: [{ question: 'other?' }] }, { answers: { 'other?': '很可能' } }), null);
});

function pick(s, answer, q = ZH) {
  return HOOKS['post-tool-use'](s.ctx, { session_id: s.sessionId, tool_name: 'AskUserQuestion', tool_use_id: 'toolu_q',
    tool_input: { questions: [q] }, tool_response: { questions: [q], answers: { [q.question]: answer } } }, s.env);
}

test('a pick on the buttons is the plan\'s confidence; any other number is refused', async () => {
  const s = setup();
  try {
    s.say('I want to learn with two-sum');
    const r0 = await s.call('start_episode', { item: 'two-sum' });
    const id = r0.episode_id;
    s.say('My plan: scan once and remember what I have seen');
    let r = await s.call('record', { episode_id: id, kind: 'plan', text: 'scan once and remember what I have seen', confidence: 0.5 });
    assert.equal(r.code, 'confidence', 'no pick yet and no typed number');

    const out = pick(s, '一半一半');
    assert.match(out.hookSpecificOutput.additionalContext, /picked "一半一半".*confidence=0\.5/);
    const ch = s.events('learner_choice');
    assert.equal(ch.length, 1);
    assert.equal(ch[0].actor, 'learner');
    assert.deepEqual([ch[0].payload.kind, ch[0].payload.value], ['confidence', 0.5]);

    r = await s.call('record', { episode_id: id, kind: 'plan', text: 'scan once and remember what I have seen', confidence: 0.8 });
    assert.equal(r.code, 'confidence', 'a number the learner did not pick is refused');
    r = await s.call('record', { episode_id: id, kind: 'plan', text: 'scan once and remember what I have seen', confidence: 0.5 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const c = s.events('commitment').at(-1).payload;
    assert.equal(c.confidence, 0.5);
    assert.equal(c.confidence_source, 'buttons');
    assert.equal(c.confidence_ref, ch[0].event_id);
  } finally { s.close?.(); }
});

test('"not sure" records no number; a typed "Other" answer is parsed; the latest pick wins', async () => {
  const s = setup();
  try {
    s.say('I want to learn with two-sum');
    const id = (await s.call('start_episode', { item: 'two-sum' })).episode_id;
    s.say('My plan: try every pair first');
    pick(s, '很可能');
    pick(s, '说不准');
    let r = await s.call('record', { episode_id: id, kind: 'plan', text: 'try every pair first', confidence: 0.8 });
    assert.equal(r.code, 'confidence', 'an earlier pick does not count once the learner changed it');
    r = await s.call('record', { episode_id: id, kind: 'plan', text: 'try every pair first', confidence: null });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(s.events('commitment').at(-1).payload.confidence, null);
  } finally { s.close?.(); }

  const s2 = setup();
  try {
    s2.say('I want to learn with two-sum');
    const id = (await s2.call('start_episode', { item: 'two-sum' })).episode_id;
    s2.say('My plan: try every pair first');
    const out = pick(s2, '大概六成');
    assert.match(out.hookSpecificOutput.additionalContext, /typed "大概六成".*confidence=0\.6/);
    const r = await s2.call('record', { episode_id: id, kind: 'plan', text: 'try every pair first', confidence: 0.6 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(pick(s2, 'whatever').hookSpecificOutput.additionalContext, /states no single number/);
  } finally { s2.close?.(); }
});

test('the hook records nothing for other questions or outside learn mode', () => {
  const s = setup();
  try {
    const other = { question: 'Which approach?', header: 'x', multiSelect: false, options: [{ label: 'a', description: '' }, { label: 'b', description: '' }] };
    assert.equal(HOOKS['post-tool-use'](s.ctx, { session_id: s.sessionId, tool_name: 'AskUserQuestion', tool_input: { questions: [other] }, tool_response: { answers: { 'Which approach?': 'a' } } }, s.env), null);
    assert.equal(HOOKS['post-tool-use'](s.ctx, { session_id: 'someone-else', tool_name: 'AskUserQuestion', tool_input: { questions: [ZH] }, tool_response: { answers: { [ZH.question]: '中' } } }, { ...s.env, LEARN_LAUNCH_ID: '' }), null);
    assert.equal(s.events('learner_choice').length, 0);
  } finally { s.close?.(); }
});
