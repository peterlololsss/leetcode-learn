// What learners write beside code that is not theirs, and beside code that is. The sentences are the design's, the
// review's and the builder's: not one that says nothing of the kind may be taken for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fromElsewhere } from '../../dist/lib/elsewhere.js';

const { elsewhere, missed, harmless } = JSON.parse(readFileSync(new URL('./elsewhere-sentences.json', import.meta.url), 'utf8'));
const CODE = 'for x in nums:\n    h.append(x)';
const paste = (said, after = '') => `${said}\n\`\`\`python\n${CODE}\n\`\`\`\n${after}`;

test('a clause that says only that the code is from elsewhere is recognised, before or after the code', () => {
  assert.ok(elsewhere.length > 100, String(elsewhere.length));
  for (const s of elsewhere) {
    assert.deepEqual(fromElsewhere(paste(s)), [CODE], s);
    assert.deepEqual(fromElsewhere(paste('', s)), [CODE], s);
  }
});

test('no other sentence is taken for one', () => {
  assert.ok(harmless.length > 150, String(harmless.length));
  assert.deepEqual(harmless.filter((s) => fromElsewhere(paste(s)).length || fromElsewhere(paste('', s)).length), []);
});

test('known to be missed: the learner is not held to it', () => {
  assert.deepEqual(missed.filter((s) => fromElsewhere(paste(s)).length), []);
});

test('without code, or when they also call it theirs, there is nothing', () => {
  assert.deepEqual(fromElsewhere('I found this on a blog'), []);
  assert.deepEqual(fromElsewhere(''), []);
  assert.deepEqual(fromElsewhere(null), []);
  for (const s of ['I found this on a blog. I wrote the second loop.', '这是网上找的，后面是我自己写的', 'I found this on my blog']) assert.deepEqual(fromElsewhere(paste(s)), [], s);
});

test('"mine" in a comparison does not call the code theirs', () => {
  for (const s of ['found this on a blog, nicer than mine', 'my coworker sent me this, better than my code', 'I got this from the editorial. Shorter than my own', '网上找的写法，比我写的短', '网上找的写法，比自己写的短', '网上找的写法，比我自己写的好']) assert.deepEqual(fromElsewhere(paste(s)), [CODE], s);
  for (const s of ['found this on a blog, but this one is mine', '网上找的写法，我写的在下面']) assert.deepEqual(fromElsewhere(paste(s)), [], s);
});

test('a very long message is read at once', () => {
  const start = performance.now();
  for (const [a, b] of [['网上给', '一个'], ['a', ' '], ['?', ' '], ['网上找', '来到了过来给'], ['', '我之前'], ['', 'found it from the ']]) fromElsewhere(paste(a + b.repeat(40_000) + 'x'));
  assert.ok(performance.now() - start < 2000, `${Math.round(performance.now() - start)} ms`);
});
