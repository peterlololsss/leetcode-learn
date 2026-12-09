// The catalog validator's rules for curated worked examples (R19) and cores (R20), on the shipped catalog
// and on broken copies of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CATALOG_DIR } from '../../dist/lib/paths.js';

const run = (dir) => spawnSync('python3', ['-I', path.join(dir, 'validate_catalog.py')], { cwd: dir, encoding: 'utf8', timeout: 60_000 });

test('the shipped catalog passes R19 and R20', () => {
  const r = run(CATALOG_DIR);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^worked examples: \d+ on 16 techniques$/m);
  assert.doesNotMatch(r.stdout, /ERROR R(19|20)/);
});

test('R19 and R20 reject a variant without not_for, mislabelled code, an example from a pool, a core item in the wrong pool, and a model review that claims a person\'s audit', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'll-validator-'));
  try {
    cpSync(CATALOG_DIR, dir, { recursive: true });
    const gp = path.join(dir, 'kc-graph.json');
    const g = JSON.parse(readFileSync(gp, 'utf8'));
    const node = (id) => g.nodes.find((n) => n.id === id);
    const hash = node('tech.hash-seen-lookup').worked_examples;
    delete hash.find((e) => e.id === 'we.hash-seen-lookup.1').not_for;
    const two = node('tech.two-pointers-opposite').worked_examples[0];
    two.code = two.code.replace('# Subgoal 2:', '# Subgoal 3:');
    node('tech.stack-matching').worked_examples[0].slug = 'valid-parentheses';
    writeFileSync(gp, JSON.stringify(g));
    const cp = path.join(dir, 'cores', 'arrays-strings.json');
    const c = JSON.parse(readFileSync(cp, 'utf8'));
    c.transfer_reserve.push('two-sum');
    writeFileSync(cp, JSON.stringify(c));
    mkdirSync(path.join(dir, 'cores', 'reviews'), { recursive: true });
    writeFileSync(path.join(dir, 'cores', 'reviews', 'arrays-strings.json'), JSON.stringify({
      core: 'arrays-strings', kind: 'model_review', human_audit: true, reviewed_on: '2026-11-29', reviewers: [{ role: 'review', model: 'm' }],
      core_sha256: '0'.repeat(64), packet_sha256: '0'.repeat(64) }));
    const r = run(dir);
    assert.equal(r.status, 1);
    for (const re of [
      /ERROR R19 we\.hash-seen-lookup\.1: contains-duplicate-ii is a variant of contains-duplicate; list it in not_for/,
      /ERROR R19 we\.two-pointers-opposite\.1: subgoal comments are not exactly the node's labels/,
      /ERROR R19 we\.stack-matching\.1: valid-parentheses is a general item, so its solution may not be shown/,
      /ERROR R20 cores\/arrays-strings\.json: two-sum is in pool general, not transfer_reserve/,
      /ERROR R20 cores\/reviews\/arrays-strings\.json: human_audit must be false/,
      /WARN R20 cores\/reviews\/arrays-strings\.json: the core file changed since the review/,
    ]) assert.match(r.stdout, re);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
