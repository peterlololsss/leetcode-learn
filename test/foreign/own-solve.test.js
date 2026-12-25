// A learner's own solve is not taken away by what Claude Code itself writes into the transcript, by their own editor, or
// by the name of a problem they named themselves. Real solution content from elsewhere still counts (DESIGN §3.6.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inSession, commit, openRetest } from './helpers.js';
import { HASH_TWO_SUM, DAY } from '../e2e/harness.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { derivedChecksum, rebuild } from '../../dist/lib/projector.js';
import { doctor } from '../../dist/lib/learnctl/doctor.js';
import { trialReport } from '../../dist/lib/learnctl/report.js';

// Every kind that Claude Code 2.1.355 wrote on one computer over some weeks.
const KINDS = JSON.parse(readFileSync(new URL('./entry-kinds.json', import.meta.url), 'utf8'));
const NAME = 'Two Sum';
const SOLUTION = `${NAME}:\n\`\`\`python\n${HASH_TWO_SUM}\`\`\``;

/** The attachment of a kind with `text` where that kind carries its text, and in a few places where a new kind might. */
function attachment(type, text) {
  const hook = { hookName: 'Stop', hookEvent: 'Stop' };
  return { type, ...({
    instructions: { files: [{ path: '/proj/CLAUDE.md', type: 'Project', content: text }] },
    nested_memory: { path: '/proj/sub/CLAUDE.md', content: { path: '/proj/sub/CLAUDE.md', type: 'Project', content: text } },
    mcp_instructions_delta: { addedNames: ['notes'], addedBlocks: [text] },
    prompt_snapshot: { systemPrompt: [text] },
    invoked_skills: { skills: [{ name: 'notes:x', content: text }] },
    file: { filename: '/proj/a.py', content: { type: 'text', file: { filePath: '/proj/a.py', content: text } } },
    edited_text_file: { filename: '/proj/a.py', snippet: text },
    selected_lines_in_ide: { filename: '/proj/a.py', content: text, lineStart: 1, lineEnd: 9 },
    opened_file_in_ide: { filename: '/proj/two-sum.py' },
    queued_command: { prompt: text, origin: { kind: 'task-notification' } },
    async_hook_response: { pluginId: 'notes@vendor', ...hook, response: { systemMessage: text } },
    hook_blocking_error: { ...hook, blockingError: text }, hook_non_blocking_error: { ...hook, stderr: text },
    hook_success: { ...hook, stdout: text }, hook_system_message: { ...hook, content: text }, hook_additional_context: { ...hook, content: [text] },
  }[type] ?? { content: text, text, items: [{ subject: text }] }) };
}
const system = (subtype, text) => (subtype === 'stop_hook_summary' ? { hookAdditionalContext: [text] } : { content: text });
const chain = { parentUuid: '00000000-0000-4000-8000-000000000001' };

// Claude Code's fixed texts and names, and the model's own output: nothing in them comes from elsewhere.
const NEVER = new Set(['agent_listing_delta', 'auto_mode', 'auto_mode_exit', 'auto_mode_rules', 'bash_output_audience_note', 'batching_reminder_sent', 'command_permissions',
  'compact_file_reference', 'credential_org', 'date', 'deferred_tools_delta', 'deferred_tools_record', 'environment', 'hook_cancelled', 'inlined_image_paths', 'max_turns_reached', 'model',
  'plan_mode_exit', 'read_truncation_notice', 'remote_session_change', 'session_context', 'silent_turn_reminder', 'skill_listing', 'structured_output', 'task_status', 'thinking_drop',
  'total_tokens_reminder', 'ultra_effort_enter', 'ultra_effort_exit', 'unknown_command_fallback', 'opened_file_in_ide',
  'api_error', 'away_summary', 'compact_boundary', 'informational', 'local_command', 'model_refusal_fallback', 'model_refusal_no_fallback', 'turn_duration']);
// In the conversation, but nobody can say who wrote the text: only the solution itself counts, not the problem's name.
const SOLUTION_ONLY = new Set(['critical_system_reminder', 'goal_status', 'task_reminder', 'subagent_file_changes', 'voice_call_talk']);

/** They solve it alone and close it: what the attempt counts as. */
async function solve(s, id) {
  if (s.ep(id).phase === 'PRESENTED') assert.equal((await commit(s, id)).ok, true);
  s.write(id, HASH_TWO_SUM);
  assert.equal((await s.call('submit', { episode_id: id })).verdict, 'AC');
  return (await s.call('close_episode', { episode_id: id, reason: 'ac' })).provenance;
}

/** What one entry with this text does to an open re-test of Two Sum: its worst finding, and what the learner is told. */
async function effect(write) {
  const s = inSession();
  try {
    s.begin();
    const id = await openRetest(s);
    write(s);
    const told = s.stopHook()?.systemMessage ?? null;
    return { told, provenance: await solve(s, id) };
  } finally { s.cleanup(); }
}

test('every bookkeeping line of the list, with the problem\'s name and a solution in it, leaves a re-test independent', async () => {
  for (const type of [...KINDS.lines, 'a-kind-of-next-year']) {
    const fields = { aiTitle: SOLUTION, title: SOLUTION, content: SOLUTION, input: { text: SOLUTION }, message: { content: SOLUTION } };
    assert.deepEqual(await effect((s) => s.entry({ type, uuid: undefined, ...fields })), { provenance: 'independent', told: null }, type);
  }
});

for (const [where, kinds, entry] of [
  ['attachment', [...KINDS.attachments, 'kind_of_next_year'], (t, text) => ({ type: 'attachment', attachment: attachment(t, text), ...chain })],
  ['system line', [...KINDS.system, 'kind_of_next_year'], (t, text) => ({ type: 'system', subtype: t, ...system(t, text), ...chain })],
  ['line of an unknown type in the conversation', ['kind-of-next-year'], (t, text) => ({ type: t, content: text, ...chain })],
]) {
  test(`every ${where} of the list: a solution in it counts unless the text is Claude Code's own, a name only from a known source of text`, async () => {
    for (const t of kinds) {
      const next = /next.year/.test(t);
      const solution = await effect((s) => s.entry(entry(t, SOLUTION)));
      assert.equal(solution.provenance, NEVER.has(t) ? 'independent' : 'contaminated', `${t} with a solution`);
      assert.equal(Boolean(solution.told), !NEVER.has(t), `${t} with a solution: ${solution.told}`);
      const name = await effect((s) => s.entry(entry(t, NAME)));
      const quiet = NEVER.has(t) || SOLUTION_ONLY.has(t) || next;
      assert.deepEqual([name.provenance, Boolean(name.told)], quiet ? ['independent', false] : ['contaminated', true], `${t} with the name`);
    }
  });
}

test('a text of an unknown kind that only reads like a solution, or names a technique, is no finding', async () => {
  for (const text of [`${NAME} on LeetCode: use a hash map.`, `${NAME}: walk the array once; for each value check whether target minus the value is already in a dictionary of seen values, return both indices when it is, otherwise store the value with its index.`]) {
    assert.deepEqual(await effect((s) => s.attach({ type: 'kind_of_next_year', content: text })), { provenance: 'independent', told: null });
    assert.notEqual((await effect((s) => s.attach(attachment('instructions', text)))).provenance, 'independent', 'from an instruction file it still counts');
  }
});

test('the same text from an unknown kind first does not hide the real source, in one scan or two', async () => {
  const hook = (text) => ({ type: 'hook_additional_context', hookName: 'SessionStart', hookEvent: 'SessionStart', content: [text] });
  for (const text of [`${NAME} on LeetCode: use a hash map.`, NAME, SOLUTION]) for (const scans of [1, 2]) {
    const r = await effect((s) => { s.attach({ type: 'kind_of_next_year', content: text }); if (scans === 2) s.stopHook(); s.attach(hook(text)); });
    assert.notEqual(r.provenance, 'independent', `"${text.slice(0, 30)}", ${scans} scan(s)`);
  }
  // The other problems it names stay out of today's probes, whoever repeated the text first.
  const s = inSession();
  try {
    s.begin();
    await openRetest(s);
    const text = `Contains Duplicate and ${SOLUTION}`;
    s.attach({ type: 'kind_of_next_year', content: text });
    s.attach(hook(text));
    s.stopHook();
    assert.ok(s.foreignEvents('source').some((e) => e.payload.embargo_slugs.includes('contains-duplicate')));
  } finally { s.cleanup(); }
});

test('in a line that cannot be parsed the solution is still found, and its name says nothing', async () => {
  const cut = (text) => (s) => appendFileSync(s.transcript, JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'tool_result', content: text }] } }).slice(0, -2) + '\n');
  const found = await effect(cut(SOLUTION));
  assert.deepEqual([found.provenance, Boolean(found.told)], ['contaminated', true]);
  assert.deepEqual(await effect(cut(`${NAME}: use a hash map.`)), { provenance: 'independent', told: null });
});

test('the learner\'s editor: their practice file is theirs, a solution selected in another file is not', async () => {
  const selected = (filename) => (s) => s.attach({ type: 'selected_lines_in_ide', ideName: 'VS Code', lineStart: 1, lineEnd: 9, filename: filename(s), content: SOLUTION });
  const own = (s) => { const f = path.join(s.workspace, 'solution.py'); writeFileSync(f, HASH_TWO_SUM); return process.platform === 'win32' ? f[0].toLowerCase() + f.slice(1) : f; };
  assert.deepEqual(await effect(selected(own)), { provenance: 'independent', told: null });
  assert.deepEqual(await effect((s) => s.attach({ type: 'opened_file_in_ide', filename: own(s) })), { provenance: 'independent', told: null });
  assert.deepEqual(await effect((s) => s.attach({ type: 'opened_file_in_ide', filename: '/proj/leetcode/two-sum.py' })), { provenance: 'independent', told: null }, 'a path is no solution');
  const other = await effect(selected(() => '/proj/leetcode/two-sum.py'));
  assert.equal(other.provenance, 'contaminated');
  assert.match(other.told, /two-sum\.py in your editor/);
});

const memory = (content) => ({ type: 'instructions', files: [{ path: '/proj/CLAUDE.md', type: 'Project', content }] });
for (const [lang, said, opens] of [
  ['en', 'can I do two sum again, the one with the pairs?', 'can I do two sum again, the one with the pairs?'],
  ['zh', '我想再做一遍 Two Sum', '我想再做一遍两数之和'], // the catalog has no Chinese titles: there the tutor opens it by the sentence
]) {
  test(`once the learner named the re-tested problem, its name from elsewhere means nothing (${lang})`, async () => {
    assert.equal((await effect((s) => s.attach(memory('Yesterday: Two Sum.')))).provenance, 'contaminated', 'they had not named it');
    for (const order of ['before', 'after']) {
      const r = await effect((s) => { if (order === 'before') s.ups(said); s.attach(memory('Yesterday: Two Sum.')); if (order === 'after') { s.stopHook(); s.ups(said); } });
      assert.equal(r.provenance, 'independent', order);
      if (order === 'before') assert.equal(r.told, null);
    }
    assert.equal((await effect((s) => { s.ups(said); s.attach(memory(SOLUTION)); })).provenance, 'contaminated', 'a solution still counts');
  });

  test(`a due problem opened by its name is the re-test it is, whatever named it before, and counts (${lang})`, async () => {
    const s = inSession();
    try {
      s.begin();
      s.db.prepare(`INSERT INTO cards (slug, interval_days, last_review_ms, due_ms, reps, lapses, last_outcome) VALUES ('two-sum', 1, ?, ?, 1, 0, 'timed_indep')`).run(s.now() - 2 * DAY, s.now() - DAY);
      s.attach(memory('Yesterday: Two Sum.'));
      s.stopHook();
      s.ups(opens);
      const r = await s.call('start_episode', { item: 'two-sum', asked: opens });
      assert.deepEqual([r.ok, r.mode], [true, 'retrieval'], JSON.stringify(r));
      s.entry({ type: 'ai-title', uuid: undefined, aiTitle: 'Two Sum practice' });
      assert.equal(s.stopHook(), null);
      assert.equal(await solve(s, r.episode_id), 'independent');
    } finally { s.cleanup(); }
  });
}

// ------------------------------------------------------------------ records of 0.3.0

/** A finding as 0.3.0 stored it. */
function stored(s, id, origin, ref, f) {
  appendEvent(s.db, s.ctx, { type: 'leak_detected', actor: 'harness', source: SRC.hook('Stop'), capture: 'computed', session_id: s.sessionId, episode_id: id, item_slug: 'two-sum', attested: 1,
    payload: { source: 'foreign', detector_version: 'leak-det-1.4.0+foreign-1.0.0', displayed: true, message_ref: `foreign:${ref}`, excerpt: '', pre_ac: true, phase: 'PRESENTED', origin, unit_hash: 'x', ...f } });
}
const NAMED = { severity: 'label', kind: 'item_name', k_equiv: 0, features: { rules: ['item_name'] } };
const CODE = { severity: 'full', kind: 'code', k_equiv: 5, features: { rules: ['target_signature'] } };
const PROSE = { severity: 'full', kind: 'insight', k_equiv: 5, features: { rules: ['walkthrough'] } };

test('a false finding that 0.3.0 stored no longer counts, a real one does', async () => {
  for (const [origin, ref, finding, provenance] of [
    [{ kind: 'entry', type: 'call-started' }, '@120', CODE, 'independent'],
    [{ kind: 'entry', type: 'ai-title' }, '@120', NAMED, 'independent'],
    [{ kind: 'entry', type: 'some-kind' }, 'uuid-1', NAMED, 'independent'],
    [{ kind: 'entry', type: 'some-kind' }, 'uuid-1', PROSE, 'independent'],
    [{ kind: 'entry', type: 'some-kind' }, 'uuid-1', CODE, 'contaminated'],
    [{ kind: 'attachment', type: 'batching_reminder_sent' }, 'uuid-1', NAMED, 'independent'],
    [{ kind: 'attachment', type: 'opened_file_in_ide' }, 'uuid-1', NAMED, 'independent'],
    [{ kind: 'attachment', type: 'selected_lines_in_ide' }, 'uuid-1', CODE, 'independent'], // 0.3.0 did not store whose file it was
    [{ kind: 'attachment', type: 'goal_status' }, 'uuid-1', NAMED, 'independent'],
    [{ kind: 'attachment', type: 'goal_status' }, 'uuid-1', CODE, 'contaminated'],
    [{ kind: 'attachment', type: 'nested_memory' }, 'uuid-1', PROSE, 'contaminated'],
    [{ kind: 'system', subtype: 'away_summary' }, 'uuid-1', PROSE, 'independent'],
    [{ kind: 'system', subtype: 'voice_call_talk' }, 'uuid-1', CODE, 'contaminated'],
    [{ kind: 'instructions', path: '/proj/CLAUDE.md' }, 'uuid-1', PROSE, 'contaminated'],
    [{ kind: 'instructions', path: '/proj/CLAUDE.md' }, 'uuid-1', NAMED, 'contaminated'],
  ]) {
    const s = inSession();
    try {
      s.begin();
      const id = await openRetest(s);
      stored(s, id, origin, ref, finding);
      const what = JSON.stringify([origin, ref, finding.kind]);
      assert.equal(await solve(s, id), provenance, what);
      const live = derivedChecksum(s.db);
      rebuild(s.db, s.ctx);
      assert.equal(derivedChecksum(s.db), live, what);
      assert.equal(s.ep(id).provenance, provenance, what);
    } finally { s.cleanup(); }
  }
});

test('the report counts only the findings that count', async () => {
  for (const [origin, n] of [[{ kind: 'entry', type: 'call-started' }, 0], [{ kind: 'instructions', path: '/proj/CLAUDE.md' }, 1]]) {
    const s = inSession();
    try {
      s.begin();
      const id = await openRetest(s);
      stored(s, id, origin, '@120', CODE);
      await solve(s, id);
      const r = trialReport(s.db, { nowMs: s.now(), includeSimulation: true });
      assert.deepEqual([r.foreign.findings, r.foreign.episodes_with_foreign_findings, r.leaks.below_full_in_practice], [n, n, 0], origin.kind);
    } finally { s.cleanup(); }
  }
});

test('a false finding carried into the next attempt is dropped there too', async () => {
  const s = inSession();
  try {
    s.begin();
    const a = await openRetest(s, { mode: 'acquisition', planned_item_id: null });
    s.say('try every pair');
    await s.call('record', { episode_id: a, kind: 'plan', text: 'try every pair' });
    stored(s, a, { kind: 'entry', type: 'call-started' }, '@120', CODE);
    s.say('stop for today');
    assert.equal((await s.call('close_episode', { episode_id: a, reason: 'parked', asked: 'stop for today' })).ok, true);
    const b = await openRetest(s, { mode: 'acquisition', planned_item_id: null, carried: { provenance: 'contaminated', assisted_reason: null, hint_level: 4, episode_id: a } }); // as 0.3.0 stored it
    assert.equal(await solve(s, b), 'independent');
    assert.ok(s.ep(b).max_hint_rung <= 0, 'and so is its level');
    const live = derivedChecksum(s.db);
    rebuild(s.db, s.ctx);
    assert.equal(derivedChecksum(s.db), live);
  } finally { s.cleanup(); }
});

test('doctor names the kinds this version did not know, once', async () => {
  const s = inSession();
  try {
    const line = () => doctor({ home: s.home, env: { ...s.env, LEARNCTL_CLAUDE_BIN: path.join(s.home, 'none'), LEARNCTL_CLAUDE_JSON: path.join(s.home, 'claude.json') } }).lines.find((l) => l.name === 'transcript');
    s.begin();
    await openRetest(s);
    s.stopHook();
    assert.deepEqual([line()?.level, line()?.evidence], ['PASS', 'no unknown kinds of entries on record']);
    s.entry({ type: 'new-bookkeeping', uuid: undefined, note: 'private words' });
    s.stopHook();
    assert.equal(line().level, 'PASS');
    assert.match(line().evidence, /line new-bookkeeping/);
    for (let i = 0; i < 2; i++) { s.attach({ type: 'new_attachment', content: 'private words' }); s.entry({ type: 'system', subtype: 'new_subtype', content: 'x', ...chain }); s.stopHook(); }
    assert.equal(line().level, 'WARN');
    assert.match(line().evidence, /attachment new_attachment, system new_subtype/);
    assert.equal(s.foreignEvents('unknown_kind').length, 3);
    assert.ok(!JSON.stringify(s.foreignEvents()).includes('private words'), 'names only, never the text');
  } finally { s.cleanup(); }
});
