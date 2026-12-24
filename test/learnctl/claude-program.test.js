// Finding the `claude` program, on this system's own terms; the Windows cases run on Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeProgram } from '../../dist/lib/claude-program.js';
import { doctor } from '../../dist/lib/learnctl/doctor.js';
import { makeCtx } from '../../dist/lib/session.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { sandbox, initHome } from './helpers.js';

const WIN = process.platform === 'win32';
const NAME = WIN ? 'claude.exe' : 'claude';

/** A folder with a space in its name, as a user folder on Windows often has. */
async function folder(run) {
  const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'll claude-'));
  const put = (...parts) => { const f = path.join(dir, ...parts); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, 'program'); chmodSync(f, 0o755); return f; };
  try { return await run({ dir, put }); } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

test('the learner\'s setting, Claude Code\'s own variable and PATH come in this order', () => folder(({ dir, put }) => {
  const own = put('own', NAME);
  const onPath = put('bin', NAME);
  const env = { LEARNCTL_CLAUDE_BIN: 'anything', CLAUDE_CODE_EXECPATH: own, PATH: [path.join(dir, 'empty'), path.dirname(onPath)].join(path.delimiter) };
  assert.equal(claudeProgram(env), 'anything');
  delete env.LEARNCTL_CLAUDE_BIN;
  assert.equal(claudeProgram(env), own);
  assert.equal(claudeProgram({ ...env, CLAUDE_CODE_EXECPATH: path.join(dir, 'gone', NAME) }), onPath);
  assert.equal(claudeProgram({ ...env, CLAUDE_CODE_EXECPATH: process.execPath }), onPath, 'node is not claude');
  assert.equal(claudeProgram({ PATH: '' }), null);
  if (WIN) assert.equal(claudeProgram({ Path: `"${path.dirname(onPath)}"` }), onPath, 'any case of the name, and quotes');
}));

test('a relative folder on PATH is not searched, nor a file that cannot be started', () => folder(({ dir, put }) => {
  const f = put('bin', NAME);
  const cwd = process.cwd();
  process.chdir(dir);
  try { assert.equal(claudeProgram({ PATH: ['', '.', 'bin'].join(path.delimiter) }), null); } finally { process.chdir(cwd); }
  if (!WIN) {
    chmodSync(f, 0o644);
    assert.equal(claudeProgram({ PATH: path.dirname(f) }), null);
  }
  mkdirSync(path.join(dir, 'folder', NAME), { recursive: true });
  assert.equal(claudeProgram({ PATH: path.join(dir, 'folder') }), null);
}));

test('Windows: the program behind npm\'s claude.cmd', { skip: !WIN && 'Windows only' }, () => folder(({ dir, put }) => {
  const npm = path.join(dir, 'npm');
  const exe = put('npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  put('npm', 'claude');
  put('npm', 'claude.ps1');
  assert.equal(claudeProgram({ PATH: npm }), null, 'scripts alone cannot be started');
  writeFileSync(path.join(npm, 'claude.cmd'), '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
  assert.equal(claudeProgram({ PATH: npm }), exe);
  put('pnpm', 'x');
  writeFileSync(path.join(dir, 'pnpm', 'claude.cmd'), '@SETLOCAL\r\n@"%~dp0\\..\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
  assert.equal(claudeProgram({ PATH: path.join(dir, 'pnpm') }), exe);
  writeFileSync(path.join(dir, 'pnpm', 'claude.cmd'), '@"%~dp0\\other.exe" %*\r\n');
  put('pnpm', 'other.exe');
  assert.equal(claudeProgram({ PATH: path.join(dir, 'pnpm') }), null, 'another program');
}));

test('without claude on PATH, the program of the running Claude Code: first as recorded, else from its process', () => folder(async ({ dir }) => {
  const program = path.join(dir, NAME);
  if (WIN) copyFileSync(process.execPath, program); else symlinkSync(process.execPath, program);
  const child = spawn(program, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await once(child, 'spawn');
  try {
    const env = { PATH: '', CLAUDE_PID: String(child.pid) };
    assert.equal(claudeProgram({ PATH: '' }, { known: program }), program);
    // Linux names the file behind the link, which here is node.
    assert.equal(claudeProgram(env), process.platform === 'linux' ? null : program);
    assert.equal(claudeProgram({ ...env, CLAUDE_PID: String(process.pid) }), null, 'a process that is not claude');
  } finally { child.kill('SIGKILL'); await once(child, 'exit'); }
}));

test('study and doctor say plainly that claude is missing; doctor also says that the judge could not start', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    const none = { LEARNCTL_CLAUDE_BIN: '', PATH: path.join(sb.dir, 'empty') };
    const r = sb.run(['study', '--simulation'], none);
    assert.equal(r.code, 1);
    assert.match(r.err, /Cannot find the `claude` program.*LEARNCTL_CLAUDE_BIN/);
    assert.doesNotMatch(r.err + r.out, /ENOENT/);

    const line = (name) => doctor({ home: sb.home, env: { ...sb.env, ...none } }).lines.find((l) => l.name === name);
    assert.deepEqual([line('claude').level, line('leak judge').level], ['WARN', 'PASS']);
    assert.match(line('claude').evidence, /not found.*LEARNCTL_CLAUDE_BIN/);
    const ctx = makeCtx({ home: sb.home });
    const call = (payload) => appendEvent(ctx.db, ctx, { type: 'model_call', actor: 'hook', source: SRC.hook('Stop'), capture: 'computed', session_id: 's', attested: 1, payload: { purpose: 'leak_judge', ...payload } });
    call({ ok: false, not_started: 'ENOENT' });
    assert.match(`${line('leak judge').level} ${line('leak judge').evidence}`, /^WARN .*could not start claude \(ENOENT\)/);
    call({ ok: true });
    assert.equal(line('leak judge').level, 'PASS');
    ctx.close();
  } finally { sb.cleanup(); }
});
