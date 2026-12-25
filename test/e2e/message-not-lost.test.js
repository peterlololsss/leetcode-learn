// The learner's message is what the tutor checks every quote against. The hook that stores it waits for another process's
// lock, and when it cannot store the message it says so, also when the learn guard runs it (hooks/learn-guard.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { NOT_RECORDED } from '../../dist/lib/hooks.js';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { foldOutput } from '../../hooks/learn-guard.js';
import { setup } from './harness.js';

/** The learner types `prompt` in a real hook process. */
function type(s, prompt, more = {}) {
  const t = performance.now();
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'hook.js'), 'user-prompt-submit'], { env: { ...s.env, LEARN_HOME: s.home, LEARNCTL_NOW_MS: String(s.now()), ...more } });
    let stdout = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.on('close', (exitCode) => resolve({ exitCode, stdout, ms: performance.now() - t }));
    p.stdin.end(JSON.stringify({ session_id: s.sessionId, prompt }));
  });
}
const stored = (s, text) => s.events('learner_message').some((e) => e.payload.text === text);

test('a message typed while another process writes for some seconds is stored', async () => {
  const s = setup();
  const other = new DatabaseSync(path.join(s.home, 'state.db'));
  try {
    other.exec('BEGIN IMMEDIATE');
    setTimeout(() => other.exec('COMMIT'), 4500);
    const r = await type(s, 'try every pair');
    assert.equal(r.exitCode, 0);
    assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /Open episode/);
    assert.ok(stored(s, 'try every pair'), `after ${Math.round(r.ms)} ms`);
  } finally { other.close(); s.cleanup(); }
});

for (const [what, lock] of [['is written', 'BEGIN IMMEDIATE'], ['cannot even be opened', 'PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE']]) {
  test(`when the record ${what} for longer, the learner is told in one sentence to send it again`, async () => {
    const s = setup();
    const file = path.join(s.home, 'state.db');
    if (what !== 'is written') s.db.close();
    const other = new DatabaseSync(file);
    try {
      other.exec(lock);
      const r = await type(s, 'try every pair');
      other.exec('COMMIT');
      assert.ok(r.ms > 9000 && r.ms < 50_000, `${Math.round(r.ms)} ms: it waited, and is done before Claude Code ends it (60 s)`);
      const shown = foldOutput('UserPromptSubmit', r); // as the learn guard reads it; Claude Code reads the same fields
      assert.equal(shown.toast, NOT_RECORDED);
      assert.match(NOT_RECORDED, /not recorded[^.]*send it again\. .*没有记录下来[^。]*再发一次。$/);
      assert.match(shown.result.additionalContext[0], /Call no tool/);
      assert.equal(other.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'learner_message'").get().n, 0);
    } finally { other.close(); s.cleanup(); }
  });
}
