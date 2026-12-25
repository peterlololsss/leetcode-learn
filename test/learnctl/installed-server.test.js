// The LeetCode server that npm put into ~/leetcode-mcp-server is found without a configured path. A package that only looks
// like it stands in for it: nothing is installed or downloaded here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sandbox, MOCK } from './helpers.js';
import { upstreamHash } from '../../dist/lib/integrity.js';

const COMMAND = 'npm install --prefix ~/leetcode-mcp-server @jinzcdev/leetcode-mcp-server@1.5.1';

/** A computer whose user folder has a space and letters outside ASCII. */
function computer() {
  const sb = sandbox();
  sb.env.HOME = sb.env.USERPROFILE = path.join(sb.dir, 'Jörg 李 home');
  sb.env.NODE_OPTIONS = '--disable-warning=ExperimentalWarning'; // Node 22 prints one for its SQLite
  const pkg = path.join(sb.env.HOME, 'leetcode-mcp-server', 'node_modules', '@jinzcdev', 'leetcode-mcp-server');
  sb.entry = path.join(pkg, 'build', 'index.js');
  sb.install = (version) => {
    mkdirSync(path.dirname(sb.entry), { recursive: true });
    writeFileSync(sb.entry, '// the server\n');
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@jinzcdev/leetcode-mcp-server', version }));
  };
  sb.start = (sid, ...more) => { const r = sb.run(['learn', 'start', '--session', sid, '--json', ...more]); assert.equal(r.err, ''); return JSON.parse(r.out); };
  sb.config = () => JSON.parse(readFileSync(path.join(sb.home, 'config.json'), 'utf8'));
  return sb;
}

test('learn start finds the installed server, pins it, and refuses a changed one', () => {
  const sb = computer();
  try {
    const none = sb.start('s1');
    assert.equal(none.code, 'not_configured');
    assert.ok(none.reason.includes(COMMAND), none.reason);
    assert.match(none.reason, /start a new session and type \/leetcode-learn:learn/);
    assert.doesNotMatch(none.reason, /build\/index\.js/, 'no path to configure');
    assert.equal(existsSync(sb.home), false, 'nothing is set up yet');

    sb.install('1.5.1');
    const first = sb.start('s1');
    assert.equal(first.ok, true, first.reason);
    assert.deepEqual([sb.config().upstream_entry, sb.config().upstream_sha256], [sb.entry, upstreamHash(sb.entry)]);
    assert.equal(sb.start('s2').ok, true, 'and again');

    writeFileSync(sb.entry, '// something else\n');
    const changed = sb.start('s3');
    assert.equal(changed.code, 'upstream_pin');
    assert.match(changed.reason, /does not match its pinned hash/);
  } finally { sb.cleanup(); }
});

test('a configured path wins, also when it is wrong; without it the installed server takes over', () => {
  const sb = computer();
  try {
    sb.install('1.5.1');
    const wrong = sb.start('s1', '--upstream', path.join(sb.dir, 'missing.js'));
    assert.equal(wrong.code, 'not_configured');
    assert.match(wrong.reason, /missing\.js does not exist.*Configure options/s);
    assert.equal(sb.start('s1', '--upstream', MOCK).ok, true);
    assert.equal(sb.config().upstream_entry, MOCK);
    const r = sb.start('s2');
    assert.equal(r.ok, true);
    assert.match(r.notes.join('\n'), /pinned the upstream entry/);
    assert.equal(sb.config().upstream_entry, sb.entry);
  } finally { sb.cleanup(); }
});

test('only the versions the plugin works with are used', () => {
  const sb = computer();
  try {
    for (const version of ['1.3.0', '1.4.1', '1.6.0', '2.0.0', '11.5.0', '1.50.0', undefined]) {
      sb.install(version);
      const r = sb.start('s1');
      assert.equal(r.code, 'not_configured', String(version));
      assert.match(r.reason, /1\.4\.0 or 1\.5\.x/);
      assert.ok(r.reason.includes(COMMAND));
      assert.equal(sb.run(['init']).code, 1);
      assert.equal(existsSync(sb.home), false);
    }
    for (const version of ['1.4.0', '1.5.0', '1.5.12']) {
      sb.install(version);
      assert.equal(sb.start('s-' + version).ok, true, version);
    }
  } finally { sb.cleanup(); }
});

test('init without --upstream does the same, and keeps an entry that was chosen before', () => {
  const sb = computer();
  try {
    const none = sb.run(['init']);
    assert.equal(none.code, 1);
    assert.ok(none.err.includes(COMMAND), none.err);
    sb.install('1.5.1');
    assert.equal(sb.run(['init']).code, 0);
    assert.equal(sb.config().upstream_entry, sb.entry);
    const own = path.join(sb.dir, 'own', 'build', 'index.js');
    mkdirSync(path.dirname(own), { recursive: true });
    writeFileSync(own, '// a build of their own\n');
    assert.equal(sb.run(['init', '--upstream', own]).code, 0);
    assert.equal(sb.run(['init', '--lang', 'java']).code, 0);
    assert.equal(sb.config().upstream_entry, own);
  } finally { sb.cleanup(); }
});
