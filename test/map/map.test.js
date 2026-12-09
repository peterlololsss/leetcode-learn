import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../../dist/lib/db.js';
import { readCatalog, installCatalog, kcRow } from '../../dist/lib/catalog.js';
import { CATALOG_DIR } from '../../dist/lib/paths.js';
import { DAY_MS } from '../../dist/lib/util.js';
import { renderTextMap, renderHtmlMap, mapSnapshot, escapeHtml } from '../../dist/lib/map.js';

const NOW = 1_800_000_000_000;
const CAT = readCatalog(CATALOG_DIR);

function freshDb() {
  const db = openDb(':memory:');
  migrate(db, { nowMs: 0 });
  installCatalog(db, CAT, { nowMs: 0 });
  return db;
}

function kcState(db, id, { level = 'unseen', fragile = 0, touched = NOW - 3 * DAY_MS, badges = {} } = {}) {
  db.prepare(`INSERT OR REPLACE INTO kc_state (kc_id, level, fragile, first_touched_ms, last_evidence_ms, badges, updated_event_id)
              VALUES (?, ?, ?, ?, ?, ?, 1)`).run(id, level, fragile, touched, touched, JSON.stringify(badges));
}
function skillState(db, skillId, level, fragile = 0) {
  db.prepare('INSERT OR REPLACE INTO skill_state (skill_id, level, fragile, updated_event_id) VALUES (?, ?, ?, 1)').run(skillId, level, fragile);
}
function link(db, id, from, to, status, ms) {
  db.prepare('INSERT INTO learner_link (link_id, from_ref, to_ref, text_event_id, status, created_ms) VALUES (?, ?, ?, 1, ?, ?)').run(id, from, to, status, ms);
}
const nameOf = (db, id) => kcRow(db, id).name;

/** A small synthetic learner. */
function learner() {
  const db = freshDb();
  skillState(db, 'hashing', 'learned');
  kcState(db, 'tech.frequency-count', { level: 'learned' });
  kcState(db, 'tech.hash-seen-lookup', { level: 'acquiring', fragile: 1 });
  kcState(db, 'ds.binary-heap', { level: 'unseen', touched: null, badges: { trace: { n: 2, last_ms: NOW - 9 * DAY_MS } } });
  kcState(db, 'ds.hash-map', { level: 'retained' });
  link(db, 'l1', 'kc:tech.frequency-count', 'item:valid-anagram', 'supported', NOW - DAY_MS);
  link(db, 'l2', 'kc:tech.hash-seen-lookup', 'kc:ds.binary-heap', 'unsupported', NOW);
  return db;
}

test('empty learner: area skeleton counts only, plus 2-4 fringe techniques', () => {
  const db = freshDb();
  const t = renderTextMap(db, { nowMs: NOW });
  assert.match(t, /Arrays and hashing — 0 lit, \d+ not started/);
  assert.match(t, /Graphs — 0 lit, \d+ not started/);
  assert.match(t, /Ready to learn next:/);
  const fringe = t.split('Ready to learn next:\n')[1].split('\n').filter((l) => l.startsWith('  '));
  assert.ok(fringe.length >= 2 && fringe.length <= 4, `fringe ${fringe.length}`);
  // deterministic order: first skill (intro_rank 0) then kc_id
  assert.ok(fringe[0].includes(nameOf(db, 'tech.canonical-key-grouping')), fringe[0]);
  // unlit nodes are never listed
  assert.ok(!t.includes(nameOf(db, 'ds.binary-heap')));
  assert.ok(!t.includes(nameOf(db, 'skill.hashing') + ' —'));
  assert.deepEqual(mapSnapshot(db), {});
});

test('lit nodes show levels, fragile, badges apart from levels', () => {
  const db = learner();
  const t = renderTextMap(db, { nowMs: NOW, dueChecks: 3 });
  assert.ok(t.includes(`${nameOf(db, 'skill.hashing')} — learned`));
  assert.ok(t.includes(`${nameOf(db, 'tech.frequency-count')} — learned`));
  assert.ok(t.includes(`${nameOf(db, 'tech.hash-seen-lookup')} — acquiring, fragile`));
  assert.ok(t.includes(`${nameOf(db, 'ds.binary-heap')} — no level yet · checks: trace ×2 (last 9 days ago)`), t);
  assert.ok(t.includes(`${nameOf(db, 'ds.hash-map')} — retained`));
  assert.match(t, /Checks due: 3/);
  // badges never shown as a level
  assert.ok(!t.includes(`${nameOf(db, 'ds.binary-heap')} — learned`));
  assert.deepEqual(mapSnapshot(db), {
    'ds.binary-heap': 'unseen', 'ds.hash-map': 'retained', 'skill.hashing': 'learned',
    'tech.frequency-count': 'learned', 'tech.hash-seen-lookup': 'acquiring',
  });
});

test('no aliases or leak terms are printed', () => {
  const db = learner();
  const t = renderTextMap(db, { nowMs: NOW });
  for (const id of ['tech.frequency-count', 'ds.binary-heap', 'skill.hashing']) {
    const r = kcRow(db, id);
    const words = [...Object.values(r.aliases).flat(), ...Object.values(r.leak_terms).flat()]
      .filter((w) => typeof w === 'string' && w.length > 4 && !r.name.toLowerCase().includes(w.toLowerCase()));
    for (const w of words) if (t.toLowerCase().includes(w.toLowerCase())) assert.ok(allNamesInclude(db, w), `alias or leak term printed: ${w}`);
  }
});
function allNamesInclude(db, w) {
  return db.prepare('SELECT name FROM kc').all().some((r) => r.name.toLowerCase().includes(w.toLowerCase()))
    || db.prepare('SELECT title FROM items').all().some((r) => r.title.toLowerCase().includes(w.toLowerCase()));
}

test('content kinds appear as lit topics without a level', () => {
  const db = learner();
  const id = db.prepare("SELECT kc_id FROM kc WHERE kind = 'modeling' ORDER BY kc_id LIMIT 1").get().kc_id;
  kcState(db, id, { level: 'learned' });
  const t = renderTextMap(db, { nowMs: NOW });
  assert.ok(t.includes(`${nameOf(db, id)} — topic`));
  assert.ok(!t.includes(`${nameOf(db, id)} — learned`));
  assert.equal(mapSnapshot(db)[id], 'lit');
});

test('masked nodes never appear: levels, fringe, links, changes', () => {
  const db = learner();
  const fringeTop = 'tech.canonical-key-grouping';
  const masked = new Set(['tech.hash-seen-lookup', 'ds.binary-heap', fringeTop]);
  const prev = { 'tech.hash-seen-lookup': 'unseen' };
  const opts = { nowMs: NOW, maskedNodes: masked, previousLevels: prev };
  const t = renderTextMap(db, opts);
  const h = renderHtmlMap(db, opts);
  for (const id of masked) {
    assert.ok(!t.includes(nameOf(db, id)), `text names ${id}`);
    assert.ok(!h.includes(escapeHtml(nameOf(db, id))), `html names ${id}`);
    assert.ok(!t.includes(id) && !h.includes(id));
  }
  assert.match(t, /3 hidden while a problem is open/);
  assert.match(t, /1 hidden while a problem is open/); // the link
  assert.ok(t.includes(nameOf(db, 'tech.frequency-count')));
});

test('learner links, supported and unsupported', () => {
  const db = learner();
  const t = renderTextMap(db, { nowMs: NOW });
  assert.ok(t.includes(`${nameOf(db, 'tech.frequency-count')} → Valid Anagram (supported)`), t);
  assert.ok(t.includes(`${nameOf(db, 'tech.hash-seen-lookup')} → ${nameOf(db, 'ds.binary-heap')} (unsupported)`));
});

test('changes since previous snapshot', () => {
  const db = learner();
  const prev = mapSnapshot(db);
  skillState(db, 'two-pointers', 'acquiring');
  kcState(db, 'tech.hash-seen-lookup', { level: 'learned' });
  const t = renderTextMap(db, { nowMs: NOW, previousLevels: prev });
  assert.match(t, /Changed since your last view:/);
  assert.ok(t.includes(`${nameOf(db, 'tech.hash-seen-lookup')}: acquiring → learned`));
  assert.ok(t.includes(`${nameOf(db, 'skill.two-pointers')}: not started → acquiring`));
  assert.ok(!t.includes(`${nameOf(db, 'tech.frequency-count')}: `));
  const same = renderTextMap(db, { nowMs: NOW, previousLevels: mapSnapshot(db) });
  assert.ok(!same.includes('Changed since'));
});

test('lens filtering', () => {
  const db = learner();
  const ds = renderTextMap(db, { nowMs: NOW, lens: 'ds' });
  assert.ok(ds.includes(nameOf(db, 'ds.hash-map')));
  assert.ok(!ds.includes(nameOf(db, 'tech.frequency-count') + ' —'));
  assert.ok(!ds.includes('Ready to learn next'));
  const tech = renderTextMap(db, { nowMs: NOW, lens: 'technique' });
  assert.ok(tech.includes(`${nameOf(db, 'tech.frequency-count')} — learned`));
  assert.ok(!tech.includes(`${nameOf(db, 'ds.hash-map')} —`));
  assert.match(tech, /Ready to learn next/);
  const xf = renderTextMap(db, { nowMs: NOW, lens: 'transform' });
  assert.match(xf, /0 lit, \d+ not started/);
});

test('truncation keeps the text under maxChars with "… and N more"', () => {
  const db = freshDb();
  for (const r of db.prepare("SELECT kc_id FROM kc WHERE kind IN ('technique','ds','transform') ORDER BY kc_id").all()) kcState(db, r.kc_id, { level: 'acquiring' });
  for (let i = 0; i < 30; i++) link(db, `x${i}`, 'kc:ds.hash-map', 'item:two-sum', 'supported', NOW + i);
  const full = renderTextMap(db, { nowMs: NOW, maxChars: 100000 });
  assert.ok(full.length > 3500);
  const t = renderTextMap(db, { nowMs: NOW });
  assert.ok(t.length <= 3500, String(t.length));
  assert.match(t, /… and \d+ more/);
  const tiny = renderTextMap(db, { nowMs: NOW, maxChars: 300 });
  assert.ok(tiny.length <= 300);
});

test('deterministic output', () => {
  const a = renderTextMap(learner(), { nowMs: NOW, dueChecks: 1, previousLevels: { 'ds.hash-map': 'learned' } });
  const b = renderTextMap(learner(), { nowMs: NOW, dueChecks: 1, previousLevels: { 'ds.hash-map': 'learned' } });
  assert.equal(a, b);
  assert.equal(renderHtmlMap(learner(), { nowMs: NOW }), renderHtmlMap(learner(), { nowMs: NOW }));
});

test('HTML: self-contained, escaped, no URLs, legend, size', () => {
  const db = learner();
  db.prepare("UPDATE kc SET name = '<script>alert(1)</script> & \"q\"' WHERE kc_id = 'ds.hash-map'").run();
  db.prepare("UPDATE items SET title = '<img src=x onerror=1>' WHERE slug = 'valid-anagram'").run();
  const h = renderHtmlMap(db, { nowMs: NOW, dueChecks: 2, previousLevels: {} });
  assert.ok(!h.includes('<script>alert(1)'));
  assert.ok(h.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot;'));
  assert.ok(!h.includes('<img'));
  assert.ok(!/https?:/i.test(h));
  assert.ok(!/\bsrc=|<link\b/i.test(h.replace(/&lt;img src=x/g, '')));
  for (const l of ['unseen', 'acquiring', 'learned', 'retained', 'transferable', 'fragile', 'check badge']) assert.ok(h.includes(l), l);
  assert.match(h, /prefers-color-scheme:dark/);
  assert.match(h, /class="n [^"]*fringe/);
  assert.ok(h.includes('Checks due: <strong>2</strong>'));
  assert.ok(Buffer.byteLength(h) < 200 * 1024, String(Buffer.byteLength(h)));
});
