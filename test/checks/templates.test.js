// Per-template contract tests over the shipped catalog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isActive, instantiate, grade, checkNodes } from '../../dist/lib/checks/index.js';
import { templates, checkCatalog, ctx, ctxWithNodes } from './helpers.js';

const active = templates.filter(isActive);
const SEEDS = 150;

test('v1 activates exactly 14 templates: 9 trace, 1 classify, 4 counterexample; cost is inactive', () => {
  const count = (f) => active.filter((t) => t.form === f).length;
  assert.equal(active.length, 14);
  assert.equal(count('trace'), 9);
  assert.equal(count('classify'), 1);
  assert.equal(count('counterexample'), 4);
  for (const t of templates.filter((x) => x.form === 'cost')) {
    assert.equal(isActive(t), false, t.id);
    assert.throws(() => instantiate(t, 1));
  }
  assert.equal(isActive({ ...active[0], isActive: false }), false);
  assert.equal(isActive(null), false);
});

test('every reference used by an active template is declared in the catalog', () => {
  const declared = new Set(checkCatalog.references.map((r) => r.id));
  for (const t of active) assert.ok(declared.has(t.grader.reference), t.id);
});

for (const t of active) {
  test(`${t.id}: deterministic, varied, id format, filled prompt`, () => {
    const prompts = new Set();
    for (let s = 0; s < 40; s++) {
      const a = instantiate(t, s, ctx), b = instantiate(t, s, ctx);
      assert.deepEqual(a, b);
      assert.equal(a.instance_id, `${t.id}:${s}`);
      assert.doesNotMatch(a.prompt, /\{[a-z_]+\}/, 'no unfilled placeholder');
      assert.ok(a.meta.accepted, `seed ${s} drew an acceptable instance`);
      prompts.add(a.prompt);
    }
    if (t.generator.kind === 'fixed_task') assert.equal(prompts.size, 1);
    else assert.ok(prompts.size >= 10, `${prompts.size} distinct prompts over 40 seeds`);
    assert.deepEqual(instantiate(t, 'abc'), instantiate(t, 'abc'));
    assert.notDeepEqual(instantiate(t, 'abc').instance_id, instantiate(t, 'abd').instance_id);
  });

  test(`${t.id}: the key is not in the prompt`, () => {
    for (let s = 0; s < SEEDS; s++) {
      const inst = instantiate(t, s, ctx);
      const k = inst.key;
      const lists = [];
      if (Array.isArray(k) && k.length >= 2) lists.push(k);
      if (k && Array.isArray(k.pairs)) lists.push(k.pairs.flat());
      for (const l of lists) {
        for (const f of [`[${l.join(', ')}]`, l.join(', '), l.join(','), l.join(' ')]) assert.ok(!inst.prompt.includes(f), `${s}: ${f}`);
      }
      if (t.form !== 'trace' || Array.isArray(k)) assert.ok(!inst.prompt.includes(inst.display_key), `${s}: display key in prompt`);
      if (t.form === 'counterexample') assert.ok(!inst.prompt.includes(JSON.stringify(k.example)));
      if (k === 'cycle') assert.ok(true);
    }
  });

  test(`${t.id}: its own key grades correct; ambiguous and junk are not graded`, () => {
    for (let s = 0; s < SEEDS; s++) {
      const inst = instantiate(t, s, ctx);
      const g = grade(t, s, inst.display_key, ctx);
      assert.equal(g.status, 'graded', `seed ${s}: ${inst.display_key}`);
      assert.equal(g.correct, true, `seed ${s}: ${inst.display_key} parsed as ${JSON.stringify(g.parsed)}`);
      assert.equal(g.expected, inst.display_key);
      assert.equal(typeof g.rule, 'string');
      assert.ok(g.rule.length > 10 && !g.rule.includes('\n'));
    }
    const junk = grade(t, 3, 'I have no idea, sorry.', ctx);
    assert.equal(junk.status, 'unparseable');
    assert.equal(junk.correct, null);
    assert.equal(junk.expected, null);
    for (const n of checkNodes(t, 3)) assert.match(n, /^(tech|ds|xf)\./);
  });
}

test('trace answers in other formats grade the same', () => {
  const heap = active.find((x) => x.id === 'chk.heap-push-pop-trace');
  const inst = instantiate(heap, 11, ctx);
  for (const text of [inst.key.join(' '), inst.key.join(','), `The array is [${inst.key.join(', ')}].`]) {
    assert.equal(grade(heap, 11, text, ctx).correct, true, text);
  }
  const wrong = [...inst.key].reverse();
  assert.equal(grade(heap, 11, wrong.join(' '), ctx).correct, false);
  const two = grade(heap, 11, `[${inst.key.join(', ')}] or [${wrong.join(', ')}]`, ctx);
  assert.equal(two.status, 'ambiguous');
  assert.equal(two.expected, null);
});

test('kahn: cycle instances take the token, acyclic ones reject it', () => {
  const k = active.find((x) => x.id === 'chk.kahn-order-trace');
  let sawCycle = false, sawOrder = false;
  for (let s = 0; s < 100; s++) {
    const inst = instantiate(k, s, ctx);
    const g = grade(k, s, 'cycle', ctx);
    assert.equal(g.status, 'graded');
    assert.equal(g.correct, inst.key === 'cycle');
    if (inst.key === 'cycle') sawCycle = true; else sawOrder = true;
  }
  assert.ok(sawCycle && sawOrder);
});

test('checkNodes: laddered template nodes for trace and counterexample', () => {
  const by = (id) => active.find((x) => x.id === id);
  assert.deepEqual(checkNodes(by('chk.binary-search-lohi-trace'), 1), ['tech.binary-search-bounds']);
  assert.deepEqual(checkNodes(by('chk.greedy-coin-counterexample'), 1), ['tech.greedy-sorted-choice']);
  assert.deepEqual(checkNodes(by('chk.deque-window-max-trace'), 1), ['tech.monotonic-deque-window', 'ds.deque']);
});

test('rule: node content when ctx can look nodes up, else the written rule', () => {
  const heap = active.find((x) => x.id === 'chk.heap-push-pop-trace');
  const inst = instantiate(heap, 2, ctx);
  const withNodes = grade(heap, 2, inst.display_key, ctxWithNodes);
  assert.match(withNodes.rule, /parent/i);
  const withRule = grade({ ...heap, rule: 'Template rule.' }, 2, inst.display_key, ctx);
  assert.equal(withRule.rule, 'Template rule.');
});

test('lohi trace: a learner who also writes mid is credited, and a table with a mid column is asked again, never failed (templates#R3-3)', () => {
  const t = templates.find((x) => x.id === 'chk.binary-search-lohi-trace');
  const mid = ([l, h]) => Math.floor((l + h) / 2);
  const verdict = (g) => (g.status === 'graded' ? String(g.correct) : g.status);
  for (let seed = 1; seed <= SEEDS; seed++) {
    const k = instantiate(t, seed, ctx).key;
    const inline = (f) => k.pairs.map((p) => `(${p[0]}, ${p[1]}) mid = ${mid(p)}`).join('; ') + `; final lo = ${f}`;
    assert.equal(verdict(grade(t, seed, inline(k.final), ctx)), 'true', `seed ${seed}`);
    assert.equal(verdict(grade(t, seed, inline(k.final + 1), ctx)), 'false', `seed ${seed}`);
    const table = 'lo hi mid\n' + k.pairs.map((p) => `${p[0]} ${p[1]} ${mid(p)}`).join('\n') + `\nfinal lo = ${k.final}`;
    assert.equal(verdict(grade(t, seed, table, ctx)), 'ambiguous', `seed ${seed}`);
    const cols = `lo: ${k.pairs.map((p) => p[0]).join(', ')}; hi: ${k.pairs.map((p) => p[1]).join(', ')}; final lo = ${k.final}`;
    assert.equal(verdict(grade(t, seed, cols, ctx)), 'ambiguous', `seed ${seed}`);
  }
});

test('binary-search prompts: the trace defines a, n and the end state; the loop counterexample asks only for non-termination (templates#T4, T5)', () => {
  const trace = instantiate(templates.find((t) => t.id === 'chk.binary-search-lohi-trace'), 1, ctx);
  assert.match(trace.prompt, /^The sorted list a = \[[^\]]+\] has n values at indices 0 to n - 1\./);
  assert.match(trace.prompt, /target = -?\d+:/);
  assert.match(trace.prompt, /Do not add a pair for the state after the loop has ended\./);
  const loop = instantiate(templates.find((t) => t.id === 'chk.binary-search-loop-counterexample'), 1, ctx);
  assert.match(loop.prompt, /on which it never stops\./);
  assert.doesNotMatch(loop.prompt, /answer wrongly/);
});

test('no check rule names the target technique of a core practice item other than the check\'s own nodes (final check templates#FT-1)', async () => {
  const { readCore, catalogDb } = await import('../../dist/lib/learnctl/core.js');
  const { targetNode } = await import('../../dist/lib/content.js');
  const { kcRow } = await import('../../dist/lib/catalog.js');
  const rec = readCore('arrays-strings');
  const { db } = catalogDb();
  try {
    const targets = new Set(rec.core.items.map((s) => targetNode(db, s)?.kc_id).filter(Boolean));
    for (const id of rec.core.templates) {
      const t = templates.find((x) => x.id === id);
      assert.ok(t, id);
      const own = new Set(t.nodes || []);
      const inst = instantiate(t, 1, {});
      const r = grade(t, 1, String(inst.display_key ?? ''), {});
      for (const kc of targets) {
        if (own.has(kc)) continue;
        const row = kcRow(db, kc);
        const terms = (typeof row?.leak_terms === 'string' ? JSON.parse(row.leak_terms) : row?.leak_terms) || {};
        assert.ok((terms.en || []).length, `${kc} has leak terms`);
        for (const term of [...(terms.en || []), ...(terms.zh || [])]) {
          assert.ok(!String(r.rule).toLowerCase().includes(String(term).toLowerCase()), `${id}: rule names ${kc} ("${term}"): ${r.rule}`);
        }
      }
    }
    const w = templates.find((x) => x.id === 'chk.window-negatives-counterexample');
    assert.doesNotMatch(grade(w, 1, 'nums = [1, -1, 1], k = 1', {}).rule, /prefix|hash/i);
  } finally { db.close(); }
});

test('the loop counterexample rule names the repair that works on the shown code (final check templates#FT-2)', () => {
  const t = templates.find((x) => x.id === 'chk.binary-search-loop-counterexample');
  const rule = grade(t, 1, 'a = [1, 2], t = 2', ctx).rule;
  assert.match(rule, /round mid up/);
  assert.doesNotMatch(rule, /lo = mid \+ 1/);
  // The shown search (last index with a[i] <= t; lo = mid, hi = mid - 1) with mid rounded up agrees with a linear scan.
  const fixed = (a, x) => {
    let lo = 0, hi = a.length - 1;
    while (lo < hi) { const mid = Math.floor((lo + hi + 1) / 2); if (a[mid] <= x) lo = mid; else hi = mid - 1; }
    return a[lo] <= x ? lo : -1;
  };
  const scan = (a, x) => a.reduce((ans, v, i) => (v <= x ? i : ans), -1);
  let n = 0;
  const lists = [[]];
  for (let len = 1; len <= 5; len++) {
    for (const prev of lists.filter((l) => l.length === len - 1)) for (let v = prev.at(-1) ?? 0; v <= 3; v++) lists.push([...prev, v]);
  }
  for (const a of lists.filter((l) => l.length)) for (let x = -1; x <= 4; x++) { assert.equal(fixed(a, x), scan(a, x), JSON.stringify([a, x])); n++; }
  assert.ok(n > 500, String(n));
});

test('the counterexample contracts state every bound the grader applies (final check templates#FT-4)', () => {
  const contract = (id) => checkCatalog.references.find((r) => r.id === id).contract;
  assert.match(contract('ref.two_pointer_vs_hash'), /length in \[2, 10\], values in \[-20, 20\] and \|target\| <= 1000$/);
  assert.match(contract('ref.bs_step_capped'), /sorted, length in \[1, 10\], \|values\| <= 1000 and \|t\| <= 1000$/);
  assert.match(contract('ref.window_count_vs_prefix'), /length in \[1, 12\], values in \[-10, 10\] and k in \[1, 1000\]$/);
  // Inputs outside those bounds are graded incorrect, as the contracts now say.
  const byRef = (ref) => templates.find((x) => isActive(x) && x.grader.reference === ref);
  for (const [ref, answer] of [['ref.two_pointer_vs_hash', '{"nums": [3, 2, 1], "target": 5000}'], ['ref.bs_step_capped', '{"a": [], "t": 1}'],
    ['ref.bs_step_capped', '{"a": [1, 2000], "t": 1}'], ['ref.window_count_vs_prefix', '{"nums": [], "k": 1}']]) {
    const g = grade(byRef(ref), 1, answer, ctx);
    assert.equal(g.status, 'graded', ref + ' ' + answer);
    assert.equal(g.correct, false, ref + ' ' + answer);
  }
});
