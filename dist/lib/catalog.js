// The catalog: the domain graph (KNOWLEDGE §3). Loaded from versioned JSON files into reference
// tables; never learner state. An optional audit overlay ($LEARN_HOME/catalog-audit.json) records
// what a person audited, and is part of the catalog hash.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { sha256, stableStringify, pj } from './util.js';
import { tx, setMeta } from './db.js';

export const LADDERED_KINDS = new Set(['technique', 'ds', 'transform']);
const FILES = ['kc-graph.json', 'items.json', 'check-templates.json'];
const COMMON = new Set(['id', 'kind', 'name', 'aliases', 'leak_terms', 'summary', 'parent', 'evidence_forms', 'sources', 'in_scope']);

/**
 * Read the catalog files and the audit overlay.
 * @returns {{graph, items, templates, overlay, files: Record<string,string>, version: string}}
 */
export function readCatalog(dir, overlayPath = null) {
  const files = {};
  const parsed = {};
  for (const f of FILES) {
    const text = readFileSync(path.join(dir, f), 'utf8');
    files[f] = sha256(text);
    parsed[f] = JSON.parse(text);
  }
  let overlay = null;
  if (overlayPath && existsSync(overlayPath)) {
    const text = readFileSync(overlayPath, 'utf8');
    files['catalog-audit.json'] = sha256(text);
    overlay = JSON.parse(text);
  }
  return {
    graph: parsed['kc-graph.json'],
    items: parsed['items.json'].items,
    templates: parsed['check-templates.json'],
    overlay,
    files,
    version: sha256(stableStringify(files)).slice(0, 16),
  };
}

/** Primary and secondary skills of an item, derived from its approaches (q_source approach_derived). */
export function deriveSkills(item) {
  const passing = item.approaches.filter((a) => a.passes !== false && a.passes !== 'false' && a.skill);
  const toIds = new Set((item.transforms || []).map((t) => t.to_approach));
  const primary = (passing.find((a) => toIds.has(a.id)) || passing[0])?.skill ?? null;
  const secondaries = [...new Set(passing.map((a) => a.skill))].filter((s) => s !== primary);
  return { primary, secondaries };
}

const passesText = (p) => (p === true || p === 'true' ? 'true' : p === false || p === 'false' ? 'false' : 'unknown');

/**
 * Replace the catalog tables with `cat`. Projections that reference catalog rows are cleared;
 * the caller must rebuild them from events afterwards (projector.rebuild).
 */
export function installCatalog(db, cat, { nowMs = Date.now() } = {}) {
  const ov = cat.overlay || {};
  const ovItems = ov.items || {};
  const ovEdges = new Set((ov.edges || []).map((e) => `${e.type}|${e.from}|${e.to}`));
  const ovTemplates = new Set(ov.templates || []);
  const nodes = [...(cat.graph.areas || []), ...cat.graph.nodes];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const skillOf = (n) => {
    if (n.kind === 'skill') return n.legacy_skill_id;
    const p = byId.get(n.parent);
    return p && p.kind === 'skill' ? p.legacy_skill_id : null;
  };

  tx(db, () => {
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const t of ['settings', 'sessions', 'episodes', 'ability', 'skill_state', 'cards', 'item_exposure', 'hypotheses', 'kc_state', 'learner_link', 'plan_items', 'node_evidence',
      'check_template', 'item_transform', 'approach_kc', 'item_approach', 'item_skills', 'items', 'kc_edge', 'kc', 'skills']) {
      db.exec(`DELETE FROM ${t}`);
    }
    db.prepare(`INSERT OR REPLACE INTO catalog_versions (catalog_version, loaded_at_ms, files, audited, auditor, audited_ms)
                VALUES (?, ?, ?, ?, ?, ?)`)
      .run(cat.version, nowMs, JSON.stringify(cat.files), ov.catalog_audited ? 1 : 0, ov.auditor ?? null, ov.audited_ms ?? null);

    const insSkill = db.prepare('INSERT INTO skills (skill_id, name, family, description, in_scope, intro_rank) VALUES (?, ?, ?, ?, ?, ?)');
    let rank = 0;
    for (const n of nodes) {
      if (n.kind !== 'skill') continue;
      insSkill.run(n.legacy_skill_id, n.name, n.family || 'misc', n.summary || '', n.in_scope === false ? 0 : 1, rank++);
    }
    const insKc = db.prepare(`INSERT INTO kc (kc_id, kind, parent_id, skill_id, name, aliases, leak_terms, evidence_forms, content, in_scope, catalog_version)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const order = [...nodes].sort((a, b) => ({ area: 0, skill: 1 }[a.kind] ?? 2) - ({ area: 0, skill: 1 }[b.kind] ?? 2));
    for (const n of order) {
      const content = Object.fromEntries(Object.entries(n).filter(([k]) => !COMMON.has(k)));
      content.summary = n.summary ?? null;
      const sk = n.kind === 'skill' || n.kind === 'technique' ? skillOf(n) : null;
      insKc.run(n.id, n.kind, n.parent ?? null, sk, n.name, JSON.stringify(n.aliases || {}), JSON.stringify(n.leak_terms || {}),
        JSON.stringify(n.evidence_forms || []), JSON.stringify(content), n.in_scope === false ? 0 : 1, cat.version);
    }
    const insEdge = db.prepare(`INSERT INTO kc_edge (type, from_kc, to_kc, strength, weight, discriminator, source, audited) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const e of cat.graph.edges) {
      const audited = e.audited || ovEdges.has(`${e.type}|${e.from}|${e.to}`) ? 1 : 0;
      insEdge.run(e.type, e.from, e.to, e.type === 'requires' ? (e.strength || 'soft') : null,
        e.type === 'encompasses' ? (e.weight ?? 0.5) : null, e.discriminator ?? null, e.source, audited);
    }
    const insItem = db.prepare(`INSERT INTO items (slug, title, lc_difficulty, b_rating, b_sd, b_source, title_leaks_pattern, content_leaks_pattern,
                                  leak_flag_source, pool, variant_group, surface, audited, approaches_complete, catalog_version)
                                VALUES (?, ?, ?, ?, ?, 'label_only', ?, ?, 'human', ?, ?, ?, ?, ?, ?)`);
    const insQ = db.prepare(`INSERT INTO item_skills (slug, skill_id, role, weight, q_source, audited) VALUES (?, ?, ?, ?, 'approach_derived', ?)`);
    const insAp = db.prepare(`INSERT INTO item_approach (slug, approach_id, label, time_bound, space_bound, passes, signature, skill_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const insAk = db.prepare('INSERT INTO approach_kc (slug, approach_id, kc_id, role) VALUES (?, ?, ?, ?)');
    const insXf = db.prepare('INSERT INTO item_transform (slug, kc_id, from_approach, to_approach) VALUES (?, ?, ?, ?)');
    const bLabel = { Easy: 1200, Medium: 1600, Hard: 2000 };
    for (const x of cat.items) {
      const o = ovItems[x.slug] || {};
      const audited = x.audited || o.audited ? 1 : 0;
      const complete = audited && (x.approaches_complete || o.approaches_complete) ? 1 : 0;
      insItem.run(x.slug, x.title, x.difficulty, bLabel[x.difficulty] ?? 1600, 350, x.title_leaks ? 1 : 0, x.content_leaks ? 1 : 0,
        x.pool || 'general', x.variant_group ?? null, x.surface ?? null, audited, complete, cat.version);
      for (const a of x.approaches) {
        insAp.run(x.slug, a.id, a.label || a.id, a.time ?? null, a.space ?? null, passesText(a.passes), JSON.stringify(a.signature || []), a.skill ?? null);
        for (const r of a.nodes) insAk.run(x.slug, a.id, r.id, r.role);
      }
      for (const t of x.transforms || []) insXf.run(x.slug, t.node, t.from_approach, t.to_approach);
      const { primary, secondaries } = deriveSkills(x);
      if (primary) insQ.run(x.slug, primary, 'primary', 1.0, audited);
      for (const s of secondaries) insQ.run(x.slug, s, 'secondary', 0.3, audited);
    }
    const insT = db.prepare('INSERT INTO check_template (template_id, form, kc_ids, spec, catalog_version) VALUES (?, ?, ?, ?, ?)');
    for (const t of cat.templates.templates) {
      const spec = Object.fromEntries(Object.entries(t).filter(([k]) => !['id', 'form', 'nodes'].includes(k)));
      spec.audited = Boolean(t.audited || ovTemplates.has(t.id));
      insT.run(t.id, t.form, JSON.stringify(t.nodes), JSON.stringify(spec), cat.version);
    }
    setMeta(db, 'catalog_version', cat.version);
    const bad = db.prepare('PRAGMA foreign_key_check').all();
    if (bad.length) throw new Error(`catalog foreign keys broken: ${JSON.stringify(bad.slice(0, 5))}`);
  });
  return cat.version;
}

// ---------------------------------------------------------------- queries

/** Catalog-level status: version and audit flag. */
export function catalogStatus(db) {
  return db.prepare('SELECT catalog_version, audited, auditor, audited_ms FROM catalog_versions ORDER BY loaded_at_ms DESC LIMIT 1').get() || null;
}

export function itemRow(db, slug) {
  const r = db.prepare('SELECT * FROM items WHERE slug = ?').get(slug);
  if (!r) return null;
  const q = db.prepare("SELECT skill_id FROM v_q WHERE slug = ? AND role = 'primary'").get(slug);
  return { ...r, primary_skill: q ? q.skill_id : null };
}

export function kcRow(db, id) {
  const r = db.prepare('SELECT * FROM kc WHERE kc_id = ?').get(id);
  if (!r) return null;
  return { ...r, aliases: pj(r.aliases, {}), leak_terms: pj(r.leak_terms, {}), evidence_forms: pj(r.evidence_forms, []), content: pj(r.content, {}) };
}

/** Kind of each node id. */
export function kindIndex(db) {
  return new Map(db.prepare('SELECT kc_id, kind FROM kc').all().map((r) => [r.kc_id, r.kind]));
}

/**
 * Approaches attribution may use for an item: approaches of audited items, or every approach in
 * Tier 0 simulation. Shape matches attribution.attribute().
 */
export function approachesFor(db, slug, { simulation = false } = {}) {
  const src = simulation ? 'item_approach' : 'v_item_approach_live';
  const aps = db.prepare(`SELECT * FROM ${src} WHERE slug = ? ORDER BY approach_id`).all(slug);
  const nodes = db.prepare(`SELECT ak.approach_id, ak.kc_id, ak.role, k.kind FROM approach_kc ak JOIN kc k ON k.kc_id = ak.kc_id WHERE ak.slug = ?`).all(slug);
  return aps.map((a) => {
    const mine = nodes.filter((n) => n.approach_id === a.approach_id);
    return {
      approach_id: a.approach_id,
      label: a.label,
      time_bound: a.time_bound,
      signature: pj(a.signature, []),
      passes: a.passes,
      skill_id: a.skill_id,
      core_laddered: mine.filter((n) => n.role === 'core' && LADDERED_KINDS.has(n.kind)).map((n) => n.kc_id).sort(),
      core_all: mine.filter((n) => n.role === 'core').map((n) => n.kc_id).sort(),
    };
  });
}

export function transformsFor(db, slug) {
  return db.prepare('SELECT * FROM item_transform WHERE slug = ?').all(slug);
}

/**
 * The approaches a transform out of fromApproachId leads to: its to_approach(es), and every other approach that rests
 * on a core technique the to_approach adds over the from_approach (the same faster idea in another structure, e.g. a
 * set of seen values beside a value->index map). A technique the slower approach already has (a DP table before its
 * rolling-array form) does not make a sibling.
 */
export function transformTargetsFrom(db, slug, fromApproachId) {
  const aps = approachesFor(db, slug, { simulation: true });
  const toIds = new Set(transformsFor(db, slug).filter((t) => t.from_approach === fromApproachId).map((t) => t.to_approach));
  const fromTechs = new Set(aps.find((a) => a.approach_id === fromApproachId)?.core_laddered || []);
  const techs = new Set(aps.filter((a) => toIds.has(a.approach_id)).flatMap((a) => a.core_laddered.filter((id) => id.startsWith('tech.') && !fromTechs.has(id))));
  // The transform node's own `to` technique is the faster idea too, also where the item's to_approach rests on a
  // variant of it (prefix sums per row beside the 2-D table; final check prefix-sum-2d#F1).
  for (const t of transformsFor(db, slug).filter((t) => t.from_approach === fromApproachId)) {
    const to = kcRow(db, t.kc_id)?.content?.to;
    if (typeof to === 'string' && to.startsWith('tech.') && !fromTechs.has(to)) techs.add(to);
  }
  return new Set(aps.filter((a) => a.approach_id !== fromApproachId && (toIds.has(a.approach_id) || a.core_laddered.some((id) => techs.has(id)))).map((a) => a.approach_id));
}

/** Leak terms of every node an item's approaches touch, plus its skills (for the leak detector). */
export function leakTermsForItem(db, slug) {
  const ids = new Set(db.prepare('SELECT DISTINCT kc_id FROM approach_kc WHERE slug = ?').all(slug).map((r) => r.kc_id));
  for (const r of db.prepare('SELECT skill_id FROM v_q WHERE slug = ?').all(slug)) ids.add('skill.' + r.skill_id);
  for (const id of [...ids]) {
    const p = db.prepare('SELECT parent_id FROM kc WHERE kc_id = ?').get(id);
    if (p && p.parent_id && p.parent_id.startsWith('skill.')) ids.add(p.parent_id);
  }
  const out = [];
  for (const id of [...ids].sort()) {
    const r = db.prepare('SELECT leak_terms FROM kc WHERE kc_id = ?').get(id);
    if (!r) continue;
    const lt = pj(r.leak_terms, {});
    const terms = [...(lt.en || []), ...(lt.zh || [])];
    if (terms.length) out.push({ kc_id: id, terms });
  }
  return out;
}

/** Nodes with names and aliases, for alias indexes (checks, links). */
export function aliasNodes(db) {
  return db.prepare('SELECT kc_id AS id, kind, name, aliases FROM kc WHERE in_scope = 1').all()
    .map((r) => ({ id: r.id, kind: r.kind, name: r.name, aliases: pj(r.aliases, {}) }));
}

/** Check templates in their catalog JSON shape. */
export function templates(db) {
  return db.prepare('SELECT * FROM check_template ORDER BY template_id').all()
    .map((r) => ({ id: r.template_id, form: r.form, nodes: pj(r.kc_ids, []), ...pj(r.spec, {}) }));
}

export function templateById(db, id) {
  return templates(db).find((t) => t.id === id) || null;
}
