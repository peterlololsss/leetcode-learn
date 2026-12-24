// Which Claude Code process runs a launch, and whether it has ended: with real processes standing in for claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hostProcess, hasEnded, launchEnded, launchProcesses, recordProcess } from '../../dist/lib/host-process.js';

// The first PowerShell on a fresh Windows machine can take longer than the lookup waits. The plugin then stores no start
// time, which counts as running; these tests are about the answer, so they begin when one has come.
for (let i = 0; i < 5 && !hostProcess({ CLAUDE_PID: String(process.pid) })?.started; i++);

const FOREVER = ['-e', 'setInterval(() => {}, 1000)'];
async function running(run) {
  const child = spawn(process.execPath, FOREVER, { stdio: 'ignore' });
  await once(child, 'spawn');
  const kill = async () => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); } };
  try { return await run({ env: { CLAUDE_PID: String(child.pid) }, pid: child.pid, kill }); } finally { await kill(); }
}

test('a process is known by its id and start time, and its program is found', () => running(({ env, pid, kill }) => (async () => {
  const p = hostProcess(env);
  assert.equal(p.pid, pid);
  assert.ok(p.started, 'this system tells the start time');
  assert.equal(path.basename(p.program), path.basename(realpathSync(process.execPath)));
  assert.deepEqual(hostProcess(env), p, 'the answer does not change');
  const module = new URL('../../dist/lib/host-process.js', import.meta.url).href;
  const other = spawnSync(process.execPath, ['--input-type=module', '-e', `import { hostProcess } from ${JSON.stringify(module)}; console.log(JSON.stringify(hostProcess()))`],
    { env: { ...process.env, ...env, TZ: 'Asia/Shanghai', LC_ALL: 'zh_CN.UTF-8' }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(other.stdout), p, 'nor in another time zone or language');
  assert.equal(hasEnded(p), false);
  assert.equal(hasEnded({ ...p, started: 'another start' }), true, 'the id belongs to a later process now');
  await kill();
  assert.equal(hasEnded(p), true);
})()));

test('whatever cannot be told counts as running', () => running(async ({ env, kill }) => {
  const p = hostProcess(env);
  assert.equal(hasEnded({ ...p, started: null }), false, 'no start time was recorded, and the id is in use');
  await kill();
  assert.equal(hasEnded({ ...p, place: 'another computer or container' }), false);
  assert.equal(hasEnded({ place: null, pid: null, started: null, program: null }), false);
  for (const CLAUDE_PID of [undefined, '', '0', '1', '-5', 'x', String(p.pid)]) assert.equal(hostProcess({ CLAUDE_PID }), null, String(CLAUDE_PID));
}));

test('a launch has ended only when each of its processes has', () => running((first) => running(async (second) => {
  const db = new DatabaseSync(':memory:');
  assert.deepEqual(launchProcesses(db, 'l'), [], 'a learner home from before processes were recorded');
  assert.equal(launchEnded(db, 'l'), false);
  recordProcess(db, 'l', first.env);
  recordProcess(db, 'l', first.env);
  recordProcess(db, 'l', first.env, { fresh: true });
  assert.equal(launchProcesses(db, 'l').length, 1);
  assert.equal(launchEnded(db, 'l', hostProcess(second.env)), false, 'asked from another process');
  assert.equal(launchEnded(db, 'l', hostProcess(first.env)), true, 'the same process has another conversation now');
  recordProcess(db, 'l', second.env); // the session was resumed
  assert.equal(launchEnded(db, 'l', hostProcess(first.env)), false);
  await first.kill();
  assert.equal(launchEnded(db, 'l'), false);
  await second.kill();
  assert.equal(launchEnded(db, 'l'), true);
  recordProcess(db, 'l', {}); // resumed by a Claude Code that does not say its process
  assert.equal(launchEnded(db, 'l'), false);
  db.close();
})));

test('a new process with the id of an old one is recorded at a resume', () => running(async ({ env }) => {
  const db = new DatabaseSync(':memory:');
  recordProcess(db, 'l', env, { process: { ...hostProcess(env), started: 'an earlier start' } });
  recordProcess(db, 'l', env);
  assert.equal(launchEnded(db, 'l'), true);
  recordProcess(db, 'l', env, { fresh: true });
  assert.equal(launchEnded(db, 'l'), false);
  db.close();
}));
