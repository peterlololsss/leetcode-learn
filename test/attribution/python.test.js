// Which interpreter the feature extractor runs under (stack-expression-eval#SEE-14): LEARNCTL_PYTHON, else the
// newest python3.1x on PATH or in the Homebrew directories, else the bare python3; cached per process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { findPython, resolvePython, extractFeatures, PYTHON_CANDIDATES } from '../../dist/lib/attribution.js';

const ATTRIBUTION = fileURLToPath(new URL('../../dist/lib/attribution.js', import.meta.url));

function fakeBin(dir, name, body = '#!/bin/sh\nexit 0\n') {
  const p = path.join(dir, name);
  writeFileSync(p, body);
  chmodSync(p, 0o755);
  return p;
}

function tmp() {
  return mkdtempSync(path.join(os.tmpdir(), 'll-python-'));
}

const windows = process.platform === 'win32' && 'needs POSIX scripts and names';

test('LEARNCTL_PYTHON wins over anything on PATH', { skip: windows }, () => {
  const d = tmp();
  try {
    fakeBin(d, 'python3.14');
    assert.equal(findPython({ LEARNCTL_PYTHON: '/custom/python', PATH: d }, { extraDirs: [] }), '/custom/python');
    assert.equal(findPython({ LEARNCTL_PYTHON: '', PATH: d }, { extraDirs: [] }), path.join(d, 'python3.14'), 'an empty value is unset');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('the newest versioned interpreter wins, from PATH or the extra directories; else python3', { skip: windows }, () => {
  const a = tmp();
  const b = tmp();
  try {
    assert.deepEqual(PYTHON_CANDIDATES, ['python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10']);
    assert.equal(findPython({ PATH: `${a}${path.delimiter}${b}` }, { extraDirs: [] }), 'python3', 'nothing found');
    fakeBin(a, 'python3.9');
    fakeBin(a, 'python3');
    assert.equal(findPython({ PATH: a }, { extraDirs: [] }), 'python3', 'older than 3.10 is not a candidate');
    fakeBin(b, 'python3.11');
    assert.equal(findPython({ PATH: `${a}${path.delimiter}${b}` }, { extraDirs: [] }), path.join(b, 'python3.11'));
    fakeBin(a, 'python3.10');
    assert.equal(findPython({ PATH: `${a}${path.delimiter}${b}` }, { extraDirs: [] }), path.join(b, 'python3.11'), 'version before PATH order');
    const extra = tmp();
    try {
      fakeBin(extra, 'python3.13');
      assert.equal(findPython({ PATH: a }, { extraDirs: [extra] }), path.join(extra, 'python3.13'), 'Homebrew-style directory searched too');
      assert.equal(findPython({}, { extraDirs: [extra] }), path.join(extra, 'python3.13'), 'no PATH at all');
    } finally { rmSync(extra, { recursive: true, force: true }); }
    // not executable, or a directory: skipped
    writeFileSync(path.join(a, 'python3.14'), '');
    mkdirSync(path.join(a, 'python3.12'));
    assert.equal(findPython({ PATH: a }, { extraDirs: [] }), path.join(a, 'python3.10'));
    // relative PATH entries are ignored
    assert.equal(findPython({ PATH: path.relative(process.cwd(), b) }, { extraDirs: [] }), 'python3');
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test('on Windows: python.exe on PATH, else the launcher, never the Store folder', () => {
  const d = tmp();
  try {
    const dir = (name) => { const p = path.join(d, name); mkdirSync(p); return p; };
    const [store, launcher, py] = ['WindowsApps', 'launcher', 'py'].map(dir);
    const find = (...dirs) => findPython({ PATH: dirs.join(path.delimiter) }, { extraDirs: [], platform: 'win32' });
    fakeBin(store, 'python.exe');
    assert.equal(find(store), 'python3');
    const viaLauncher = fakeBin(launcher, 'py.exe');
    assert.equal(find(store, launcher), viaLauncher);
    const python = fakeBin(py, 'python.exe');
    assert.equal(find(store, launcher, py), python);
    assert.equal(findPython({ LEARNCTL_PYTHON: 'own.exe', PATH: py }, { platform: 'win32' }), 'own.exe');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('resolvePython is computed once per process', () => {
  assert.equal(resolvePython(), resolvePython());
  assert.equal(resolvePython(), findPython(process.env));
});

test('extractFeatures runs under LEARNCTL_PYTHON (keeping -I) when it is set', { skip: windows }, () => {
  const d = tmp();
  try {
    // A stand-in interpreter that records its arguments and answers like the extractor.
    const log = path.join(d, 'args.txt');
    const fake = fakeBin(d, 'my-python', `#!/bin/sh\necho "$@" > '${log}'\ncat > /dev/null\necho '{"ok": true, "extractor_version": "fake-1", "features": {"stack_list": 1}, "reachable": ["f"]}'\n`);
    const script = `import { extractFeatures, resolvePython } from ${JSON.stringify(ATTRIBUTION)};
      const r = await extractFeatures('x = 1\\n');
      console.log(JSON.stringify({ python: resolvePython(), version: r.extractor_version, stack: r.features.stack_list }));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script],
      { env: { PATH: process.env.PATH, LEARNCTL_PYTHON: fake }, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { python: fake, version: 'fake-1', stack: 1 });
    const args = readFileSync(log, 'utf8').trim();
    assert.ok(args.startsWith('-I '), args);
    assert.match(args, /features\.py$/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('with Python 3.10+ available, match/case code parses', async (t) => {
  const py = resolvePython();
  const v = spawnSync(py, ['-I', '-c', 'import sys; print(sys.version_info[1] if sys.version_info[0] == 3 else 99)'], { encoding: 'utf8' });
  if (v.status !== 0 || Number(v.stdout) < 10) { t.skip(`${py} is not Python 3.10+`); return; }
  const r = await extractFeatures('def f(x):\n    match x:\n        case 1:\n            return 2\n        case _:\n            return 0\n');
  assert.equal(r.ok, true, r.error);
});
