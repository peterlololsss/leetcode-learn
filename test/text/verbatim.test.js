import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokens, matchLearnerText, parseConfidence } from '../../dist/lib/verbatim.js';

test('tokens', () => {
  assert.deepEqual(tokens("I'd sort it, then scan -- O(n log n)!"), ['id', 'sort', 'it', 'then', 'scan', 'o', 'n', 'log', 'n']);
  assert.deepEqual(tokens('先排序再扫描'), ['先', '排', '序', '再', '扫', '描']);
  assert.deepEqual(tokens('用 hashmap 存 index，70%'), ['用', 'hashmap', '存', 'index', '70']);
  assert.deepEqual(tokens('ＡＢＣ　１２３'), ['abc', '123'], 'full-width folded');
  assert.deepEqual(tokens('confidence 0.7'), ['confidence', '0.7']);
  assert.deepEqual(tokens(''), []);
  assert.deepEqual(tokens(null), []);
});

const MSGS = [
  { event_id: 'e1', text: 'ok let me think' },
  { event_id: 'e2', text: 'I think I would sort the array first and then use two indices moving toward each other, maybe 70%' },
  { event_id: 'e3', text: '我想先用哈希表记录每个数出现的位置，然后再遍历一遍找补数' },
  { event_id: 'e4', text: 'use a stack   to keep\nthe open brackets' },
  { event_id: 'e5', text: 'my plan: count with a dict, then loop over keys' },
];

const MATCH_CASES = [
  // [text, verbatim, event id or null, note]
  ['I think I would sort the array first and then use two indices moving toward each other, maybe 70%', true, 'e2', 'whole message'],
  ['sort the array first and then use two indices moving toward each other', true, 'e2', 'trimmed exact quote'],
  ['use a stack to keep the open brackets', true, 'e4', 'whitespace-normalized quote'],
  ['"use a stack to keep the open brackets"', true, 'e4', 'wrapped in quote marks'],
  ['Sort the array first, then use two indices moving toward each other.', true, 'e2', 'case/punct changes, token coverage'],
  ['我想先用哈希表记录每个数出现的位置', true, 'e3', 'Chinese trimmed quote'],
  ['先用哈希表记录每个数的位置，再遍历找补数', true, 'e3', 'Chinese light trim, coverage'],
  ['plan: count with a dict then loop over keys', true, 'e5', 'mixed punctuation'],
  // failures
  ['The learner plans to sort the input and apply a two-pointer technique converging from both ends in O(n log n) time', false, null, 'model paraphrase'],
  ['I would sort the array first and then use two indices moving toward each other, shrinking the window when the sum is too large and expanding it otherwise', false, null, 'embellishment'],
  ['use a monotonic stack of indices and pop while the current bracket closes the top', false, null, 'different idea'],
  ['先排序然后用双指针从两端向中间移动', false, null, 'Chinese paraphrase'],
  ['use a stack then loop over keys', false, null, 'pooled across messages must fail'],
  ['', false, null, 'empty'],
  ['!!!', false, null, 'no tokens'],
];

for (const [text, verbatim, id, note] of MATCH_CASES) {
  test(`matchLearnerText: ${note}`, () => {
    const r = matchLearnerText(text, MSGS);
    assert.equal(r.verbatim, verbatim, `score ${r.score}`);
    assert.equal(r.message_event_id, id);
    assert.ok(r.score >= 0 && r.score <= 1);
    if (verbatim) assert.ok(r.score >= 0.8);
    else assert.ok(r.score < 0.8 || text === '' || text === '!!!');
  });
}

test('matchLearnerText: exact quote scores 1, no messages gives none', () => {
  assert.equal(matchLearnerText('use a stack', MSGS).score, 1);
  assert.deepEqual(matchLearnerText('anything', []), { verbatim: false, message_event_id: null, score: 0 });
  assert.deepEqual(matchLearnerText('anything', undefined), { verbatim: false, message_event_id: null, score: 0 });
});

test('matchLearnerText: repeated tokens must be repeated by the learner', () => {
  const r = matchLearnerText('loop loop loop loop loop', [{ event_id: 'x', text: 'loop once' }]);
  assert.equal(r.verbatim, false);
  assert.equal(r.score, 0.2);
});

test('matchLearnerText: ties go to the latest message', () => {
  const r = matchLearnerText('try brute force', [{ event_id: 'a', text: 'try brute force' }, { event_id: 'b', text: 'try brute force' }]);
  assert.equal(r.verbatim, true);
  assert.equal(r.message_event_id, 'a', 'exact quote returns the first exact hit');
  const r2 = matchLearnerText('Try brute-force!', [{ event_id: 'a', text: 'try brute force' }, { event_id: 'b', text: 'try brute force' }]);
  assert.equal(r2.message_event_id, 'b');
});

const CONF_CASES = [
  ['70%', 0.7],
  ['70 %', 0.7],
  ['60％', 0.6],
  ['６０％ sure', 0.6],
  ['0.7', 0.7],
  ['.7 maybe', 0.7],
  ['confidence 1.0', 1],
  ['7/10', 0.7],
  ['7 / 10', 0.7],
  ['8 out of 10', 0.8],
  ['70/100', 0.7],
  ['70 percent', 0.7],
  ['70 per cent sure', 0.7],
  ['about 60%', 0.6],
  ['~65%', 0.65],
  ['100% sure', 1],
  ['0%', 0],
  ['七成', 0.7],
  ['大概七成把握', 0.7],
  ['7成', 0.7],
  ['十成', 1],
  ['七成五', 0.75],
  ['大概七成五吧', 0.75],
  ['7成5', 0.75],
  ['七成半', 0.75],
  ['九成九', 0.99],
  ['7.5成', 0.75],
  ['七成，五个用例没过', 0.7],
  ['七成五个用例没过', 0.7],
  ['百分之七十', 0.7],
  ['百分之七十五', 0.75],
  ['百分之五', 0.05],
  ['百分之一百', 1],
  ['百分之60', 0.6],
  ['I will sort first, O(n log n), confidence 70%', 0.7],
  ['70%, yes 70%', 0.7],
  ['plan: hash map, line 70 is the loop, 80% sure', 0.8],
  ['n is up to 10^5 and I am 60% confident', 0.6],
  // null cases
  ['', null],
  ['no idea', null],
  ['70% or 80%', null],
  ['60-70%', null],
  ['60 to 70 percent', null],
  ['七八成', null],
  ['O(n^2) is too slow', null],
  ['the array has 100 elements', null],
  ['line 70 has the bug', null],
  ['n <= 0.5 * 10^6', null],
  ['x = 0.7 in my code', null],
  ['`ratio = 0.7`', null],
  ['beats 70% of submissions', null],
  ['passed 7/10 tests', null],
  ['7/10 test cases pass', null],
  ['vals = [0.5, 0.25]', null],
  ['python 3.10', null],
  ['150%', null],
  ['70', null],
  ['0.7 or 0.8', null],
];

for (const [msg, want] of CONF_CASES) {
  test(`parseConfidence(${JSON.stringify(msg)}) = ${want}`, () => {
    const got = parseConfidence(msg);
    if (want === null) assert.equal(got, null);
    else assert.ok(Math.abs(got - want) < 1e-9, `got ${got}`);
  });
}

test('parseConfidence(null) is null', () => assert.equal(parseConfidence(null), null));
