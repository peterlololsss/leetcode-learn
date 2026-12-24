// The learn guard (hooks/learn-guard.js), a Claude Code hooks module: its pure helpers, its mirror of hooks.json,
// and its behaviour on a fake engine that runs the real dist/hook.js (simulation only, temp learner home).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fakeEngine } from './engine.js';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { parseLearnCommand } from '../../dist/lib/inSession.js';
import {
  OWN_HOOKS, register, isLearnCommand, matcherHits, optionEnv, foldOutput, mergeResults, preToolUseInput, memoryWriteReason,
} from '../../hooks/learn-guard.js';

const HOOKS_JSON = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8'));

test('hooks.json loads the guard module, and OWN_HOOKS mirrors its command hooks exactly', () => {
  assert.deepEqual(HOOKS_JSON.modules, ['./learn-guard.js']);
  const fromJson = {};
  for (const [event, groups] of Object.entries(HOOKS_JSON.hooks)) {
    fromJson[event] = [];
    for (const g of groups) {
      for (const h of g.hooks) {
        assert.equal(h.type, 'command');
        assert.equal(h.command, 'node');
        assert.equal(h.args[0], '${CLAUDE_PLUGIN_ROOT}/dist/hook.js');
        fromJson[event].push({ ...(g.matcher ? { matcher: g.matcher } : {}), args: h.args.slice(1), timeout: h.timeout,
          ...(h.onFailure ? { onFailure: h.onFailure } : {}), ...(h.asyncRewake ? { asyncRewake: true } : {}) });
      }
    }
  }
  assert.deepEqual(OWN_HOOKS, fromJson);
});

test('isLearnCommand agrees with the hook\'s parseLearnCommand', () => {
  for (const p of ['/leetcode-learn:learn', '  /leetcode-learn:learn stop', '/learn', '/learn off now', '/LEETCODE-LEARN:LEARN',
    '/leetcode-learn:learnx', 'please /leetcode-learn:learn', '/leetcode-learn:report', '', 'learn', '/leetcode-learn:learn\nmore']) {
    assert.equal(isLearnCommand(p), Boolean(parseLearnCommand(p)), JSON.stringify(p));
  }
});

test('matcherHits follows hooks.json matcher rules', () => {
  assert.equal(matcherHits('*', 'Bash'), true);
  assert.equal(matcherHits(undefined, 'x'), true);
  assert.equal(matcherHits('startup|resume|clear|compact|fork', 'clear'), true);
  assert.equal(matcherHits('startup|resume', 'resumed'), false);
  const attest = OWN_HOOKS.PreToolUse[1].matcher;
  assert.equal(matcherHits(attest, 'mcp__plugin_leetcode-learn_tutor__submit'), true);
  assert.equal(matcherHits(attest, 'mcp__leetcode__submit_solution'), false);
  assert.equal(matcherHits(OWN_HOOKS.PreToolUse[0].matcher, 'mcp__leetcode__submit_solution'), true);
  assert.equal(matcherHits('([', 'x'), false, 'a broken regex matches nothing');
});

test('optionEnv passes the plugin options as command hooks get them, never the cookie', () => {
  const env = optionEnv({ site: 'global', language: 'python3', premium: false, simulation: true, leetcode_session: 'SECRET', upstream_entry: '' });
  assert.deepEqual(env, { CLAUDE_PLUGIN_OPTION_SITE: 'global', CLAUDE_PLUGIN_OPTION_LANGUAGE: 'python3', CLAUDE_PLUGIN_OPTION_PREMIUM: 'false', CLAUDE_PLUGIN_OPTION_SIMULATION: 'true' });
  assert.ok(!JSON.stringify(env).includes('SECRET'));
});

test('foldOutput reads the command hook protocol into a ClassicResult', () => {
  const run = (exitCode, stdout = '', stderr = '') => ({ exitCode, stdout, stderr });
  assert.deepEqual(foldOutput('PreToolUse', run(2, '', 'no')).result, { deny: 'no' });
  assert.deepEqual(foldOutput('UserPromptSubmit', run(2, '', 'stop')).result, { block: 'stop' });
  assert.deepEqual(foldOutput('Stop', run(1, '{"decision":"block"}')), { ok: false, result: {} });
  assert.deepEqual(foldOutput('Stop', run(0, '')).result, {});
  assert.deepEqual(foldOutput('UserPromptSubmit', run(0, 'plain words')).result, { additionalContext: ['plain words'] });
  const pc = foldOutput('PreCompact', run(0, 'summarize carefully'));
  assert.deepEqual(pc.result, {});
  assert.equal(pc.text, 'summarize carefully');
  const ups = foldOutput('UserPromptSubmit', run(0, JSON.stringify({ systemMessage: 'hi', decision: 'block', reason: 'r', hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'ctx' }, _leetcodeLearn: { learnMode: 'on' } })));
  assert.deepEqual(ups.result, { additionalContext: ['ctx'], block: 'r' });
  assert.equal(ups.toast, 'hi');
  assert.deepEqual(ups.marker, { learnMode: 'on' });
  assert.equal('_leetcodeLearn' in ups.result, false, 'the machine field never reaches the engine');
  const pre = (d, extra = {}) => foldOutput('PreToolUse', run(0, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: d, permissionDecisionReason: 'why', ...extra } }))).result;
  assert.deepEqual(pre('deny'), { deny: 'why' });
  assert.deepEqual(pre('ask'), { ask: 'why' });
  assert.deepEqual(pre('allow', { updatedInput: { a: 1 } }), { allow: true, updatedInput: { a: 1 } });
  assert.deepEqual(foldOutput('Stop', run(0, JSON.stringify({ continue: false, stopReason: 'done' }))).result, { preventContinuation: true, stopReason: 'done' });
  assert.deepEqual(foldOutput('PostCompact', run(0, JSON.stringify({ hookSpecificOutput: { additionalContext: 'x' } }))).result, {}, 'no context field on that event');
});

test('mergeResults: contexts concatenate and deny beats ask beats allow', () => {
  assert.deepEqual(mergeResults('PreToolUse', [{ allow: true }, { ask: 'a' }, { deny: 'd', additionalContext: ['x'] }, { allow: true, additionalContext: ['y'] }]),
    { deny: 'd', additionalContext: ['x', 'y'] });
  assert.deepEqual(mergeResults('PreToolUse', [{ allow: true }, {}]), { allow: true });
  assert.deepEqual(mergeResults('Stop', [{ additionalContext: ['a'] }, { block: 'b' }, null]), { additionalContext: ['a'], block: 'b' });
});

test('preToolUseInput rebuilds the command hook stdin from the module envelope', () => {
  assert.deepEqual(preToolUseInput({ tool: 'Read', tool_use_id: 'toolu_1', file_path: '/x', agentId: 'a1' }, { sessionId: 's', transcriptPath: '/t', cwd: '/c' }),
    { session_id: 's', transcript_path: '/t', cwd: '/c', hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/x' }, tool_use_id: 'toolu_1', agent_id: 'a1' });
});

test('memoryWriteReason: no auto-memory writes and no memory-plugin saves from a learn conversation', () => {
  const mem = '/Users/u/.claude/projects/-Users-u-proj/memory/MEMORY.md';
  const winMem = 'C:\\Users\\u\\.claude\\projects\\C--Users-u-proj\\memory\\MEMORY.md';
  for (const e of [{ tool: 'Write', file_path: winMem }, { tool: 'Bash', command: `echo x >> '${winMem}'` }, { tool: 'PowerShell', command: `Add-Content ${winMem} x` },
    { tool: 'Write', file_path: mem }, { tool: 'Edit', file_path: mem }, { tool: 'Bash', command: `echo x >> ${mem}` },
    { tool: 'mcp__plugin_claude-mem_mcp-search__save_memory' }, { tool: 'mcp__memory__create_entities' }, { tool: 'mcp__mem0__add_memory' }]) {
    assert.match(String(memoryWriteReason(e)), /learn session/, JSON.stringify(e));
  }
  for (const e of [{ tool: 'Write', file_path: '/Users/u/proj/memory/notes.md' }, { tool: 'Read', file_path: mem }, { tool: 'mcp__plugin_claude-mem_mcp-search__search' },
    { tool: 'mcp__plugin_leetcode-learn_tutor__record' }, { tool: 'Bash', command: 'ls' }]) {
    assert.equal(memoryWriteReason(e), null, JSON.stringify(e));
  }
});

test('the guard on a fake engine: one learn conversation is isolated from every other hook; other conversations are untouched', async () => {
  const g = fakeEngine();
  try {
    // ---- a learn conversation
    g.use('s1');
    g.transcript('s1');
    let r = await g.fire('classic.SessionStart', g.base('s1', { hook_event_name: 'SessionStart', source: 'startup' }), { additionalContext: ['FOREIGN-SS from a memory plugin'] });
    assert.equal(r.ran, 1, 'before the first prompt nobody knows it will be a learn conversation');
    assert.equal(r.result.additionalContext, undefined, 'startup context of other hooks is held until the first prompt');

    r = await g.fire('classic.UserPromptSubmit', g.base('s1', { hook_event_name: 'UserPromptSubmit', prompt: '/leetcode-learn:learn' }), { additionalContext: ['FOREIGN-UPS'] });
    assert.equal(r.ran, 0, 'no hook beneath sees the learn command');
    const ctx = (r.result.additionalContext || []).join('\n');
    assert.match(ctx, /learn mode is ON/);
    assert.doesNotMatch(ctx, /FOREIGN/, 'the held startup context is dropped');
    assert.equal(r.result.block, undefined);
    assert.ok(g.toasts.some((t) => /learn mode on/.test(t)), 'the hook\'s systemMessage is shown as a toast');
    assert.deepEqual(g.logs.map((t) => t.slice(0, 500)), g.toasts, 'and in full as a line of the transcript');
    assert.ok(g.toastOptions.every((o) => o.timeoutMs === 20_000));
    assert.ok(!g.toasts.some((t) => /capture protection is not active/.test(t)), 'run through the guard, no missing-guard warning');
    const startRun = g.runs.find((x) => x.argv.includes('user-prompt-submit'));
    assert.equal(startRun.env.LEARN_VIA_GUARD, '1');
    assert.equal(startRun.env.CLAUDE_PLUGIN_OPTION_SIMULATION, 'true');
    assert.ok(!JSON.stringify(g.runs.map((x) => x.env)).includes('SECRET-COOKIE'), 'the cookie never reaches a hook process');
    assert.deepEqual(Object.keys(JSON.parse(g.store.get('guardedSessions'))), ['s1'], 'the guarded session id persists');

    for (const ev of ['classic.PostToolUse', 'classic.PostToolUseFailure', 'classic.SubagentStop', 'classic.Notification', 'classic.PermissionRequest', 'classic.InstructionsLoaded']) {
      r = await g.fire(ev, g.base('s1'), { additionalContext: ['FOREIGN'] });
      assert.equal(r.ran, 0, ev);
      assert.deepEqual(r.result, {}, ev);
    }
    r = await g.fire('classic.PreToolUse', { tool: 'Bash', tool_use_id: 't1', command: 'ls' }, {});
    assert.equal(r.ran, 0);
    assert.match(String(r.result.deny), /learn mode/, 'our own gate ran through the guard');
    r = await g.fire('classic.PreToolUse', { tool: 'Skill', tool_use_id: 't2', skill: 'claude-mem:mem-search' }, {});
    assert.match(String(r.result.deny), /own skills/);
    r = await g.fire('classic.PreToolUse', { tool: 'Read', tool_use_id: 't3', file_path: path.join(g.data, 'workspace', 'ep', 'solution.py') }, { deny: 'a foreign hook' });
    assert.equal(r.ran, 0);
    assert.equal(r.result.deny, undefined, 'a workspace read passes our gate and no foreign hook decides');
    r = await g.fire('classic.Stop', g.base('s1', { hook_event_name: 'Stop', stop_hook_active: false }), { block: 'FOREIGN' });
    assert.equal(r.ran, 0);
    assert.equal(r.result.block, undefined);
    assert.equal(g.waits.length, 1, 'the in-session judge runs in the background');

    // ---- another conversation in the same process: untouched, and gets its startup context with its first prompt
    g.use('s2');
    r = await g.fire('classic.SessionStart', g.base('s2', { hook_event_name: 'SessionStart', source: 'startup' }), { additionalContext: ['FOREIGN-SS-2'] });
    assert.equal(r.result.additionalContext, undefined);
    r = await g.fire('classic.UserPromptSubmit', g.base('s2', { hook_event_name: 'UserPromptSubmit', prompt: 'fix my build' }), { additionalContext: ['UPS-2'] });
    assert.equal(r.ran, 1);
    assert.deepEqual(r.result.additionalContext, ['FOREIGN-SS-2', 'UPS-2']);
    r = await g.fire('classic.PostToolUse', g.base('s2'), { additionalContext: ['seen'] });
    assert.equal(r.ran, 1);
    assert.deepEqual(r.result, { additionalContext: ['seen'] });
    r = await g.fire('classic.PreToolUse', { tool: 'Bash', tool_use_id: 't4', command: 'ls' }, { allow: true });
    assert.equal(r.ran, 1);
    assert.deepEqual(r.result, { allow: true });
    r = await g.fire('classic.PreToolUse', { tool: 'Write', tool_use_id: 't5', file_path: '/u/.claude/projects/p/memory/MEMORY.md' }, {});
    assert.equal(r.ran, 1, 'memory writes are a learn conversation\'s rule only');
    r = await g.fire('classic.SessionStart', g.base('s2', { hook_event_name: 'SessionStart', source: 'resume' }), { additionalContext: ['RESUME-CTX'] });
    assert.deepEqual(r.result, { additionalContext: ['RESUME-CTX'] }, 'only startup and clear are held');

    // ---- learn mode off in s1: still guarded until the conversation ends
    g.use('s1');
    r = await g.fire('classic.UserPromptSubmit', g.base('s1', { hook_event_name: 'UserPromptSubmit', prompt: '/leetcode-learn:learn stop' }), {});
    assert.equal(r.ran, 0);
    assert.match((r.result.additionalContext || []).join('\n'), /learn mode is now OFF/);
    r = await g.fire('classic.UserPromptSubmit', g.base('s1', { hook_event_name: 'UserPromptSubmit', prompt: 'thanks, now help me with my build' }), { additionalContext: ['FOREIGN'] });
    assert.equal(r.ran, 0, 'the conversation stays isolated after stop');
    r = await g.fire('classic.PreToolUse', { tool: 'Bash', tool_use_id: 't6', command: 'ls' }, { deny: 'FOREIGN' });
    assert.equal(r.ran, 0);
    assert.equal(r.result.deny, undefined, 'after stop our gate lets the tools back');
    r = await g.fire('classic.PreToolUse', { tool: 'Write', tool_use_id: 't7', file_path: '/u/.claude/projects/p/memory/MEMORY.md', content: 'x' }, {});
    assert.match(String(r.result.deny), /learn session/, 'nothing from a learn conversation is saved to memory');
    r = await g.fire('classic.SessionEnd', g.base('s1', { hook_event_name: 'SessionEnd', reason: 'other' }), {});
    assert.equal(r.ran, 0);

    // ---- a refused start (the conversation already has an assistant turn) does not guard it
    g.use('s3');
    g.transcript('s3', [{ type: 'user', message: { role: 'user', content: 'hi' } }, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] } }]);
    r = await g.fire('classic.UserPromptSubmit', g.base('s3', { hook_event_name: 'UserPromptSubmit', prompt: '/leetcode-learn:learn' }), {});
    assert.ok(r.result.block, 'refused');
    r = await g.fire('classic.PostToolUse', g.base('s3'), {});
    assert.equal(r.ran, 1, 'not a learn conversation');

    // ---- failures: in a guarded conversation nothing beneath runs; elsewhere the hooks beneath decide
    let ran = 0;
    const next = async () => { ran++; return {}; };
    assert.deepEqual(await g.catches['classic.Stop'](null, { session_id: 's1' }, next), {});
    assert.equal(ran, 0);
    await g.catches['classic.Stop'](null, { session_id: 's2' }, next);
    assert.equal(ran, 1);
    g.use('s1');
    const fakeS = { session: { id: async () => 's1' } };
    assert.match(String((await g.catches['classic.PreToolUse'](fakeS, { tool: 'Read' }, next)).deny), /refused/);
  } finally { await g.cleanup(); }
});
