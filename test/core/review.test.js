// A core's model review pins the digest of its content rows (packetRows). At catalog install, every shipped core
// whose record verifies marks its items, reserves and templates reviewed; any change to a row it covers leaves the
// core uncovered until it is reviewed again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readCore, readReview, catalogDb, validateCore, packetRows, renderRows, rowsDigest, reviewStatus, corePacket,
  coreSettings, reviewCoverage, loadCatalog, coreProblem, referenceContracts,
} from '../../dist/lib/learnctl/core.js';
import { readCatalog, installCatalog } from '../../dist/lib/catalog.js';
import { openDb, migrate } from '../../dist/lib/db.js';
import { CATALOG_DIR } from '../../dist/lib/paths.js';
import { T0 } from '../e2e/harness.js';

const REC = readCore('arrays-strings');
const RV = readReview('arrays-strings');
// The rows the model review of 2026-12-07 covered. It pinned the rendered-packet digest bf0e81ba…; the rows were
// re-pinned to this digest with the packet byte-identical. Changing it needs a new review.
const GOLDEN = '13708abc6d9d8a2071549ee6b8ee47361b17578b7a6cb3ece5b7001ec762ed44';

function digestOf(rec = REC, catalogDir = CATALOG_DIR) {
  const { db } = catalogDb(catalogDir);
  try { return rowsDigest(db, rec, validateCore(db, rec.core), { contracts: referenceContracts(catalogDir) }); } finally { db.close(); }
}

const goodRecord = (digest) => ({
  review: {
    core: 'arrays-strings', kind: 'model_review', reviewed_on: '2026-11-29',
    reviewers: [{ role: 'independent review', model: 'claude-fable-5-2' }],
    core_sha256: REC.sha, rows_sha256: digest,
  },
  sha: 'f'.repeat(64),
});

/** A copy of the shipped catalog, with `change(dir)` applied. */
function catalogCopy(change) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'll-cat-'));
  cpSync(CATALOG_DIR, dir, { recursive: true });
  change(dir);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
/** The technique the core's first item targets (it has curated worked examples). */
const coreTech = () => { const { db } = catalogDb(); try { return validateCore(db, REC.core).rows[0].node.kc_id; } finally { db.close(); } };
const editJson = (file, fn) => { const d = JSON.parse(readFileSync(file, 'utf8')); fn(d); writeFileSync(file, JSON.stringify(d, null, 2) + '\n'); };

test('golden: the shipped core\'s rows digest is the one its review pins', () => {
  assert.equal(digestOf(), GOLDEN);
  assert.equal(RV.review.rows_sha256, GOLDEN);
  assert.ok(RV.review.checks.some((c) => /re-pinned from the rendered-packet digest bf0e81ba/.test(c)), 'the record says how it was re-pinned');
  assert.equal(RV.review.packet_sha256, undefined);
  assert.equal(RV.review.human_audit, undefined);
});

test('the packet renders the rows; the digest ignores timestamp, catalog version and the review section', () => {
  const { db, version } = catalogDb();
  try {
    const v = validateCore(db, REC.core);
    const md = corePacket(db, REC, v, { catalogVersion: version, nowMs: T0 });
    assert.match(md, /^# Review packet: /);
    assert.ok(md.includes(renderRows(packetRows(db, REC, v))), 'the content sections are the rendered rows');
    assert.doesNotMatch(md, /author|attest|core apply|--auditor/i);
    assert.notEqual(md, corePacket(db, REC, v, { catalogVersion: version, nowMs: T0 + 1 }), 'the packet carries its timestamp');
    const withReview = corePacket(db, REC, v, { catalogVersion: '-', nowMs: 0, review: { rv: goodRecord(GOLDEN), status: { ok: true, problems: [] } } });
    assert.match(withReview, /^## Model review$/m);
    assert.equal(rowsDigest(db, REC, v), GOLDEN);
  } finally {
    db.close();
  }
});

test('mutation: a changed rung-1 hint changes both the render and the digest', () => {
  const { db } = catalogDb();
  try {
    const slug = REC.core.items[0];
    const changed = { ...REC, core: { ...REC.core, rung1_hints: { ...REC.core.rung1_hints, [slug]: `${REC.core.rung1_hints[slug]} Look again.` } } };
    const v0 = validateCore(db, REC.core);
    const v1 = validateCore(db, changed.core);
    assert.notEqual(renderRows(packetRows(db, changed, v1)), renderRows(packetRows(db, REC, v0)));
    assert.notEqual(rowsDigest(db, changed, v1), GOLDEN);
  } finally {
    db.close();
  }
});

test('reviewStatus accepts only a record that pins exactly this core file and these rows', () => {
  assert.deepEqual(reviewStatus(REC, goodRecord(GOLDEN), GOLDEN), { ok: true, problems: [] });
  const bad = (patch, re) => {
    const rv = goodRecord(GOLDEN);
    Object.assign(rv.review, patch);
    const st = reviewStatus(REC, rv, GOLDEN);
    assert.equal(st.ok, false, JSON.stringify(patch));
    assert.ok(st.problems.some((p) => re.test(p)), `${re} in ${JSON.stringify(st.problems)}`);
  };
  bad({ core: 'other' }, /is for core "other"/);
  bad({ kind: 'audit' }, /kind must be "model_review"/);
  bad({ reviewers: [] }, /reviewers must list/);
  bad({ reviewers: [{ role: 'review' }] }, /reviewers must list/);
  bad({ reviewed_on: 'yesterday' }, /reviewed_on must be a date/);
  bad({ core_sha256: '0'.repeat(64) }, /core file changed since the review/);
  bad({ rows_sha256: '0'.repeat(64) }, /a row the review covers changed since the review/);
  bad({ rows_sha256: 'x' }, /rows_sha256 must be a sha256/);
  assert.match(reviewStatus(REC, null, GOLDEN).problems[0], /no model review record/);
});

test('the shipped model review covers the current core file and rows', () => {
  assert.ok(RV, 'catalog/cores/reviews/arrays-strings.json is shipped');
  assert.deepEqual(reviewStatus(REC, RV, digestOf()).problems, [], 'when a reviewed row changes, review it again and update the record');
  assert.ok(RV.review.reviewers.some((r) => /fable/i.test(r.model)), 'an independent model reviewed it');
  assert.ok(Array.isArray(RV.review.authors) && RV.review.authors.length, 'the record names the models that wrote the content');
});

test('a covered core marks exactly its items, reserves and templates reviewed; no edge', () => {
  const cov = reviewCoverage();
  assert.deepEqual(cov.cores, ['arrays-strings']);
  assert.deepEqual(cov.problems, {});
  const db = openDb(':memory:');
  try {
    migrate(db);
    installCatalog(db, loadCatalog(), { nowMs: T0 });
    const items = db.prepare('SELECT slug FROM items WHERE reviewed = 1 ORDER BY slug').all().map((r) => r.slug);
    assert.deepEqual(items, [...REC.core.items, ...REC.core.transfer_reserve].sort());
    const tpls = db.prepare('SELECT template_id, spec FROM check_template').all().filter((r) => JSON.parse(r.spec).reviewed).map((r) => r.template_id).sort();
    assert.deepEqual(tpls, [...REC.core.templates].sort());
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kc_edge WHERE reviewed = 1').get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM v_kc_edge WHERE source = 'llm_proposed'").get().n, 0, 'model-proposed edges stay inert');
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM v_kc_edge WHERE source LIKE 'curriculum:%'").get().n > 0, 'curriculum edges are live as shipped');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM v_item_approach_live WHERE slug NOT IN (SELECT slug FROM items WHERE reviewed = 1)').get().n, 0);
    assert.deepEqual(JSON.parse(db.prepare('SELECT reviewed_cores FROM catalog_versions').get().reviewed_cores), ['arrays-strings']);
  } finally {
    db.close();
  }
});

for (const [what, change] of [
  ['a worked example\'s code', (dir) => editJson(path.join(dir, 'kc-graph.json'), (g) => {
    g.nodes.find((x) => x.id === coreTech()).worked_examples[0].code += '\n# changed';
  })],
  ['a worked example\'s not_for', (dir) => editJson(path.join(dir, 'kc-graph.json'), (g) => {
    const n = g.nodes.find((x) => x.id === coreTech());
    n.worked_examples[0].not_for = [...(n.worked_examples[0].not_for || []), 'climbing-stairs'];
  })],
  ['a rung-1 hint', (dir) => editJson(path.join(dir, 'cores', 'arrays-strings.json'), (c) => { c.rung1_hints[c.items[0]] += ' Look again.'; })],
  ['a reference contract', (dir) => editJson(path.join(dir, 'check-templates.json'), (t) => {
    const r = t.references.find((x) => x.id === 'ref.two_pointer_vs_hash');
    r.contract = `${r.contract} (changed)`;
  })],
]) {
  test(`changing ${what} leaves the core uncovered: no row is reviewed and study refuses it`, () => {
    const cat = catalogCopy(change);
    try {
      const cov = reviewCoverage(cat.dir);
      assert.deepEqual(cov.cores, [], JSON.stringify(cov.problems));
      assert.ok(cov.problems['arrays-strings']?.length, 'the reason is reported');
      const db = openDb(':memory:');
      try {
        migrate(db);
        installCatalog(db, loadCatalog(cat.dir), { nowMs: T0 });
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM items WHERE reviewed = 1').get().n, 0);
        const rec = readCore('arrays-strings', path.join(cat.dir, 'cores'));
        for (const [key, value] of coreSettings(rec)) db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
        assert.match(coreProblem(db, { catalogDir: cat.dir }), /model review does not cover its current rows/);
      } finally {
        db.close();
      }
    } finally {
      cat.cleanup();
    }
  });
}

test('the catalog version changes when a core or its review record changes', () => {
  const v0 = readCatalog(CATALOG_DIR).version;
  assert.ok(Object.keys(readCatalog(CATALOG_DIR).files).includes('cores/reviews/arrays-strings.json'));
  const a = catalogCopy((dir) => editJson(path.join(dir, 'cores', 'reviews', 'arrays-strings.json'), (r) => { r.limits = [...(r.limits || []), 'x']; }));
  const b = catalogCopy((dir) => editJson(path.join(dir, 'cores', 'arrays-strings.json'), (c) => { c.description += ' '; }));
  try {
    assert.notEqual(readCatalog(a.dir).version, v0);
    assert.notEqual(readCatalog(b.dir).version, v0);
    assert.equal(readCatalog(a.dir).version === readCatalog(b.dir).version, false);
  } finally {
    a.cleanup(); b.cleanup();
  }
});
