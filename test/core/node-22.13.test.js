// The lowest Node we promise is 22.13. CI runs on a later 22, so what 22.13 lacks in node:sqlite is taken away here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { attempt, tx } from '../../dist/lib/db.js';

const OLD = pathToFileURL(path.join(PLUGIN_ROOT, 'test', 'core', 'sqlite-of-22.13.js')).href;
/** Run a file with the node:sqlite of 22.13, on a computer without LeetCode, keyring or Chrome. */
function old(dir, ...args) {
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, LEARNCTL_NO_KEYCHAIN: '1', LEARN_BROWSER_RECONNECT: '0', LEARNCTL_CLAUDE_JSON: path.join(dir, 'c.json'),
    TEMP: tmpdir(), TMP: tmpdir(), TMPDIR: tmpdir(), ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
  return spawnSync(process.execPath, ['--import', OLD, ...args], { env, encoding: 'utf8', timeout: 120_000 });
}
const temp = () => mkdtempSync(path.join(tmpdir(), 'll-n22-'));

test('the stand-in has no isTransaction', () => {
  const dir = temp();
  try {
    const r = old(dir, '--input-type=module', '-e', "import { DatabaseSync } from 'node:sqlite'; console.log(typeof new DatabaseSync(':memory:').isTransaction)");
    assert.equal(r.stdout.trim(), 'undefined', r.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('learn mode starts, in a new home and again', () => {
  const dir = temp();
  try {
    for (const session of ['one', 'two']) {
      const r = old(dir, path.join(PLUGIN_ROOT, 'dist', 'learnctl.js'), 'learn', 'start', '--home', path.join(dir, 'home'), '--session', session, '--plugin-root', PLUGIN_ROOT, '--simulation', '--json');
      assert.equal(JSON.parse(r.stdout).ok, true, r.stdout + r.stderr);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The places that nest a transaction: a close that fails, a list that comes late, a home of an earlier version.
for (const file of ['e2e/close-failure', 'e2e/unread-list', 'learnctl/earlier-homes']) {
  test(`${file}.test.js passes`, () => {
    const dir = temp();
    try {
      const r = old(dir, '--test-reporter=tap', path.join(PLUGIN_ROOT, 'test', `${file}.test.js`));
      assert.equal(r.status, 0, r.stdout.split('\n').filter((l) => /^\s*not ok|error:/.test(l)).join('\n') + r.stderr.slice(-2000));
      assert.match(r.stdout, /^# pass [1-9]/m);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test('a transaction inside a transaction is one, and a failed attempt takes back only its own writes', () => {
  const db = new DatabaseSync(':memory:');
  const rows = () => db.prepare('SELECT x FROM t ORDER BY x').all().map((r) => r.x);
  db.exec('CREATE TABLE t (x)');
  tx(db, () => {
    db.exec('INSERT INTO t VALUES (1)');
    tx(db, () => db.exec('INSERT INTO t VALUES (2)'));
    const got = attempt(db, () => { db.exec('INSERT INTO t VALUES (3)'); throw new Error('no'); }, (e) => e.message);
    assert.equal(got, 'no');
  });
  assert.deepEqual(rows(), [1, 2]);
  assert.throws(() => tx(db, () => { db.exec('INSERT INTO t VALUES (4)'); throw new Error('all of it'); }), /all of it/);
  assert.deepEqual(rows(), [1, 2]);
  tx(db, () => db.exec('INSERT INTO t VALUES (5)'));
  assert.deepEqual(rows(), [1, 2, 5]);
  // SQLite gave up the whole transaction: the error comes through, and the next transaction is a new one.
  const full = new Error('disk full');
  assert.throws(() => tx(db, () => attempt(db, () => { db.exec('ROLLBACK'); throw full; }, () => assert.fail('nothing is left to go on with'))), full);
  tx(db, () => db.exec('INSERT INTO t VALUES (6)'));
  assert.deepEqual(rows(), [1, 2, 5, 6]);
  db.close();
});
