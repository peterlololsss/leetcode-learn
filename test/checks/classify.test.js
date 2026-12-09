import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instantiate, grade, checkNodes, buildAliasIndex, normalizeAlias } from '../../dist/lib/checks/index.js';
import { OP_PROFILES } from '../../dist/lib/checks/refs.js';
import { findMentions } from '../../dist/lib/checks/aliases.js';
import { byId, ctx, kcGraph, aliasIndex } from './helpers.js';

const T = byId('chk.op-profile-to-ds-classify');

/** A seed whose instance uses the given profile. */
function seedFor(profile) {
  for (let s = 0; s < 500; s++) if (instantiate(T, s).meta.profile_id === profile) return s;
  throw new Error(`no seed for ${profile}`);
}

test('normalizer: case, whitespace, hyphens, punctuation; Chinese kept', () => {
  assert.equal(normalizeAlias('  Min-Heap '), 'min heap');
  assert.equal(normalizeAlias('Kahn’s  Algorithm'), 'kahns algorithm');
  assert.equal(normalizeAlias('std::map'), 'std map');
  assert.equal(normalizeAlias('hash_map'), 'hash map');
  assert.equal(normalizeAlias('LRU缓存'), 'lru缓存');
  assert.equal(normalizeAlias('小顶堆'), '小顶堆');
  assert.equal(normalizeAlias('ＴｒｅｅＭａｐ'), 'treemap');
});

test('buildAliasIndex: en and zh aliases, names and their variants, compact forms', () => {
  const idx = buildAliasIndex([
    { id: 'ds.x', kind: 'ds', name: 'Binary heap (priority queue)', aliases: { en: ['min-heap'], zh: ['小顶堆'] } },
    { id: 'ds.y', kind: 'ds', name: 'Ordered map / balanced BST', aliases: { en: ['treemap'], zh: [] } },
    { id: 'area.z', kind: 'area', name: 'Area', aliases: { en: ['area'], zh: [] } },
  ]);
  assert.deepEqual(idx.get('min heap'), ['ds.x']);
  assert.deepEqual(idx.get('minheap'), ['ds.x']);
  assert.deepEqual(idx.get('priority queue'), ['ds.x']);
  assert.deepEqual(idx.get('priorityqueue'), ['ds.x']);
  assert.deepEqual(idx.get('binary heap'), ['ds.x']);
  assert.deepEqual(idx.get('小顶堆'), ['ds.x']);
  assert.deepEqual(idx.get('balanced bst'), ['ds.y']);
  assert.deepEqual(idx.get('ordered map'), ['ds.y']);
  assert.equal(idx.get('area'), undefined, 'areas are not answers');
  // real catalog
  assert.ok(aliasIndex.size > kcGraph.nodes.length);
});

test('prompts name no accepted structure', () => {
  for (const [id, p] of Object.entries(OP_PROFILES)) {
    const ms = findMentions(p.ops.join('; '), aliasIndex).filter((m) => m.ids.some((n) => p.slots.flat().includes(n)));
    assert.deepEqual(ms, [], `${id} prompt mentions ${ms.map((m) => m.alias)}`);
  }
  for (let s = 0; s < 100; s++) {
    const inst = instantiate(T, s, ctx);
    const slots = inst.key.slots.flat();
    const ms = findMentions(inst.prompt, aliasIndex).filter((m) => m.ids.some((n) => slots.includes(n)));
    assert.deepEqual(ms, [], inst.prompt);
  }
});

const cases = {
  insert_extract_min_peek: {
    right: ['a min-heap', 'binary heap', 'heap', 'Priority queue (heapq)', '小顶堆', '用优先队列', 'a heap, i.e. a priority queue'],
    wrong: ['TreeMap', 'a sorted list', 'hash map', 'min-heap or a balanced BST', 'a heap plus a hash map'],
  },
  floor_ceiling_with_inserts: {
    right: ['TreeMap', 'a balanced BST (TreeSet)', 'SortedList', '有序集合', 'std::map'],
    wrong: ['a min-heap', 'hash map', 'TreeMap and a heap', 'search tree'],
  },
  prefix_count_queries: {
    right: ['trie', 'a prefix tree', 'TrieNode', '字典树', '前缀树'],
    wrong: ['hash map', 'trie plus a hash map', 'a sorted list'],
  },
  lru_get_put_evict: {
    right: ['hash map + doubly linked list', 'a dict and a doubly linked list', 'LRU cache', 'LinkedHashMap',
      'an LRU cache: hash map plus doubly linked list', '哈希映射加双向链表', '哈希链表'],
    wrong: ['hash map', 'doubly linked list', 'a min-heap with a hash map', 'hash map + doubly linked list + min-heap'],
  },
  membership_count_unordered: {
    right: ['hash map', 'a dict from item to count', 'Counter', 'frequency map', '哈希映射', 'a hashmap (dictionary)'],
    wrong: ['TreeMap', 'a hash set', 'hash map or a TreeMap', 'a min-heap'],
  },
};

test('classify grades through aliases; several non-equivalent structures are wrong unless the key is that set', () => {
  for (const [profile, { right, wrong }] of Object.entries(cases)) {
    const seed = seedFor(profile);
    for (const a of right) {
      const g = grade(T, seed, a, ctx);
      assert.equal(g.status, 'graded', `${profile}: ${a}`);
      assert.equal(g.correct, true, `${profile} should accept "${a}" (parsed ${JSON.stringify(g.parsed)})`);
    }
    for (const a of wrong) {
      const g = grade(T, seed, a, ctx);
      assert.equal(g.status, 'graded', `${profile}: ${a}`);
      assert.equal(g.correct, false, `${profile} should reject "${a}" (parsed ${JSON.stringify(g.parsed)})`);
    }
  }
});

test('classify: unparseable answers reveal nothing; aliasIndex is required', () => {
  const seed = seedFor('insert_extract_min_peek');
  const g = grade(T, seed, 'no idea', ctx);
  assert.equal(g.status, 'unparseable');
  assert.equal(g.expected, null);
  assert.equal(g.rule, null);
  assert.throws(() => grade(T, seed, 'heap', {}));
});

test('classify checkNodes are the key nodes, all laddered', () => {
  assert.deepEqual(checkNodes(T, seedFor('insert_extract_min_peek')), ['ds.binary-heap']);
  assert.deepEqual(checkNodes(T, seedFor('lru_get_put_evict')), ['tech.design-lru', 'ds.hash-map', 'ds.linked-list-doubly']);
  for (let s = 0; s < 50; s++) for (const n of checkNodes(T, s)) assert.match(n, /^(tech|ds|xf)\./);
});

test('every profile in the template is reachable from some seed', () => {
  const seen = new Set();
  for (let s = 0; s < 200; s++) seen.add(instantiate(T, s).meta.profile_id);
  assert.deepEqual([...seen].sort(), [...T.generator.profiles].sort());
});
