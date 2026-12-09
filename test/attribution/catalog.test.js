// Manifest-driven attribution against the real catalog: each fixture solution is paired with a
// catalog item, its features are extracted, and attribute() runs over all of that item's approaches.
// A result is WRONG when it names a specific approach other than the one the code uses
// (AMBIGUOUS and UNKNOWN under-credit; they are not wrong). KNOWLEDGE target: <= 5% wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { attribute, coreLaddered, extractFeatures, SIGNATURE_VOCAB } from '../../dist/lib/attribution.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIX = path.join(ROOT, 'test/attribution/fixtures');
const items = JSON.parse(readFileSync(path.join(ROOT, 'catalog/items.json'), 'utf8')).items;
const graph = JSON.parse(readFileSync(path.join(ROOT, 'catalog/kc-graph.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(path.join(FIX, 'manifest.json'), 'utf8')).rows;

const kindOf = new Map(graph.nodes.map((n) => [n.id, n.kind]));
const bySlug = new Map(items.map((it) => [it.slug, it]));

function approachesOf(item) {
  return item.approaches.map((a) => ({
    approach_id: a.id,
    signature: a.signature,
    passes: String(a.passes),
    skill_id: a.skill ?? null,
    core_laddered: coreLaddered(a.nodes, kindOf),
  }));
}

test('every catalog signature uses the extractor vocabulary', () => {
  for (const it of items) for (const a of it.approaches) {
    for (const t of a.signature) {
      const f = t.startsWith('!') ? t.slice(1) : t;
      assert.ok(SIGNATURE_VOCAB.includes(f), `${it.slug}/${a.id}: ${t}`);
    }
  }
});

test('manifest rows reference real items, approaches and fixtures', () => {
  assert.ok(manifest.length >= 40);
  for (const r of manifest) {
    const it = bySlug.get(r.slug);
    assert.ok(it, `unknown slug ${r.slug}`);
    const ids = it.approaches.map((a) => a.id);
    if (r.true_approach) assert.ok(ids.includes(r.true_approach), `${r.slug}: ${r.true_approach}`);
    assert.ok(['AMBIGUOUS', 'UNKNOWN', 'WEAK', ...ids].includes(r.expected), `${r.slug}: ${r.expected}`);
    assert.ok(readFileSync(path.join(FIX, r.file), 'utf8').length > 0);
  }
});

test('manifest attribution matches expectations; wrong-attribution rate <= 5%', async () => {
  const results = [];
  for (const r of manifest) {
    const item = bySlug.get(r.slug);
    const fx = await extractFeatures(readFileSync(path.join(FIX, r.file), 'utf8'), { entry: r.entry });
    const res = fx.ok
      ? attribute({ features: fx.features, approaches: approachesOf(item), item: { audited: item.audited, approaches_complete: item.approaches_complete } })
      : { approach_id: 'UNKNOWN', matched: [], credited_nodes: [], credited_skill: null, rule: 'unknown' };
    // A weak match credits nothing; it is reported as WEAK, never as a confident attribution.
    results.push({ ...r, got: res.rule === 'weak' ? 'WEAK' : res.approach_id, matched: res.matched });
  }
  const specific = (x) => !['AMBIGUOUS', 'UNKNOWN', 'WEAK'].includes(x.got);
  const wrong = results.filter((x) => specific(x) && x.got !== x.true_approach);
  const exact = results.filter((x) => x.got === x.true_approach);
  const amb = results.filter((x) => x.got === 'AMBIGUOUS');
  const unk = results.filter((x) => x.got === 'UNKNOWN');
  const weak = results.filter((x) => x.got === 'WEAK');
  const rate = wrong.length / results.length;
  console.log(`attribution manifest: ${results.length} rows; exact ${exact.length}, ambiguous ${amb.length}, `
    + `weak ${weak.length}, unknown ${unk.length}, wrong ${wrong.length} (${(100 * rate).toFixed(1)}%)`);
  for (const w of wrong) console.log(`  WRONG ${w.file} on ${w.slug}: got ${w.got}, uses ${w.true_approach}`);
  const mismatches = results.filter((x) => x.got !== x.expected)
    .map((x) => `${x.file} on ${x.slug}: expected ${x.expected}, got ${x.got} [${x.matched.join(', ')}]`);
  assert.deepEqual(mismatches, []);
  assert.ok(rate <= 0.05, `wrong-attribution rate ${(100 * rate).toFixed(1)}%`);
});
