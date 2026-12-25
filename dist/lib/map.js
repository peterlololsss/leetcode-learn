// The learner's personal map (KNOWLEDGE §5, IMPLEMENTATION §4.6). Computed only from evidence
// projections (kc_state, skill_state, learner_link) over the catalog. Two renderers over the same
// model: a compact text map for chat, and a self-contained offline HTML page. Pure reads; time is
// passed in (opts.nowMs). Masked nodes are never named anywhere.
import { DAY_MS, pj } from './util.js';

export const LEVELS = ['unseen', 'acquiring', 'learned', 'retained', 'transferable'];
const LADDERED = new Set(['skill', 'technique', 'ds', 'transform']);
const CONTENT = new Set(['modeling', 'analysis', 'impl', 'math', 'process']);
const KIND_ORDER = { skill: 0, technique: 1, ds: 2, transform: 3, modeling: 4, analysis: 5, impl: 6, math: 7, process: 8 };
const LENSES = new Set(['all', 'technique', 'ds', 'transform']);
const FRINGE_MAX = 4;
const HIDDEN_NOTE = 'while a problem is open';

// ---------------------------------------------------------------- model

/** Does a node belong to a lens? Content kinds appear only in the 'all' lens, as topics. */
function inLens(kind, lens) {
  if (lens === 'all') return true;
  if (lens === 'technique') return kind === 'skill' || kind === 'technique';
  return kind === lens;
}

/** Parse a badges column: {"trace":2} or {"trace":{"n":2,"last_ms":…}} → sorted [{form,n,lastMs}]. */
function parseBadges(text) {
  const b = pj(text, {}) || {};
  const out = [];
  for (const form of Object.keys(b).sort()) {
    const v = b[form];
    let n = 0;
    let lastMs = null;
    if (typeof v === 'number') n = v;
    else if (v && typeof v === 'object') {
      n = Number(v.n ?? v.count ?? 0);
      const l = v.last_ms ?? v.lastMs ?? null;
      lastMs = Number.isFinite(Number(l)) && l !== null ? Number(l) : null;
    }
    if (n > 0) out.push({ form, n, lastMs });
  }
  return out;
}

/** Display label of a lit node's state. Laddered at level unseen → "no level yet"; content → "lit". */
function stateOf(node) {
  if (CONTENT.has(node.kind)) return 'lit';
  return node.level;
}
const stateLabel = (s) => (s === 'unseen' ? 'no level yet' : s === undefined || s === null ? 'not started' : s);

/**
 * Load the whole map model. Deterministic for a given DB.
 * @param {import('node:sqlite').DatabaseSync} db
 */
function loadModel(db) {
  const rows = db.prepare(`
    SELECT k.rowid AS rid, k.kc_id, k.kind, k.parent_id, k.name, k.skill_id,
           pm.level, pm.fragile, pm.badges, pm.last_evidence_ms,
           ks.first_touched_ms, ss.level AS skill_level, sk.intro_rank
    FROM kc k
    JOIN v_personal_map pm ON pm.kc_id = k.kc_id
    LEFT JOIN kc_state ks ON ks.kc_id = k.kc_id
    LEFT JOIN skill_state ss ON k.kind = 'skill' AND ss.skill_id = k.skill_id
    LEFT JOIN skills sk ON k.kind = 'skill' AND sk.skill_id = k.skill_id
    ORDER BY k.rowid`).all();
  const byId = new Map();
  for (const r of rows) {
    const badges = parseBadges(r.badges);
    const lit = r.first_touched_ms !== null && r.first_touched_ms !== undefined
      || badges.length > 0
      || (r.kind === 'skill' && r.skill_level && r.skill_level !== 'unseen');
    byId.set(r.kc_id, {
      id: r.kc_id, kind: r.kind, parent: r.parent_id, name: r.name, rid: r.rid,
      level: LEVELS.includes(r.level) ? r.level : 'unseen', fragile: r.fragile === 1,
      badges, lit: Boolean(lit), introRank: r.intro_rank ?? null,
    });
  }
  // area of every node, by walking parents (cycle-safe)
  for (const n of byId.values()) {
    let cur = n;
    const seen = new Set();
    while (cur && cur.kind !== 'area' && cur.parent && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = byId.get(cur.parent);
    }
    n.area = cur && cur.kind === 'area' ? cur.id : null;
    const p = n.parent ? byId.get(n.parent) : null;
    n.skill = p && p.kind === 'skill' ? p.id : null;
  }
  const areas = [...byId.values()].filter((n) => n.kind === 'area').sort((a, b) => a.rid - b.rid);
  return { byId, areas };
}

const cmpId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const leafCmp = (a, b) => (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || cmpId(a.id, b.id);
const skillCmp = (a, b) => ((a.introRank ?? 1e9) - (b.introRank ?? 1e9)) || cmpId(a.id, b.id);

/**
 * Build the view: everything both renderers need, masking and lens already applied.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} opts see renderTextMap
 */
export function buildMapView(db, opts = {}) {
  const lens = LENSES.has(opts.lens) ? opts.lens : 'all';
  const masked = opts.maskedNodes instanceof Set ? opts.maskedNodes : new Set(opts.maskedNodes || []);
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : 0;
  const { byId, areas } = loadModel(db);
  const isMasked = (id) => masked.has(id);
  const hidden = [...byId.keys()].filter(isMasked).length;

  const visible = (n) => n.kind !== 'area' && !isMasked(n.id) && inLens(n.kind, lens);
  const areaViews = [];
  const orphan = { id: null, name: 'Other', skills: [], leaves: [], litCount: 0, unlitCount: 0, nodes: [] };
  const areaIndex = new Map();
  for (const a of areas) {
    const av = { id: a.id, name: isMasked(a.id) ? null : a.name, skills: [], leaves: [], litCount: 0, unlitCount: 0, nodes: [] };
    areaIndex.set(a.id, av);
    areaViews.push(av);
  }
  for (const n of byId.values()) {
    if (!visible(n)) continue;
    const av = areaIndex.get(n.area) || orphan;
    av.nodes.push(n);
    if (n.lit) av.litCount++; else av.unlitCount++;
  }
  if (orphan.nodes.length) areaViews.push(orphan);
  for (const av of areaViews) {
    // skills (in intro order) with their lit children; leaves of unlit or masked skills and of the
    // area itself go to the area list, without naming the unlit skill.
    const skills = av.nodes.filter((n) => n.kind === 'skill').sort(skillCmp);
    const skillSet = new Set(skills.filter((s) => s.lit).map((s) => s.id));
    av.allSkills = skills;
    av.skills = skills.filter((s) => s.lit).map((s) => ({
      node: s,
      children: av.nodes.filter((c) => c.skill === s.id && c.lit).sort(leafCmp),
    }));
    av.leaves = av.nodes.filter((c) => c.kind !== 'skill' && c.lit && !skillSet.has(c.skill)).sort(leafCmp);
  }

  // fringe: techniques ready to learn next (only lenses that show techniques)
  let fringe = [];
  let fringeTotal = 0;
  if (lens === 'all' || lens === 'technique') {
    const fr = db.prepare('SELECT kc_id FROM v_frontier').all()
      .map((r) => byId.get(r.kc_id)).filter((n) => n && !isMasked(n.id));
    const rank = (n) => (n.skill && byId.get(n.skill)?.introRank) ?? 1e9;
    fr.sort((a, b) => (rank(a) - rank(b)) || cmpId(a.id, b.id));
    fringeTotal = fr.length;
    fringe = fr.slice(0, FRINGE_MAX).map((n) => ({
      node: n,
      skillName: n.skill && !isMasked(n.skill) ? byId.get(n.skill).name : null,
    }));
  }

  // learner links
  const itemTitle = db.prepare('SELECT title FROM items WHERE slug = ?');
  const refInfo = (ref) => {
    const s = String(ref);
    if (s.startsWith('kc:')) {
      const id = s.slice(3);
      if (isMasked(id)) return { masked: true };
      const n = byId.get(id);
      return { masked: false, name: n ? n.name : 'a node no longer in the catalog' };
    }
    if (s.startsWith('item:')) {
      const r = itemTitle.get(s.slice(5));
      return { masked: false, name: r ? r.title : 'a problem no longer in the catalog' };
    }
    return { masked: false, name: 'an unknown reference' };
  };
  const links = [];
  let linksHidden = 0;
  for (const l of db.prepare('SELECT link_id, from_ref, to_ref, status, created_ms FROM learner_link ORDER BY created_ms, link_id').all()) {
    const f = refInfo(l.from_ref);
    const t = refInfo(l.to_ref);
    if (f.masked || t.masked) { linksHidden++; continue; }
    links.push({ from: f.name, to: t.name, status: l.status });
  }

  // changes since the previous snapshot
  const prev = opts.previousLevels && typeof opts.previousLevels === 'object' ? opts.previousLevels : null;
  const changes = [];
  if (prev) {
    const cur = snapshotOf(byId);
    const ids = [...new Set([...Object.keys(prev), ...Object.keys(cur)])].sort();
    for (const id of ids) {
      const n = byId.get(id);
      if (!n || isMasked(id) || n.kind === 'area' || !inLens(n.kind, lens)) continue;
      const a = prev[id] ?? null;
      const b = cur[id] ?? null;
      if (a === b) continue;
      changes.push({ node: n, from: a, to: b });
    }
  }

  return {
    lens, nowMs, hidden, linksHidden, areas: areaViews, fringe, fringeTotal, links, changes,
    dueChecks: Number.isFinite(opts.dueChecks) ? Math.max(0, Math.floor(opts.dueChecks)) : null,
  };
}

function snapshotOf(byId) {
  const out = {};
  const ids = [...byId.keys()].sort();
  for (const id of ids) {
    const n = byId.get(id);
    if (n.kind !== 'area' && n.lit) out[id] = stateOf(n);
  }
  return out;
}

/**
 * Snapshot of lit nodes for the `map_viewed` event: {kc_id: level}, keys sorted. Laddered nodes
 * carry their level ('unseen' when lit without a level yet); content kinds carry 'lit'.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {Record<string,string>}
 */
export function mapSnapshot(db) {
  return snapshotOf(loadModel(db).byId);
}

// ---------------------------------------------------------------- text

function ago(ms, nowMs) {
  const d = Math.max(0, Math.floor((nowMs - ms) / DAY_MS));
  return d === 0 ? 'today' : d === 1 ? '1 day ago' : `${d} days ago`;
}

function badgeText(badges, nowMs) {
  return badges.map((b) => `${b.form} ×${b.n}` + (b.lastMs !== null ? ` (last ${ago(b.lastMs, nowMs)})` : '')).join(', ');
}

function nodeLine(n, nowMs) {
  let s = n.name;
  if (CONTENT.has(n.kind)) s += ' — topic';
  else s += ` — ${stateLabel(n.level)}${n.fragile ? ', fragile' : ''}`;
  if (n.badges.length) s += ` · checks: ${badgeText(n.badges, nowMs)}`;
  return s;
}

function capList(lines, cap, indent) {
  if (lines.length <= cap) return lines;
  return [...lines.slice(0, cap), `${indent}… and ${lines.length - cap} more`];
}

function textWithCap(v, cap) {
  const out = [];
  out.push('Your map (from evidence only: levels come from solves; check badges are shown apart and are not levels)');
  if (v.lens !== 'all') out.push(`Lens: ${v.lens}`);
  out.push('');
  for (const a of v.areas) {
    if (!a.nodes.length) continue;
    const head = `${a.name ?? 'An area'} — ${a.litCount} lit, ${a.unlitCount} not started`;
    out.push(head);
    const body = [];
    for (const s of a.skills) {
      body.push(`  ${nodeLine(s.node, v.nowMs)}`);
      for (const c of s.children) body.push(`    ${nodeLine(c, v.nowMs)}`);
    }
    for (const c of a.leaves) body.push(`  ${nodeLine(c, v.nowMs)}`);
    out.push(...capList(body, cap, '  '));
  }
  if (v.hidden) out.push(`${v.hidden} hidden ${HIDDEN_NOTE}`);
  if (v.fringe.length) {
    out.push('');
    out.push('Ready to learn next:');
    for (const f of v.fringe) out.push(`  ${f.node.name}${f.skillName ? ` (${f.skillName})` : ''}`);
  }
  if (v.dueChecks !== null) {
    out.push('');
    out.push(`Checks due: ${v.dueChecks}`);
  }
  if (v.links.length || v.linksHidden) {
    out.push('');
    out.push('Your links:');
    out.push(...capList(v.links.map((l) => `  ${l.from} → ${l.to} (${l.status})`), cap, '  '));
    if (v.linksHidden) out.push(`  ${v.linksHidden} hidden ${HIDDEN_NOTE}`);
  }
  if (v.changes.length) {
    out.push('');
    out.push('Changed since your last view:');
    out.push(...capList(v.changes.map((c) => `  ${c.node.name}: ${stateLabel(c.from)} → ${stateLabel(c.to)}`), cap, '  '));
  }
  return out.join('\n');
}

/**
 * The text map shown in chat by session_plan(view="map").
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{maskedNodes?: Set<string>, previousLevels?: Record<string,string>, dueChecks?: number,
 *          lens?: 'all'|'technique'|'ds'|'transform', nowMs: number, maxChars?: number}} opts
 * @returns {string} at most maxChars (default 3500) characters
 */
export function renderTextMap(db, opts = {}) {
  const maxChars = Number.isFinite(opts.maxChars) && opts.maxChars > 0 ? Math.floor(opts.maxChars) : 3500;
  const v = buildMapView(db, opts);
  let text = textWithCap(v, Infinity);
  for (const cap of [30, 20, 12, 8, 5, 3, 2, 1, 0]) {
    if (text.length <= maxChars) break;
    text = textWithCap(v, cap);
  }
  if (text.length > maxChars) {
    const tail = '\n… (map truncated)';
    const cut = text.slice(0, Math.max(0, maxChars - tail.length));
    text = (cut.includes('\n') ? cut.slice(0, cut.lastIndexOf('\n')) : cut) + tail;
    if (text.length > maxChars) text = text.slice(0, maxChars);
  }
  return text;
}

// ---------------------------------------------------------------- html

/** Closed, non-simulation episodes by launch mode, or null when none ran in session (older homes: no column). */
function inSessionEvidence(db) {
  try {
    const r = db.prepare(`SELECT COUNT(*) AS total, SUM(launch_mode = 'in_session') AS in_session FROM episodes WHERE closed_ms IS NOT NULL AND simulation = 0`).get();
    return r && r.in_session ? { total: r.total, in_session: r.in_session } : null;
  } catch { return null; }
}

/** Escape a value for HTML text and attribute context. */
export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const CSS = `
:root{color-scheme:light dark;--bg:#fbfbf9;--fg:#1d1d1f;--muted:#6b6b70;--panel:#ffffff;--border:#dcdcd6;
--l-unseen:#e6e6e2;--l-acquiring:#f6d58b;--l-learned:#9fd3a0;--l-retained:#69b7d8;--l-transferable:#a58be0;--l-lit:#d9d2c4;
--fringe:#d9480f;--fragile:#c92a2a;--ink:#1d1d1f}
@media (prefers-color-scheme:dark){:root{--bg:#161618;--fg:#ececec;--muted:#a0a0a8;--panel:#202024;--border:#38383e;
--l-unseen:#2c2c31;--l-acquiring:#8a6d1e;--l-learned:#2f6e3a;--l-retained:#1f5f7d;--l-transferable:#5a43a0;--l-lit:#4a4438;
--fringe:#ff8a50;--fragile:#ff6b6b;--ink:#ececec}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:1.5rem;margin:0 0 4px}h2{font-size:1.05rem;margin:0 0 8px}
.sub{color:var(--muted);margin:0 0 16px}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0 20px}
.bar button{font:inherit;padding:4px 12px;border-radius:999px;border:1px solid var(--border);background:var(--panel);color:var(--fg);cursor:pointer}
.bar button[aria-pressed=true]{border-color:var(--fg);font-weight:600}
.legend{display:flex;flex-wrap:wrap;gap:10px 16px;font-size:.85rem;color:var(--muted);margin-bottom:20px}
.legend span{display:inline-flex;align-items:center;gap:6px}
.sw{width:14px;height:14px;border-radius:4px;display:inline-block;border:1px solid var(--border)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}
.panel{background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:14px}
.count{color:var(--muted);font-size:.85rem;font-weight:400}
.skill{margin:8px 0 2px;font-size:.8rem;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.nodes{display:flex;flex-wrap:wrap;gap:6px}
.n{display:inline-block;padding:3px 8px;border-radius:6px;font-size:.82rem;border:1px solid transparent;color:var(--ink)}
.n.unlit{color:var(--muted);opacity:.75}
.n.unseen{background:var(--l-unseen)}.n.acquiring{background:var(--l-acquiring)}.n.learned{background:var(--l-learned)}
.n.retained{background:var(--l-retained)}.n.transferable{background:var(--l-transferable)}.n.lit{background:var(--l-lit)}
.n.fragile{border:2px dashed var(--fragile)}
.n.fringe{outline:2px solid var(--fringe);outline-offset:1px}
.b{display:inline-block;margin-left:4px;padding:0 5px;border-radius:4px;font-size:.72rem;border:1px solid currentColor;opacity:.85}
.side{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-top:20px}
ul{margin:0;padding-left:18px}li{margin:2px 0}
.muted{color:var(--muted)}
[hidden]{display:none!important}
`;

const JS = `
(function(){var bs=document.querySelectorAll('[data-lens-btn]');
function inLens(k,l){if(l==='all')return true;if(l==='technique')return k==='skill'||k==='technique';return k===l;}
function apply(l){bs.forEach(function(b){b.setAttribute('aria-pressed',String(b.getAttribute('data-lens-btn')===l));});
document.querySelectorAll('[data-kind]').forEach(function(e){e.hidden=!inLens(e.getAttribute('data-kind'),l);});
document.querySelectorAll('.grid .panel').forEach(function(p){p.hidden=!p.querySelector('[data-kind]:not([hidden])');});}
bs.forEach(function(b){b.addEventListener('click',function(){apply(b.getAttribute('data-lens-btn'));});});
apply(document.body.getAttribute('data-lens')||'all');})();
`;

function chip(n, fringeIds, nowMs) {
  const cls = ['n'];
  let title;
  if (!n.lit) { cls.push('unseen', 'unlit'); title = 'not started'; }
  else if (CONTENT.has(n.kind)) { cls.push('lit'); title = 'topic (no level in v1)'; }
  else { cls.push(n.level); title = stateLabel(n.level); }
  if (n.lit && n.fragile) { cls.push('fragile'); title += ', fragile'; }
  if (fringeIds.has(n.id)) { cls.push('fringe'); title += ', ready to learn next'; }
  if (n.badges.length) title += ` · checks: ${badgeText(n.badges, nowMs)}`;
  const badges = n.badges.map((b) => `<span class="b">${escapeHtml(b.form)} ×${b.n}</span>`).join('');
  return `<span class="${cls.join(' ')}" data-kind="${escapeHtml(n.kind)}" title="${escapeHtml(title)}">${escapeHtml(n.name)}${badges}</span>`;
}

/**
 * The offline HTML map that `learnctl map` writes to $LEARN_HOME/map/index.html. One file, inline
 * CSS and JS, no network, no external URLs; light and dark color schemes. Shows unlit nodes greyed
 * (the area skeleton), never masked ones. `opts.lens` sets the initial lens.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} opts same as renderTextMap (maxChars ignored)
 * @returns {string}
 */
export function renderHtmlMap(db, opts = {}) {
  // built with lens 'all' so the page can switch lenses client-side; opts.lens is the initial lens
  const lens = LENSES.has(opts.lens) ? opts.lens : 'all';
  const v = buildMapView(db, { ...opts, lens: 'all' });
  const fringeIds = new Set(v.fringe.map((f) => f.node.id));
  const parts = [];
  parts.push('<!doctype html><html lang="en"><head><meta charset="utf-8">');
  parts.push('<meta name="viewport" content="width=device-width,initial-scale=1">');
  parts.push('<title>Your learning map</title>');
  parts.push(`<style>${CSS}</style></head><body data-lens="${escapeHtml(lens)}"><main>`);
  parts.push('<h1>Your learning map</h1>');
  if (opts.notice) parts.push(`<p><strong>${escapeHtml(opts.notice)}</strong></p>`);
  parts.push('<p class="sub">Computed only from evidence: levels come from solves; check badges are shown apart and are never levels.</p>');
  parts.push('<div class="bar" role="group" aria-label="Lens">');
  for (const [k, label] of [['all', 'All'], ['technique', 'Techniques'], ['ds', 'Data structures'], ['transform', 'Optimization moves']]) {
    parts.push(`<button type="button" data-lens-btn="${k}" aria-pressed="${k === lens}">${label}</button>`);
  }
  parts.push('</div>');
  parts.push('<div class="legend">');
  for (const l of LEVELS) parts.push(`<span><i class="sw n ${l}"></i>${l === 'unseen' ? 'unseen / not started' : l}</span>`);
  parts.push('<span><i class="sw n lit"></i>topic (no level in v1)</span>');
  parts.push('<span><i class="sw n fragile"></i>fragile</span>');
  parts.push('<span><i class="sw n fringe"></i>ready to learn next</span>');
  parts.push('<span><span class="b">trace ×2</span>check badge (not a level)</span>');
  parts.push('</div>');
  parts.push('<div class="grid">');
  for (const a of v.areas) {
    if (!a.nodes.length) continue;
    parts.push(`<section class="panel"><h2>${escapeHtml(a.name ?? 'An area')} <span class="count">${a.litCount} lit · ${a.unlitCount} not started</span></h2>`);
    const skillIds = new Set(a.allSkills.map((s) => s.id));
    const direct = a.nodes.filter((n) => n.kind !== 'skill' && !skillIds.has(n.skill)).sort(leafCmp);
    if (direct.length) parts.push(`<div class="nodes">${direct.map((n) => chip(n, fringeIds, v.nowMs)).join('')}</div>`);
    for (const s of a.allSkills) {
      const kids = a.nodes.filter((n) => n.skill === s.id).sort(leafCmp);
      parts.push(`<div class="skill">${escapeHtml(s.name)}</div><div class="nodes">${chip(s, fringeIds, v.nowMs)}${kids.map((n) => chip(n, fringeIds, v.nowMs)).join('')}</div>`);
    }
    parts.push('</section>');
  }
  parts.push('</div>');
  parts.push('<div class="side">');
  parts.push('<section class="panel"><h2>Ready to learn next</h2>');
  if (v.fringe.length) parts.push(`<ul>${v.fringe.map((f) => `<li>${escapeHtml(f.node.name)}${f.skillName ? ` <span class="muted">(${escapeHtml(f.skillName)})</span>` : ''}</li>`).join('')}</ul>`);
  else parts.push('<p class="muted">Nothing yet.</p>');
  if (v.dueChecks !== null) parts.push(`<p>Checks due: <strong>${v.dueChecks}</strong></p>`);
  if (v.hidden) parts.push(`<p class="muted">${v.hidden} hidden ${HIDDEN_NOTE}</p>`);
  parts.push('</section>');
  parts.push('<section class="panel"><h2>Your links</h2>');
  if (v.links.length) parts.push(`<ul>${v.links.map((l) => `<li>${escapeHtml(l.from)} → ${escapeHtml(l.to)} <span class="muted">(${escapeHtml(l.status)})</span></li>`).join('')}</ul>`);
  else parts.push('<p class="muted">None yet.</p>');
  if (v.linksHidden) parts.push(`<p class="muted">${v.linksHidden} hidden ${HIDDEN_NOTE}</p>`);
  parts.push('</section>');
  const inSession = inSessionEvidence(db);
  if (inSession) {
    parts.push('<section class="panel"><h2>Where the evidence came from</h2>');
    parts.push(`<p>${inSession.in_session} of ${inSession.total} episode(s) ran in learn mode inside a normal Claude Code session: enforced by hooks, with your own settings, CLAUDE.md and other plugins loaded. The rest ran in an isolated <code>learnctl study</code> session. Both count; in-session evidence is the weaker kind.</p>`);
    parts.push('</section>');
  }
  if (opts.previousLevels) {
    parts.push('<section class="panel"><h2>Changed since your last view</h2>');
    if (v.changes.length) parts.push(`<ul>${v.changes.map((c) => `<li data-kind="${escapeHtml(c.node.kind)}">${escapeHtml(c.node.name)}: ${escapeHtml(stateLabel(c.from))} → ${escapeHtml(stateLabel(c.to))}</li>`).join('')}</ul>`);
    else parts.push('<p class="muted">No changes.</p>');
    parts.push('</section>');
  }
  parts.push('</div>');
  parts.push(`</main><script>${JS}</script></body></html>`);
  return parts.join('\n');
}
