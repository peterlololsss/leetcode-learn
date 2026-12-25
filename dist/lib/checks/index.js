// Code-graded checks (IMPLEMENTATION.md §4.2, KNOWLEDGE.md §4.3).
//
//   isActive(template)                         -> boolean
//   instantiate(template, seed, ctx?)          -> {instance_id, prompt, key, display_key, meta}
//   grade(template, seed, answerText, ctx?)    -> {status, parsed, correct, expected, rule, detail}
//   checkNodes(template, seed)                 -> string[]
//   buildAliasIndex(nodes)                     -> Map<normalizedAlias, kc_id[]>
//
// `key`, `display_key`, `meta` and the `rule` stay inside the tutor; only
// `prompt` is shown before grading. `grade` returns `expected` and `rule` only
// with status 'graded' (both would give the key away otherwise, e.g. a
// classify rule names the structure), so an ambiguous or unparseable answer
// can be followed by a fresh answer to the same open instance.
import { createRng } from './rng.js';
import { GENERATORS, fillPrompt, fmtList } from './generators.js';
import {
  REFS, COUNTEREXAMPLES, OP_PROFILES, opProfileKey, unionFindPC,
} from './refs.js';
import {
  parseIntList, parseIntListOrToken, parseIntPairList, parseIntAnswer, parseNodeAlias, parseJsonInput,
} from './parsers.js';
import { GRADERS } from './graders.js';
import { buildAliasIndex, normalizeAlias } from './aliases.js';

export { buildAliasIndex, normalizeAlias };

/** Forms v1 runs. `cost` is kept in the catalog for later versions. */
export const ACTIVE_FORMS = Object.freeze(['trace', 'classify', 'counterexample']);

const PARSERS = new Set(['int_list', 'int_pair_list', 'int', 'node_alias', 'json_input']);
const MAX_ATTEMPTS = 1000; // redraws per instance; the union-find filter needs the most (about 120 at worst over 5000 seeds)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hasDup = (a) => new Set(a).size < a.length;
const dedup = (a) => [...new Set(a)];
const isIdentity = (a) => a.every((v, i) => v === i);
const isSortedAsc = (a) => a.every((v, i) => i === 0 || a[i - 1] < v);

/**
 * Whether v1 runs this template: an explicit `isActive`/`active` boolean on
 * the template wins; otherwise the form must be trace, classify or
 * counterexample, and its generator, grader, reference and parser must be
 * implemented here.
 * @param {object} template
 * @returns {boolean}
 */
export function isActive(template) {
  if (!template || typeof template !== 'object') return false;
  const explicit = template.isActive ?? template.active;
  if (explicit === false) return false;
  if (!ACTIVE_FORMS.includes(template.form)) return false;
  return Boolean(
    GENERATORS[template.generator?.kind]
      && GRADERS[template.grader?.kind]
      && REFS[template.grader?.reference]
      && PARSERS.has(template.answer_parse),
  );
}

// ----------------------------------------------------------- keys per ref

/** reference id -> (data, template) -> key */
const KEYERS = {
  'ref.min_heap': (d) => REFS['ref.min_heap'](d.ops),
  'ref.union_find_pc': (d) => REFS['ref.union_find_pc'](d.n, d.ops),
  'ref.next_greater': (d) => REFS['ref.next_greater'](d.values),
  'ref.window_max_deque': (d) => REFS['ref.window_max_deque'](d.values, d.k),
  'ref.lower_bound_trace': (d) => REFS['ref.lower_bound_trace'](d.values, d.target),
  'ref.bfs_order': (d) => REFS['ref.bfs_order'](d.n, d.edges, d.source),
  'ref.kahn_min': (d, t) => REFS['ref.kahn_min'](d.n, d.edges) ?? (t.grader.token ?? 'cycle'),
  'ref.lcs_table': (d) => REFS['ref.lcs_table'](d.a, d.b)[d.i][d.j],
  'ref.bst_insert': (d, t) => REFS['ref.bst_insert'](d.values)[t.grader.field ?? 'preorder'],
  'ref.op_profile_key': (d) => ({ profile_id: d.profile_id, ...opProfileKey(d.profile_id) }),
};
for (const id of Object.keys(COUNTEREXAMPLES)) {
  KEYERS[id] = () => ({ ref: id, example: COUNTEREXAMPLES[id].example });
}

/**
 * reference id -> (data, key, template) -> whether the instance is a fair
 * task. Rejected draws are redrawn from the same seeded stream, so this stays
 * deterministic. The rules keep the trace from being trivial (the answer
 * equal to the input, no pop, no compression) and keep it unambiguous under
 * the prompt's wording.
 */
const ACCEPT = {
  'ref.min_heap': (d, k) => d.ops.some((o) => o.op === 'pop') && k.length >= 2,
  // Path compression must change the result, and the answer must not depend
  // on whether the finds inside union compress (the prompt only says that
  // "find compresses its whole path"; the contract says union's finds do too).
  'ref.union_find_pc': (d, k) => d.ops.some((o) => o.op === 'find')
    && !same(k, unionFindPC(d.n, d.ops, { compress: false }))
    && same(k, unionFindPC(d.n, d.ops, { compressInUnion: false }))
    && !isIdentity(k),
  'ref.next_greater': (d, k, t) => (t.generator.allow_duplicates === false || hasDup(d.values)) && k.some((v) => v !== -1),
  'ref.window_max_deque': (d, k) => new Set(k).size >= 2,
  'ref.lower_bound_trace': (d, k) => k.pairs.length >= 3,
  'ref.bfs_order': (d, k) => !isSortedAsc(k),
  'ref.kahn_min': (d, k) => (d.wantCycle ? k === 'cycle' : Array.isArray(k) && !isIdentity(k)),
  'ref.lcs_table': (d, k) => k > 0 && k < Math.min(d.i, d.j),
  'ref.bst_insert': (d, k, t) => !same(k, dedup(d.values))
    && (t.generator.allow_duplicates === false || hasDup(d.values)),
};

/** Text forms of a list key that must not occur in the prompt. */
function keyFormsInPrompt(key, prompt) {
  const lists = [];
  if (Array.isArray(key) && key.length >= 2) lists.push(key);
  if (key && Array.isArray(key.pairs) && key.pairs.length >= 2) lists.push(key.pairs.flat());
  for (const l of lists) {
    for (const f of [fmtList(l), l.join(', '), l.join(','), l.join(' ')]) if (prompt.includes(f)) return true;
  }
  return false;
}

// ----------------------------------------------------------- display

function nameOf(id, ctx) {
  try { return ctx?.nodeName?.(id) ?? id; } catch { return id; }
}

function displayKey(template, key, ctx) {
  const ref = template.grader.reference;
  if (ref === 'ref.lower_bound_trace') {
    return `${key.pairs.map(([lo, hi]) => `(${lo}, ${hi})`).join(', ')}; final lo = ${key.final}`;
  }
  if (ref === 'ref.op_profile_key') {
    const [main, ...rest] = key.key_nodes;
    return rest.length
      ? `${nameOf(main, ctx)}, i.e. ${rest.map((id) => nameOf(id, ctx)).join(' + ')}`
      : nameOf(main, ctx);
  }
  if (COUNTEREXAMPLES[ref]) {
    const ce = COUNTEREXAMPLES[ref];
    const ex = ce.example;
    const show = (r) => (r && typeof r === 'object' ? (r.capped ? 'never stops' : String(r.result)) : String(r));
    return `any input that satisfies the constraints and separates the two procedures, e.g. ${JSON.stringify(ex)} `
      + `(flawed: ${show(ce.flawed(ex))}, correct: ${show(ce.reference(ex))})`;
  }
  if (Array.isArray(key)) return fmtList(key);
  return String(key);
}

// ----------------------------------------------------------- rules

/** Fallback rules, one line per template (or per profile for classify). */
const RULES = {
  'chk.heap-push-pop-trace': 'A min-heap array keeps every parent <= its children: push sifts the new value up; pop moves the last value to the root and sifts it down toward the smaller child.',
  'chk.uf-path-compression-trace': 'find makes every node on its path point straight at the root (union\'s finds too); union then hangs root(b) under root(a).',
  'chk.next-greater-trace': 'Keep a stack of indices with decreasing values; a new value pops every strictly smaller one and is their next greater value; whatever stays gets -1.',
  'chk.deque-window-max-trace': 'The deque keeps only in-window indices with decreasing values, so its front is the window maximum.',
  'chk.binary-search-lohi-trace': 'In [lo, hi) everything left of lo is < target and everything from hi on is >= target; the loop stops at lo == hi, the first index >= target.',
  'chk.bfs-order-trace': 'Marking on enqueue puts each node in the queue once, so nodes leave in order of distance, ties in enqueue order.',
  'chk.kahn-order-trace': 'Only a node whose predecessors are all removed can be removed; a cycle leaves nodes whose in-degree never reaches zero.',
  'chk.lcs-cell-trace': 'dp[i][j] = dp[i-1][j-1] + 1 when the i-th and j-th characters match, otherwise max(dp[i-1][j], dp[i][j-1]).',
  'chk.bst-insert-traversal-trace': 'Each key walks down from the root, left if smaller and right if larger, and hangs where it falls off; pre-order lists a node before its left and right subtrees.',
  'chk.greedy-coin-counterexample': 'Largest-coin-first is optimal only for canonical coin systems; the DP takes the minimum over every choice of last coin.',
  'chk.window-negatives-counterexample': 'Shrinking from the left is safe only when every value is positive, so that the sum grows with the window; with a zero or a negative value a start that was dropped can still be needed, or two windows with the same right end can both sum to k.',
  'chk.two-pointer-unsorted-counterexample': 'Moving one end inward discards pairs safely only because sorted order makes the sum monotone; on unsorted input a discarded pair can be the answer.',
  'chk.binary-search-loop-counterexample': 'With mid = (lo + hi) // 2, mid equals lo once hi = lo + 1, so lo = mid makes no progress and the loop never ends; a loop that sets lo = mid must round mid up instead.',
};
const PROFILE_RULES = {
  insert_extract_min_peek: 'O(log n) insert and extract-min with O(1) peek and O(n) bulk build is what a binary heap gives; a balanced tree cannot build in O(n).',
  floor_ceiling_with_inserts: 'Floor and ceiling queries interleaved with worst-case O(log n) updates need the keys kept sorted in a balanced search tree.',
  prefix_count_queries: 'Counting stored words by their first |s| characters in O(|s|) needs one node per shared prefix with a pass-through count: a trie.',
  lru_get_put_evict: 'O(1) lookup needs a hash map; O(1) recency updates and eviction need a doubly linked list the map points into.',
  membership_count_unordered: 'Unordered counts with expected O(1) updates are a hash map from item to count.',
};
const LADDERED = /^(?:tech|ds|xf)\./;

function lookupNode(id, ctx) {
  try {
    if (typeof ctx?.node === 'function') return ctx.node(id) ?? null;
    if (ctx?.nodes instanceof Map) return ctx.nodes.get(id) ?? null;
    if (Array.isArray(ctx?.nodes)) return ctx.nodes.find((n) => n.id === id) ?? null;
  } catch { /* fall through */ }
  return null;
}

/**
 * The one-line rule: the template's own `rule` if it has one; else the node
 * content (invariant, transform trigger, or analysis details) of the key node
 * (classify) or the first laddered template node, when ctx can look nodes
 * up; else the rule written here for the template.
 */
function ruleFor(template, key, ctx) {
  if (typeof template.rule === 'string' && template.rule.trim()) return template.rule.trim();
  const ids = template.form === 'classify' ? key.key_nodes : [
    ...template.nodes.filter((n) => LADDERED.test(n)),
    ...template.nodes.filter((n) => !LADDERED.test(n)),
  ];
  for (const id of ids) {
    const n = lookupNode(id, ctx);
    const text = n?.invariant ?? n?.trigger ?? n?.details;
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  if (template.form === 'classify') return PROFILE_RULES[key.profile_id] ?? 'Pick the structure whose operation costs meet every stated bound at once.';
  return RULES[template.id] ?? `The answer is what ${template.grader.reference} computes on this instance.`;
}

// ----------------------------------------------------------- instantiate

function promptSuffix(template) {
  const ce = COUNTEREXAMPLES[template.grader.reference];
  if (!ce) return '';
  const parts = [];
  if (template.generator.show_code && ce.code) parts.push('```python\n' + ce.code + '\n```');
  const fields = Object.entries(ce.fields)
    .map(([f, spec]) => `"${f}": ${spec.type === 'list' ? '[...]' : '<integer>'}`)
    .join(', ');
  parts.push(`Constraints: ${ce.constraints}`);
  parts.push(`Answer with one input as JSON: {${fields}}.`);
  return '\n\n' + parts.join('\n\n');
}

/**
 * Generate one check instance. Pure in (template, seed); `ctx.nodeName(id)`
 * only changes how a classify display_key names nodes.
 * @param {object} template a check-templates.json template
 * @param {string|number} seed
 * @param {{nodeName?: (id: string) => string}} [ctx]
 * @returns {{instance_id: string, prompt: string, key: any, display_key: string, meta: object}}
 */
export function instantiate(template, seed, ctx = {}) {
  if (!isActive(template)) throw new Error(`check template ${template?.id} is not active in v1`);
  if (seed === undefined || seed === null || seed === '') throw new TypeError('seed is required');
  const rng = createRng(seed, template.id);
  const gen = GENERATORS[template.generator.kind];
  const keyer = KEYERS[template.grader.reference];
  if (!keyer) throw new Error(`no key function for ${template.grader.reference}`);
  const accept = ACCEPT[template.grader.reference] ?? (() => true);
  const suffix = promptSuffix(template);
  let inst = null;
  let attempts = 0;
  let accepted = false;
  while (attempts < MAX_ATTEMPTS) {
    attempts++;
    const { data, vars } = gen(template.generator, rng);
    const key = keyer(data, template);
    const prompt = fillPrompt(template.prompt, vars) + suffix;
    inst = { data, key, prompt };
    if (accept(data, key, template) && !keyFormsInPrompt(key, prompt)) { accepted = true; break; }
  }
  const { data, key, prompt } = inst;
  return {
    instance_id: `${template.id}:${seed}`,
    prompt,
    key,
    display_key: displayKey(template, key, ctx),
    meta: {
      template_id: template.id,
      form: template.form,
      seed,
      generator: template.generator.kind,
      answer_parse: template.answer_parse,
      time_box_s: template.time_box_s ?? null,
      attempts,
      accepted,
      data,
      ...(data.profile_id ? { profile_id: data.profile_id } : {}),
    },
  };
}

// ----------------------------------------------------------- grade

function parseAnswer(template, text, ctx) {
  const ref = template.grader.reference;
  switch (template.answer_parse) {
    case 'int_list':
      return template.grader.kind === 'exact_list_or_token'
        ? parseIntListOrToken(text, template.grader.token ?? 'cycle')
        : parseIntList(text);
    case 'int_pair_list': return parseIntPairList(text);
    case 'int': return parseIntAnswer(text);
    case 'node_alias': return parseNodeAlias(text, ctx?.aliasIndex);
    case 'json_input': return parseJsonInput(text, COUNTEREXAMPLES[ref].fields);
    default: throw new Error(`unknown answer_parse ${template.answer_parse}`);
  }
}

/**
 * Grade one answer text against the instance (template, seed).
 * - 'unparseable': nothing of the expected shape was found;
 * - 'ambiguous': two or more different answers were found (`parsed` lists
 *   them); nothing is graded and neither expected nor rule is revealed;
 * - 'graded': `correct` is true or false; `expected` is the display key and
 *   `rule` the one-line target of the check. `detail` carries grader facts
 *   (counterexample: the constraint violations, or both procedures' outputs).
 * A classify answer naming several non-equivalent structures is wrong unless
 * the key is exactly that combination. A counterexample input that parses but
 * breaks a constraint is graded incorrect.
 * @param {object} template
 * @param {string|number} seed
 * @param {string} answerText
 * @param {{aliasIndex?: Map<string, string[]>, nodeName?: Function, node?: Function, nodes?: any}} [ctx]
 * @returns {{status: 'graded'|'ambiguous'|'unparseable', parsed: any, correct: boolean|null, expected: string|null, rule: string|null, detail: object|null}}
 */
export function grade(template, seed, answerText, ctx = {}) {
  const inst = instantiate(template, seed, ctx);
  const p = parseAnswer(template, String(answerText ?? ''), ctx);
  if (p.status === 'unparseable') {
    return { status: 'unparseable', parsed: null, correct: null, expected: null, rule: null, detail: null };
  }
  if (p.status === 'ambiguous') {
    return { status: 'ambiguous', parsed: p.candidates, correct: null, expected: null, rule: null, detail: null };
  }
  const g = GRADERS[template.grader.kind](p.value, inst.key);
  if (g.status === 'ambiguous') {
    return { status: 'ambiguous', parsed: p.value, correct: null, expected: null, rule: null, detail: g.detail };
  }
  return {
    status: 'graded',
    parsed: p.value,
    correct: g.correct,
    expected: inst.display_key,
    rule: ruleFor(template, inst.key, ctx),
    detail: g.detail,
  };
}

/** The learner does not know, or asked for the answer: graded as not known, with the answer. */
export function giveUp(template, seed, ctx = {}) {
  const inst = instantiate(template, seed, ctx);
  return { status: 'given_up', parsed: null, correct: false, expected: inst.display_key, rule: ruleFor(template, inst.key, ctx), detail: null };
}

/**
 * The laddered nodes (technique, ds, transform) a correct answer badges: the
 * template's own laddered nodes; for classify, the instance's key nodes.
 * @param {object} template
 * @param {string|number} seed
 * @returns {string[]}
 */
export function checkNodes(template, seed) {
  if (template.form === 'classify') {
    const inst = instantiate(template, seed);
    return inst.key.key_nodes.filter((n) => LADDERED.test(n));
  }
  return (template.nodes ?? []).filter((n) => LADDERED.test(n));
}

export { OP_PROFILES };
