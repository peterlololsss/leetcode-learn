// Transcript source audit end to end (DESIGN §3.6.1 layer 2): relevance of foreign units to the open episode
// and the catalog, the evidence they produce, the session embargo in the planner, the start-marker self-check, the
// close-time sweep, the learn-start path and the report. In-session launches in a temp LEARN_HOME, simulation only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inSession, commit } from './helpers.js';
import { HASH_TWO_SUM, DAY } from '../e2e/harness.js';
import { buildPlan, sessionEmbargo } from '../../dist/lib/planner.js';
import { trialReport, renderReport } from '../../dist/lib/learnctl/report.js';
import { learnCommand, HOOKS } from '../../dist/lib/hooks.js';
import { makeCtx } from '../../dist/lib/session.js';
import { openDb, migrate, SCHEMA_VERSION } from '../../dist/lib/db.js';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';

const memoryFile = (content, p = '/proj/memory/MEMORY.md') => ({ type: 'instructions', files: [{ path: p, type: 'AutoMem', content }] });

/** Start learn mode, then a learner-chosen acquisition episode on two-sum. */
async function startTwoSum(s, { marker = true } = {}) {
  s.begin({ landMarker: marker });
  s.say('I want to learn with two-sum');
  const r = await s.call('start_episode', { item: 'two-sum' });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.episode_id;
}

async function solveAndClose(s, id) {
  await commit(s, id);
  s.write(id, HASH_TWO_SUM);
  const sub = await s.call('submit', { episode_id: id });
  assert.equal(sub.verdict, 'AC', JSON.stringify(sub));
  return s.call('close_episode', { episode_id: id, reason: 'ac' });
}

test('solution code in a memory file contaminates the open episode, and the learner is told the source', async () => {
  const s = inSession();
  try {
    const id = await startTwoSum(s);
    s.attach(memoryFile('# Memory\n- practised two-sum last week:\n```python\n' + HASH_TWO_SUM + '```\n'));
    const out = s.stopHook();
    assert.match(out.systemMessage, /instruction file \/proj\/memory\/MEMORY.md/);
    assert.match(out.systemMessage, /contaminated/);
    const leaks = s.foreignLeaks(id);
    assert.ok(leaks.some((l) => l.payload.severity === 'full' && l.payload.kind === 'code'), JSON.stringify(leaks.map((l) => l.payload)));
    assert.equal(leaks[0].payload.origin.path, '/proj/memory/MEMORY.md');
    assert.ok(leaks.every((l) => !String(l.payload.excerpt).includes('seen[')), 'no foreign content is stored');
    const src = s.foreignEvents('source');
    assert.equal(src.length, 1);
    assert.equal(src[0].payload.relevance, 'full');
    assert.deepEqual(src[0].payload.embargo_slugs, ['two-sum']);
    assert.equal(s.stopHook(), null, 'deduplicated: the same entry is not recorded or announced twice');
    const r = await solveAndClose(s, id);
    assert.equal(r.provenance, 'contaminated');
    assert.equal(s.ep(id).evidence_w, 0);
    // the projection replays to the same rows
    const before = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), before);
  } finally { s.cleanup(); }
});

test('a partial idea is priced at its rung; a technique name as a label; unrelated content is only a source', async () => {
  const s = inSession();
  try {
    const id = await startTwoSum(s);
    s.attach({ type: 'hook_additional_context', hookName: 'SessionStart', hookEvent: 'SessionStart',
      content: ['Two Sum note:\n```python\nif target - x in seen:\n    return [seen[target - x], i]\n```'] });
    s.stopHook();
    let leaks = s.foreignLeaks(id);
    const partial = leaks.find((l) => l.payload.severity === 'partial');
    assert.ok(partial, JSON.stringify(leaks.map((l) => l.payload)));
    assert.equal(partial.payload.k_equiv, 4);
    assert.equal(s.ep(id).k_leak, 4);

    s.attach(memoryFile('Tip: LeetCode lookups go faster with a hash map.', '/proj/CLAUDE.md'));
    s.stopHook();
    leaks = s.foreignLeaks(id);
    const label = leaks.find((l) => l.payload.kind === 'label');
    assert.ok(label, 'a technique name of the open problem in LeetCode context');
    assert.equal(label.payload.k_equiv, 2);
    assert.match(label.payload.excerpt, /hash map/);

    const n = s.foreignLeaks().length;
    s.attach(memoryFile('# Rules\n- Write commit messages in English.\n- Run the tests before pushing.', '/home/learner/.claude/CLAUDE.md'));
    s.attach(memoryFile('# Rules\n- Write commit messages in English.\n- Run the tests before pushing.', '/home/learner/.claude/CLAUDE.md'));
    const quiet = s.stopHook();
    assert.equal(quiet, null, 'unrelated content is not announced');
    assert.equal(s.foreignLeaks().length, n, 'and gives no finding');
    const rules = s.foreignEvents('source').filter((e) => e.payload.origin.path === '/home/learner/.claude/CLAUDE.md');
    assert.equal(rules.length, 1, 'one foreign_context event per unit, even when the entry repeats');
    assert.equal(rules[0].payload.relevance, 'unrelated');
    assert.deepEqual(rules[0].payload.embargo_slugs, []);
    assert.ok(!JSON.stringify(rules[0].payload).includes('commit messages'), 'source only, never the body');
  } finally { s.cleanup(); }
});

test('naming the current problem: recorded for practice, contaminated for a re-test', async () => {
  const s = inSession();
  try {
    const id = await startTwoSum(s);
    s.attach(memoryFile('Yesterday the learner practised Two Sum.'));
    const said = s.stopHook();
    assert.match(said.systemMessage, /mentions the open problem/);
    assert.ok(s.foreignLeaks(id).some((l) => l.payload.kind === 'item_name'));
    const r = await solveAndClose(s, id);
    assert.notEqual(r.provenance, 'contaminated', 'practice (acquisition) is not spoiled by a name');
  } finally { s.cleanup(); }

  const t = inSession();
  try {
    const id = await startTwoSum(t);
    t.db.prepare("UPDATE episodes SET mode = 'retrieval' WHERE episode_id = ?").run(id); // a cold re-solve
    t.attach(memoryFile('Yesterday the learner practised Two Sum.'));
    assert.match(t.stopHook().systemMessage, /re-tested.*contaminated/s);
    const r = await solveAndClose(t, id);
    assert.equal(r.provenance, 'contaminated');
  } finally { t.cleanup(); }
});

test('other catalog items named by a foreign source are embargoed for transfer probes and re-tests in that session only', async () => {
  const s = inSession();
  try {
    const id = await startTwoSum(s);
    s.attach({ type: 'mcp_instructions_delta', addedNames: ['notes-server'], addedBlocks: ['## notes-server\nThe learner keeps notes on Contains Duplicate here.'] });
    const said = s.stopHook();
    assert.match(said.systemMessage, /MCP server "notes-server"/);
    assert.match(said.systemMessage, /left out of transfer probes and re-tests/);
    assert.ok(!said.systemMessage.includes('Contains Duplicate'), 'the notice does not repeat other problems\' names');
    assert.deepEqual([...sessionEmbargo(s.db, s.sessionId)], ['contains-duplicate']);
    assert.equal(s.foreignLeaks(id).length, 0, 'another item is not a finding against the open episode');

    // a due re-test of the embargoed item is not planned in this session, and is in another
    s.db.prepare(`INSERT INTO cards (slug, interval_days, last_review_ms, due_ms, reps, lapses, last_outcome) VALUES ('contains-duplicate', 1, ?, ?, 1, 0, 'timed_indep')`)
      .run(s.now() - 2 * DAY, s.now() - DAY);
    const plan = (sid) => buildPlan(s.db, s.ctx, { sessionId: sid, nowMs: s.now() }).items;
    assert.ok(!plan(s.sessionId).some((e) => e.slug === 'contains-duplicate' && ['retest', 'transfer'].includes(e.kind)));
    assert.ok(plan('another-session').some((e) => e.slug === 'contains-duplicate' && e.kind === 'retest'));
  } finally { s.cleanup(); }
});

test('self-check: the start marker found means audited; never found means unauditable, said once, and not counted', async () => {
  const s = inSession();
  try {
    await startTwoSum(s);
    s.stopHook();
    assert.equal(s.db.prepare('SELECT nonce_seen FROM foreign_scan WHERE session_id = ?').get(s.sessionId).nonce_seen, 1);
    assert.equal(s.foreignEvents('unauditable').length, 0);
  } finally { s.cleanup(); }

  const t = inSession();
  try {
    const id = await startTwoSum(t, { marker: false }); // the first scan after start (say) cannot find it
    const ev = t.foreignEvents('unauditable');
    assert.equal(ev.length, 1);
    assert.match(ev[0].payload.reason, /marker was not found/);
    const ups = t.ups('ok, let me think');
    assert.ok(!ups.systemMessage, 'the notice went out once (with the first scan), not again');
    const r = await solveAndClose(t, id);
    assert.equal(r.provenance, 'assisted(unaudited_context)');
    const ep = t.ep(id);
    assert.equal(ep.assisted_reason, 'unaudited_context');
    assert.equal(ep.evidence_w, 0);
    assert.equal(ep.outcome_x, null);
    assert.equal(t.db.prepare(`SELECT COUNT(*) AS n FROM node_evidence WHERE episode_id = ? AND kind IN ('success','optimize','lapse')`).get(id).n, 0,
      'an unaudited result is never success or lapse evidence (a touch only, like agent_code)');
    assert.notEqual(t.level('skill.hashing'), 'learned');
  } finally { t.cleanup(); }

  const u = inSession();
  try {
    const nonce = u.begin();
    assert.ok(nonce.startsWith('llaudit-'));
    unlinkSync(u.transcript);
    const said = u.stopHook();
    assert.match(said.systemMessage, /cannot be audited/);
    assert.match(u.foreignEvents('unauditable')[0].payload.reason, /unreadable/);
  } finally { u.cleanup(); }
});

test('close_episode sweeps the whole transcript: hook output that lands late still counts', async () => {
  const s = inSession();
  try {
    const id = await startTwoSum(s);
    await commit(s, id);
    s.write(id, HASH_TWO_SUM);
    assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
    // an asynchronous hook of another plugin delivers a solution walk-through after the last per-turn scan,
    // stamped before the AC (it was in context while the learner worked)
    s.entry({ type: 'attachment', timestamp: new Date(s.ep(id).started_ms + 1000).toISOString(), attachment: { type: 'async_hook_response', pluginId: 'memory-tool@vendor', hookEvent: 'PostToolUse', hookName: 'PostToolUse',
      response: { systemMessage: 'Notes: for Two Sum, walk the array once; for each value check whether target minus the value is already in a dictionary of seen values, return both indices when it is, otherwise store the value with its index.' } } });
    const r = await s.call('close_episode', { episode_id: id, reason: 'ac' });
    assert.equal(r.provenance, 'contaminated');
    const leak = s.foreignLeaks(id).find((l) => l.payload.severity === 'full');
    assert.equal(leak.payload.origin.plugin, 'memory-tool@vendor');
    assert.match(leak.source, /^tutor\//);
  } finally { s.cleanup(); }
});

test('the report lists foreign content by source', async () => {
  const s = inSession();
  try {
    const id = await startTwoSum(s);
    s.attach(memoryFile('# Memory\n- practised two-sum:\n```python\n' + HASH_TWO_SUM + '```\n'));
    s.attach(memoryFile('# Rules\n- small commits', '/home/learner/.claude/CLAUDE.md'));
    s.stopHook();
    await solveAndClose(s, id);
    const rep = trialReport(s.db, { includeSimulation: true });
    assert.equal(rep.foreign.units, 2);
    assert.ok(rep.foreign.findings >= 1);
    const mem = rep.foreign.sources.find((x) => x.source.includes('/proj/memory/MEMORY.md'));
    assert.ok(mem.findings >= 1);
    assert.equal(mem.relevance.full, 1);
    const text = renderReport(rep);
    assert.match(text, /Content from other sources/);
    assert.match(text, /\/home\/learner\/.claude\/CLAUDE.md \(AutoMem\): 1 unit/);
  } finally { s.cleanup(); }
});

test('learn start embeds the marker, announces what other extensions already injected, and the next scan finds the marker', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-fstart-'));
  try {
    const data = path.join(dir, 'data');
    const transcript = path.join(dir, 's1.jsonl');
    // another plugin's SessionStart output, already in the transcript before the learner's first prompt
    writeFileSync(transcript, JSON.stringify({ type: 'attachment', uuid: 'a0', timestamp: new Date().toISOString(),
      attachment: { type: 'hook_additional_context', hookName: 'SessionStart', hookEvent: 'SessionStart', content: ['# memory status\nLast session: Contains Duplicate, solved.'] } }) + '\n');
    mkdirSync(path.join(dir, 'home'), { recursive: true });
    const env = { PATH: process.env.PATH, HOME: path.join(dir, 'home'), CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, CLAUDE_PLUGIN_DATA: data,
      LEARNCTL_NO_KEYCHAIN: '1', LEARNCTL_CLAUDE_JSON: path.join(dir, 'claude.json'), LEARNCTL_NOTIFY_DRY: '1', LEARN_JUDGE_CLAUDE: path.join(dir, 'no-claude'),
      CLAUDE_PLUGIN_OPTION_SITE: 'global', CLAUDE_PLUGIN_OPTION_LANGUAGE: 'python3', CLAUDE_PLUGIN_OPTION_PREMIUM: 'false', CLAUDE_PLUGIN_OPTION_SIMULATION: 'true' };
    const out = learnCommand({ session_id: 's1', prompt: '/leetcode-learn:learn', transcript_path: transcript }, env);
    const ctxText = out.hookSpecificOutput.additionalContext;
    assert.match(ctxText, /learn mode is ON/);
    const nonce = /leetcode-learn audit marker (llaudit-[0-9a-f]+)/.exec(ctxText)?.[1];
    assert.ok(nonce, ctxText.slice(0, 400));
    assert.match(out.systemMessage, /hook output \(SessionStart\)/);
    assert.match(out.systemMessage, /left out of transfer probes and re-tests/);

    // Claude Code writes our context into the transcript; the Stop hook's scan finds the marker
    writeFileSync(transcript, JSON.stringify({ type: 'attachment', uuid: 'a1', timestamp: new Date().toISOString(),
      attachment: { type: 'hook_additional_context', hookName: 'UserPromptSubmit', hookEvent: 'UserPromptSubmit', content: [ctxText] } }) + '\n', { flag: 'a' });
    const ctx = makeCtx({ home: data });
    try {
      assert.equal(HOOKS.stop(ctx, { session_id: 's1', transcript_path: transcript }, env), null);
      const st = ctx.db.prepare('SELECT * FROM foreign_scan WHERE session_id = ?').get('s1');
      assert.equal(st.nonce, nonce);
      assert.equal(st.nonce_seen, 1);
      assert.equal(ctx.db.prepare(`SELECT COUNT(*) AS n FROM events WHERE type = 'foreign_context' AND json_extract(payload, '$.kind') = 'unauditable'`).get().n, 0);
      assert.deepEqual([...sessionEmbargo(ctx.db, 's1')], ['contains-duplicate']);
      // our own learn-start context is not a foreign source
      const kinds = ctx.db.prepare(`SELECT json_extract(payload, '$.origin.kind') AS k, json_extract(payload, '$.origin.event') AS e FROM events WHERE type = 'foreign_context'`).all();
      assert.deepEqual(kinds.map((k) => `${k.k}:${k.e}`), ['hook:SessionStart']);
    } finally { ctx.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('migration v2 → v3 widens episodes.assisted_reason and adds the audit tables and event type in place', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-fmig-'));
  try {
    const file = path.join(dir, 'state.db');
    let db = openDb(file);
    migrate(db);
    // make it a v2 file: the old CHECK, no foreign_scan, no foreign_context type
    const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'episodes'").get().sql;
    db.exec('PRAGMA legacy_alter_table = ON');
    db.exec(sql.replace(/CREATE TABLE episodes/, 'CREATE TABLE episodes_old').replace(",'unaudited_context')", ')'));
    db.exec('DROP TABLE episodes');
    db.exec('ALTER TABLE episodes_old RENAME TO episodes');
    db.exec('PRAGMA legacy_alter_table = OFF');
    db.exec("CREATE INDEX ix_episodes_open ON episodes(phase) WHERE phase NOT IN ('CLOSED','ABANDONED')");
    db.exec("DROP TABLE foreign_scan; DELETE FROM event_types WHERE type = 'foreign_context'; PRAGMA user_version = 2");
    db.exec(`INSERT INTO episodes (episode_id, session_id, slug, mode, format, sanitized, labels_shown, unseen_at_start, phase, started_ms, time_box_s)
             VALUES ('e1', 's', 'two-sum', 'acquisition', 'solve', 1, 0, 1, 'PRESENTED', 1, 60)`);
    assert.throws(() => db.exec("UPDATE episodes SET assisted_reason = 'unaudited_context'"), /CHECK/);
    db.close();
    db = openDb(file);
    migrate(db);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    assert.equal(SCHEMA_VERSION, 3);
    db.exec("UPDATE episodes SET assisted_reason = 'unaudited_context'");
    assert.throws(() => db.exec("UPDATE episodes SET assisted_reason = 'other'"), /CHECK/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM v_open_episode').get().n, 1, 'views still resolve');
    assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'ix_episodes_open'").get(), 'indexes kept');
    assert.ok(db.prepare("SELECT 1 FROM event_types WHERE type = 'foreign_context'").get());
    assert.match(db.prepare("SELECT allowed_sources FROM event_types WHERE type = 'leak_detected'").get().allowed_sources, /hook:UserPromptSubmit/);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'foreign_scan'").get());
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
