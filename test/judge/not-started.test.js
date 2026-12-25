// When Claude Code cannot be started for the leak judge: the learner is told once, and the call says why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { judgeTurn } from '../../dist/lib/judge.js';
import { HOOKS, JUDGE_OFF } from '../../dist/lib/hooks.js';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { setup } from '../e2e/harness.js';

const CONTEXT = { mode: 'transfer', phase: 'ATTEMPTING' };

test('a judge that did not start is told apart from one that failed', async () => {
  const none = path.join(tmpdir(), 'no-such-folder', 'claude.exe');
  assert.equal((await judgeTurn(CONTEXT, [], { claude: none })).not_started, 'ENOENT');
  assert.match((await judgeTurn(CONTEXT, [], { claude: null })).not_started, /no claude program found/);
  const failed = await judgeTurn(CONTEXT, [], { claude: path.join(PLUGIN_ROOT, 'test', 'mock', 'no-such-script.js') });
  assert.deepEqual([failed.ok, failed.not_started], [false, undefined]);
});

test('the learner reads it once, with their next message', async () => {
  const s = setup();
  process.env.LEARN_JUDGE_CLAUDE = path.join(s.home, 'no-claude');
  try {
    s.say('two-sum');
    await s.call('start_episode', { item: 'two-sum' });
    const turn = async (text) => { s.assistant(text); await HOOKS['stop:judge'](s.ctx, { session_id: s.sessionId, transcript_path: s.transcript, last_assistant_message: text }, s.env); };
    await turn('What do you think?');
    assert.equal(s.events('model_call')[0].payload.not_started, 'ENOENT');
    assert.equal(s.say('I think of a loop.').systemMessage, JUDGE_OFF);
    await turn('Why?');
    assert.equal(s.say('Because it is simple.').systemMessage, undefined);
  } finally { delete process.env.LEARN_JUDGE_CLAUDE; s.cleanup(); }
});

test('when no claude is found at all, learn mode says so as it starts, unless the judge is turned off', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-no-claude-'));
  const env = { PATH: path.join(dir, 'empty'), HOME: dir, USERPROFILE: dir, LEARN_HOME: path.join(dir, 'home'), CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, LEARNCTL_NO_KEYCHAIN: '1', LEARNCTL_CLAUDE_JSON: path.join(dir, 'c.json'), CLAUDE_PLUGIN_OPTION_SIMULATION: 'true' };
  const type = (sid, prompt, extra = {}) => JSON.parse(spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'hook.js'), 'user-prompt-submit'], { input: JSON.stringify({ session_id: sid, prompt }), env: { ...env, ...extra }, encoding: 'utf8' }).stdout);
  try {
    assert.ok(type('s1', '/leetcode-learn:learn').systemMessage.includes(JUDGE_OFF));
    assert.ok(!String(type('s1', 'hello').systemMessage).includes(JUDGE_OFF), 'once');
    assert.ok(!type('s2', '/leetcode-learn:learn', { LEARN_JUDGE_CLAUDE: process.execPath }).systemMessage.includes(JUDGE_OFF));
    writeFileSync(path.join(env.LEARN_HOME, 'config.json'), JSON.stringify({ site: 'global', lang: 'python3', premium: false, leak_judge: false }));
    assert.ok(!type('s3', '/leetcode-learn:learn').systemMessage.includes(JUDGE_OFF));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
