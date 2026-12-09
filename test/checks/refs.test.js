// Each reference against an independent implementation written differently,
// over many generated instances (the generators' own outputs) and random ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../../dist/lib/checks/refs.js';
import { instantiate } from '../../dist/lib/checks/index.js';
import { createRng } from '../../dist/lib/checks/rng.js';
import { byId } from './helpers.js';

const SEEDS = 400;

// ---------------------------------------------------- independent versions

/** 1-indexed recursive heap with the same tie rules (left child on ties, strict swaps). */
function heapAlt(ops) {
  const a = [null];
  const up = (i) => { if (i > 1 && a[i] < a[i >> 1]) { [a[i], a[i >> 1]] = [a[i >> 1], a[i]]; up(i >> 1); } };
  const down = (i) => {
    const n = a.length - 1;
    let c = 2 * i;
    if (c > n) return;
    if (c + 1 <= n && a[c + 1] < a[c]) c += 1;
    if (a[c] < a[i]) { [a[c], a[i]] = [a[i], a[c]]; down(c); }
  };
  for (const o of ops) {
    if (o.op === 'push') { a.push(o.v); up(a.length - 1); } else {
      const last = a.pop();
      if (a.length > 1) { a[1] = last; down(1); }
    }
  }
  return a.slice(1);
}

/** Recursive find with full compression. */
function ufAlt(n, ops) {
  const p = [...Array(n).keys()];
  const find = (x) => (p[x] === x ? x : (p[x] = find(p[x])));
  for (const o of ops) {
    if (o.op === 'find') find(o.x);
    else { const ra = find(o.a), rb = find(o.b); if (ra !== rb) p[rb] = ra; }
  }
  return p;
}

const nextGreaterAlt = (a) => a.map((v, i) => { for (let j = i + 1; j < a.length; j++) if (a[j] > v) return a[j]; return -1; });
const windowMaxAlt = (a, k) => Array.from({ length: a.length - k + 1 }, (_, i) => Math.max(...a.slice(i, i + k)));

function lowerBoundAlt(a, target) {
  const rec = (lo, hi, acc) => (lo >= hi ? { pairs: acc, final: lo }
    : rec(a[(lo + hi) >> 1] < target ? ((lo + hi) >> 1) + 1 : lo, a[(lo + hi) >> 1] < target ? hi : (lo + hi) >> 1, [...acc, [lo, hi]]));
  return rec(0, a.length, []);
}

function bfsAlt(n, edges, s) {
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  for (const [u, v] of edges) { m[u][v] = true; m[v][u] = true; }
  const q = [s], seen = new Set([s]), out = [];
  while (q.length) {
    const u = q.shift();
    out.push(u);
    for (let v = 0; v < n; v++) if (m[u][v] && !seen.has(v)) { seen.add(v); q.push(v); }
  }
  return out;
}

function kahnAlt(n, edges) {
  const left = new Set([...Array(n).keys()]);
  const out = [];
  while (left.size) {
    const free = [...left].filter((v) => !edges.some(([u, w]) => w === v && left.has(u)));
    if (!free.length) return null;
    const v = Math.min(...free);
    out.push(v);
    left.delete(v);
  }
  return out;
}

function lcsAlt(a, b, i, j) {
  const memo = new Map();
  const f = (x, y) => {
    if (x === 0 || y === 0) return 0;
    const k = x * 100 + y;
    if (!memo.has(k)) memo.set(k, a[x - 1] === b[y - 1] ? f(x - 1, y - 1) + 1 : Math.max(f(x - 1, y), f(x, y - 1)));
    return memo.get(k);
  };
  return f(i, j);
}

function bstAlt(values) {
  const ins = (t, v) => (!t ? { v, l: null, r: null } : v < t.v ? { ...t, l: ins(t.l, v) } : v > t.v ? { ...t, r: ins(t.r, v) } : t);
  let t = null;
  for (const v of values) t = ins(t, v);
  const pre = (x) => (x ? [x.v, ...pre(x.l), ...pre(x.r)] : []);
  const ino = (x) => (x ? [...ino(x.l), x.v, ...ino(x.r)] : []);
  return { inorder: ino(t), preorder: pre(t) };
}

// ---------------------------------------------------- tests

const instances = (id, n = SEEDS) => Array.from({ length: n }, (_, s) => instantiate(byId(id), s).meta.data);

test('ref.min_heap matches a recursive 1-indexed heap', () => {
  for (const d of instances('chk.heap-push-pop-trace')) assert.deepEqual(R.minHeap(d.ops), heapAlt(d.ops));
  const r = createRng('heap-random');
  for (let k = 0; k < 500; k++) {
    const ops = []; let size = 0;
    for (let i = 0; i < 12; i++) {
      if (size && r.chance(0.4)) { ops.push({ op: 'pop' }); size--; } else { ops.push({ op: 'push', v: r.int(0, 5) }); size++; }
    }
    assert.deepEqual(R.minHeap(ops), heapAlt(ops));
  }
  // tie rule: equal children -> the left one moves up
  assert.deepEqual(R.minHeap([{ op: 'push', v: 1 }, { op: 'push', v: 5 }, { op: 'push', v: 5 }, { op: 'push', v: 9 }, { op: 'pop' }]), [5, 9, 5]);
});

test('ref.union_find_pc matches recursive full compression', () => {
  for (const d of instances('chk.uf-path-compression-trace')) assert.deepEqual(R.unionFindPC(d.n, d.ops), ufAlt(d.n, d.ops));
  // contract: union hangs root(b) under root(a)
  assert.deepEqual(R.unionFindPC(3, [{ op: 'union', a: 2, b: 0 }]), [2, 1, 2]);
  // find compresses the whole path
  const ops = [{ op: 'union', a: 1, b: 0 }, { op: 'union', a: 2, b: 1 }, { op: 'union', a: 3, b: 2 }];
  assert.deepEqual(R.unionFindPC(4, ops, { compressInUnion: false }), [1, 2, 3, 3]);
  assert.deepEqual(R.unionFindPC(4, [...ops, { op: 'find', x: 0 }]), [3, 3, 3, 3]);
});

test('ref.next_greater matches the quadratic scan (strictly greater)', () => {
  for (const d of instances('chk.next-greater-trace')) assert.deepEqual(R.nextGreater(d.values), nextGreaterAlt(d.values));
  assert.deepEqual(R.nextGreater([2, 2, 3, 1]), [3, 3, -1, -1]);
});

test('ref.window_max_deque matches max over every slice', () => {
  for (const d of instances('chk.deque-window-max-trace')) assert.deepEqual(R.windowMaxDeque(d.values, d.k), windowMaxAlt(d.values, d.k));
  const r = createRng('wm');
  for (let i = 0; i < 300; i++) {
    const a = Array.from({ length: r.int(1, 12) }, () => r.int(-3, 3));
    const k = r.int(1, a.length);
    assert.deepEqual(R.windowMaxDeque(a, k), windowMaxAlt(a, k));
  }
});

test('ref.lower_bound_trace matches a recursive trace, and the final lo is the count of smaller values', () => {
  for (const d of instances('chk.binary-search-lohi-trace')) {
    const k = R.lowerBoundTrace(d.values, d.target);
    assert.deepEqual(k, lowerBoundAlt(d.values, d.target));
    assert.equal(k.final, d.values.filter((v) => v < d.target).length);
  }
});

test('ref.bfs_order matches an adjacency-matrix BFS', () => {
  for (const d of instances('chk.bfs-order-trace')) {
    const k = R.bfsOrder(d.n, d.edges, d.source);
    assert.deepEqual(k, bfsAlt(d.n, d.edges, d.source));
    assert.equal(k.length, d.n, 'generated graphs are connected');
  }
});

test('ref.kahn_min matches repeated minimum-free-node scans', () => {
  let cycles = 0;
  for (const d of instances('chk.kahn-order-trace')) {
    const k = R.kahnMin(d.n, d.edges);
    assert.deepEqual(k, kahnAlt(d.n, d.edges));
    if (k === null) cycles++;
  }
  assert.ok(cycles > 20 && cycles < 140, `cycle share near 15% (got ${cycles}/${SEEDS})`);
});

test('ref.lcs_table matches memoized recursion', () => {
  for (const d of instances('chk.lcs-cell-trace')) {
    const t = R.lcsTable(d.a, d.b);
    for (let i = 0; i <= d.a.length; i++) for (let j = 0; j <= d.b.length; j++) assert.equal(t[i][j], lcsAlt(d.a, d.b, i, j));
  }
});

test('ref.bst_insert matches a persistent recursive BST; in-order is sorted distinct keys', () => {
  for (const d of instances('chk.bst-insert-traversal-trace')) {
    const k = R.bstInsert(d.values);
    assert.deepEqual(k, bstAlt(d.values));
    assert.deepEqual(k.inorder, [...new Set(d.values)].sort((x, y) => x - y));
  }
});

test('ref.op_profile_key covers the template profiles and badges laddered nodes only', () => {
  const t = byId('chk.op-profile-to-ds-classify');
  for (const p of t.generator.profiles) {
    const k = R.opProfileKey(p);
    assert.ok(k.slots.length >= 1);
    for (const n of k.key_nodes) assert.ok(t.nodes.includes(n), `${n} is a template node`);
  }
  assert.throws(() => R.opProfileKey('nope'));
});

// counterexample references vs. independent versions

function coinMinAlt(coins, amount) {
  // BFS over remainders: fewest coins
  const dist = new Map([[amount, 0]]);
  const q = [amount];
  while (q.length) {
    const x = q.shift();
    if (x === 0) return dist.get(0);
    for (const c of coins) if (c <= x && !dist.has(x - c)) { dist.set(x - c, dist.get(x) + 1); q.push(x - c); }
  }
  return -1;
}
function coinGreedyAlt(coins, amount) {
  let n = 0;
  for (const c of [...coins].sort((p, q) => q - p)) { n += Math.floor(amount / c); amount %= c; }
  return amount === 0 ? n : -1;
}
const countKAlt = (a, k) => { let c = 0; for (let i = 0; i < a.length; i++) { let s = 0; for (let j = i; j < a.length; j++) { s += a[j]; if (s === k) c++; } } return c; };
const pairAlt = (a, t) => a.some((x, i) => a.some((y, j) => i < j && x + y === t));
const lastLeAlt = (a, t) => a.reduce((acc, v, i) => (v <= t ? i : acc), -1);

test('counterexample procedures match independent versions', () => {
  const r = createRng('ce');
  const coin = R.COUNTEREXAMPLES['ref.coin_greedy_vs_dp'];
  for (let i = 0; i < 500; i++) {
    const coins = [1, ...r.sample([2, 3, 4, 5, 6, 7, 9, 10, 12, 25], r.int(0, 4))];
    const amount = r.int(1, 60);
    assert.equal(coin.reference({ coins, amount }), coinMinAlt(coins, amount));
    assert.equal(coin.flawed({ coins, amount }), coinGreedyAlt(coins, amount));
  }
  const win = R.COUNTEREXAMPLES['ref.window_count_vs_prefix'];
  const tp = R.COUNTEREXAMPLES['ref.two_pointer_vs_hash'];
  const bs = R.COUNTEREXAMPLES['ref.bs_step_capped'];
  for (let i = 0; i < 500; i++) {
    const a = Array.from({ length: r.int(1, 8) }, () => r.int(-4, 4));
    const k = r.int(-5, 5);
    assert.equal(win.reference({ nums: a, k }), countKAlt(a, k));
    if (a.length >= 2) assert.equal(tp.reference({ nums: a, target: k }), pairAlt(a, k));
    const s = [...a].sort((p, q) => p - q);
    assert.equal(bs.reference({ a: s, t: k }).result, lastLeAlt(s, k));
  }
});

test('the flawed binary search stalls exactly when a state repeats', () => {
  const bs = R.COUNTEREXAMPLES['ref.bs_step_capped'];
  const stalls = (a, t) => {
    let lo = 0, hi = a.length - 1;
    const seen = new Set();
    while (lo < hi) {
      const key = `${lo},${hi}`;
      if (seen.has(key)) return true;
      seen.add(key);
      const mid = (lo + hi) >> 1;
      if (a[mid] <= t) lo = mid; else hi = mid - 1;
    }
    return false;
  };
  const r = createRng('bs');
  for (let i = 0; i < 1000; i++) {
    const a = Array.from({ length: r.int(1, 10) }, () => r.int(0, 6)).sort((p, q) => p - q);
    const t = r.int(-1, 7);
    assert.equal(bs.flawed({ a, t }).capped, stalls(a, t));
  }
});

test('every counterexample example separates and is valid', () => {
  for (const [id, ce] of Object.entries(R.COUNTEREXAMPLES)) {
    const run = R.runCounterexample(id, ce.example);
    assert.ok(run.valid, id);
    assert.ok(run.separates, id);
  }
});
