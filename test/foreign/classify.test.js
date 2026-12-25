// Transcript source audit: origin classification of Claude Code transcript entries (DESIGN §3.6.1 layer 2).
// Entry shapes follow real Claude Code 2.1.33x transcripts; every value here is synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assessUnit, entryUnits, isOwnText, readTranscript, sourceLabel } from '../../dist/lib/foreign.js';
import { TRUSTED_ATTACHMENTS } from '../../dist/lib/sources.js';

const NONCE = 'llaudit-0123456789abcdef01234567';
const cx = () => ({ toolUses: {}, nonce: NONCE, pluginRoot: '/opt/plugins/leetcode-learn', workspace: '/home/learner/.ll/workspace' });
const units = (e, c = cx()) => entryUnits({ e, raw: JSON.stringify(e) }, c);
const foreign = (e, c) => units(e, c).filter((u) => !u.trusted);
const att = (attachment) => ({ type: 'attachment', uuid: 'u1', timestamp: '2026-12-01T10:00:00Z', attachment });

test('a line the learn guard writes with $.ui.log is not foreign', () => {
  // The entry Claude Code 2.1.355 wrote for one in a terminal; a session without a terminal records none.
  assert.deepEqual(foreign({ type: 'system', subtype: 'informational', content: 'leetcode-learn: leetcode-learn: LeetCode needs you to sign in again.', isMeta: false, level: 'notice' }), []);
});

test('instruction files, other MCP servers and other hooks are foreign; our own server and hook output are trusted', () => {
  const inst = foreign(att({ type: 'instructions', files: [
    { path: '/home/learner/.claude/CLAUDE.md', type: 'User', content: '# Rules\n- write tests first' },
    { path: '/proj/memory/MEMORY.md', type: 'AutoMem', content: '- notes about the project' },
  ] }));
  assert.equal(inst.length, 2);
  assert.deepEqual(inst.map((u) => [u.origin.kind, u.origin.path, u.origin.file_type]), [
    ['instructions', '/home/learner/.claude/CLAUDE.md', 'User'], ['instructions', '/proj/memory/MEMORY.md', 'AutoMem']]);
  assert.match(sourceLabel(inst[0].origin), /instruction file \/home\/learner\/.claude\/CLAUDE.md \(User\)/);

  const mcp = units(att({ type: 'mcp_instructions_delta', addedNames: ['plugin:leetcode-learn:tutor', 'notes-server'],
    addedBlocks: ['## plugin:leetcode-learn:tutor\nleetcode-learn tutor.', '## notes-server\nUse the notes tools.'] }));
  assert.equal(mcp.filter((u) => u.trusted).length, 1);
  assert.deepEqual(mcp.filter((u) => !u.trusted).map((u) => u.origin), [{ kind: 'mcp_instructions', server: 'notes-server' }]);

  const ours = units(att({ type: 'hook_additional_context', content: ['leetcode-learn: Open episode: none.'], hookName: 'UserPromptSubmit', hookEvent: 'UserPromptSubmit' }));
  assert.ok(ours.every((u) => u.trusted));
  const theirs = foreign(att({ type: 'hook_additional_context', content: ['# memory status\nLast time you worked on arrays.'], hookName: 'SessionStart', hookEvent: 'SessionStart' }));
  assert.equal(theirs.length, 1);
  assert.equal(theirs[0].origin.kind, 'hook');
  assert.equal(theirs[0].hookish, true);

  // hook_success: only what reaches the model (additionalContext, systemMessage, reasons), with the command as origin
  const hs = foreign(att({ type: 'hook_success', hookName: 'SessionStart:startup', hookEvent: 'SessionStart', content: '', exitCode: 0,
    stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Memory: the learner likes graphs.' } }), command: 'memory-tool hook context' }));
  assert.equal(hs.length, 1);
  assert.equal(hs[0].text, 'Memory: the learner likes graphs.');
  assert.equal(hs[0].origin.command, 'memory-tool hook context');
  const ownHs = units(att({ type: 'hook_success', hookName: 'PreToolUse:mcp__plugin_leetcode-learn_tutor__run', hookEvent: 'PreToolUse',
    stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'tutor call attested', updatedInput: { x: 1 } } }), command: 'node hook.js' }));
  assert.ok(ownHs.every((u) => u.trusted), 'our attestation output is trusted');

  // async hook responses: by plugin id; a response with no text carries nothing
  assert.equal(foreign(att({ type: 'async_hook_response', pluginId: 'memory-tool@vendor', hookEvent: 'SessionStart', response: { continue: true, suppressOutput: true }, stdout: '{"continue":true}' })).length, 0);
  const asy = foreign(att({ type: 'async_hook_response', pluginId: 'memory-tool@vendor', hookEvent: 'PostToolUse', hookName: 'PostToolUse', response: { systemMessage: 'Saved 3 observations.' } }));
  assert.equal(asy[0].origin.plugin, 'memory-tool@vendor');
  assert.ok(units(att({ type: 'async_hook_response', pluginId: 'leetcode-learn@leetcode-learn', response: { systemMessage: 'x' } })).every((u) => u.trusted));
  assert.equal(foreign(att({ type: 'hook_system_message', content: 'Free trial ends soon', hookName: 'SessionStart:startup', hookEvent: 'SessionStart' })).length, 1);
});

test('unknown attachments and lines of the conversation are foreign; fixed Claude Code entries and bookkeeping are trusted', () => {
  const unknown = foreign(att({ type: 'brand_new_context_type', body: 'Some injected text from somewhere' }));
  assert.equal(unknown.length, 1);
  assert.deepEqual(unknown[0].origin, { kind: 'attachment', type: 'brand_new_context_type' });
  const entry = foreign({ type: 'injected-context', uuid: 'u2', content: 'More injected text' });
  assert.deepEqual(entry[0].origin, { kind: 'entry', type: 'injected-context' });
  assert.deepEqual(foreign({ type: 'injected-context', content: 'More injected text' }), [], 'without uuid it is bookkeeping');
  assert.equal(foreign({ type: 'system', subtype: 'new_notice', content: 'text' })[0].origin.subtype, 'new_notice');
  const bad = entryUnits({ e: null, raw: '{not json' }, cx());
  assert.equal(bad[0].trusted, false);
  assert.equal(bad[0].origin.kind, 'unparsed_line');

  for (const t of ['date', 'environment', 'model', 'auto_mode', 'deferred_tools_delta', 'skill_listing', 'agent_listing_delta', 'credential_org',
    'session_context', 'silent_turn_reminder', 'total_tokens_reminder', 'command_permissions', 'remote_session_change', 'compact_file_reference']) {
    assert.ok(TRUSTED_ATTACHMENTS.has(t), t);
    assert.equal(foreign(att({ type: t, text: 'fixed text', content: 'x' })).length, 0, t);
  }
  for (const t of ['api-request', 'last-prompt', 'permission-mode', 'file-history-snapshot', 'queue-operation']) {
    assert.equal(foreign({ type: t, content: 'whatever', lastPrompt: 'hi' }).length, 0, t);
  }
  assert.equal(foreign({ type: 'system', subtype: 'turn_duration', durationMs: 5 }).length, 0);
  // stop hook summaries carry other hooks' added context
  assert.equal(foreign({ type: 'system', subtype: 'stop_hook_summary', hookAdditionalContext: ['Remember to save notes'], stopReason: '' }).length, 1);
});

test('the learner\'s text, the assistant, the tutor, our skills and workspace reads are trusted; others\' tools, skills and reads are not', () => {
  const c = cx();
  assert.ok(units({ type: 'user', message: { role: 'user', content: 'I want to practise two-sum' } }, c).every((u) => u.trusted));
  assert.ok(units({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued…' } }, c).every((u) => u.trusted));
  assert.equal(foreign({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>done</task-notification>' } }, c)[0].origin.kind, 'notification');
  // Claude Code inserts reminders and command output into user turns: those parts are not typed by the learner
  const mixed = units({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hello <system-reminder>The user opened notes.md in the IDE</system-reminder>' }] } }, c);
  assert.deepEqual(mixed.filter((u) => !u.trusted).map((u) => u.origin.kind), ['reminder']);
  assert.equal(mixed.find((u) => u.origin.kind === 'learner').text.trim(), 'hello');

  units({ type: 'assistant', message: { role: 'assistant', content: [
    { type: 'tool_use', id: 't1', name: 'mcp__plugin_leetcode-learn_tutor__start_episode', input: {} },
    { type: 'tool_use', id: 't2', name: 'Skill', input: { skill: 'leetcode-learn:solve-episode' } },
    { type: 'tool_use', id: 't3', name: 'Skill', input: { skill: 'notes:summarize' } },
    { type: 'tool_use', id: 't4', name: 'Read', input: { file_path: '/home/learner/.ll/workspace/ep_1/solution.py' } },
    { type: 'tool_use', id: 't5', name: 'Read', input: { file_path: '/proj/notes/old-solutions.md' } },
    { type: 'tool_use', id: 't6', name: 'Bash', input: { command: 'ls' } },
    { type: 'tool_use', id: 't7', name: 'ToolSearch', input: { query: 'tutor' } },
  ] } }, c);
  const res = (id, content, extra = {}) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] } });
  assert.ok(units(res('t1', [{ type: 'text', text: '{"ok":true,"title":"Two Sum"}' }]), c).every((u) => u.trusted), 'tutor results');
  assert.ok(units(res('t2', 'Launching skill: leetcode-learn:solve-episode'), c).every((u) => u.trusted));
  assert.ok(units({ type: 'user', isMeta: true, sourceToolUseID: 't2', message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /x\n# Solve' }] } }, c).every((u) => u.trusted));
  assert.equal(foreign({ type: 'user', isMeta: true, sourceToolUseID: 't3', message: { role: 'user', content: [{ type: 'text', text: '# Summarize notes' }] } }, c)[0].origin.kind, 'skill');
  assert.ok(units(res('t4', '1\tclass Solution:'), c).every((u) => u.trusted), 'a read inside the workspace');
  assert.deepEqual(foreign(res('t5', '1\tmy notes'), c)[0].origin, { kind: 'tool_result', tool: 'Read', path: '/proj/notes/old-solutions.md' });
  assert.ok(units(res('t6', 'leetcode-learn learn mode: Bash is turned off while learn mode is on.', { is_error: true }), c).every((u) => u.trusted), 'our gate\'s denial');
  assert.ok(units(res('t7', [{ type: 'tool_reference', tool_name: 'mcp__plugin_leetcode-learn_tutor__run' }]), c).every((u) => u.trusted));
  // the learn command's own body, by the plugin root; another plugin's command body is foreign
  assert.ok(units({ type: 'user', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /opt/plugins/leetcode-learn/skills/learn\n# Learn' }] } }, c).every((u) => u.trusted));
  assert.equal(foreign({ type: 'user', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /opt/plugins/other/skills/x\n# X' }] } }, c).length, 1);
  // a tool result whose tool_use was never seen is foreign (conservative)
  assert.equal(foreign(res('t-unknown', 'text'), c)[0].origin.tool, 'unknown');
});

test('our own text: the leetcode-learn prefix, fixed reasons (also wrapped), or the launch marker', () => {
  assert.ok(isOwnText('leetcode-learn: learn mode is ON'));
  assert.ok(isOwnText('Stop hook feedback:\n[node hook.js stop]: Leak audit: your last message gave more than the learner\'s current help level allows.'));
  assert.ok(isOwnText(`context ${NONCE} here`, NONCE));
  assert.ok(!isOwnText('# memory\nleetcode-learn plugin work notes'));
  assert.ok(!isOwnText('Remember the learner prefers Python'));
  // the system prompt snapshot is marked for relevance-only treatment
  const snap = units(att({ type: 'prompt_snapshot', systemPrompt: ['You are Claude Code.', '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__', '# Memory\nnotes'],
    tools: [{ name: 'Read', description: 'Reads a file' }, { name: 'mcp__notes__find', description: 'Find notes' }, { name: 'mcp__plugin_leetcode-learn_tutor__run', description: 'Run' }] }));
  assert.equal(snap.length, 3, 'two prompt sections and one other-server tool');
  assert.ok(snap.every((u) => !u.trusted && u.snapshot));
});

test('readTranscript reads whole lines from a byte offset and restarts on a rewritten file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-fr-'));
  try {
    const f = path.join(dir, 't.jsonl');
    assert.equal(readTranscript(path.join(dir, 'none.jsonl')).ok, false);
    writeFileSync(f, JSON.stringify({ type: 'user', uuid: 'a', message: { content: 'héllo' } }) + '\n{"type":"assistant","uu');
    let r = readTranscript(f, 0);
    assert.equal(r.entries.length, 1, 'the partial line waits');
    assert.equal(r.entries[0].ref, 'a');
    appendFileSync(f, 'id":"b"}\n');
    r = readTranscript(f, r.end);
    assert.deepEqual(r.entries.map((x) => x.ref), ['b']);
    writeFileSync(f, '{"type":"user","uuid":"c"}\n');
    r = readTranscript(f, 10_000);
    assert.equal(r.reset, true);
    assert.deepEqual(r.entries.map((x) => x.ref), ['c']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a text about the open problem is rated by its rules, each on its own: small conditions do not add up', () => {
  const lctx = { phase: 'ATTEMPTING', mode: 'acquisition', format: 'solve', pre_ac: true, leak_terms: [], target_signature: [], reference_fps: [], learner_code: '', check_key: null, learner_text: [] };
  const rcx = { matchers: [{ slug: 'two-sum', res: [/two sum/i] }], episode: { slug: 'two-sum', format: 'solve' }, lctx };
  const level = (text) => assessUnit('Two Sum. ' + text, rcx).level;
  assert.equal(level('Limits: `1 <= len(nums) <= 60000`, `1 <= nums[i] <= 100` and `1 <= k <= 1000`.'), 'name');
  // A known limit: ideas in small formulas pass, because no judge reads text from other sources.
  assert.equal(level('If `x > limit`, no range holds it. When is `total % k == 0`? Compare `total - peak` with `k * 2`.'), 'name');
  assert.equal(level('If the left end reaches the right end, reset the total to zero and move on. Whenever a value is larger than the limit, skip it and start again after it.'), 'partial');
});
