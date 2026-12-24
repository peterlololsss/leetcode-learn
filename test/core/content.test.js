// Teaching content for a trial core: the rung-1 rule for official hints, the rung-1 order (core hint, filtered
// official hint, the techniques of the passing approaches), curated worked examples and the entry scaffold's fallbacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { openDb, migrate } from '../../dist/lib/db.js';
import { readCatalog, installCatalog, kcRow, approachesFor, transformsFor, transformTargetsFrom } from '../../dist/lib/catalog.js';
import { approachShownOnItem } from '../../dist/lib/evidence.js';
import { CATALOG_DIR } from '../../dist/lib/paths.js';
import { officialHintCheck, rungContent, workedExamplesFor, presentExample, entryScaffold, targetNode, coreRung1Hint, contrastFor } from '../../dist/lib/content.js';

const CORE = JSON.parse(readFileSync(path.join(CATALOG_DIR, 'cores', 'arrays-strings.json'), 'utf8'));

function catalogDb() {
  const db = openDb(':memory:');
  migrate(db);
  installCatalog(db, readCatalog(CATALOG_DIR));
  return db;
}
const setSetting = (db, key, value) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));

test('officialHintCheck: images, complexity, named structures and instructions are not rung-1 hints', () => {
  const db = catalogDb();
  const cases = [
    ['two-sum', 'Where do equal values sit?', '<p>Where do equal values sit?</p><img src="https://example.test/x.png"/>', 'image'],
    ['two-sum', 'Can you do it in O(n) time?', null, 'complexity'],
    ['two-sum', 'Try to solve it in linear time.', null, 'complexity'],
    ['two-sum', 'Can it be done in one pass?', null, 'complexity'],
    ['valid-parentheses', 'Use a stack of characters.', null, 'names_structure_or_technique'],
    ['single-number', "Think about the XOR (^) operator's property.", null, 'names_structure_or_technique'],
    ['minimum-window-substring', 'Grow a window of letters until it holds every letter of t.', null, 'names_structure_or_technique'],
    ['car-pooling', 'Sort the pickup and drop-off events by location.', null, 'names_structure_or_technique'],
    ['two-sum', 'Store every value you have met so far.', null, 'states_a_step'],
  ];
  for (const [slug, text, raw, reason] of cases) {
    assert.deepEqual(officialHintCheck(db, slug, text, raw ?? text), { ok: false, reason }, text);
  }
  // A technique's own leak term is caught by the rung-0 audit.
  const leak = officialHintCheck(db, 'two-sum', 'Think of it as a complement lookup.');
  assert.equal(leak.ok, false);
  assert.ok(!['image', 'complexity', 'names_structure_or_technique', 'states_a_step'].includes(leak.reason), leak.reason);
  // Aspects pass, including a property of the input such as its order.
  for (const t of ['How can a palindrome you already found help you find a larger one?', 'The input is sorted. Where do equal values sit?']) {
    assert.deepEqual(officialHintCheck(db, 'two-sum', t), { ok: true, reason: null }, t);
  }
  // Small conditions no longer add up to a rejection: the limits restated pass, and so does a hint in small formulas
  // (a known limit; no judge reads a hint before it is served).
  for (const t of ['Mind the limits: `1 <= len(nums) <= 60000`, `1 <= nums[i] <= 100` and `1 <= k <= 1000`.',
    'If `x > limit`, no range holds it. When is `total % k == 0`? Compare `total - peak` with `k * 2`.']) {
    assert.deepEqual(officialHintCheck(db, 'two-sum', t), { ok: true, reason: null }, t);
  }
  db.close();
});

test('rung 1: the applied core hint first, then an official hint that passes, then the techniques with level 1 limits', () => {
  const db = catalogDb();
  const good = { hints: ['How can a palindrome you already found help you find a larger one?'] };
  const bad = { hints: ['Use a hash map to remember complements.'] };
  let r = rungContent(db, 'two-sum', 1, good);
  assert.equal(r.source, 'official');
  assert.equal(r.text, good.hints[0]);
  r = rungContent(db, 'two-sum', 1, bad);
  assert.equal(r.source, 'rung_spec');
  assert.equal(r.official_hint_dropped, 'names_structure_or_technique');
  assert.equal('text' in r, false, 'no ready sentence');
  assert.deepEqual(r.approaches, rungContent(db, 'two-sum', 2, null).approaches, 'the list of hint 2');
  assert.match(r.instructions, /never say a technique's name or its invariant/);
  assert.ok(r.must_not.includes('the technique name'));
  r = rungContent(db, 'two-sum', 1, { hints: [] });
  assert.equal(r.source, 'rung_spec');
  assert.equal('official_hint_dropped' in r, false);

  setSetting(db, 'rung1_hints', CORE.rung1_hints);
  assert.equal(coreRung1Hint(db, 'two-sum'), CORE.rung1_hints['two-sum']);
  r = rungContent(db, 'two-sum', 1, good);
  assert.deepEqual([r.source, r.text], ['core', CORE.rung1_hints['two-sum']], 'the audited core hint wins over an official one');
  r = rungContent(db, 'lru-cache', 1, good);
  assert.equal(r.source, 'official', 'items outside the core keep the filtered official hint');

  // Nothing recorded for the problem: no hint 1 or 2 is made up.
  db.exec("DELETE FROM settings WHERE key = 'rung1_hints'; UPDATE item_approach SET passes = 'false' WHERE slug = 'two-sum'");
  assert.deepEqual([rungContent(db, 'two-sum', 1, bad), rungContent(db, 'two-sum', 2, bad)], [null, null]);
  assert.equal(rungContent(db, 'two-sum', 1, good).source, 'official');
  db.close();
});

test('every rung-1 hint in the shipped core passes the rung-1 rule', () => {
  const db = catalogDb();
  for (const [slug, text] of Object.entries(CORE.rung1_hints)) assert.deepEqual(officialHintCheck(db, slug, text), { ok: true, reason: null }, slug);
  db.close();
});

test('workedExamplesFor: curated, never the target, never an example whose not_for lists it, fixed per learner', () => {
  const db = catalogDb();
  const ids = (slug, key = 'learner-a', n = 9) => workedExamplesFor(db, slug, n, key).map((e) => e.id);
  assert.equal(ids('two-sum', 'learner-a', 2).length, 2);
  assert.deepEqual(ids('two-sum', 'learner-a', 2), ids('two-sum', 'learner-a', 2), 'deterministic for a learner');
  assert.ok(!ids('contains-duplicate').includes('we.hash-seen-lookup.1'), 'contains-duplicate-ii is a variant of contains-duplicate');
  assert.ok(!ids('find-minimum-in-rotated-sorted-array').includes('we.binary-search-rotated.1'));
  assert.ok(!ids('search-in-rotated-sorted-array').includes('we.binary-search-rotated.3'));
  assert.deepEqual(ids('grumpy-bookstore-owner').sort(), ['we.sliding-window-fixed.1', 'we.sliding-window-fixed.2']);
  // An item gets the technique of its own skill, even when its approach also uses an earlier skill's technique.
  for (const [slug, tech] of [['minimum-window-substring', 'tech.sliding-window-variable'], ['longest-repeating-character-replacement', 'tech.sliding-window-variable'],
    ['fruit-into-baskets', 'tech.sliding-window-variable'], ['permutation-in-string', 'tech.sliding-window-fixed'], ['valid-anagram', 'tech.frequency-count']]) {
    assert.equal(targetNode(db, slug).kc_id, tech, slug);
  }
  for (const slug of CORE.items) {
    const list = workedExamplesFor(db, slug, 9, 'learner-a');
    assert.ok(list.length >= 2, `${slug}: ${list.length} curated examples`);
    const node = targetNode(db, slug);
    for (const e of list) {
      assert.notEqual(e.slug, slug);
      assert.deepEqual(e.subgoals, node.content.subgoals, e.id);
      assert.match(e.code, /# Subgoal 1: /, e.id);
    }
  }
  const shown = presentExample(workedExamplesFor(db, 'contains-duplicate', 1, 'learner-a')[0]);
  assert.deepEqual(Object.keys(shown).sort(), ['complexity', 'example', 'solution_code', 'statement', 'subgoals', 'title']);
  db.close();
});

test('entryScaffold: two examples, one example, or the skeleton with a note when none is curated', () => {
  const db = catalogDb();
  const two = entryScaffold(db, 'two-sum', 4, 2);
  assert.equal(two.kind, 'worked_examples');
  assert.match(two.instructions, /two worked examples/);
  const one = entryScaffold(db, 'two-sum', 4, 1);
  assert.equal(one.kind, 'worked_examples');
  assert.match(one.instructions, /the worked example/);
  const none = entryScaffold(db, 'grumpy-bookstore-owner', 4, 0);
  assert.deepEqual([none.kind, none.rung], ['subgoal_skeleton', 3]);
  assert.match(none.note, /Do not improvise/);
  const sk = entryScaffold(db, 'two-sum', 3);
  assert.equal(sk.kind, 'subgoal_skeleton');
  assert.equal('note' in sk, false);
  assert.deepEqual(sk.subgoals, kcRow(db, 'tech.hash-seen-lookup').content.subgoals);
  db.close();
});

test('contrastFor never shows an approach resting on the technique a transform adds, in any structure (hash-seen-lookup#r3-hsl-1, binary-search-rotated#bsr3-01)', () => {
  const db = catalogDb();
  const aps = (slug) => approachesFor(db, slug, { simulation: true });
  const core = (slug, id) => aps(slug).find((a) => a.approach_id === id)?.core_laddered || [];
  // two-sum after brute: hash and every other approach built on tech.hash-seen-lookup are the optimize target.
  const ts = transformTargetsFrom(db, 'two-sum', 'brute');
  assert.ok(ts.has('hash'));
  for (const a of aps('two-sum')) assert.equal(ts.has(a.approach_id), a.core_laddered.includes('tech.hash-seen-lookup'), a.approach_id);
  const c = contrastFor(db, 'two-sum', 'brute');
  assert.equal(c.optimize_follow_up, true);
  assert.ok(!c.contrast || !core('two-sum', c.contrast.approach_id).includes('tech.hash-seen-lookup'), JSON.stringify(c));
  // Rotated arrays after a linear scan: no contrast that uses the rotated bisect.
  for (const slug of ['search-in-rotated-sorted-array', 'find-minimum-in-rotated-sorted-array']) {
    const r = contrastFor(db, slug, 'scan');
    assert.equal(r.optimize_follow_up, true, slug);
    assert.ok(!r.contrast || !core(slug, r.contrast.approach_id).includes('tech.binary-search-rotated'), slug + ' ' + JSON.stringify(r));
  }
  // A technique the slower approach already has does not make a sibling: LCS after table still contrasts memo.
  const lcs = transformTargetsFrom(db, 'longest-common-subsequence', 'table');
  assert.ok(lcs.has('rolling') && !lcs.has('memo'), [...lcs].join(','));
  // Whole catalog: a contrast never uses a technique that a to_approach adds over its from_approach.
  for (const { slug } of db.prepare('SELECT DISTINCT slug FROM item_transform').all()) {
    for (const from of aps(slug)) {
      const toIds = new Set(transformsFor(db, slug).filter((t) => t.from_approach === from.approach_id).map((t) => t.to_approach));
      const added = new Set(aps(slug).filter((a) => toIds.has(a.approach_id)).flatMap((a) => a.core_laddered).filter((n) => n.startsWith('tech.') && !from.core_laddered.includes(n)));
      const shown = contrastFor(db, slug, from.approach_id).contrast;
      if (!shown) continue;
      assert.ok(!toIds.has(shown.approach_id), `${slug} after ${from.approach_id}: ${shown.approach_id}`);
      for (const n of core(slug, shown.approach_id)) assert.ok(!added.has(n), `${slug} after ${from.approach_id}: ${shown.approach_id} uses ${n}`);
    }
  }
  db.close();
});

test('approachShownOnItem: a contrast showing a sibling of the to_approach counts as shown (hash-seen-lookup#r3-hsl-1)', () => {
  const db = catalogDb();
  const targets = transformTargetsFrom(db, 'two-sum', 'brute');
  const sibling = [...targets].find((id) => id !== 'hash');
  assert.ok(sibling, 'two-sum has a second approach on tech.hash-seen-lookup');
  const explain = (shown) => db.prepare(`INSERT INTO events (event_uuid, ts_ms, type, actor, source, capture, item_slug, payload)
    VALUES (?, 0, 'explanation', 'learner', 'tutor/test', 'relayed', 'two-sum', ?)`).run('e-' + shown, JSON.stringify({ contrast_shown: shown })).lastInsertRowid;
  const other = explain('sort-two-pointers');
  assert.equal(approachShownOnItem(db, 'two-sum', targets, Number(other) + 1), false, 'a contrast outside the targets is not the optimize answer');
  const id = explain(sibling);
  assert.equal(approachShownOnItem(db, 'two-sum', targets, Number(id) + 1), true);
  assert.equal(approachShownOnItem(db, 'two-sum', 'hash', Number(id) + 1), false, 'a single id still compares by id');
  db.close();
});

test('an accepted solve no listed approach names gets no contrast on an item with a transform (final check F-swv-1)', () => {
  const db = catalogDb();
  for (const slug of ['longest-substring-without-repeating-characters', 'two-sum', 'search-in-rotated-sorted-array']) {
    assert.ok(transformsFor(db, slug).length > 0, slug);
    assert.deepEqual(contrastFor(db, slug, 'UNKNOWN'), { contrast: null, optimize_follow_up: false }, slug);
  }
  // A recognised slower approach still gets the optimize follow-up, and its contrast never shows the faster technique.
  const r = contrastFor(db, 'longest-substring-without-repeating-characters', 'brute');
  assert.equal(r.optimize_follow_up, true);
  assert.ok(!r.contrast || !r.contrast.uses?.some?.((u) => /window/i.test(String(u))));
  db.close();
});

test('final-check catalog fixes: the counting example inserts with get, a weak LSWRC baseline, and the two-slot fruit window', () => {
  const db = catalogDb();
  const we6 = kcRow(db, 'tech.hash-seen-lookup').content.worked_examples.find((e) => e.id === 'we.hash-seen-lookup.6');
  assert.match(we6.code, /count\[x\] = count\.get\(x, 0\) \+ 1/);
  const lsw = approachesFor(db, 'longest-substring-without-repeating-characters', { simulation: true }).find((a) => a.approach_id === 'brute');
  assert.deepEqual(lsw.signature, ['nested_loop']);
  const fr = approachesFor(db, 'fruit-into-baskets', { simulation: true }).find((a) => a.approach_id === 'window-two-slots');
  assert.deepEqual(fr.signature, ['two_index', '!counter', '!hash_map', '!nested_loop']);
  assert.ok(fr.core_laddered.includes('tech.sliding-window-variable'));
  db.close();
});

test('a transform\'s own `to` technique is withheld from the contrast too: per-row prefix sums after a 2-D brute force (final check prefix-sum-2d#F1)', () => {
  const db = catalogDb();
  const targets = transformTargetsFrom(db, 'range-sum-query-2d-immutable', 'loop');
  assert.deepEqual([...targets].sort(), ['prefix-2d', 'row-prefix']);
  const r = contrastFor(db, 'range-sum-query-2d-immutable', 'loop');
  assert.equal(r.optimize_follow_up, true);
  assert.equal(r.contrast?.approach_id, 'tree-fenwick', JSON.stringify(r));
  assert.equal(r.contrast.label, 'Fenwick tree (one 2-D tree, or one tree per row)');
  assert.ok(!r.contrast.uses.some((u) => /prefix aggregates/i.test(u)), JSON.stringify(r.contrast.uses));
  db.close();
});

test('after an accepted solve known to pass, the contrast is another approach known to pass, not an unknown brute force (final check sliding-window-fixed#swf4-04)', () => {
  const db = catalogDb();
  const pick = (slug, a) => contrastFor(db, slug, a).contrast?.approach_id;
  assert.equal(pick('grumpy-bookstore-owner', 'prefix'), 'window');
  assert.equal(pick('range-sum-query-2d-immutable', 'prefix-2d'), 'row-prefix');
  assert.equal(pick('first-unique-character-in-a-string', 'count'), 'index-map');
  // A slower solve keeps its contrast, and the brute force of grumpy is now shown neither prefix nor window.
  assert.deepEqual(contrastFor(db, 'grumpy-bookstore-owner', 'recompute'), { contrast: null, optimize_follow_up: true });
  // Whole catalog: after a passing approach, an unknown-passing contrast appears only when no other approach is known to pass.
  for (const { slug } of db.prepare('SELECT DISTINCT slug FROM item_approach').all()) {
    const aps = approachesFor(db, slug, { simulation: true });
    for (const a of aps.filter((x) => x.passes === 'true')) {
      const c = contrastFor(db, slug, a.approach_id).contrast;
      if (!c || c.passes === 'true') continue;
      const forbidden = transformTargetsFrom(db, slug, a.approach_id);
      assert.ok(!aps.some((o) => o.approach_id !== a.approach_id && o.passes === 'true' && !forbidden.has(o.approach_id)), `${slug} after ${a.approach_id}: ${c.approach_id}`);
    }
  }
  db.close();
});

test('final-check minor catalog fixes: signatures, ids, the grumpy transform, examples, hints and leak terms', () => {
  const db = catalogDb();
  const ap = (slug, id) => approachesFor(db, slug, { simulation: true }).find((a) => a.approach_id === id);
  assert.deepEqual(ap('search-in-rotated-sorted-array', 'rotated').signature, ['binary_search_loop', '!linear_scan', '!sort_call']);
  assert.deepEqual(ap('range-sum-query-immutable', 'prefix').signature, ['prefix_array', '!bit_ops']);
  assert.deepEqual(ap('range-sum-query-2d-immutable', 'tree-fenwick').signature, ['prefix_array', 'bit_ops', '!prefix_2d']);
  assert.deepEqual(ap('simplify-path', 'stack_deque').signature, ['deque_stack']);
  assert.deepEqual(ap('reverse-vowels-of-a-string', 'two-pointers').signature, ['two_index', '!linear_scan']);
  assert.ok(ap('reverse-vowels-of-a-string', 'write-back-index') && !ap('reverse-vowels-of-a-string', 'collect-index'));
  assert.equal(contrastFor(db, 'reverse-vowels-of-a-string', 'collect').contrast.approach_id, 'two-pointers');
  assert.equal(ap('remove-duplicates-from-sorted-array', 'seen-write-dict').label, 'write pointer, with a dict of seen values deciding what is new');
  assert.ok(transformsFor(db, 'grumpy-bookstore-owner').some((t) => t.kc_id === 'xf.repeated-range-sum-to-prefix' && t.to_approach === 'prefix'));
  const we = (node, id) => kcRow(db, node).content.worked_examples.find((e) => e.id === id);
  assert.doesNotMatch(we('tech.sliding-window-fixed', 'we.sliding-window-fixed.2').code, /s\[:k\]/);
  assert.equal(we('tech.sliding-window-variable', 'we.sliding-window-variable.4').example, 'Input: cards = [5, 1, 8, 1, 5, 9] → Output: 3');
  assert.deepEqual(we('tech.expand-around-center', 'we.expand-around-center.3').not_for, ['longest-palindromic-substring', 'palindromic-substrings']);
  for (const slug of ['longest-palindromic-substring', 'palindromic-substrings']) assert.deepEqual(workedExamplesFor(db, slug, 5, 'x').map((e) => e.id).sort(), ['we.expand-around-center.1', 'we.expand-around-center.2'], slug);
  for (const slug of ['two-sum', 'trapping-rain-water']) assert.deepEqual(officialHintCheck(db, slug, CORE.rung1_hints[slug]), { ok: true, reason: null }, slug);
  assert.ok(kcRow(db, 'tech.expand-around-center').leak_terms.en.includes('every center'));
  db.close();
});
