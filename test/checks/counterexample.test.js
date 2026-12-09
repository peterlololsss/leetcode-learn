// Exhaustive small input spaces: the grader accepts every valid separating
// input and rejects every non-separating or invalid one. Expected verdicts
// come from implementations written here, independently of refs.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grade, instantiate } from '../../dist/lib/checks/index.js';
import { byId, ctx } from './helpers.js';

function check(templateId, inputs, expectCorrect, label) {
  const t = byId(templateId);
  let pos = 0, neg = 0;
  for (const x of inputs) {
    const g = grade(t, 1, JSON.stringify(x), ctx);
    assert.equal(g.status, 'graded', `${label} ${JSON.stringify(x)}`);
    const want = expectCorrect(x);
    assert.equal(g.correct, want, `${label} ${JSON.stringify(x)}: expected ${want}`);
    if (want) pos++; else neg++;
    if (g.correct) assert.ok(g.detail && 'flawed' in g.detail);
  }
  assert.ok(pos > 0 && neg > 0, `${label}: both outcomes occur (${pos} accepted, ${neg} rejected)`);
}

test('coin greedy: every coin subset of 1..7 and amount 1..15', () => {
  const minCoins = (coins, n) => {
    let best = Infinity;
    const rec = (rem, used, from) => {
      if (used >= best) return;
      if (rem === 0) { best = used; return; }
      for (let i = from; i < coins.length; i++) if (coins[i] <= rem) rec(rem - coins[i], used + 1, i);
    };
    rec(n, 0, 0);
    return best;
  };
  const greedy = (coins, n) => {
    let used = 0;
    for (const c of [...coins].sort((p, q) => q - p)) while (n >= c) { n -= c; used++; }
    return n === 0 ? used : Infinity;
  };
  const inputs = [];
  for (let mask = 1; mask < 128; mask++) {
    const coins = [1, 2, 3, 4, 5, 6, 7].filter((_, i) => mask & (1 << i));
    for (let amount = 1; amount <= 15; amount++) inputs.push({ coins, amount });
  }
  inputs.push({ coins: [1, 3, 4], amount: 0 }, { coins: [1, 3, 4], amount: 201 }, { coins: [1, 3, 3, 4], amount: 6 },
    { coins: [1, 51], amount: 102 }, { coins: [0, 1, 3, 4], amount: 6 });
  const valid = ({ coins, amount }) => coins.includes(1) && new Set(coins).size === coins.length
    && coins.every((c) => c >= 1 && c <= 50) && amount >= 1 && amount <= 200;
  check('chk.greedy-coin-counterexample', inputs, (x) => valid(x) && greedy(x.coins, x.amount) !== minCoins(x.coins, x.amount), 'coins');
});

function* lists(minLen, maxLen, lo, hi) {
  for (let len = minLen; len <= maxLen; len++) {
    const cur = new Array(len).fill(lo);
    for (;;) {
      yield cur.slice();
      let i = len - 1;
      while (i >= 0 && cur[i] === hi) { cur[i] = lo; i--; }
      if (i < 0) break;
      cur[i]++;
    }
  }
}

test('shrinking window: every list of length 1..4 over [-2, 2], k in [-2, 2]', () => {
  const brute = (a, k) => { let c = 0; for (let i = 0; i < a.length; i++) for (let j = i; j < a.length; j++) if (a.slice(i, j + 1).reduce((p, q) => p + q, 0) === k) c++; return c; };
  // The shown Python code, re-implemented with explicit window bounds.
  const shown = (a, k) => {
    let c = 0, L = 0;
    for (let R = 0; R < a.length; R++) {
      const sum = () => a.slice(L, R + 1).reduce((p, q) => p + q, 0);
      while (L <= R && sum() > k) L++;
      if (sum() === k) c++;
    }
    return c;
  };
  const inputs = [];
  for (const nums of lists(1, 4, -2, 2)) for (let k = -2; k <= 2; k++) inputs.push({ nums, k });
  inputs.push({ nums: [11, -1], k: 10 }, { nums: new Array(13).fill(0), k: 0 }, { nums: [], k: 0 });
  const valid = ({ nums, k }) => nums.length >= 1 && nums.length <= 12 && nums.every((v) => v >= -10 && v <= 10) && k >= 1 && k <= 1000;
  check('chk.window-negatives-counterexample', inputs, (x) => valid(x) && shown(x.nums, x.k) !== brute(x.nums, x.k), 'window');
});

test('window: k must be at least 1, so an all-positive array with k = 0 is no counterexample (templates#T2)', () => {
  const t = byId('chk.window-negatives-counterexample');
  for (const ans of ['{"nums": [1], "k": 0}', '{"nums": [5, 7], "k": 0}', '{"nums": [1, -1], "k": -1}']) {
    const g = grade(t, 1, ans, ctx);
    assert.equal(g.status, 'graded', ans);
    assert.equal(g.correct, false, ans);
    assert.ok(g.detail.violations.some((v) => /k must be an integer in \[1, 1000\]/.test(v)), ans);
  }
  for (const ans of ['{"nums": [1, -1, 1], "k": 1}', '{"nums": [0, 1], "k": 1}']) assert.equal(grade(t, 1, ans, ctx).correct, true, ans);
  assert.match(instantiate(t, 1, ctx).prompt, /k is an integer in \[1, 1000\]/, 'the constraints line states the bound');
});

test('converging pointers: every list of length 2..4 over [-2, 2], target in [-4, 4]', () => {
  const anyPair = (a, t) => { for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) if (a[i] + a[j] === t) return true; return false; };
  const shown = (a, t) => { let i = 0, j = a.length - 1; while (i < j) { const s = a[i] + a[j]; if (s === t) return true; s < t ? i++ : j--; } return false; };
  const inputs = [];
  for (const nums of lists(2, 4, -2, 2)) for (let target = -4; target <= 4; target++) inputs.push({ nums, target });
  inputs.push({ nums: [5], target: 5 }, { nums: [21, 3, 1], target: 4 }, { nums: new Array(11).fill(1), target: 2 });
  const valid = ({ nums }) => nums.length >= 2 && nums.length <= 10 && nums.every((v) => v >= -20 && v <= 20);
  check('chk.two-pointer-unsorted-counterexample', inputs, (x) => valid(x) && shown(x.nums, x.target) !== anyPair(x.nums, x.target), 'pointers');
});

test('lo = mid search: every list of length 1..4 over [0, 3] (sorted or not), t in [-1, 4]', () => {
  const lastLe = (a, t) => { let r = -1; a.forEach((v, i) => { if (v <= t) r = i; }); return r; };
  // The shown code with stall detection by repeated (lo, hi) state.
  const shown = (a, t) => {
    let lo = 0, hi = a.length - 1;
    const seen = new Set();
    while (lo < hi) {
      if (seen.has(lo * 100 + hi)) return 'stall';
      seen.add(lo * 100 + hi);
      const mid = Math.floor((lo + hi) / 2);
      if (a[mid] <= t) lo = mid; else hi = mid - 1;
    }
    return a[lo] <= t ? lo : -1;
  };
  const inputs = [];
  for (const a of lists(1, 4, 0, 3)) for (let t = -1; t <= 4; t++) inputs.push({ a, t });
  inputs.push({ a: [], t: 0 }, { a: new Array(11).fill(0), t: 0 });
  const sorted = (a) => a.every((v, i) => i === 0 || a[i - 1] <= v);
  const valid = ({ a }) => a.length >= 1 && a.length <= 10 && sorted(a);
  check('chk.binary-search-loop-counterexample', inputs, (x) => valid(x) && shown(x.a, x.t) !== lastLe(x.a, x.t), 'bsearch');
});

test('a parsed but invalid input is graded incorrect with the violations', () => {
  const g = grade(byId('chk.greedy-coin-counterexample'), 1, '{"coins": [3, 4], "amount": 6}', ctx);
  assert.equal(g.status, 'graded');
  assert.equal(g.correct, false);
  assert.ok(g.detail.violations.some((v) => /include 1/.test(v)));
  const h = grade(byId('chk.binary-search-loop-counterexample'), 1, 'a = [2, 1], t = 1', ctx);
  assert.equal(h.correct, false);
  assert.ok(h.detail.violations.some((v) => /sorted/.test(v)));
  const f = grade(byId('chk.greedy-coin-counterexample'), 1, '{"coins": [1, 3, 4], "amount": 6.5}', ctx);
  assert.equal(f.correct, false);
});

test('counterexample answers in prose and literal form', () => {
  const t = byId('chk.greedy-coin-counterexample');
  assert.equal(grade(t, 9, 'With coins = [1, 3, 4] and amount = 6 greedy takes 4+1+1.', ctx).correct, true,
    'labelled fields win over stray numbers in prose');
  assert.equal(grade(t, 9, 'Use [1, 3, 4]: greedy takes 4 then 1 then 1 for 6', ctx).status, 'ambiguous',
    'unlabelled stray numbers make the amount ambiguous');
  assert.equal(grade(t, 9, 'coins = [1, 3, 4], amount = 6', ctx).correct, true);
  assert.equal(grade(t, 9, '{"coins": [1, 5, 10, 25], "amount": 30}', ctx).correct, false);
  assert.equal(grade(t, 9, 'I am not sure', ctx).status, 'unparseable');
});
