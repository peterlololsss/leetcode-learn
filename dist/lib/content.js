// Teaching content, taken only from vetted catalog fields (KNOWLEDGE §3.5): the model explains from
// this instead of improvising. Rung specs carry an explicit must_not list (DESIGN §2.4).
import { kcRow, approachesFor, transformsFor, transformTargetsFrom, itemRow, leakTermsForItem } from './catalog.js';
import { auditBlocks } from './leak.js';
import { pj, hashInt, sortBy } from './util.js';

export const RUNG_SPECS = Object.freeze({
  0: { content: 'a metacognitive prompt: restate, brute force, where it wastes work, a small example by hand', must_not: ['anything solution-specific'] },
  1: { content: 'which aspect of the problem to examine', must_not: ['the technique name', 'the invariant', 'steps', 'code', 'the optimal complexity'] },
  2: { content: 'the technique and its invariant', must_not: ['steps', 'pseudocode', 'code', 'bounds', 'the state definition'] },
  3: { content: 'the subgoal skeleton (labels only)', must_not: ['code', 'filled-in conditions'] },
  4: { content: 'a worked example of a different, isomorphic problem; ask the learner to map each step', must_not: ["the target's signature, variables or input/output"] },
});

/** The item's primary approach: passing, crediting the item's primary skill, preferring a transform's faster end. */
export function targetApproach(db, slug, { simulation = true } = {}) {
  const item = itemRow(db, slug);
  const aps = approachesFor(db, slug, { simulation });
  const to = new Set(transformsFor(db, slug).map((t) => t.to_approach));
  const passing = aps.filter((a) => a.passes !== 'false');
  return passing.find((a) => to.has(a.approach_id) && a.skill_id === item?.primary_skill)
    || passing.find((a) => a.skill_id === item?.primary_skill)
    || passing.find((a) => to.has(a.approach_id))
    || passing[0] || null;
}

/** The technique node the item's primary approach rests on: the one in the item's primary skill if there is one, else its first technique (or first laddered core node). */
export function targetNode(db, slug) {
  const a = targetApproach(db, slug);
  if (!a) return null;
  const ids = a.core_laddered.length ? a.core_laddered : a.core_all;
  const rows = ids.map((id) => kcRow(db, id)).filter(Boolean);
  // The technique of the skill the item practises: an approach that also uses an earlier skill's technique
  // (frequency counts inside a window) must not get that earlier technique's worked examples and subgoals.
  const skill = itemRow(db, slug)?.primary_skill;
  const techs = rows.filter((r) => r.kind === 'technique');
  return techs.find((r) => skill && r.parent_id === `skill.${skill}`) || techs[0] || rows[0] || null;
}

/**
 * Whether LeetCode's first official hint may be served as rung 1. Rung 1 names which aspect of the problem to examine
 * and never a structure, the technique, its invariant, steps, code or the optimal complexity (DESIGN §2.4). Official
 * hints often name the structure ("Use a stack"), so a hint is served only if it:
 *   - has no image (the tutor relays text, and such hints point at the picture);
 *   - states no complexity;
 *   - names no structure or technique, even a generic one that leak terms leave out for precision in conversation;
 *   - opens no sentence with an instruction ("Sort the events…");
 *   - passes the audit a tutor turn passes at rung 0 in acquisition.
 * Prose that walks through the steps without naming anything still passes, which is why an applied core's own
 * rung-1 hints come first (rungContent). reason names the first rule that rejected the hint.
 * @returns {{ok: boolean, reason: string|null}}
 */
const COMPLEXITY = new RegExp([
  String.raw`\bO\s*\([^)]*\)`, String.raw`\b(?:time|space) complexity\b`, String.raw`\b(?:n\s*log\s*n|log\s*n|n\s*\^\s*2|n²)\b`,
  String.raw`\b(?:linear|logarithmic|constant|quadratic|cubic|linearithmic|exponential)(?:[- ]time|\s+(?:extra\s+)?space)\b`,
  String.raw`\b(?:in|with)\s+(?:one|a single)\s+pass\b`, '复杂度', '线性时间', '常数空间',
].join('|'), 'i');

const RUNG1_NAMES = new RegExp(String.raw`\b(?:stacks?|queues?|deques?|heaps?|priority queues?|hash(?:ing|es|maps?|sets?|tables?)?|hash (?:maps?|sets?|tables?)`
  + String.raw`|dictionar(?:y|ies)|dicts?|counters?|tries|trie|union[- ]find|disjoint sets?|segment trees?|fenwick|bit ?masks?|bitwise|xor`
  + String.raw`|two[- ]pointers?|pointers?|sliding windows?|windows?|prefix(?:es)?|suffix(?:es)?|cumulative|running (?:sums?|totals?)`
  + String.raw`|binary search|bisect|sort(?:s|ing)?|greedy|dynamic programming|dp|memo(?:i[sz]ation)?|recursi(?:on|ve)|backtrack(?:ing)?`
  + String.raw`|dfs|bfs|depth[- ]first|breadth[- ]first|topological|dijkstra|sweep|difference arrays?|monotonic|buckets?|divide and conquer|two[- ]sum)\b`
  + String.raw`|\^\s*operator|异或|哈希|栈|队列|堆|双指针|滑动窗口|前缀|二分|排序|动态规划|贪心|递归|回溯`, 'i');
const RUNG1_STEPS = /(?:^|[.!?]\s+)(?:use|sort|store|maintain|keep track|iterate|build|create|pre-?compute|push|pop|insert|traverse|apply|record|track|scan|loop over|fix one|start from|move)\b/i;

/** The official hint is checked as served: tags stripped, entities decoded. `raw` keeps the HTML for the image rule. */
export function officialHintCheck(db, slug, text, raw = text) {
  if (/<img\b/i.test(raw)) return { ok: false, reason: 'image' };
  if (COMPLEXITY.test(text)) return { ok: false, reason: 'complexity' };
  if (RUNG1_NAMES.test(text)) return { ok: false, reason: 'names_structure_or_technique' };
  if (RUNG1_STEPS.test(text)) return { ok: false, reason: 'states_a_step' };
  const ctx = { phase: 'ATTEMPTING', mode: 'acquisition', format: 'solve', pre_ac: true, granted_rung: 0, leak_terms: leakTermsForItem(db, slug),
    target_signature: [], reference_fps: [], learner_code: '', check_key: null, prior_score: 0, learner_text: [] };
  const f = auditBlocks([{ kind: 'text', text, ref: 'official-hint' }], ctx).findings[0];
  return f ? { ok: false, reason: (f.features?.rules || [f.kind])[0] || f.kind } : { ok: true, reason: null };
}

/** The applied core's rung-1 hint for the item: the rung1_hints setting, written by learnctl core apply. */
export function coreRung1Hint(db, slug) {
  const v = pj(db.prepare("SELECT value FROM settings WHERE key = 'rung1_hints'").get()?.value, null);
  return v && typeof v === 'object' && typeof v[slug] === 'string' && v[slug].trim() ? v[slug].trim() : null;
}

const RUNG1_DEFAULT = 'Look at what your current approach recomputes from scratch on every step.';

/**
 * Content for hint rungs 1–3 (rung 4 is a curated worked example, workedExamplesFor). Rung 1, in order: the applied
 * core's hint (audited with the core), LeetCode's first hint if it passes officialHintCheck, then a fixed prompt.
 * A technique cue is not a fallback: cues describe the technique's typical problems, not this one.
 */
export function rungContent(db, slug, rung, problem) {
  const node = targetNode(db, slug);
  const c = node ? node.content : {};
  const spec = RUNG_SPECS[rung];
  if (rung === 1) {
    const curated = coreRung1Hint(db, slug);
    if (curated) return { rung, source: 'core', text: curated, must_not: spec.must_not };
    const raw = Array.isArray(problem?.hints) && problem.hints.length ? String(problem.hints[0]) : null;
    const official = raw ? stripHtml(raw) : null;
    let dropped = null;
    if (official) {
      const chk = officialHintCheck(db, slug, official, raw);
      if (chk.ok) return { rung, source: 'official', text: official, must_not: spec.must_not };
      dropped = chk.reason;
    }
    return { rung, source: 'rung_spec', ...(dropped ? { official_hint_dropped: dropped } : {}), text: RUNG1_DEFAULT, must_not: spec.must_not };
  }
  if (rung === 2) {
    return { rung, source: 'rung_spec', text: node ? `${node.name}. Invariant: ${c.invariant || c.summary || ''}`.trim() : 'No catalog technique is recorded for this item.', must_not: spec.must_not };
  }
  if (rung === 3) {
    const subgoals = c.subgoals || [];
    return { rung, source: 'rung_spec', subgoals, text: subgoals.map((s, i) => `${i + 1}. ${s}`).join('\n'), must_not: spec.must_not };
  }
  return { rung, source: 'rung_spec', text: '', must_not: spec.must_not };
}

/**
 * Curated worked examples for the item's target technique (R-PSI and rung 4, DESIGN §2.4; KNOWLEDGE §3.5): other
 * problems solved with the same technique, with the technique's subgoal labels marked in the code. They live on the
 * technique node (`worked_examples`), so the catalog version and its audit cover them. Never the target item, never
 * an example whose `not_for` lists the target (a variant whose code solves it), and never code fetched at run time.
 * The order is fixed per learner.
 * @returns {{id: string, slug: string, title: string, statement: string, example: string, subgoals: string[], code: string, complexity: string}[]}
 */
export function workedExamplesFor(db, slug, n, learnerKey) {
  const node = targetNode(db, slug);
  const list = (node?.content?.worked_examples || []).filter((e) => e && e.code && e.slug !== slug && !(e.not_for || []).includes(slug));
  return sortBy(list, (e) => hashInt(learnerKey, e.id || e.slug)).slice(0, n)
    .map(({ id, slug: s, title, statement, example, subgoals, code, complexity }) => ({ id, slug: s, title, statement, example, subgoals, code, complexity }));
}

/** What the learner is shown of a worked example. */
export const presentExample = (e) => ({ title: e.title, statement: e.statement, example: e.example, subgoals: e.subgoals, solution_code: e.code, complexity: e.complexity });

/**
 * The consolidation contrast (INV-10): another passing approach, released after the first self-explanation.
 * Never the faster end of a transform from the learner's attributed approach (KNOWLEDGE §4.2).
 * @returns {{contrast: object|null, optimize_follow_up: boolean}}
 */
export function contrastFor(db, slug, attributedApproachId) {
  const aps = approachesFor(db, slug, { simulation: true });
  // An accepted solve that no listed approach names (UNKNOWN) gets no contrast on an item with a transform: any
  // contrast could be the transform's faster end, the idea the optimize follow-up would ask the learner to find.
  if (!aps.some((a) => a.approach_id === attributedApproachId) && transformsFor(db, slug).length > 0) return { contrast: null, optimize_follow_up: false };
  const forbidden = transformTargetsFrom(db, slug, attributedApproachId);
  const optimize = forbidden.size > 0;
  const cand = aps.filter((a) => a.approach_id !== attributedApproachId && !forbidden.has(a.approach_id) && a.passes !== 'false');
  // After an accepted solve on an approach known to pass, prefer another approach known to pass over a brute force
  // whose passing is unknown (final check sliding-window-fixed#swf4-04); a slower solve keeps the first candidate.
  const mine = aps.find((a) => a.approach_id === attributedApproachId);
  const pick = (mine && mine.passes === 'true' && cand.find((a) => a.passes === 'true')) || cand[0] || aps.find((a) => a.approach_id !== attributedApproachId && !forbidden.has(a.approach_id)) || null;
  if (!pick) return { contrast: null, optimize_follow_up: optimize };
  const names = pick.core_all.map((id) => kcRow(db, id)).filter(Boolean);
  const tech = names.find((n) => n.kind === 'technique') || names[0];
  return {
    contrast: {
      approach_id: pick.approach_id,
      label: pick.label,
      time_bound: pick.time_bound,
      passes: pick.passes,
      uses: names.map((n) => n.name),
      principle: tech ? tech.content.invariant || tech.content.summary || null : null,
    },
    optimize_follow_up: optimize,
  };
}

/**
 * The entry scaffold for e0 = 3 (subgoal skeleton) or e0 = 4 (worked examples, nExamples of them curated). With no
 * curated example the scaffold falls back to the skeleton, and the tutor is told not to improvise one.
 */
export function entryScaffold(db, slug, e0, nExamples = 2) {
  const node = targetNode(db, slug);
  const c = node ? node.content : {};
  if (e0 === 3 || nExamples === 0) {
    return { rung: 3, kind: 'subgoal_skeleton', subgoals: c.subgoals || [], must_not: RUNG_SPECS[3].must_not,
      ...(e0 >= 4 ? { note: 'No curated worked example exists for this technique, so the subgoal skeleton is the scaffold. Do not improvise a worked example.' } : {}) };
  }
  return {
    rung: 4, kind: 'worked_examples',
    instructions: nExamples >= 2
      ? 'Present the two worked examples with their subgoal labels, ask what the two have in common, and only then state the principle.'
      : 'Present the worked example with its subgoal labels, ask which part of this problem plays the role of each subgoal, and only then state the principle.',
    subgoals: c.subgoals || [], principle: c.invariant || c.summary || null, must_not: RUNG_SPECS[4].must_not,
  };
}

export function stripHtml(s) {
  return String(s).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}

/** Node ids an item can touch (approach nodes and skills): masked while a masked episode on it is open. */
export function itemNodes(db, slug) {
  const ids = new Set(db.prepare('SELECT DISTINCT kc_id FROM approach_kc WHERE slug = ?').all(slug).map((r) => r.kc_id));
  for (const r of db.prepare('SELECT skill_id FROM item_skills WHERE slug = ?').all(slug)) ids.add('skill.' + r.skill_id);
  for (const r of db.prepare('SELECT kc_id FROM item_transform WHERE slug = ?').all(slug)) ids.add(r.kc_id);
  for (const id of [...ids]) {
    const p = db.prepare('SELECT parent_id FROM kc WHERE kc_id = ?').get(id);
    if (p?.parent_id?.startsWith('skill.')) ids.add(p.parent_id);
  }
  return ids;
}

export const parseJson = pj;
