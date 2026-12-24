// End-to-end: a scripted learner through the real tutor tools and hook handlers (Tier 0 style).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, MIN, DAY, HASH_TWO_SUM, BRUTE_TWO_SUM, WINDOW_LONGEST, BRUTE_LONGEST, HASHING_SOLUTIONS } from './harness.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const GA_SORTED = `class Solution:
    def solve(self, strs):
        groups = {}
        for w in strs:
            key = "".join(sorted(w))
            groups.setdefault(key, []).append(w)
        return list(groups.values())
`;

async function commit(s, id, plan = 'scan once and remember what I have seen', conf = '70%') {
  s.say(`My plan: ${plan}. Confidence ${conf}`);
  return s.call('record', { episode_id: id, kind: 'plan', text: plan, confidence: Number(conf.replace('%', '')) / 100 });
}

test('acquisition: commitment gate, entry scaffold, failure analysis, AC, consolidation and an honest close', async () => {
  const s = setup();
  try {
    s.say('I want to learn with two-sum');
    let r = await s.call('start_episode', { item: 'two-sum' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.mode, 'acquisition');
    assert.match(r.entry_scaffold, /rung 4/, 'an unseen skill with no viable first step starts at the L4 entry (R-PSI)');
    assert.equal(s.lastDecision, 'allow');
    const id = r.episode_id;

    r = await s.call('submit', { episode_id: id });
    assert.equal(r.code, 'no_commitment', 'no submit before a plan (INV-01)');

    r = await s.call('record', { episode_id: id, kind: 'plan', text: 'Use a hash map of complements', confidence: 0.7 });
    assert.equal(r.code, 'not_verbatim', 'the model cannot author the plan (INV-02)');

    s.say('My plan: scan once and remember what I have seen. I am not sure how confident I am');
    r = await s.call('record', { episode_id: id, kind: 'plan', text: 'scan once and remember what I have seen', confidence: 0.7 });
    assert.equal(r.code, 'confidence', 'a confidence the learner did not type is refused');

    r = await commit(s, id);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.phase, 'ATTEMPTING');
    assert.equal(r.entry_scaffold, undefined, 'the opening help waits until they ask');

    r = await s.call('request_hint', { episode_id: id, asked: 'give me a hint' });
    assert.equal(r.code, 'no_learner_request', 'no hint without the learner asking (INV-05)');
    s.say('give me a hint');
    r = await s.call('request_hint', { episode_id: id, asked: 'give me a hint' });
    assert.equal(r.entry_scaffold.rung, 4);
    assert.ok(Array.isArray(r.entry_scaffold.worked_examples));

    s.write(id, BRUTE_TWO_SUM + '# verdict: WA 3/10\n');
    r = await s.call('submit', { episode_id: id });
    assert.equal(s.lastDecision, 'ask', 'submit stays a host confirmation');
    assert.equal(r.verdict, 'WA');
    assert.equal(r.phase, 'FAILURE_ANALYSIS');
    assert.equal(r.failing_case, undefined, 'the failing case is withheld (INV-08)');
    s.advance(10_000);
    r = await s.call('submit', { episode_id: id });
    assert.equal(r.code, 'predict_first');

    s.say('I think duplicates break it');
    r = await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'I think duplicates break it' });
    assert.deepEqual(r.failing_case, { input: '[3,3]', expected: '[0,1]', actual: '[]' });
    assert.equal(r.phase, 'ATTEMPTING');

    s.advance(10_000);
    s.write(id, HASH_TWO_SUM);
    r = await s.call('submit', { episode_id: id });
    assert.equal(r.verdict, 'AC');
    assert.equal(r.phase, 'CONSOLIDATING');
    s.advance(10_000);
    r = await s.call('submit', { episode_id: id });
    assert.equal(r.code, 'after_ac', 'no submits after the first AC (KNOWLEDGE §4.2)');

    r = await s.call('record', { episode_id: id, kind: 'link', text: 'like contains duplicate' });
    assert.equal(r.code, 'phase', 'a link comes only after the first self-explanation');
    s.say('It works because the map holds every earlier value, so the partner is one lookup away');
    r = await s.call('record', { episode_id: id, kind: 'self_explanation', text: 'the map holds every earlier value, so the partner is one lookup away' });
    assert.ok('contrast_approach' in r);
    assert.notEqual(r.contrast_approach?.approach_id, 'hash');

    s.say('From memory: it is like contains duplicate, both remember the values seen so far');
    r = await s.call('record', { episode_id: id, kind: 'link', text: 'it is like contains duplicate, both remember the values seen so far' });
    assert.ok(r.links.some((l) => l.result === 'noted'), 'a named item the learner has never met gets only "noted" (finding 13)');
    const exp = s.db.prepare("SELECT seen_via FROM item_exposure WHERE slug = 'contains-duplicate'").get();
    assert.ok(exp && JSON.parse(exp.seen_via).includes('named_in_link'), 'and it leaves the unseen pools');

    r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.outcome, 'solved');
    assert.match(r.provenance, /^hinted:4/, 'a scaffolded solve is hinted:e0, learning not evidence');
    const ep = s.ep(id);
    assert.equal(ep.approach_id, 'hash');
    assert.equal(ep.credited_skill, 'hashing');
    assert.equal(s.level('skill.hashing'), 'acquiring');
    assert.equal(s.level('tech.hash-seen-lookup'), 'acquiring');
    const succ = s.db.prepare("SELECT COUNT(*) AS n FROM node_evidence WHERE episode_id = ? AND kind = 'success'").get(id).n;
    assert.equal(succ, 0, 'a hinted solve never satisfies a gate');
    assert.ok(s.db.prepare("SELECT * FROM cards WHERE slug = 'two-sum'").get(), 'a re-test card exists');
  } finally { s.cleanup(); }
});

test('placement then acquisition: two independent attributed solves make hashing learned (INV-12)', async () => {
  const s = setup({ settings: { max_diagnostics_per_session: 2, goal_skills: ['hashing'] } });
  try {
    const { entry, started } = await s.startPlanned((e) => e.kind === 'diagnostic');
    assert.ok(entry, 'a placement diagnostic is planned for a skill with no evidence');
    assert.equal(started.mode, 'diagnostic');
    assert.notEqual(started.title, entry.slug, 'diagnostics hide the title');
    const id = started.episode_id;
    const h = await s.call('request_hint', { episode_id: id, asked: 'x' });
    assert.equal(h.code, 'diagnostic', 'diagnostics give no hints beyond L0 (INV-19)');
    await commit(s, id, 'remember values in a dictionary as I scan');
    assert.ok(HASHING_SOLUTIONS[entry.slug], 'diagnostic item ' + entry.slug);
    s.write(id, HASHING_SOLUTIONS[entry.slug]);
    let r = await s.call('submit', { episode_id: id });
    assert.equal(r.verdict, 'AC', JSON.stringify(r));
    r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(r.provenance, 'independent', JSON.stringify(r));
    assert.equal(s.level('skill.hashing'), 'acquiring', 'one solve is not learned');

    s.advance(DAY);
    s.say('Next I want group-anagrams');
    r = await s.call('start_episode', { item: 'group-anagrams' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.entry_scaffold, null, 'a viable diagnostic means attempt first (e0 = 0)');
    const id2 = r.episode_id;
    await commit(s, id2, 'sort each word to make a key and group by it', '80%');
    s.write(id2, GA_SORTED);
    r = await s.call('submit', { episode_id: id2 });
    assert.equal(r.verdict, 'AC');
    s.say('Anagrams share the sorted key, so one dictionary pass groups them');
    await s.call('record', { episode_id: id2, kind: 'self_explanation', text: 'Anagrams share the sorted key, so one dictionary pass groups them' });
    r = await s.call('close_episode', { episode_id: id2, reason: 'ac' });
    assert.equal(r.provenance, 'independent');
    assert.equal(s.level('skill.hashing'), 'learned', 'two distinct items, one sanitized, one Medium');
    // The same gate on every laddered node: credited by both solves -> learned; by one -> acquiring.
    const c1 = new Set(JSON.parse(s.ep(id).credited_nodes));
    const c2 = new Set(JSON.parse(s.ep(id2).credited_nodes));
    assert.ok(c2.has('ds.hash-map') && c2.has('tech.canonical-key-grouping'));
    for (const n of new Set([...c1, ...c2])) {
      assert.equal(s.level(n), c1.has(n) && c2.has(n) ? 'learned' : 'acquiring', n);
    }
    assert.ok(r.level_changes.some((d) => d.node === 'skill.hashing' && d.to === 'learned'));

    const before = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), before, 'replaying the log gives the same projections');
  } finally { s.cleanup(); }
});

test('a brute-force AC credits only the brute-force nodes, never the item label (KNOWLEDGE §4.2 defect)', async () => {
  const s = setup();
  try {
    s.say('let me try two-sum');
    let r = await s.call('start_episode', { item: 'two-sum' });
    const id = r.episode_id;
    await commit(s, id, 'check every pair');
    s.write(id, BRUTE_TWO_SUM);
    r = await s.call('submit', { episode_id: id });
    assert.equal(r.verdict, 'AC');
    r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    const ep = s.ep(id);
    // brute's signature is one generic feature (nested_loop): a weak match names the approach, so the
    // optimize follow-up below still works, but credits no node and no skill.
    assert.equal(ep.approach_id, 'brute');
    assert.equal(ep.credited_skill, null);
    assert.deepEqual(JSON.parse(ep.credited_nodes), []);
    assert.match(r.follow_up || '', /faster approach exists/, 'an optimize follow-up is offered without naming it');
    s.advance(DAY);
    s.newSession();
    const plan = await s.call('session_plan', {});
    const opt = s.db.prepare("SELECT * FROM plan_items WHERE kind = 'optimize' AND superseded = 0").get();
    assert.ok(opt && opt.slug === 'two-sum', 'the follow-up is planned (the one exception to the unseen rule)');
    assert.ok(plan.items.some((i) => i.planned_item_id === opt.planned_item_id));
  } finally { s.cleanup(); }
});

test('a TLE with the slow approach then an AC with the fast one is optimize evidence', async () => {
  const s = setup();
  try {
    s.say('I pick longest-substring-without-repeating-characters');
    let r = await s.call('start_episode', { item: 'longest-substring-without-repeating-characters' });
    const id = r.episode_id;
    await commit(s, id, 'try every start and extend while characters are new', '60%');
    s.write(id, BRUTE_LONGEST + '# verdict: TLE 900/987\n');
    r = await s.call('submit', { episode_id: id });
    assert.equal(r.verdict, 'TLE');
    s.say('too slow because I restart at every index');
    await s.call('record', { episode_id: id, kind: 'failure_prediction', text: 'too slow because I restart at every index' });
    s.advance(10_000);
    s.write(id, WINDOW_LONGEST);
    r = await s.call('submit', { episode_id: id });
    assert.equal(r.verdict, 'AC');
    r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(s.ep(id).approach_id, 'window');
    // Opening help was ready here (unseen skill) but never asked for, so this is their own solve and earns the credit.
    assert.equal(r.provenance, 'independent');
    const xf = s.db.prepare("SELECT kind FROM node_evidence WHERE episode_id = ? AND kc_id = 'xf.nested-scan-to-window'").all(id).map((x) => x.kind);
    assert.ok(xf.includes('optimize'), JSON.stringify(xf));
  } finally { s.cleanup(); }
});

test('reveal needs a plan and the learner request, nothing else, and makes the attempt assisted', async () => {
  const s = setup();
  try {
    s.say('two-sum please');
    let r = await s.call('start_episode', { item: 'two-sum' });
    const id = r.episode_id;
    s.say('I give up, show me the solution');
    r = await s.call('reveal', { episode_id: id, asked: 'I give up, show me the solution' });
    assert.equal(r.code, 'phase', 'no reveal before a plan (INV-01)');
    await commit(s, id);
    r = await s.call('reveal', { episode_id: id, asked: 'show it to me' });
    assert.equal(r.code, 'no_learner_request', 'the quote must be the learner\'s (INV-07)');
    r = await s.call('reveal', { episode_id: id, asked: 'I give up, show me the solution' });
    assert.equal(s.lastDecision, 'ask');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.phase, 'REVEALED');
    s.say('The key idea is to look up the complement in a map');
    await s.call('record', { episode_id: id, kind: 'restatement', text: 'The key idea is to look up the complement in a map' });
    r = await s.call('close_episode', { episode_id: id, reason: 'revealed' });
    assert.equal(r.provenance, 'assisted(reveal)');
    assert.equal(r.next_retest_days, 1, 'a reveal schedules a re-solve in one day');
  } finally { s.cleanup(); }
});

test('the leak audit: full solution code before AC contaminates the attempt and asks for a restatement', async () => {
  const s = setup();
  try {
    s.say('two-sum');
    let r = await s.call('start_episode', { item: 'two-sum' });
    const id = r.episode_id;
    await commit(s, id);
    const out = s.assistant('Here is how you do it:\n\n```python\n' + HASH_TWO_SUM + '```\n');
    assert.equal(out?.decision, 'block', 'one follow-up continuation on a full leak');
    assert.ok(s.events('leak_detected').some((e) => e.payload.severity === 'full'));
    s.write(id, HASH_TWO_SUM);
    r = await s.call('submit', { episode_id: id });
    assert.equal(r.verdict, 'AC');
    r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.match(r.provenance, /^(contaminated|assisted\(agent_code\))$/, 'leaked or copied evidence cannot count');
    assert.equal(s.ep(id).evidence_w, 0);
  } finally { s.cleanup(); }
});

test('unattested calls still work but never satisfy a gate', async () => {
  const s = setup({ settings: { max_diagnostics_per_session: 1, goal_skills: ['hashing'] } });
  try {
    const plan = await s.call('session_plan', {}, { attest: false });
    const entry = s.db.prepare("SELECT * FROM plan_items WHERE kind = 'diagnostic' AND superseded = 0").get();
    let r = await s.call('start_episode', { item: entry.planned_item_id }, { attest: false });
    assert.equal(r.ok, true, JSON.stringify(r));
    const id = r.episode_id;
    s.say('dictionary of seen values. 90%');
    await s.call('record', { episode_id: id, kind: 'plan', text: 'dictionary of seen values', confidence: 0.9 }, { attest: false });
    s.write(id, HASH_TWO_SUM);
    await s.call('submit', { episode_id: id }, { attest: false });
    r = await s.call('close_episode', { episode_id: id, reason: 'ac' }, { attest: false });
    assert.equal(s.ep(id).attested_all, 0);
    assert.equal(s.ep(id).evidence_w, 0);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM node_evidence WHERE episode_id = ? AND kind = 'success'").get(id).n, 0);
  } finally { s.cleanup(); }
});

test('the clock abandons an idle episode at 2τ, and a parked problem needs the learner\'s own words', async () => {
  const s = setup();
  try {
    s.say('two-sum');
    let r = await s.call('start_episode', { item: 'two-sum' });
    const id = r.episode_id;
    r = await s.call('close_episode', { episode_id: id, reason: 'parked', asked: 'I want to stop' });
    assert.equal(r.code, 'no_learner_request');
    s.advance(3 * 60 * MIN);
    r = await s.call('session_plan', {});
    assert.equal(s.ep(id).outcome, 'abandoned', 'INV-18');
    assert.equal(s.ep(id).is_lapse, 0, 'abandonment is never a lapse');
  } finally { s.cleanup(); }
});

test('INV-21: outside a valid launch the tutor serves only a stub', async () => {
  const s = setup();
  try {
    s.ctx.launchOk = false;
    const r = await s.call('session_plan', {}, { attest: false });
    assert.equal(r.code, 'no_launch');
  } finally { s.cleanup(); }
});
