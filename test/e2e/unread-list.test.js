// LeetCode's list of the learner's problems comes late, in part or not at all: practice goes on at once, nothing the list
// brings later is lost, and until it is read no problem counts as new to them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN } from './harness.js';
import { PRACTICE, historyLearner, leetcodeDate, row } from './history-learner.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const HOUR = 60 * MIN;
const opened = (r) => { assert.equal(r.ok, true, `${r.code}: ${r.reason}`); return r; };
const busy = () => Object.assign(new Error('status 429'), { code: 'upstream' });
const filler = (n) => Array.from({ length: n }, (_, i) => row('not-in-the-catalog-' + i));

/**
 * LeetCode's list behind a door. `mode`: 'open', 'fails', or 'hangs' until `let_go()`, which answers all that wait.
 * `calls` are the offsets asked for.
 */
function leetcode(rows = []) {
  const waiting = [];
  const lc = {
    rows, mode: 'open', calls: [], failsFrom: Infinity,
    async problemProgress({ offset, limit }) {
      lc.calls.push(offset);
      if (lc.mode === 'hangs') await new Promise((go) => { waiting.push(go); });
      if (lc.mode === 'fails' || offset >= lc.failsFrom) throw busy();
      return { totalNum: lc.rows.length, questions: lc.rows.slice(offset, offset + limit) };
    },
    async let_go() {
      lc.mode = 'open';
      for (const go of waiting.splice(0)) go();
      await new Promise((done) => { setTimeout(done, 20); });
    },
  };
  return lc;
}

async function withList(lc, fn, o = {}) {
  const s = historyLearner(() => lc.rows, { listWaitMs: { start: 30, plan: 30 }, ...o, upstream: { problemProgress: lc.problemProgress, ...o.upstream } });
  try {
    await fn(s);
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'live equals replay');
  } finally { s.cleanup(); }
}
const timed = async (fn) => { const a = performance.now(); return [await fn(), performance.now() - a]; };

// ------------------------------------------------------------------ waiting

test('the list hangs: the first start waits about five seconds, the next one not at all', () => {
  const lc = leetcode([row('two-sum')]);
  lc.mode = 'hangs';
  return withList(lc, async (s) => {
    const [r, first] = await timed(() => s.name('two sum', 'two-sum'));
    opened(r);
    assert.ok(first > 4000 && first < 15_000, `${Math.round(first)} ms`);
    await s.setAside(r.episode_id);
    const [again, second] = await timed(() => s.name('3sum', '3sum'));
    opened(again);
    assert.ok(second < 3000, `${Math.round(second)} ms`);
    assert.equal(lc.calls.length, 1, 'one reading, not one for each start');
    await lc.let_go();
  }, { listWaitMs: {} });
});

test('what comes late is stored, for the session that asked, and the next session reads its own list', () => {
  const lc = leetcode([row('two-sum'), row('3sum', 'ATTEMPTED')]);
  lc.mode = 'hangs';
  return withList(lc, async (s) => {
    const first = s.sessionId;
    await s.call('session_plan', {});
    s.newSession();
    await lc.let_go();
    const [e] = s.events('history_imported');
    assert.equal(e.session_id, first);
    assert.deepEqual(['two-sum', '3sum'].map((x) => s.exposure(x).history_status), ['SOLVED', 'ATTEMPTED']);
    lc.rows = [row('valid-anagram'), ...lc.rows];
    const n = lc.calls.length;
    await s.call('session_plan', {});
    assert.deepEqual(lc.calls.slice(n), [0], 'the late list of the first session is not taken for this one\'s');
    assert.equal(s.exposure('valid-anagram').history_status, 'SOLVED');
  });
});

test('after a failure the list is left alone for some minutes, and then read on from the failed page', () => {
  const lc = leetcode([row('two-sum'), ...filler(210), row('3sum')]);
  lc.failsFrom = 200;
  return withList(lc, async (s) => {
    await s.call('session_plan', {});
    assert.deepEqual(lc.calls, [0, 100, 200]);
    assert.equal(s.exposure('two-sum').history_status, 'SOLVED', 'what was read is kept');
    for (const x of ['valid-anagram', 'two-sum']) await s.setAside(opened(await s.name(x, x)).episode_id);
    await s.call('session_plan', {});
    assert.deepEqual(lc.calls, [0, 100, 200], 'no new try yet');
    lc.failsFrom = Infinity;
    s.advance(6 * MIN);
    await s.call('session_plan', {});
    assert.deepEqual(lc.calls, [0, 100, 200, 200, 0], 'then the failed page, and what moved to the front meanwhile');
    assert.equal(s.exposure('3sum').history_status, 'SOLVED');
  });
});

test('a page that cannot be stored is asked for again', () => {
  const lc = leetcode([row('two-sum')]);
  return withList(lc, async (s) => {
    s.db.exec("CREATE TRIGGER locked BEFORE INSERT ON events WHEN NEW.type = 'history_imported' BEGIN SELECT RAISE(ABORT, 'locked'); END");
    assert.equal((await s.call('session_plan', {})).ok, true);
    s.db.exec('DROP TRIGGER locked');
    assert.equal(s.exposure('two-sum'), undefined);
    s.advance(6 * MIN);
    await s.call('session_plan', {});
    assert.equal(s.exposure('two-sum').history_status, 'SOLVED');
  });
});

// ------------------------------------------------------------------ placement

test('while the list is unread there is no placement problem, but practice; read, there is one', () => {
  const lc = leetcode([]);
  lc.mode = 'fails';
  return withList(lc, async (s) => {
    const p = await s.call('session_plan', {});
    assert.match(p.note, /could not be read yet/);
    assert.equal(p.signed_in, true);
    assert.ok(!s.planned().some((e) => ['diagnostic', 'transfer'].includes(e.mode)));
    const e = s.planned().find((x) => x.mode === 'acquisition');
    assert.ok(e, 'the learner is not stopped');
    await s.setAside(opened(await s.call('start_episode', { item: e.planned_item_id })).episode_id);
    lc.mode = 'open';
    s.advance(6 * MIN);
    const next = await s.call('session_plan', {});
    assert.equal(next.note, undefined);
    assert.ok(s.planned().some((x) => x.mode === 'diagnostic'));
  });
});

test('signed out, the list is unread too', () => {
  let on = false;
  return withList(leetcode([]), async (s) => {
    assert.match((await s.call('session_plan', {})).note, /^LeetCode is signed out\. You can continue with the local plan\. The list /);
    assert.ok(!s.planned().some((e) => e.mode === 'diagnostic'));
    on = true;
    await s.call('session_plan', {});
    assert.ok(s.planned().some((e) => e.mode === 'diagnostic'), 'a sign-in is not a failure: the list is read at once');
  }, { signedIn: () => on });
});

test('a placement problem planned before the tutor restarted is refused while the list is unread', () => {
  const lc = leetcode([]);
  return withList(lc, async (s) => {
    await s.call('session_plan', {});
    const d = s.planned().find((e) => e.mode === 'diagnostic');
    s.restart();
    lc.mode = 'fails';
    const r = await s.call('start_episode', { item: d.planned_item_id });
    assert.equal(r.code, 'list_unread');
    assert.equal((await s.call('session_plan', {})).ok, true);
    assert.ok(s.planned().some((e) => e.mode === 'acquisition'));
  });
});

// ------------------------------------------------------------------ what a solve counts for

// Its slow approach cannot pass, so solving it the first time at the first try also shows the step to the faster one.
const X = 'container-with-most-water';
const STEP = 'success:xf.nested-loop-to-two-pointers';

/** Open X while the list is unread, and solve it. */
async function solveUnread(s, lc) {
  lc.mode = 'fails';
  const r = opened(await s.name(X, X));
  assert.deepEqual([s.started().history_unread, s.ep(r.episode_id).unseen_at_start], [1, 0]);
  await s.work(r);
  assert.ok(s.successes(r.episode_id).includes('success:skill.two-pointers'));
  assert.ok(!s.successes(r.episode_id).includes(STEP), 'not a first solve while the list could say otherwise');
  lc.mode = 'open';
  s.advance(6 * MIN);
  return r.episode_id;
}

for (const [label, rows, first] of [
  ['does not name it', () => [], 1],
  ['names only the submission made here', (s) => [row(X, 'SOLVED', leetcodeDate(s.now() - 7 * MIN), { lastResult: 'AC', numSubmitted: 1 })], 1],
  ['counts one more submission', (s) => [row(X, 'SOLVED', leetcodeDate(s.now() - 7 * MIN), { lastResult: 'AC', numSubmitted: 2 })], 0],
  ['does not say how many', (s) => [row(X, 'SOLVED', leetcodeDate(s.now() - 7 * MIN), { lastResult: 'AC', numSubmitted: null })], 0],
]) {
  test(`solved while the list was unread, and then the list ${label}: ${first ? 'a first solve' : 'no first solve'}`, () => {
    const lc = leetcode();
    return withList(lc, async (s) => {
      const id = await solveUnread(s, lc);
      lc.rows = rows(s);
      await s.call('session_plan', {});
      assert.equal(s.ep(id).unseen_at_start, first);
      assert.equal(s.successes(id).includes(STEP), Boolean(first));
      assert.ok(s.successes(id).includes('success:skill.two-pointers'), 'a solve alone counts either way');
      const n = s.events('history_imported').length;
      s.newSession();
      await s.call('session_plan', {});
      assert.equal(s.events('history_imported').length, n, 'settled once');
    });
  });
}

test('only the whole list settles it', () => {
  const lc = leetcode([...filler(150), row(X)]);
  return withList(lc, async (s) => {
    const id = await solveUnread(s, lc);
    lc.failsFrom = 100;
    await s.call('session_plan', {});
    assert.equal(s.ep(id).unseen_at_start, 0);
    assert.ok(!s.successes(id).includes(STEP));
    lc.failsFrom = Infinity;
    s.advance(6 * MIN);
    await s.call('session_plan', {});
    assert.equal(s.ep(id).unseen_at_start, 0, 'the last page names it');
    assert.equal(s.events('history_imported').at(-1).payload.complete, 1);
  });
});

for (const when of ['before the close', 'after the close']) {
  test(`solved on LeetCode two hours before, and the list says so only ${when}: it does not count`, () => {
    const lc = leetcode();
    return withList(lc, async (s) => {
      lc.rows = [row(X, 'SOLVED', leetcodeDate(s.now() - 2 * HOUR))];
      lc.mode = 'hangs';
      const r = opened(await s.name(X, X));
      if (when === 'before the close') await lc.let_go();
      const c = await s.work(r);
      if (when === 'before the close') assert.match(c.learner_summary, /doesn't count towards your progress/);
      else {
        assert.ok(s.successes(r.episode_id).length > 0);
        await lc.let_go();
      }
      assert.deepEqual(s.successes(r.episode_id), []);
      assert.deepEqual([s.ep(r.episode_id).evidence_w, s.ep(r.episode_id).timed_indep_ac], [0, null]);
      assert.equal(s.level('skill.two-pointers'), 'acquiring');
    });
  });
}

test('a list that names it long ago takes nothing from the solve', () => {
  const lc = leetcode([row(X)]);
  return withList(lc, async (s) => {
    const id = await solveUnread(s, lc);
    const before = s.evidence(id);
    await s.call('session_plan', {});
    assert.deepEqual([s.ep(id).unseen_at_start, s.evidence(id)], [0, before]);
  });
});

test('a page that comes while a submission is judged waits for the verdict', () => {
  const lc = leetcode();
  let judge;
  return withList(lc, async (s) => {
    lc.mode = 'hangs';
    const r = opened(await s.name(X, X));
    await s.plan();
    s.write(r.episode_id, 'x = 1  # verdict: WA 3/10');
    lc.rows = [row(X, 'SOLVED', leetcodeDate(s.now()), { lastResult: 'WA' })]; // solved there long ago, and now this failure
    const sent = s.call('submit', { episode_id: r.episode_id });
    while (!judge) await new Promise((done) => { setTimeout(done, 5); });
    await lc.let_go();
    assert.equal(s.exposure(X).history_status, null, 'it waits');
    judge();
    assert.equal((await sent).verdict, 'WA');
    await new Promise((done) => { setTimeout(done, 20); });
    assert.deepEqual([s.exposure(X).history_status, s.exposure(X).history_last_ms], ['SOLVED', null], 'the date is that of the failure here');
  }, { upstream: { async submit() { await new Promise((go) => { judge = go; }); return { status: 'WA', passed: 3, total: 10, submission_id: 7 }; } } });
});

test('the notice of old problems waits for the whole list, so its number is right', () => {
  const lc = leetcode([...PRACTICE.slice(0, 20).map((x) => row(x)), ...filler(100), ...PRACTICE.slice(20).map((x) => row(x))]);
  lc.failsFrom = 100;
  return withList(lc, async (s) => {
    assert.equal((await s.call('session_plan', {})).ask_first, undefined);
    lc.failsFrom = Infinity;
    s.advance(6 * MIN);
    assert.match((await s.call('session_plan', {})).ask_first, new RegExp(`solved ${PRACTICE.length} of my 44 core problems`));
  });
});

// ------------------------------------------------------------------ setting one problem aside for another

for (const lang of ['en', 'zh']) {
  const name = lang === 'en' ? 'the parentheses one' : '括号那道';
  test(`a switch while the list is unread: it opens, and says nothing about old problems (${lang})`, () => {
    const lc = leetcode(['valid-parentheses', 'valid-anagram'].map((x) => row(x)));
    lc.mode = 'fails';
    return withList(lc, async (s) => {
      const a = opened(await s.name('two sum', 'two-sum'));
      const b = opened(await s.name(name, 'valid-parentheses', name));
      assert.equal(s.ep(a.episode_id).outcome, 'parked');
      assert.equal(s.started().history_unread, 1);
      assert.equal(s.started().old_problems, undefined);
      assert.doesNotMatch(b.say_first ?? '', /core problems/);
      lc.mode = 'open';
      s.advance(6 * MIN);
      const c = opened(await s.name('3sum', '3sum', '3sum'));
      assert.match(c.say_first, /^"On LeetCode you have solved 2 of my 44 core problems/);
      assert.equal(s.started().old_problems, 'told');
    });
  });

  test(`a switch while a page of the list arrives: one problem is open, and the page is not lost (${lang})`, () => {
    const lc = leetcode([row('valid-parentheses')]);
    lc.mode = 'hangs';
    return withList(lc, async (s) => {
      const a = opened(await s.name('two sum', 'two-sum'));
      s.say(name);
      const go = s.call('start_episode', { item: 'valid-parentheses', asked: name });
      await lc.let_go();
      const b = opened(await go);
      assert.deepEqual(s.db.prepare('SELECT episode_id FROM v_open_episode').all().map((r) => r.episode_id), [b.episode_id]);
      assert.equal(s.ep(a.episode_id).outcome, 'parked');
      assert.equal(s.exposure('valid-parentheses').history_status, 'SOLVED');
      assert.equal(s.ep(b.episode_id).unseen_at_start, 0);
    });
  });
}
