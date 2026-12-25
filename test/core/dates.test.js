// LeetCode's dates, in every form seen or likely, and how long ago they are in words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { submittedAtS, agoText, DAY_MS } from '../../dist/lib/util.js';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const AT = Date.UTC(2024, 2, 5, 6, 7, 8) / 1000;
const FORMS = [
  '2024-03-05T06:07:08+00:00', '2024-03-05T06:07:08Z', '2024-03-05T06:07:08.250Z', '2024-03-05T14:07:08+08:00', '2024-03-05T14:07:08+0800',
  '2024-03-05T06:07:08', '2024-03-05 06:07:08', '2024-03-05 06:07:08+00:00',
  AT, String(AT), AT + 0.75, `${AT}.75`, AT * 1000, String(AT * 1000 + 999),
];

test('every form of a date gives the same second', () => {
  for (const v of FORMS) assert.equal(submittedAtS(v, NOW), AT, String(v));
  assert.equal(submittedAtS('2024-03-05', NOW), Date.UTC(2024, 2, 5) / 1000);
});

test('the time zone of the computer does not matter', () => {
  const code = `import(${JSON.stringify(new URL('../../dist/lib/util.js', import.meta.url).href)}).then(({ submittedAtS }) =>
    console.log(JSON.stringify(${JSON.stringify(FORMS)}.map((v) => submittedAtS(v, ${NOW})))))`;
  for (const TZ of ['Asia/Shanghai', 'America/Los_Angeles']) {
    const r = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, TZ }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), FORMS.map(() => AT), TZ);
  }
});

test('what is no date of a submission gives null', () => {
  for (const v of [null, undefined, '', ' ', '2024', 2024, 0, -5, NaN, true, {}, 'yesterday', 'March 5, 2024', '05/03/2024', '2024-13-45T00:00:00Z', '2009-12-31T23:59:59Z', 'NaN',
    NOW + 2 * DAY_MS, new Date(NOW + 2 * DAY_MS).toISOString()]) assert.equal(submittedAtS(v, NOW), null, String(v));
});

test('a clock that is up to a day ahead means now', () => {
  assert.equal(submittedAtS(NOW + DAY_MS / 2, NOW), NOW / 1000);
});

test('how long ago, in both languages', () => {
  const ago = (days) => { const r = agoText(NOW - days * DAY_MS, NOW); return [r.en, r.zh]; };
  assert.equal(agoText(null, NOW), null);
  assert.deepEqual(ago(0.5), ['within the last day', '一天之内']);
  assert.deepEqual(ago(1), ['about 1 day ago', '大约 1 天前']);
  assert.deepEqual(ago(13), ['about 13 days ago', '大约 13 天前']);
  assert.deepEqual(ago(14), ['about 2 weeks ago', '大约 2 周前']);
  assert.deepEqual(ago(61), ['about 2 months ago', '大约 2 个月前']);
  assert.deepEqual(ago(800), ['about 2 years ago', '大约 2 年前']);
});
