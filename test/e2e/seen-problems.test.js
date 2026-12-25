// Problems the learner met before, here or on LeetCode: whatever they name opens, the planner never runs out while one of
// those is left, and the record says what a solve of such a problem shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY, MIN, T0, fakeProblem } from './harness.js';
import { ALL, PRACTICE, LONG_AGO, historyLearner, leetcodeDate, row } from './history-learner.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const HOUR = 60 * MIN;

/** Run `fn` with a learner, then check that a replay of what it logged gives the same records. */
async function withLearner(rows, fn, o) {
  const s = historyLearner(rows, o);
  try {
    await fn(s);
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live, 'live equals replay');
  } finally { s.cleanup(); }
}
const opened = (r) => { assert.equal(r.ok, true, `${r.code}: ${r.reason}`); return r; };
const allSolved = () => ALL.map((x) => row(x));

// ------------------------------------------------------------------ what the planner offers

test('every core problem solved long ago: the first plan has a problem, and a named one opens', () => withLearner(allSolved, async (s) => {
  await s.call('session_plan', {});
  const [first] = s.planned();
  assert.ok(first, 'the plan is not empty');
  assert.deepEqual([first.kind, first.mode, first.reason.split(':')[0]], ['retest', 'retrieval', 'history']);
  const r = opened(await s.name('I want to do Two Sum', 'two-sum'));
  assert.equal(r.mode, 'acquisition');
  assert.equal(s.ep(r.episode_id).unseen_at_start, 0);
}));

test('every core problem solved long ago, one long session: each of them is offered once before the plan is empty', () => withLearner(allSolved, async (s) => {
  const offered = new Set();
  let last;
  for (;;) {
    last = await s.call('session_plan', {});
    const [e] = s.planned().filter((x) => x.format === 'solve');
    if (!e) break;
    assert.ok(!offered.has(e.slug), e.slug + ' came twice');
    offered.add(e.slug);
    const r = opened(await s.call('start_episode', { item: e.planned_item_id }));
    assert.equal((await s.work(r)).outcome, 'solved');
  }
  assert.deepEqual([...offered].sort(), [...ALL].sort());
  assert.deepEqual(last.items, []);
  assert.match(last.nothing_planned, /in about \d+ days?\. /);
}));

/** Is there a core problem that waits for its first time here: tried on LeetCode, or solved there two days ago or earlier? */
const waiting = (s) => s.db.prepare(`SELECT slug FROM item_exposure JOIN items USING (slug) WHERE reviewed = 1 AND n_episodes = 0
  AND (history_status = 'ATTEMPTED' OR (history_status = 'SOLVED' AND COALESCE(history_last_ms, 0) <= ?))`).all(s.now() - 2 * DAY).map((r) => r.slug);

const HISTORIES = {
  'tried ten': () => PRACTICE.slice(0, 10).map((x) => row(x, 'ATTEMPTED')),
  'tried all': () => ALL.map((x) => row(x, 'ATTEMPTED')),
  'solved ten': () => PRACTICE.slice(0, 10).map((x) => row(x)),
  'solved all': allSolved,
  'solved all, no dates': () => ALL.map((x) => row(x, 'SOLVED', null)),
  'solved one half, tried the other': () => ALL.map((x, i) => row(x, i % 2 ? 'SOLVED' : 'ATTEMPTED')),
};
for (const [name, rows] of Object.entries(HISTORIES)) {
  for (const how of ['alone', 'slow']) {
    test(`three weeks, ${name}, ${how}: no plan is empty while one of these problems is left`, () => withLearner(rows, async (s) => {
      for (let day = 0; day < 21; day++) {
        for (let k = 0; k < 3; k++) {
          const p = await s.call('session_plan', {});
          assert.equal(p.ok, true);
          const [e] = s.planned().filter((x) => x.format === 'solve');
          if (!e) {
            assert.deepEqual(waiting(s), [], `day ${day}, problem ${k + 1}: nothing planned`);
            break;
          }
          const r = opened(await s.call('start_episode', { item: e.planned_item_id }));
          if (e.mode === 'diagnostic' && how === 'slow') await s.call('close_episode', { episode_id: r.episode_id, reason: 'no_first_step' });
          else assert.equal((await s.work(r, how)).ok, true);
        }
        s.nextDay();
      }
    }));
  }
}

test('a problem tried on LeetCode is practice; a solved one comes back only when nothing else is left in its skill', () => withLearner(
  () => PRACTICE.map((x, i) => row(x, i === 0 ? 'ATTEMPTED' : 'SOLVED')), async (s) => {
    await s.call('session_plan', {});
    const plan = s.planned();
    const skill = (slug) => s.db.prepare("SELECT skill_id FROM v_q WHERE slug = ? AND role = 'primary'").get(slug).skill_id;
    assert.ok(plan.some((e) => e.slug === PRACTICE[0] && e.kind === 'acquisition'), JSON.stringify(plan));
    assert.ok(!plan.some((e) => e.reason.startsWith('history:') && skill(e.slug) === skill(PRACTICE[0])), JSON.stringify(plan));
    assert.ok(!plan.some((e) => ['diagnostic', 'transfer'].includes(e.kind) && PRACTICE.includes(e.slug)));
  }));

test('problems solved yesterday wait; the learner reads when the next one is ready', () => withLearner(
  () => ALL.map((x) => row(x, 'SOLVED', leetcodeDate(T0 - 30 * HOUR))), async (s) => {
    const p = await s.call('session_plan', {});
    assert.deepEqual(p.items, []);
    assert.match(p.nothing_planned, /^"Nothing is due today, and I have no other problem to offer right now\. The next one is ready in about 1 day\. Name any problem if you want to practise now\."/);
    assert.match(p.nothing_planned, /「今天没有要重做的题，我这儿暂时也没有别的可以给你。下一道大约 1 天后可以做。现在想练，直接说题名就行。」$/);
    s.nextDay(2);
    assert.ok((await s.call('session_plan', {})).items.length > 0);
  }));

test('a problem the learner solved on LeetCode today is not also re-tested today', async () => {
  let rows = [];
  await withLearner(() => rows, async (s) => {
    await s.call('session_plan', {});
    await s.work(opened(await s.name('two sum', 'two-sum')));
    s.nextDay(3);
    rows = [row('two-sum', 'SOLVED', leetcodeDate(s.now() - HOUR))];
    const p = await s.call('session_plan', {});
    assert.ok(!s.planned().some((e) => e.slug === 'two-sum'));
    assert.equal(p.summary.due_retests, 0);
    s.nextDay();
    await s.call('session_plan', {});
    assert.ok(s.planned().some((e) => e.slug === 'two-sum' && e.reason === 'due_card'));
  });
});

test('an unsolved placement problem still comes back as practice when LeetCode lists it as tried', async () => {
  let rows = [];
  await withLearner(() => rows, async (s) => {
    s.ctx.params = { ...s.ctx.params, fringe_choices_max: 10 };
    await s.call('session_plan', {});
    const e = s.planned().find((x) => x.mode === 'diagnostic');
    const r = opened(await s.call('start_episode', { item: e.planned_item_id }));
    await s.call('close_episode', { episode_id: r.episode_id, reason: 'no_first_step' });
    rows = [row(e.slug, 'ATTEMPTED', leetcodeDate(s.now()))];
    s.nextDay();
    await s.call('session_plan', {});
    assert.ok(s.planned().some((x) => x.slug === e.slug && x.kind === 'acquisition'));
  }, { settings: { goal_skills: ['stack'] } });
});

test('a planned problem that was done by name in the meantime is not started twice', () => withLearner(allSolved, async (s) => {
  await s.call('session_plan', {});
  const [e] = s.planned();
  await s.work(opened(await s.name(e.slug, e.slug)));
  assert.equal((await s.call('start_episode', { item: e.planned_item_id })).code, 'stale_plan');
}));

// ------------------------------------------------------------------ naming a problem

for (const [said, slug] of [['我想做两数之和', 'two-sum'], ['给我第1题', 'two-sum'], ['Give me number 15.', '3sum'], ['twosum please', 'two-sum'], ['最长不重复子串那道，谢谢！', 'longest-substring-without-repeating-characters']]) {
  test(`however they name it: ${said}`, () => withLearner(() => [], async (s) => {
    await s.call('session_plan', {});
    const without = await s.name(said, slug);
    assert.equal(without.code, 'not_learner_choice');
    assert.match(without.reason, /whole sentence that names this problem as `asked`/);
    const r = opened(await s.call('start_episode', { item: slug, asked: said }));
    const e = s.events('episode_started').at(-1);
    assert.deepEqual([e.payload.asked, e.payload.ask_event_id], [said, s.events('learner_message').at(-1).event_id]);
    assert.equal(r.mode, 'acquisition');
  }));
}

test('"that one again": the same problem opens for each new request, and one request opens it once', () => withLearner(() => [], async (s) => {
  await s.call('session_plan', {});
  let r = opened(await s.name('two sum', 'two-sum'));
  await s.setAside(r.episode_id);
  r = opened(await s.name('Actually, that one again.', 'two-sum', 'Actually, that one again.'));
  await s.setAside(r.episode_id, 'No, stop.');
  assert.equal((await s.call('start_episode', { item: 'two-sum', asked: 'Actually, that one again.' })).code, 'request_used');
  opened(await s.name('再来一次', 'two-sum', '再来一次'));
}));

test('stop and switch in one message, and two problems in one sentence', () => withLearner(() => [], async (s) => {
  await s.call('session_plan', {});
  let r = opened(await s.name('two sum', 'two-sum'));
  s.say('Leave this one. Let us do 3Sum instead.');
  assert.equal((await s.call('close_episode', { episode_id: r.episode_id, reason: 'parked', asked: 'Leave this one.' })).ok, true);
  r = opened(await s.call('start_episode', { item: '3sum' }));
  await s.setAside(r.episode_id, '先做两数之和，再做三数之和');
  r = opened(await s.call('start_episode', { item: 'two-sum', asked: '先做两数之和，再做三数之和' }));
  s.say('这道先放着');
  await s.call('close_episode', { episode_id: r.episode_id, reason: 'parked', asked: '这道先放着' });
  opened(await s.call('start_episode', { item: '3sum', asked: '先做两数之和，再做三数之和' }));
}));

test('a sentence the learner did not type opens nothing', () => withLearner(() => [], async (s) => {
  await s.call('session_plan', {});
  s.say('hello');
  const r = await s.call('start_episode', { item: 'two-sum', asked: 'Give me number 1.' });
  assert.equal(r.ok, false);
  assert.equal(s.events('episode_started').length, 0);
}));

test('a problem the plugin does not have: the refusal says how many it has', () => withLearner(() => [], async (s) => {
  const n = s.db.prepare('SELECT COUNT(*) AS n FROM items WHERE excluded = 0').get().n;
  const r = await s.name('word break', 'no-such-problem');
  assert.equal(r.code, 'unknown_item');
  assert.equal(r.reason, `This problem is not among the ${n} that this plugin has, so it cannot be opened here. If \`item\` was a number or another name, call again with the titleSlug. Otherwise tell the learner that, and offer the next planned one or another they name.`);
}));

test('a named problem that is due opens as the re-test it is', () => withLearner(() => [], async (s) => {
  await s.call('session_plan', {});
  await s.work(opened(await s.name('two sum', 'two-sum')));
  s.nextDay(4);
  await s.call('session_plan', {});
  const r = opened(await s.name('two sum', 'two-sum'));
  assert.deepEqual([r.mode, s.started().plan_reason], ['retrieval', 'due_card']);
}));

// ------------------------------------------------------------------ what a solve counts for

test('the solution, then the same problem again, set aside, and again: a solve minutes later proves nothing', () => withLearner(() => [row('two-sum')], async (s) => {
  await s.call('session_plan', {});
  await s.work(opened(await s.name('two sum', 'two-sum')), 'shown');
  let r = opened(await s.name('two sum again', 'two-sum'));
  assert.equal(s.started().recent_answer, 1);
  await s.setAside(r.episode_id);
  r = opened(await s.name('ok, two sum again', 'two-sum'));
  assert.deepEqual([s.started().plan_reason, s.started().recent_answer], ['parked_resume', 1]);
  const c = await s.work(r);
  assert.deepEqual(s.evidence(r.episode_id).filter((x) => !x.startsWith('touch:')), []);
  assert.deepEqual([s.ep(r.episode_id).evidence_w, s.ep(r.episode_id).timed_indep_ac], [0, null]);
  assert.match(c.learner_summary, /^It passes\. You had worked on it, or had help on it, within the last day, so this round doesn't count towards your progress\./);
  assert.match(c.learner_summary, /「通过了。你一天之内刚做过，或看过提示、答案，所以这次不计入进度。」/);
  assert.equal(c.predicted_vs_actual, null);
  assert.equal((await s.call('session_plan', {})).summary.independent_solves, 0);
}));

test('set aside after an own failed submission, and resumed: LeetCode lists that submission, and the solve still counts', async () => {
  let rows = [row('two-sum')];
  await withLearner(() => rows, async (s) => {
    await s.call('session_plan', {});
    let r = opened(await s.name('two sum', 'two-sum'));
    await s.plan();
    s.write(r.episode_id, 'x = 1  # verdict: WA 3/10');
    await s.call('submit', { episode_id: r.episode_id });
    rows = [row('two-sum', 'SOLVED', leetcodeDate(s.now() - 2000), { lastResult: 'WA' })];
    await s.setAside(r.episode_id);
    r = opened(await s.name('two sum again', 'two-sum'));
    assert.equal(s.started().recent_answer, undefined);
    await s.work(r);
    assert.ok(s.successes(r.episode_id).length > 0);
  });
});

test('the first import failed: an own failed submission, set aside and resumed, is no work on LeetCode', async () => {
  let fails = true;
  let rows = [row('two-sum')];
  await withLearner(() => rows, async (s) => {
    let r = opened(await s.name('two sum', 'two-sum'));
    await s.plan();
    s.write(r.episode_id, 'x = 1  # verdict: WA 3/10');
    await s.call('submit', { episode_id: r.episode_id });
    rows = [row('two-sum', 'SOLVED', leetcodeDate(s.now()), { lastResult: 'WA' })];
    await s.setAside(r.episode_id);
    fails = false;
    s.advance(2 * HOUR);
    r = opened(await s.name('two sum again', 'two-sum'));
    assert.deepEqual([s.exposure('two-sum').history_status, s.exposure('two-sum').history_last_ms], ['SOLVED', null]);
    assert.equal(s.started().recent_answer, undefined);
    await s.work(r);
    assert.ok(s.successes(r.episode_id).length > 0);
  }, { upstream: { async problemProgress() { if (fails) throw new Error('down'); return { totalNum: rows.length, questions: rows }; } } });
});

for (const minutes of [-5, 5]) {
  test(`this computer's clock is five minutes ${minutes > 0 ? 'behind' : 'ahead of'} LeetCode's: a submission made here is still known as one`, async () => {
    let rows = [row('two-sum')];
    await withLearner(() => rows, async (s) => {
      await s.call('session_plan', {});
      let r = opened(await s.name('two sum', 'two-sum'));
      await s.plan();
      s.write(r.episode_id, 'x = 1  # verdict: WA 3/10');
      await s.call('submit', { episode_id: r.episode_id });
      rows = [row('two-sum', 'SOLVED', leetcodeDate(s.now() + minutes * MIN), { lastResult: 'WA' })];
      await s.setAside(r.episode_id);
      s.advance(HOUR);
      r = opened(await s.name('two sum again', 'two-sum'));
      assert.equal(s.exposure('two-sum').history_last_ms, Date.parse(LONG_AGO));
      assert.equal(s.started().recent_answer, undefined);
      await s.work(r);
      assert.ok(s.successes(r.episode_id).length > 0);
    });
  });
}

test('two starts at the same moment open one problem', () => withLearner(() => [], async (s) => {
  s.say('two sum and valid anagram please');
  const r = await Promise.all(['two-sum', 'valid-anagram'].map((x) => s.call('start_episode', { item: x })));
  assert.deepEqual(r.map((x) => x.code ?? 'ok').sort(), ['episode_open', 'ok']);
  assert.equal(s.events('episode_started').length, 1);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM v_open_episode').get().n, 1);
}, { upstream: { async getProblem(x) { await new Promise((done) => { setTimeout(done, 20); }); return fakeProblem(x); } } }));

test('solved on leetcode.com after the list was read, then named: not a first solve, and no evidence', async () => {
  let rows = [];
  await withLearner(() => rows, async (s) => {
    await s.call('session_plan', {});
    rows = [row('two-sum', 'SOLVED', leetcodeDate(s.now() - 10 * MIN))];
    const r = opened(await s.name('two sum', 'two-sum'));
    await s.work(r);
    assert.equal(s.ep(r.episode_id).unseen_at_start, 0);
    assert.deepEqual(s.successes(r.episode_id), []);
  });
});

test('signed in after the plan: a planned problem that LeetCode knows is no first solve', async () => {
  let on = false;
  await withLearner(allSolved, async (s) => {
    await s.call('session_plan', {});
    on = true;
    const e = s.planned().find((x) => x.kind === 'acquisition');
    const r = opened(await s.call('start_episode', { item: e.planned_item_id }));
    assert.equal(s.ep(r.episode_id).unseen_at_start, 0);
    assert.deepEqual(s.started().history, { status: 'SOLVED', last_ms: Date.parse(LONG_AGO) });
  }, { signedIn: () => on });
});

test('a planned placement problem that turned out to be old is not used', async () => {
  let rows = [];
  await withLearner(() => rows, async (s) => {
    await s.call('session_plan', {});
    const d = s.planned().find((x) => x.mode === 'diagnostic');
    rows = allSolved();
    // Not the planned one itself: opened by its name, its plan would be stale.
    const other = d.slug === 'two-sum' ? 'group-anagrams' : 'two-sum';
    await s.setAside(opened(await s.name(other, other)).episode_id);
    const refused = await s.call('start_episode', { item: d.planned_item_id });
    assert.deepEqual([refused.code, refused.reason], ['seen', 'This problem is no longer new to the learner, so it cannot be used for this; call session_plan().']);
  });
});

test('a problem outside the core never moves a level, whatever happens on it', () => withLearner(() => [], async (s) => {
  await s.call('session_plan', {});
  for (const x of ['two-sum', 'group-anagrams']) await s.work(opened(await s.name(x, x)));
  s.nextDay(3);
  await s.call('session_plan', {});
  for (const x of ['two-sum', 'group-anagrams']) await s.work(opened(await s.name(x, x)));
  const levels = s.levels();
  assert.match(levels, /skill\.hashing=(learned|retained)/);
  const outside = s.db.prepare("SELECT i.slug FROM items i JOIN v_q q ON q.slug = i.slug WHERE q.role = 'primary' AND q.skill_id = 'hashing' AND i.reviewed = 0 AND i.title_leaks_pattern = 0 ORDER BY i.slug").get().slug;
  for (let k = 0; k < 2; k++) {
    const r = opened(await s.name(outside, outside));
    assert.equal(s.started().outside_core, 1);
    await s.work(r, 'shown');
    assert.deepEqual(s.evidence(r.episode_id), []);
    s.nextDay(2);
  }
  assert.equal(s.levels(), levels);
  assert.ok(s.card(outside), 'it still comes back');
}));

for (const between of [false, true]) {
  test(`asking for a problem weeks before it is due does not change its gap${between ? ', also when it was set aside in between' : ''}`, () => withLearner(() => [], async (s) => {
    await s.call('session_plan', {});
    await s.work(opened(await s.name('two sum', 'two-sum')));
    while (s.card('two-sum').interval_days < 30) {
      s.advance(s.card('two-sum').due_ms - s.now() + 1000);
      s.newSession();
      await s.work(opened(await s.name('two sum', 'two-sum')));
    }
    const gap = s.card('two-sum').interval_days;
    s.nextDay(3);
    let r = opened(await s.name('two sum', 'two-sum'));
    if (between) {
      await s.setAside(r.episode_id);
      r = opened(await s.name('two sum now', 'two-sum'));
    }
    const c = await s.work(r, 'alone', { explain: false });
    assert.equal(c.outcome, 'solved_unconsolidated');
    assert.equal(s.card('two-sum').interval_days, gap);
  }));
}

test('the first re-solve of an old problem: too slow is no miss, a cold solve counts, and its card takes over', () => withLearner(allSolved, async (s) => {
  await s.call('session_plan', {});
  const [e] = s.planned();
  const r = opened(await s.call('start_episode', { item: e.planned_item_id }));
  assert.deepEqual(s.started().history, { status: 'SOLVED', last_ms: Date.parse(LONG_AGO) });
  await s.work(r, 'slow');
  assert.deepEqual([s.ep(r.episode_id).timed, s.ep(r.episode_id).is_lapse], [0, 0]);
  assert.ok(s.successes(r.episode_id).length > 0);
  assert.ok(s.card(e.slug));
  assert.ok(s.ep(r.episode_id).item_gap_days > 900);
}));

test('without a date the time since the last contact is unknown', () => withLearner(() => [row('two-sum', 'SOLVED', null)], async (s) => {
  await s.call('session_plan', {});
  assert.equal(s.exposure('two-sum').history_last_ms, null);
  const r = opened(await s.name('two sum', 'two-sum'));
  assert.deepEqual([s.ep(r.episode_id).unseen_at_start, s.ep(r.episode_id).item_gap_days], [0, null]);
}));

// ------------------------------------------------------------------ reading LeetCode's list

test('pages shorter than asked for are followed until the total', async () => {
  const rows = [...PRACTICE, ...Array.from({ length: 119 }, (_, i) => 'not-in-the-catalog-' + i)].map((x) => row(x)).reverse();
  assert.equal(rows.length, 150);
  await withLearner(() => [], async (s) => {
    await s.call('session_plan', {});
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM item_exposure WHERE history_status = 'SOLVED'").get().n, PRACTICE.length);
  }, { upstream: { async problemProgress({ offset }) { return { totalNum: 150, questions: rows.slice(offset, offset + 50) }; } } });
});

test('a page that fails: what was read is kept, and some minutes later the reading goes on', async () => {
  let fails = true;
  const rows = [...PRACTICE.slice(1), ...Array.from({ length: 119 }, (_, i) => 'not-in-the-catalog-' + i), PRACTICE[0]].map((x) => row(x));
  await withLearner(() => [], async (s) => {
    const n = () => s.db.prepare("SELECT COUNT(*) AS n FROM item_exposure WHERE history_status = 'SOLVED'").get().n;
    assert.equal((await s.call('session_plan', {})).ok, true);
    assert.equal(n(), PRACTICE.length - 1);
    fails = false;
    s.advance(6 * MIN);
    opened(await s.name(PRACTICE[0], PRACTICE[0]));
    assert.equal(n(), PRACTICE.length);
    assert.equal(s.started().unseen_at_start, 0);
  }, { upstream: { async problemProgress({ offset }) {
    if (offset > 0 && fails) throw new Error('busy');
    return { totalNum: rows.length, questions: rows.slice(offset, offset + 100) };
  } } });
});

test('LeetCode does not answer at a start: the problem opens anyway', async () => {
  let fails = false;
  await withLearner(() => [], async (s) => {
    await s.call('session_plan', {});
    fails = true;
    opened(await s.name('two sum', 'two-sum'));
  }, { upstream: { async userStatus() { if (fails) throw new Error('down'); return { isSignedIn: true }; } } });
});

test('a list without dates, then with dates: the record learns them, and never forgets a solve', async () => {
  let rows = [row('two-sum', 'SOLVED', null), row('3sum', 'ATTEMPTED', null)];
  await withLearner(() => rows, async (s) => {
    await s.call('session_plan', {});
    rows = [row('two-sum', 'ATTEMPTED'), row('3sum', 'SOLVED')];
    s.newSession();
    await s.call('session_plan', {});
    for (const x of ['two-sum', '3sum']) {
      const e = s.exposure(x);
      assert.deepEqual([e.history_status, e.history_last_ms, e.last_seen_ms], ['SOLVED', Date.parse(LONG_AGO), Date.parse(LONG_AGO)], x);
    }
    s.newSession();
    const before = s.events('history_imported').length;
    await s.call('session_plan', {});
    assert.equal(s.events('history_imported').length, before, 'nothing new, nothing stored');
  });
});

// ------------------------------------------------------------------ what the learner reads

/** Every sentence of a text table row, in both languages. */
function says(text, en, zh) {
  assert.equal(text, `"${en}" / 「${zh}」`);
}
const HELP = ['Hints and the solution are there whenever you ask.', '要提示或答案，随时说。'];
const COUNTS = ['Solving it on your own now counts, but not as a first-time solve.', '这次自己做出来也算数，只是不算第一次做出。'];
const TWO_YEARS = ['about 3 years ago', '大约 3 年前'];
const join = (...parts) => [parts.map((p) => p[0]).join(' '), parts.map((p) => p[1]).join('')];
/** The one-time notice as the first part of `say_first`, up to the problem's own sentences. */
const NOTICE = (solved, tried) => [`On LeetCode you have solved ${solved} of my 44 core problems${tried ? ` and tried ${tried} more` : ''}. I pick ones you haven't solved where I can; otherwise you redo a solved one from a blank file, to see what stayed.`,
  `我这 44 道核心题里，你在 LeetCode 上做出来过 ${solved} 道${tried ? `，另有 ${tried} 道试过还没通过` : ''}。我会尽量先给你没做出来的；没有合适的，就挑一道你做过的，从空白文件重做，看看还记得多少。`];
const ALL_SOLVED = ['You have solved all 44 of my core problems on LeetCode, so you redo one from a blank file, to see what stayed.', '我这 44 道核心题，你在 LeetCode 上都做出来过，所以会挑一道让你从空白文件重做，看看还记得多少。'];
const ASK = ['Want a particular problem, or shall I pick?', '你有想做的题吗？没有的话我来挑。'];

for (const dated of [true, false]) {
  const at = dated ? LONG_AGO : null;
  const [ago, zh] = dated ? [' ' + TWO_YEARS[0], TWO_YEARS[1]] : ['', ''];
  const label = dated ? 'with a date' : 'without a date';

  test(`say_first: named, solved on LeetCode, ${label}`, () => withLearner(() => [row('two-sum', 'SOLVED', at)], async (s) => {
    await s.call('session_plan', {});
    says(opened(await s.name('two sum', 'two-sum')).say_first, ...join([`You solved this one on LeetCode${ago}.`, `这题你${zh}在 LeetCode 上做出来过。`], COUNTS, HELP));
  }));

  test(`say_first: tried on LeetCode, named or planned, ${label}`, () => withLearner(() => PRACTICE.map((x) => row(x, 'ATTEMPTED', at)), async (s) => {
    const own = [[`You tried this one on LeetCode${ago}, and it hasn't passed yet.`, `这题你${zh}在 LeetCode 上试过，还没通过。`], HELP];
    await s.call('session_plan', {});
    const e = s.planned().find((x) => x.kind === 'acquisition');
    const r = opened(await s.call('start_episode', { item: e.planned_item_id }));
    says(r.say_first, ...join(NOTICE(0, PRACTICE.length), ...own));
    await s.setAside(r.episode_id);
    const other = PRACTICE.find((x) => x !== e.slug);
    says(opened(await s.name(other, other)).say_first, ...join(...own));
  }));

  test(`say_first: an old problem from the planner, ${label}`, () => withLearner(() => ALL.map((x) => row(x, 'SOLVED', at)), async (s) => {
    await s.call('session_plan', {});
    const [e] = s.planned();
    const r = opened(await s.call('start_episode', { item: e.planned_item_id }));
    says(r.say_first, ...join(ALL_SOLVED, [`You solved this one on LeetCode${ago}. Redo it from a blank file to see what stayed; the time limit is ${r.time_box_min} minutes.`,
      `这题你${zh}在 LeetCode 上做出来过。从空白文件重做一遍，看看还记得多少，限时 ${r.time_box_min} 分钟。`], HELP));
    assert.equal(r.say_once, undefined);
  }));
}

test('say_first: the last submission on LeetCode was not the solve, so no time is named', () => withLearner(() => [row('two-sum', 'SOLVED', LONG_AGO, { lastResult: 'WA' })], async (s) => {
  await s.call('session_plan', {});
  says(opened(await s.name('two sum', 'two-sum')).say_first, ...join(['You solved this one on LeetCode.', '这题你在 LeetCode 上做出来过。'], COUNTS, HELP));
}));

test('say_first: named within a day, named later, named when due, and nothing for an ordinary re-test or a new problem', () => withLearner(() => [], async (s) => {
  await s.call('session_plan', {});
  assert.equal(opened(await s.name('two sum', 'two-sum')).say_first, undefined);
  await s.work({ episode_id: s.db.prepare('SELECT episode_id FROM v_open_episode').get().episode_id });
  let r = opened(await s.name('two sum again', 'two-sum'));
  says(r.say_first, ...join(['You worked on this one within the last day.', '这题你一天之内刚做过，或看过提示、答案。'],
    ["So this round is practice and won't count towards your progress.", '所以这次就当练手，不计入进度。'], HELP));
  await s.work(r);
  s.advance(1.5 * DAY);
  s.newSession();
  r = opened(await s.name('two sum', 'two-sum'));
  says(r.say_first, ...join(["You've come across this one before.", '这题你之前碰到过。'], COUNTS, HELP));
  await s.work(r);
  s.nextDay(6);
  r = opened(await s.name('two sum', 'two-sum'));
  says(r.say_first, ...join([`This one was due again anyway, so redo it from a blank file; the time limit is ${r.time_box_min} minutes.`,
    `这题正好到了该重做的时候，从空白文件开始，限时 ${r.time_box_min} 分钟。`], HELP));
  await s.work(r);
  s.nextDay(30);
  await s.call('session_plan', {});
  const e = s.planned().find((x) => x.reason === 'due_card');
  assert.equal(opened(await s.call('start_episode', { item: e.planned_item_id })).say_first, undefined);
}));

test('say_first: outside the core, met before or not, never says that a solve counts', async () => {
  const outside = (s) => s.db.prepare('SELECT slug FROM items WHERE reviewed = 0 AND excluded = 0 AND premium = 0 ORDER BY slug LIMIT 2').all().map((r) => r.slug);
  const NOT = ["It's outside the 44 problems I track progress on, so it won't change your levels.", '它不在我记进度的 44 道题里，做了不影响你的进度等级。'];
  await withLearner((s) => [row(outside(s)[1])], async (s) => {
    const [a, b] = outside(s);
    await s.call('session_plan', {});
    let r = opened(await s.name(a, a));
    says(r.say_first, ...join(NOT, HELP));
    await s.setAside(r.episode_id);
    r = opened(await s.name(b, b));
    says(r.say_first, ...join([`You solved this one on LeetCode ${TWO_YEARS[0]}.`, `这题你${TWO_YEARS[1]}在 LeetCode 上做出来过。`], NOT, HELP));
    await s.work(r);
    r = opened(await s.name(b, b));
    says(r.say_first, ...join(['You worked on this one within the last day.', '这题你一天之内刚做过，或看过提示、答案。'], NOT, HELP));
  });
});

test('the first signed-in session says once what LeetCode knows, and asks what they want', async () => {
  let rows = [];
  await withLearner(() => rows, async (s) => {
    assert.equal((await s.call('session_plan', {})).ask_first, undefined);
    rows = [...PRACTICE.slice(0, 3).map((x) => row(x)), ...PRACTICE.slice(3, 5).map((x) => row(x, 'ATTEMPTED'))];
    s.newSession();
    says((await s.call('session_plan', {})).ask_first, ...join(NOTICE(3, 2), ASK));
    says((await s.call('session_plan', {})).ask_first, ...join(NOTICE(3, 2), ASK)); // they have not answered yet
    s.say('you pick');
    assert.equal((await s.call('session_plan', {})).ask_first, undefined);
    s.newSession();
    assert.equal((await s.call('session_plan', {})).ask_first, undefined);
  });
  await withLearner(allSolved, async (s) => {
    says((await s.call('session_plan', {})).ask_first, ...join(ALL_SOLVED, ASK));
  });
});

test('closed as seen before: the learner may name it any time', () => withLearner(() => [], async (s) => {
  await s.call('session_plan', {});
  const e = s.planned().find((x) => x.mode === 'diagnostic');
  const r = opened(await s.call('start_episode', { item: e.planned_item_id }));
  s.say('I have seen this problem before.');
  const c = await s.call('close_episode', { episode_id: r.episode_id, reason: 'seen_before' });
  assert.equal(c.ok, true, c.reason);
  assert.match(c.learner_summary, /^You had met this one before, so this round is not counted\. Name it any time to practise it\./);
  assert.match(c.learner_summary, /「这题你之前见过，这次不计。想练的时候，说题名就行。」/);
  assert.equal(opened(await s.name(e.slug, e.slug)).mode, 'acquisition');
}));
