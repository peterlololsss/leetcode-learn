// Session order, masking, checks and retention, end to end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, DAY, HASH_TWO_SUM, HASHING_SOLUTIONS } from './harness.js';
import { instantiate, isActive } from '../../dist/lib/checks/index.js';
import { templateById, templates as allTemplates, installCatalog } from '../../dist/lib/catalog.js';
import { rebuild } from '../../dist/lib/projector.js';
import { loadCatalog } from '../../dist/lib/learnctl/core.js';
import { CATALOG_DIR } from '../../dist/lib/paths.js';
import { checkCtx, pickCheck, keyDigest, buildPlan } from '../../dist/lib/planner.js';
import { targetNode } from '../../dist/lib/content.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';

function seedLearned(s, skills) {
  for (const k of skills) {
    s.db.prepare(`INSERT INTO skill_state (skill_id, level, updated_event_id) VALUES (?, 'learned', 0)
                  ON CONFLICT(skill_id) DO UPDATE SET level = 'learned'`).run(k);
  }
}

test('transfer probes come first, and the map waits until they have started (KNOWLEDGE §5.3, §8)', async () => {
  const s = setup();
  try {
    seedLearned(s, ['hashing', 'two-pointers', 'sliding-window']);
    const plan = await s.call('session_plan', {});
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const items = s.db.prepare('SELECT * FROM plan_items WHERE session_id = ? AND superseded = 0 ORDER BY position').all(s.sessionId);
    assert.ok(items.length >= 1 && items[0].kind === 'transfer', 'probes first: ' + items.map((i) => i.kind).join(','));
    assert.ok(items.filter((i) => i.kind === 'transfer').length <= 2);
    for (const it of plan.items) assert.deepEqual(Object.keys(it).filter((k) => !['planned_item_id', 'est_min', 'choice'].includes(k)), [], 'opaque ids only');
    assert.ok(!JSON.stringify(plan.items).includes(items[0].slug), 'no slug reaches the agent');

    const map = await s.call('session_plan', { view: 'map' });
    assert.equal(map.code, 'after_probes', 'no map before the probes');

    const probe = items[0];
    const r = await s.call('start_episode', { item: probe.planned_item_id });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.mode, 'transfer');
    assert.match(r.title, /^Problem /, 'transfer titles are always opaque');
    assert.equal(r.difficulty, undefined, 'transfer hides difficulty');
    const ep = s.ep(r.episode_id);
    assert.equal(ep.sanitized, 1);
    assert.equal(ep.eligible_skills, 3);
  } finally { s.cleanup(); }
});

test('a probe cannot start after another episode in the same session', async () => {
  const s = setup();
  try {
    seedLearned(s, ['hashing', 'two-pointers', 'sliding-window']);
    await s.call('session_plan', {});
    const probe = s.db.prepare("SELECT * FROM plan_items WHERE kind = 'transfer' AND superseded = 0").get();
    assert.ok(probe);
    s.say('I want two-sum first');
    let r = await s.call('start_episode', { item: 'two-sum' });
    assert.equal(r.ok, true);
    s.say('park this one please');
    r = await s.call('close_episode', { episode_id: r.episode_id, reason: 'parked', asked: 'park this one please' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.outcome, 'parked');
    r = await s.call('start_episode', { item: probe.planned_item_id });
    assert.equal(r.code, 'probe_order');
  } finally { s.cleanup(); }
});

test('a code-graded check gives a badge, never a level; only the first answer is graded', async () => {
  const s = setup({ settings: { max_diagnostics_per_session: 0 } });
  try {
    s.db.prepare(`INSERT INTO kc_state (kc_id, level, due_ms, interval_days, updated_event_id) VALUES ('ds.binary-heap', 'unseen', ?, 3, 0)`).run(s.now() - 1000);
    const plan = await s.call('session_plan', {});
    assert.equal(plan.summary.due_checks, 1, 'due checks are a count');
    const entry = s.db.prepare("SELECT * FROM plan_items WHERE kind = 'check' AND superseded = 0").get();
    assert.ok(entry, 'the due check is planned');
    let r = await s.call('start_episode', { item: entry.planned_item_id });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.format, 'check');
    const t = templateById(s.db, entry.template_id);
    const inst = instantiate(t, entry.seed, checkCtx(s.db));
    assert.ok(!r.prompt.includes(inst.display_key), 'the key never appears in the prompt');
    const answer = typeof inst.display_key === 'string' ? inst.display_key : JSON.stringify(inst.key);
    s.say(`My answer: ${answer}`);
    r = await s.call('record', { episode_id: r.episode_id, kind: 'check_answer', text: `My answer: ${answer}` });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.correct, true, JSON.stringify(r));
    const id = r.episode_id;
    s.say('actually [1, 2, 3]');
    r = await s.call('record', { episode_id: id, kind: 'check_answer', text: 'actually [1, 2, 3]' });
    assert.equal(r.code, 'phase', 'the instance is answered; later answers are not graded');
    r = await s.call('close_episode', { episode_id: id, reason: 'answered' });
    assert.equal(r.ok, true, JSON.stringify(r));
    const st = s.db.prepare("SELECT * FROM kc_state WHERE kc_id = 'ds.binary-heap'").get();
    assert.equal(st.level, 'unseen', 'checks never change a level');
    const badges = JSON.parse(st.badges);
    assert.equal(badges[t.form].n, 1);
    assert.ok(st.due_ms > s.now() + 6 * DAY, 'a correct answer grows the check interval x2.5');
  } finally { s.cleanup(); }
});

test('retained needs a timed, sanitized cold re-solve at least 7 days after last seeing the item', async () => {
  const s = setup({ settings: { max_diagnostics_per_session: 2, goal_skills: ['hashing'] } });
  try {
    const { entry, started } = await s.startPlanned((e) => e.kind === 'diagnostic');
    let id = started.episode_id;
    s.say('a set or map of seen values. 80%');
    await s.call('record', { episode_id: id, kind: 'plan', text: 'a set or map of seen values', confidence: 0.8 });
    s.write(id, HASHING_SOLUTIONS[entry.slug]);
    await s.call('submit', { episode_id: id });
    await s.call('close_episode', { episode_id: id, reason: 'ac' });
    s.advance(DAY);
    s.say('I want group-anagrams');
    let r = await s.call('start_episode', { item: 'group-anagrams' });
    id = r.episode_id;
    s.say('sorted letters as the key, then group. 75%');
    await s.call('record', { episode_id: id, kind: 'plan', text: 'sorted letters as the key, then group', confidence: 0.75 });
    s.write(id, 'class Solution:\n    def solve(self, strs):\n        g = {}\n        for w in strs:\n            g.setdefault("".join(sorted(w)), []).append(w)\n        return list(g.values())\n');
    await s.call('submit', { episode_id: id });
    s.say('same letters give the same sorted key');
    await s.call('record', { episode_id: id, kind: 'self_explanation', text: 'same letters give the same sorted key' });
    await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(s.level('skill.hashing'), 'learned');

    s.advance(8 * DAY);
    s.newSession();
    const plan = await s.call('session_plan', { budget_min: 120 });
    const retests = s.db.prepare("SELECT * FROM plan_items WHERE session_id = ? AND kind = 'retest' AND superseded = 0 ORDER BY position").all(s.sessionId);
    assert.equal(retests.length, 2, 'both solved items are due: ' + JSON.stringify(plan.items));
    const retest = retests.find((x) => x.slug === 'group-anagrams');
    r = await s.call('start_episode', { item: retest.planned_item_id });
    assert.equal(r.mode, 'retrieval');
    id = r.episode_id;
    assert.equal(s.ep(id).item_gap_days >= 7, true);
    s.say('group by the sorted word. 90%');
    await s.call('record', { episode_id: id, kind: 'plan', text: 'group by the sorted word', confidence: 0.9 });
    s.write(id, 'class Solution:\n    def solve(self, strs):\n        out = {}\n        for w in strs:\n            k = "".join(sorted(w))\n            out.setdefault(k, []).append(w)\n        return list(out.values())\n');
    await s.call('submit', { episode_id: id });
    r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(r.provenance, 'independent');
    assert.equal(s.level('skill.hashing'), 'retained', JSON.stringify(r.level_changes));
  } finally { s.cleanup(); }
});

test('a fixed-task check is one instance whatever the seed: after a graded answer it is embargoed (templates#T1)', async () => {
  const s = setup({ settings: { max_diagnostics_per_session: 0 } });
  try {
    const node = 'tech.two-pointers-opposite';
    const tid = 'chk.two-pointer-unsorted-counterexample';
    const t = templateById(s.db, tid);
    assert.equal(t.generator.kind, 'fixed_task');
    const a = instantiate(t, 1, checkCtx(s.db));
    const b = instantiate(t, 2, checkCtx(s.db));
    assert.equal(a.prompt, b.prompt, 'every seed gives the same task');
    assert.equal(keyDigest(t, a), keyDigest(t, b), 'so the embargo key ignores the seed');
    const trace = templateById(s.db, 'chk.binary-search-lohi-trace');
    assert.notEqual(keyDigest(trace, instantiate(trace, 1, checkCtx(s.db))), keyDigest(trace, instantiate(trace, 2, checkCtx(s.db))), 'seeded tasks keep per-instance keys');

    const tpls = allTemplates(s.db).filter((x) => isActive(x));
    assert.equal(pickCheck(s.db, s.ctx, tpls, node, s.now())?.template.id, tid, 'issued while never answered');

    s.db.prepare(`INSERT INTO kc_state (kc_id, level, due_ms, interval_days, updated_event_id) VALUES (?, 'unseen', ?, 3, 0)`).run(node, s.now() - 1000);
    await s.call('session_plan', {});
    const entry = s.db.prepare("SELECT * FROM plan_items WHERE kind = 'check' AND superseded = 0").get();
    assert.equal(entry?.template_id, tid);
    let r = await s.call('start_episode', { item: entry.planned_item_id });
    assert.equal(r.ok, true, JSON.stringify(r));
    s.say('nums = [1, 2, 3], target = 4');
    r = await s.call('record', { episode_id: r.episode_id, kind: 'check_answer', text: 'nums = [1, 2, 3], target = 4' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.correct, false, 'a sorted input is not a counterexample');
    await s.call('close_episode', { episode_id: r.episode_id, reason: 'answered' });

    s.advance(2 * DAY);
    assert.equal(pickCheck(s.db, s.ctx, tpls, node, s.now()), null, 'the same task under a new seed is not re-issued inside the embargo');
    s.advance(15 * DAY);
    assert.equal(pickCheck(s.db, s.ctx, tpls, node, s.now())?.template.id, tid, 'issued again after the embargo');
  } finally { s.cleanup(); }
});

test('placement diagnostic avoids the only practice item of a technique when the skill has another candidate (core#C12)', () => {
  const s = setup({ settings: { max_diagnostics_per_session: 3, goal_skills: ['two-pointers', 'stack', 'trie'] } });
  try {
    seedLearned(s, ['tree-traversal']); // trie's intro prerequisite
    const items = s.db.prepare(`SELECT i.*, q.skill_id AS primary_skill FROM items i LEFT JOIN v_q q ON q.slug = i.slug AND q.role = 'primary'
                                WHERE i.excluded = 0 AND i.pool = 'general'`).all().filter((i) => !i.premium);
    const per = new Map();
    for (const i of items) { const n = targetNode(s.db, i.slug)?.kc_id; if (n) per.set(n, (per.get(n) || 0) + 1); }
    const lone = (slug) => per.get(targetNode(s.db, slug)?.kc_id) === 1;
    const lowest = (skill) => Math.min(...items.filter((i) => i.primary_skill === skill).map((i) => i.b_rating));

    const plan = () => buildPlan(s.db, s.ctx, { sessionId: s.sessionId, nowMs: s.now() }).items.filter((e) => e.kind === 'diagnostic');
    const diags = plan();
    const by = Object.fromEntries(diags.map((d) => [d.skill, d.slug]));
    assert.deepEqual(Object.keys(by).sort(), ['stack', 'trie', 'two-pointers'], JSON.stringify(diags));

    // The old pick (the lowest-rated item) is a lone item for two-pointers and stack; the new pick is not.
    assert.ok(lone('remove-duplicates-from-sorted-array'), 'the catalog case this guards');
    for (const skill of ['two-pointers', 'stack']) {
      assert.equal(lone(by[skill]), false, `${skill}: ${by[skill]} is the only practice item of its technique`);
      const cands = items.filter((i) => i.primary_skill === skill && !lone(i.slug));
      assert.equal(s.db.prepare('SELECT b_rating FROM items WHERE slug = ?').get(by[skill]).b_rating, Math.min(...cands.map((i) => i.b_rating)),
        `${skill}: the lowest-rated non-lone item`);
    }
    // Every trie item is the only one of its technique: fall back to the lowest-rated item.
    assert.ok(items.filter((i) => i.primary_skill === 'trie').every((i) => lone(i.slug)));
    assert.ok(lone(by.trie));
    assert.equal(s.db.prepare('SELECT b_rating FROM items WHERE slug = ?').get(by.trie).b_rating, lowest('trie'));

    // Deterministic for the learner.
    assert.deepEqual(plan().map((d) => d.slug), diags.map((d) => d.slug));
  } finally { s.cleanup(); }
});

test('one plan never holds the same check twice: a due node with an open hypothesis or fragile flag (templates#R3-1)', async () => {
  for (const node of ['tech.binary-search-bounds', 'tech.two-pointers-opposite']) {
    const s = setup({ settings: { max_diagnostics_per_session: 0 } });
    try {
      s.db.prepare(`INSERT INTO kc_state (kc_id, level, due_ms, interval_days, fragile, updated_event_id) VALUES (?, 'unseen', ?, 3, 1, 0)`).run(node, s.now() - 1000);
      await s.call('session_plan', {});
      const rows = s.db.prepare("SELECT kind, template_id, seed FROM plan_items WHERE kind IN ('check','integrity') AND superseded = 0 AND template_id IS NOT NULL").all();
      assert.ok(rows.some((r) => r.kind === 'check'), node + ': the due check is planned');
      const keys = rows.map((r) => { const t = templateById(s.db, r.template_id); return keyDigest(t, instantiate(t, r.seed, checkCtx(s.db))); });
      assert.equal(new Set(keys).size, keys.length, node + ': ' + JSON.stringify(rows));
    } finally { s.cleanup(); }
  }
});

test('a node whose only check is an embargoed fixed task is not announced as due (templates#R3-2)', async () => {
  const s = setup({ settings: { max_diagnostics_per_session: 0 } });
  try {
    const node = 'tech.two-pointers-opposite';
    s.db.prepare(`INSERT INTO kc_state (kc_id, level, due_ms, interval_days, updated_event_id) VALUES (?, 'unseen', ?, 3, 0)`).run(node, s.now() - 1000);
    await s.call('session_plan', {});
    const entry = s.db.prepare("SELECT * FROM plan_items WHERE kind = 'check' AND superseded = 0").get();
    let r = await s.call('start_episode', { item: entry.planned_item_id });
    s.say('nums = [1, 2, 3], target = 4');
    r = await s.call('record', { episode_id: r.episode_id, kind: 'check_answer', text: 'nums = [1, 2, 3], target = 4' });
    await s.call('close_episode', { episode_id: r.episode_id, reason: 'answered' });
    const t0 = s.now();
    s.advance(3 * DAY); s.newSession();
    let p = await s.call('session_plan', {});
    assert.equal(p.summary.due_checks, 0, 'due by its interval, but nothing can be served inside the embargo');
    s.advance(t0 + 14.5 * DAY - s.now()); s.newSession();
    p = await s.call('session_plan', {});
    assert.equal(p.summary.due_checks, 1);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM plan_items WHERE session_id = ? AND kind = 'check' AND superseded = 0").get(s.sessionId).n, 1);
  } finally { s.cleanup(); }
});

// core#R3C-01: the core's only Easy item in a skill is often its placement item. An unsolved placement item comes
// back once as scaffolded practice, and within a skill the technique with the easiest open item comes first.
function coreSetup(goal, maxDiag = 2) {
  const s = setup({ settings: { max_diagnostics_per_session: maxDiag, goal_skills: goal } });
  installCatalog(s.db, loadCatalog(CATALOG_DIR), { nowMs: s.now() });
  s.ctx.simulation = false;
  s.ctx.params = { ...s.ctx.params, fringe_choices_max: 10 };
  rebuild(s.db, s.ctx);
  return s;
}
const corePlan = (s) => buildPlan(s.db, s.ctx, { sessionId: s.sessionId, nowMs: s.now() }).items;
const show = (plan) => JSON.stringify(plan.map((e) => [e.kind, e.slug, e.reason]));

async function placementThenClose(s, skill, how) {
  const { entry, started } = await s.startPlanned((e) => e.kind === 'diagnostic' && e.reason === 'placement:' + skill);
  assert.ok(started?.episode_id, JSON.stringify(started));
  const id = started.episode_id;
  if (how === 'no_first_step') {
    await s.call('close_episode', { episode_id: id, reason: 'no_first_step' });
  } else {
    s.say('I would loop over it. 30%');
    await s.call('record', { episode_id: id, kind: 'plan', text: 'I would loop over it', confidence: 0.3 });
    if (how === 'timeout') {
      s.advance(60 * 60_000);
      await s.call('close_episode', { episode_id: id, reason: 'timeout' });
      assert.ok(['timeout', 'abandoned'].includes(s.ep(id).outcome), s.ep(id).outcome);
    } else if (how === 'reveal') {
      s.advance(60 * 60_000);
      s.say('please show me the solution');
      const rv = await s.call('reveal', { episode_id: id, asked: 'please show me the solution' });
      assert.ok(rv.solution, 'the check ends, and the problem is shown as practice: ' + JSON.stringify(rv));
      assert.equal(s.ep(id).outcome, 'parked');
      s.say('thanks');
      await s.call('close_episode', { episode_id: rv.now_practice.episode_id, reason: 'revealed' });
      assert.equal(s.ep(rv.now_practice.episode_id).outcome, 'revealed');
    } else if (how === 'reveal in an older log') {
      s.advance(60 * 60_000);
      // Older logs hold reveals in placement episodes; the plan must still honour them.
      appendEvent(s.db, s.ctx, { type: 'reveal', actor: 'agent', source: SRC.tutor, capture: 'observed', attested: 1, session_id: s.sessionId, episode_id: id, slug: entry.slug, payload: { topic_id: '42', learner_confirmed: true } });
      await s.call('close_episode', { episode_id: id, reason: 'timeout' });
    } else if (how === 'ac') {
      s.write(id, 'class Solution:\n    def solve(self, s):\n        st = []\n        for c in s:\n            st.append(c)\n        return not st\n');
      await s.call('submit', { episode_id: id });
      await s.call('close_episode', { episode_id: id, reason: 'ac' });
      assert.ok(['solved', 'solved_unconsolidated'].includes(s.ep(id).outcome), s.ep(id).outcome);
    }
  }
  return entry.slug;
}

for (const [skill, easy] of [['stack', 'valid-parentheses'], ['prefix-sum', 'range-sum-query-immutable'], ['binary-search', 'search-insert-position']]) {
  for (const how of ['no_first_step', 'timeout']) {
    test(`${skill}: an unsolved placement item (${how}) returns once as the first scaffolded item (core#R3C-01)`, async () => {
      const s = coreSetup([skill]);
      try {
        assert.equal(await placementThenClose(s, skill, how), easy);
        s.advance(DAY); s.newSession();
        const plan = corePlan(s);
        assert.equal(plan.filter((e) => e.kind === 'acquisition' && e.skill === skill)[0]?.slug, easy, show(plan));
        assert.ok(!plan.some((e) => e.kind === 'retest' && e.slug === easy), 'not also a due re-test');
        const { started } = await s.startPlanned((e) => e.kind === 'acquisition' && e.slug === easy);
        assert.ok(started?.episode_id, 'start refused: ' + JSON.stringify(started));
        assert.equal(s.events('episode_started').at(-1).payload.e0, 4, 'scaffolded');
        assert.equal(s.ep(started.episode_id).e0, 0, 'and nothing counts as given yet');
        assert.equal(s.ep(started.episode_id).unseen_at_start, 0);
        await s.call('close_episode', { episode_id: started.episode_id, reason: 'no_first_step' });
        s.advance(DAY); s.newSession();
        assert.ok(!corePlan(s).some((e) => e.kind === 'acquisition' && e.slug === easy), 'only once');
      } finally { s.cleanup(); }
    });
  }
}

for (const how of ['ac', 'reveal', 'reveal in an older log']) {
  test(`a placement item the learner solved or was shown (${how}) does not return as practice (core#R3C-01)`, async () => {
    const s = coreSetup(['stack']);
    try {
      const slug = await placementThenClose(s, 'stack', how);
      s.advance(DAY); s.newSession();
      const plan = corePlan(s);
      assert.ok(!plan.some((e) => e.kind === 'acquisition' && e.slug === slug), show(plan));
    } finally { s.cleanup(); }
  });
}

test('within a skill the technique with the easiest open item comes first, for every learner (core#R3C-01)', () => {
  const s = coreSetup(['prefix-sum', 'binary-search'], 0);
  try {
    for (let k = 0; k < 24; k++) {
      s.ctx.learnerUuid = 'learner-' + k;
      const plan = corePlan(s);
      for (const [skill, easy] of [['prefix-sum', 'range-sum-query-immutable'], ['binary-search', 'search-insert-position']]) {
        const first = plan.find((e) => e.kind === 'acquisition' && e.skill === skill);
        assert.equal(first?.slug, easy, `${s.ctx.learnerUuid}: ${show(plan)}`);
      }
    }
  } finally { s.cleanup(); }
});

test('a skill topic serves only items whose target technique belongs to that skill, for every learner (final check core#FC-01)', () => {
  const s = coreSetup(['hashing', 'two-pointers', 'sliding-window', 'prefix-sum', 'binary-search', 'stack'], 0);
  try {
    let checked = 0;
    for (let k = 0; k < 24; k++) {
      s.ctx.learnerUuid = 'learner-' + k;
      for (const e of corePlan(s).filter((x) => x.kind === 'acquisition' && x.slug)) {
        const node = targetNode(s.db, e.slug);
        assert.ok(node, e.slug);
        assert.ok(e.skill, JSON.stringify(e));
        assert.equal(node.parent_id, `skill.${e.skill}`, `${s.ctx.learnerUuid}: ${e.slug} offered under ${e.skill}`);
        checked++;
      }
    }
    assert.ok(checked >= 24, `checked ${checked} acquisition entries`);
  } finally { s.cleanup(); }
});

test('the placement cap holds per session: planning again after a diagnostic does not add more (final check core#FC-04)', async () => {
  const s = coreSetup(['hashing', 'two-pointers', 'prefix-sum', 'binary-search', 'stack'], 2);
  try {
    const started = [];
    for (let k = 0; k < 6; k++) {
      const { started: ep } = await s.startPlanned((e) => e.kind === 'diagnostic');
      if (!ep?.episode_id) break;
      started.push(ep.episode_id);
      await s.call('close_episode', { episode_id: ep.episode_id, reason: 'no_first_step' });
    }
    assert.equal(started.length, 2, 'two diagnostics in the session, however often the plan is asked for');
    assert.equal(corePlan(s).filter((e) => e.kind === 'diagnostic').length, 0, 'the cap is used up for this session');
    s.newSession();
    assert.ok(corePlan(s).some((e) => e.kind === 'diagnostic'), 'a new session may place again');
  } finally { s.cleanup(); }
});

test('a lohi trace written as a table is asked again with the form to use, then graded (final check templates#FT-3)', async () => {
  const s = setup({ settings: { max_diagnostics_per_session: 0 } });
  try {
    s.db.prepare(`INSERT INTO kc_state (kc_id, level, due_ms, interval_days, updated_event_id) VALUES ('impl.binary-search-template', 'unseen', ?, 3, 0)`).run(s.now() - 1000);
    await s.call('session_plan', {});
    const entry = s.db.prepare("SELECT * FROM plan_items WHERE kind = 'check' AND template_id = 'chk.binary-search-lohi-trace' AND superseded = 0").get();
    assert.ok(entry, 'the due trace is planned');
    let r = await s.call('start_episode', { item: entry.planned_item_id });
    const id = r.episode_id;
    const k = instantiate(templateById(s.db, entry.template_id), entry.seed, checkCtx(s.db)).key;
    const table = 'lo hi mid\n' + k.pairs.map(([l, h]) => `${l} ${h} ${Math.floor((l + h) / 2)}`).join('\n') + `\nfinal lo = ${k.final}`;
    s.say(table);
    r = await s.call('record', { episode_id: id, kind: 'check_answer', text: table });
    assert.equal(r.graded, false, JSON.stringify(r));
    assert.equal(r.ambiguous, true);
    assert.match(r.note, /bracketed pairs and then the final lo/);
    assert.doesNotMatch(r.note, /more than one candidate/);
    const pairs = k.pairs.map(([l, h]) => `(${l}, ${h})`).join(', ') + `, final lo = ${k.final}`;
    s.say(pairs);
    r = await s.call('record', { episode_id: id, kind: 'check_answer', text: pairs });
    assert.equal(r.correct, true, JSON.stringify(r));
  } finally { s.cleanup(); }
});

test('simulation with the mock judge plans only problems the mock serves (ctx.simSlugs)', async () => {
  const { MOCK_SLUGS } = await import('../mock/leetcode-mock.js');
  const s = coreSetup(['hashing', 'two-pointers', 'sliding-window'], 3);
  try {
    s.ctx.simulation = true;
    const before = corePlan(s).filter((e) => e.slug);
    assert.ok(before.some((e) => !MOCK_SLUGS.includes(e.slug)), 'the case this guards: the core plans problems the mock lacks');
    s.ctx.simSlugs = MOCK_SLUGS;
    const after = corePlan(s).filter((e) => e.slug);
    assert.ok(after.length > 0, show(after));
    for (const e of after) assert.ok(MOCK_SLUGS.includes(e.slug), show(after));
    s.ctx.simulation = false; // a real launch ignores simSlugs
    const real = show(corePlan(s));
    s.ctx.simSlugs = undefined;
    assert.equal(real, show(corePlan(s)));
  } finally { s.cleanup(); }
});
