import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRng, seedState } from '../../dist/lib/checks/rng.js';

test('same seed and namespace give the same stream', () => {
  const a = createRng(42, 'chk.x'), b = createRng(42, 'chk.x');
  for (let i = 0; i < 100; i++) assert.equal(a.next(), b.next());
});

test('different seeds or namespaces give different streams', () => {
  const draw = (r) => Array.from({ length: 8 }, () => r.int(0, 1000)).join(',');
  assert.notEqual(draw(createRng(1, 'n')), draw(createRng(2, 'n')));
  assert.notEqual(draw(createRng(1, 'n')), draw(createRng(1, 'm')));
  assert.notEqual(seedState('a', 1), seedState('a', 2));
});

test('int is inclusive and in range; choice, shuffle and sample behave', () => {
  const r = createRng('s');
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const v = r.int(-2, 3);
    assert.ok(v >= -2 && v <= 3 && Number.isInteger(v));
    seen.add(v);
  }
  assert.equal(seen.size, 6);
  const arr = [1, 2, 3, 4, 5];
  const sh = r.shuffle(arr);
  assert.deepEqual([...sh].sort(), arr);
  assert.deepEqual(arr, [1, 2, 3, 4, 5], 'shuffle does not mutate');
  assert.ok(arr.includes(r.choice(arr)));
  assert.equal(new Set(r.sample(arr, 3)).size, 3);
  assert.throws(() => r.int(3, 2));
  assert.throws(() => r.choice([]));
});

test('next is in [0, 1)', () => {
  const r = createRng(0);
  for (let i = 0; i < 5000; i++) { const x = r.next(); assert.ok(x >= 0 && x < 1); }
});
