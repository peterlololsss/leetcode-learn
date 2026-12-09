// learnctl core: a small subset of the catalog for a trial, audited by its author instead of the learner
// (research/11 §5, TRIAL.md). A core lists skills, practice items, transfer reserves, check templates and a
// rung-1 hint per item. `core show` validates it against the shipped catalog and writes the audit packet;
// `core apply` records the audit of exactly that core in the overlay, reinstalls the catalog, and sets the
// goal skills and the core's rung-1 hints. The audit is either a person's (--auditor) or, when no person can
// audit the core, its shipped model review (--model-review: catalog/cores/reviews/<id>.json), which must
// cover exactly the current packet and is recorded as no person's audit.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { CATALOG_DIR } from '../paths.js';
import { openDb, migrate } from '../db.js';
import { readCatalog, installCatalog, kcRow, approachesFor, transformsFor, templateById } from '../catalog.js';
import { targetNode, workedExamplesFor, officialHintCheck } from '../content.js';
import { instantiate } from '../checks/index.js';
import { checkCtx } from '../planner.js';
import { sha256 } from '../util.js';

export const CORES_DIR = path.join(CATALOG_DIR, 'cores');
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ALL = 1e9;

/** One core file: {id, file, sha (of the file's bytes), core}, or null if there is none. */
export function readCore(id, dir = CORES_DIR) {
  if (!ID_RE.test(String(id))) throw new Error(`bad core id ${JSON.stringify(id)}`);
  const file = path.join(dir, `${id}.json`);
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, 'utf8');
  return { id, file, sha: sha256(raw), core: JSON.parse(raw) };
}

export function listCores(dir = CORES_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => readCore(f.slice(0, -5), dir));
}

export const REVIEWS_DIR = path.join(CORES_DIR, 'reviews');

/** A core's model review record: {file, sha (of the file's bytes), review}, or null if there is none. */
export function readReview(id, dir = REVIEWS_DIR) {
  if (!ID_RE.test(String(id))) throw new Error(`bad core id ${JSON.stringify(id)}`);
  const file = path.join(dir, `${id}.json`);
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, 'utf8');
  return { file, sha: sha256(raw), review: JSON.parse(raw) };
}

/** The shipped catalog in memory, without any overlay: what the author audits. */
export function catalogDb(catalogDir = CATALOG_DIR) {
  const db = openDb(':memory:');
  migrate(db);
  const cat = readCatalog(catalogDir, null);
  installCatalog(db, cat);
  return { db, version: cat.version };
}

/**
 * Check a core against an installed catalog. Errors make `core apply` refuse; warnings are printed.
 * @returns {{errors: string[], warnings: string[], rows: object[]}} rows: one per listed item, in core order
 */
export function validateCore(db, core) {
  const errors = [];
  const warnings = [];
  const skills = new Set(db.prepare('SELECT skill_id FROM skills').all().map((r) => r.skill_id));
  const coreSkills = new Set(core.skills || []);
  if (!coreSkills.size) errors.push('the core lists no skills');
  for (const s of coreSkills) if (!skills.has(s)) errors.push(`unknown skill ${s}`);
  for (const r of db.prepare('SELECT skill_id, after_skill_id FROM skill_intro_order').all()) {
    if (coreSkills.has(r.skill_id) && !coreSkills.has(r.after_skill_id)) {
      errors.push(`${r.skill_id} is introduced only after ${r.after_skill_id}, which is not a core skill`);
    }
  }
  const itemRow = db.prepare('SELECT slug, title, lc_difficulty, pool, excluded FROM items WHERE slug = ?');
  const primary = db.prepare("SELECT skill_id FROM v_q WHERE slug = ? AND role = 'primary'");
  const hints = core.rung1_hints || {};
  const rows = [];
  const seen = new Set();
  const listed = [...(core.items || []).map((s) => [s, 'general']), ...(core.transfer_reserve || []).map((s) => [s, 'transfer_reserve'])];
  if (!(core.items || []).length) errors.push('the core lists no practice items');
  for (const [slug, pool] of listed) {
    if (seen.has(slug)) { errors.push(`${slug} is listed twice`); continue; }
    seen.add(slug);
    const it = itemRow.get(slug);
    if (!it) { errors.push(`${slug} is not in the catalog`); continue; }
    if (it.pool !== pool) errors.push(`${slug} is in pool ${it.pool}, not ${pool}`);
    if (it.excluded) errors.push(`${slug} is excluded from the catalog`);
    const skill = primary.get(slug)?.skill_id ?? null;
    if (!coreSkills.has(skill)) (pool === 'general' ? errors : warnings).push(`${slug}: primary skill ${skill} is not a core skill`);
    const node = targetNode(db, slug);
    if (!node) errors.push(`${slug}: no target technique`);
    const examples = node ? workedExamplesFor(db, slug, ALL, 'validate').length : 0;
    if (pool === 'general' && node) {
      if (examples === 0) errors.push(`${slug}: no curated worked example for ${node.kc_id} can be shown for it`);
      else if (examples === 1) warnings.push(`${slug}: only one curated worked example for ${node.kc_id} can be shown for it`);
    }
    const hint = typeof hints[slug] === 'string' ? hints[slug].trim() : '';
    if (!hint) warnings.push(`${slug}: no rung-1 hint; rung 1 falls back to LeetCode's first hint if it passes the filter`);
    else {
      const chk = officialHintCheck(db, slug, hint);
      if (!chk.ok) errors.push(`${slug}: the rung-1 hint fails the rung-1 rule (${chk.reason})`);
    }
    rows.push({ slug, pool, title: it.title, difficulty: it.lc_difficulty, skill, node, examples, hint: hint || null });
  }
  for (const s of Object.keys(hints)) if (!seen.has(s)) errors.push(`rung1_hints has ${s}, which the core does not list`);
  const coreNodes = new Set([...rows.map((r) => r.node?.kc_id).filter(Boolean), ...[...coreSkills].map((s) => `skill.${s}`)]);
  for (const id of core.templates || []) {
    const t = templateById(db, id);
    if (!t) { errors.push(`unknown check template ${id}`); continue; }
    if (!(t.nodes || []).some((n) => coreNodes.has(n))) warnings.push(`template ${id} touches no core technique or skill`);
  }
  return { errors, warnings, rows };
}

// ------------------------------------------------------------------ the audit packet

const md = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const list = (xs) => (xs && xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- (none)');

function techniqueSection(db, node, rows) {
  const c = node.content || {};
  const out = [`### ${node.name} (\`${node.kc_id}\`)`, ''];
  out.push(`- **Summary:** ${c.summary || '(none)'}`);
  out.push(`- **Invariant:** ${c.invariant || '(none)'}`);
  out.push(`- **Subgoals (rung 3, and the labels in every worked example):** ${(c.subgoals || []).map((s, i) => `${i + 1}. ${s}`).join('  ')}`);
  out.push(`- **Cues:** ${(c.cues || []).join('; ') || '(none)'}`);
  out.push(`- **Fails when:** ${(c.fails_when || []).join('; ') || '(none)'}`);
  out.push(`- **Complexity:** ${c.complexity ? `${c.complexity.time} time, ${c.complexity.space} space` : '(none)'}`);
  out.push(`- **Misconceptions:** ${(c.misconceptions || []).map((m) => `${m.text} (shows as: ${m.shows_as})`).join('; ') || '(none)'}`);
  out.push(`- **Leak terms (en / zh):** ${(node.leak_terms?.en || []).join(', ') || '-'} / ${(node.leak_terms?.zh || []).join('、') || '-'}`);
  out.push('');
  out.push('**Items that target it**', '');
  out.push('| Item | Difficulty | Pool | Worked examples it can be shown |', '|---|---|---|---|');
  for (const r of rows) out.push(`| ${md(r.title)} (\`${r.slug}\`) | ${r.difficulty} | ${r.pool === 'general' ? 'practice' : 'transfer reserve'} | ${r.examples} |`);
  out.push('');
  const wes = c.worked_examples || [];
  out.push(`**Curated worked examples (${wes.length})**`, '');
  if (!wes.length) out.push('None. An e0 = 4 entry scaffold falls back to the subgoal skeleton, and rung 4 offers the skeleton again.', '');
  for (const e of wes) {
    out.push(`#### ${e.id}: ${e.title} (\`${e.slug}\`)`, '');
    out.push(`- **Statement (own words):** ${e.statement}`);
    out.push(`- **Example:** ${e.example}`);
    out.push(`- **Complexity:** ${e.complexity}`);
    out.push(`- **Invariant here:** ${e.invariant_here}`);
    if (e.not_for?.length) out.push(`- **Never shown for:** ${e.not_for.map((s) => `\`${s}\``).join(', ')}`);
    if (e.review_note) out.push(`- **Review note:** ${e.review_note}`);
    out.push('', '```python', e.code.replace(/\n+$/, ''), '```', '');
  }
  return out.join('\n');
}

function itemSection(db, r) {
  const out = [`#### ${r.title} (\`${r.slug}\`), ${r.difficulty}, ${r.pool === 'general' ? 'practice' : 'transfer reserve'}`, ''];
  out.push(`- **Rung-1 hint:** ${r.hint || "(none: LeetCode's first hint if it passes the filter, else a fixed prompt)"}`);
  const xf = transformsFor(db, r.slug);
  if (xf.length) out.push(`- **Transforms:** ${xf.map((t) => `${t.kc_id} (${t.from_approach} → ${t.to_approach})`).join('; ')}`);
  out.push('', '| Approach | Label | Time | Passes | Core nodes | Signature |', '|---|---|---|---|---|---|');
  for (const a of approachesFor(db, r.slug, { simulation: true })) {
    out.push(`| ${a.approach_id} | ${md(a.label)} | ${md(a.time_bound)} | ${a.passes} | ${a.core_all.join(', ') || '-'} | ${a.signature.join(', ') || '(empty)'} |`);
  }
  out.push('');
  return out.join('\n');
}

/** The check references' contracts ({id: contract}), from the shipped check-templates.json. */
export function referenceContracts(catalogDir = CATALOG_DIR) {
  return Object.fromEntries((readCatalog(catalogDir, null).templates.references || []).map((r) => [r.id, r.contract]));
}

/** The author's audit packet as Markdown: everything the core shows a learner, except the problem statements. */
export function corePacket(db, rec, v, { catalogVersion, nowMs = Date.now(), contracts = referenceContracts(), review = null } = {}) {
  const { core } = rec;
  const out = [`# Audit packet: ${core.title}`, ''];
  out.push(`Core \`${rec.id}\`, file sha256 \`${rec.sha.slice(0, 16)}…\`; shipped catalog \`${String(catalogVersion).slice(0, 16)}…\`; written ${new Date(nowMs).toISOString()}.`, '');
  out.push('You audit this as the **author**, not as the learner: the person who will study with this core should not read the worked examples and hints in advance. If you are both, ask someone else to audit it, or accept that your first attempts will not be cold.', '');
  out.push(`If no person can audit it, apply the core's model review instead (\`core apply --id ${rec.id} --model-review\`). That records that no person audited the core, and it works only while the review covers exactly this packet.`, '');
  out.push('## What to check', '');
  out.push(list([
    'Each item: its approaches are right, each signature matches how a correct solution is written, and the target technique (the section it sits in) is the one you want taught.',
    'Each technique: the invariant, the subgoal labels, the cues and the misconceptions are right.',
    'Each worked example: the code is correct (all were tested against brute force), its subgoal comments fit, and it does not solve an item it may be shown for. `not_for` lists the items it is hidden from; review notes say where the fit is loose.',
    'Each rung-1 hint names an aspect of the problem, not the technique, a step, or the complexity.',
    'Each check template: the prompt and its graded key are right.',
  ]), '');
  out.push(`When every row is right, record the audit (it marks only this core's items, reserves and templates; the previous overlay is backed up):`, '');
  out.push('```bash', `node dist/learnctl.js core apply --id ${rec.id} --auditor "<your name>"`, '```', '');
  out.push(`Add \`--complete\` only if you also checked that every accepted solution of each item uses one of its listed approaches.`, '');

  out.push('## Validation', '');
  out.push(v.errors.length ? `**${v.errors.length} error(s): \`core apply\` refuses this core.**` : 'No errors.', '');
  if (v.errors.length) out.push(list(v.errors), '');
  out.push(`${v.warnings.length} warning(s).`, '');
  if (v.warnings.length) out.push(list(v.warnings), '');

  const practice = v.rows.filter((r) => r.pool === 'general');
  const reserve = v.rows.filter((r) => r.pool !== 'general');
  const techs = new Map();
  for (const r of v.rows) if (r.node) { if (!techs.has(r.node.kc_id)) techs.set(r.node.kc_id, { node: r.node, rows: [] }); techs.get(r.node.kc_id).rows.push(r); }
  const nEx = [...techs.values()].reduce((n, t) => n + (t.node.content?.worked_examples || []).length, 0);
  out.push('## Summary', '');
  out.push('| Skills | Practice items | Transfer reserves | Techniques | Worked examples | Check templates | Rung-1 hints |', '|---|---|---|---|---|---|---|');
  out.push(`| ${(core.skills || []).join(', ')} | ${practice.length} | ${reserve.length} | ${techs.size} | ${nEx} | ${(core.templates || []).length} | ${v.rows.filter((r) => r.hint).length} |`, '');

  out.push('## Techniques, worked examples and items', '');
  const bySkill = new Map();
  for (const t of techs.values()) {
    const sk = t.node.parent_id?.replace(/^skill\./, '') || '(none)';
    if (!bySkill.has(sk)) bySkill.set(sk, []);
    bySkill.get(sk).push(t);
  }
  for (const sk of [...(core.skills || []), ...[...bySkill.keys()].filter((s) => !(core.skills || []).includes(s))]) {
    if (!bySkill.has(sk)) continue;
    out.push(`## Skill: ${sk}`, '');
    for (const t of bySkill.get(sk)) {
      out.push(techniqueSection(db, t.node, t.rows), '');
      out.push('**Item details**', '');
      for (const r of t.rows) out.push(itemSection(db, r));
    }
  }

  out.push('## Check templates', '');
  out.push('Code grades each check against a reference in `dist/lib/checks/refs.js`. One instance per template is shown, from seed 1; learners get other seeds.', '');
  const cctx = checkCtx(db);
  for (const id of core.templates || []) {
    const t = templateById(db, id);
    if (!t) continue;
    const ref = t.grader?.reference || '?';
    out.push(`### ${t.id} (${t.form})`, '');
    out.push(`- **Nodes:** ${(t.nodes || []).join(', ')}`);
    out.push(`- **Graded by:** ${t.grader?.kind || '?'} against \`${ref}\`: ${contracts[ref] || '(no contract recorded)'}`);
    out.push(`- **Time box:** ${t.time_box_s ?? '?'} s`, '');
    let inst = null;
    try { inst = instantiate(t, 1, cctx); } catch (e) { out.push(`The template does not instantiate: ${e.message}`, ''); }
    if (inst) {
      out.push('**Example instance (seed 1), as the learner sees it:**', '', String(inst.prompt).trim(), '');
      out.push(`**Graded key:** ${inst.display_key}`, '');
    }
  }
  out.push('## Attestation', '');
  out.push(`\`core apply --auditor NAME\` records: "${attestation(rec)}"`, '');
  out.push(`\`core apply --model-review\` records instead: "${modelReviewStatement(rec)}"`, '');
  if (review) out.push(reviewSection(rec, review), '');
  return out.join('\n');
}

export const attestation = (rec) => `I reviewed every item, technique, worked example, rung-1 hint and check template of core ${rec.id} (sha256 ${rec.sha.slice(0, 16)}) in its audit packet, as its author, and found them right.`;

export const modelReviewStatement = (rec) => `No person audited core ${rec.id} (sha256 ${rec.sha.slice(0, 16)}). Models reviewed every row of its audit packet; the review is recorded in catalog/cores/reviews/${rec.id}.json.`;

/**
 * The digest of what a packet shows: the packet rendered without its timestamp, catalog version and review
 * section. A review or an audit covers a packet; any change to a row it shows changes the digest.
 */
export function packetDigest(db, rec, v, { contracts = referenceContracts() } = {}) {
  return sha256(corePacket(db, rec, v, { catalogVersion: '-', nowMs: 0, contracts }));
}

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Whether a model review record may stand in for a person's audit of this core: it names the core, says no
 * person audited it, names its reviewers, and covers exactly the current core file and packet.
 * @returns {{ok: boolean, problems: string[]}}
 */
export function reviewStatus(rec, rv, digest) {
  const problems = [];
  const r = rv?.review;
  if (!r || typeof r !== 'object') return { ok: false, problems: [`no model review record for core ${rec.id} (catalog/cores/reviews/${rec.id}.json)`] };
  if (r.core !== rec.id) problems.push(`the record is for core ${JSON.stringify(r.core)}, not ${rec.id}`);
  if (r.kind !== 'model_review') problems.push('kind must be "model_review"');
  if (r.human_audit !== false) problems.push('human_audit must be false: a model review is no person\'s audit');
  if (!Array.isArray(r.reviewers) || !r.reviewers.length || r.reviewers.some((x) => !x || !x.role || !x.model)) problems.push('reviewers must list each reviewer\'s role and model');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.reviewed_on || ''))) problems.push('reviewed_on must be a date (YYYY-MM-DD)');
  if (!HEX64.test(String(r.core_sha256 || ''))) problems.push('core_sha256 must be a sha256');
  else if (r.core_sha256 !== rec.sha) problems.push(`the core file changed since the review (now ${rec.sha.slice(0, 12)}…, reviewed ${r.core_sha256.slice(0, 12)}…)`);
  if (!HEX64.test(String(r.packet_sha256 || ''))) problems.push('packet_sha256 must be a sha256');
  else if (r.packet_sha256 !== digest) problems.push(`a row the packet shows changed since the review (packet now ${digest.slice(0, 12)}…, reviewed ${r.packet_sha256.slice(0, 12)}…)`);
  return { ok: problems.length === 0, problems };
}

const reviewersText = (r) => (r.reviewers || []).map((x) => `${x.model} (${x.role})`).join(', ');

function reviewSection(rec, { rv, status }) {
  const r = rv.review;
  const out = ['## Model review', ''];
  out.push(status.ok ? `The model review in \`catalog/cores/reviews/${rec.id}.json\` covers exactly this packet.` : `**The model review in \`catalog/cores/reviews/${rec.id}.json\` does not cover this packet:** ${status.problems.join('; ')}.`, '');
  out.push(list([
    `**Reviewed on:** ${r.reviewed_on}`,
    `**Reviewers:** ${reviewersText(r)}`,
    ...(Array.isArray(r.authors) && r.authors.length ? [`**Written by:** ${r.authors.map((x) => `${x.model} (${x.role})`).join(', ')}`] : []),
    ...(Array.isArray(r.checks) && r.checks.length ? [`**Checks:** ${r.checks.join('; ')}`] : []),
    ...(r.findings ? [`**Findings:** ${Object.entries(r.findings).filter(([, x]) => typeof x === 'number').map(([k, x]) => `${k.replace(/_/g, ' ')} ${x}`).join(', ')}`] : []),
    ...(Array.isArray(r.limits) && r.limits.length ? [`**Limits:** ${r.limits.join('; ')}`] : []),
  ]));
  return out.join('\n');
}

/**
 * The overlay after the audit of a core: exactly the core's items and reserves and its templates are audited, the
 * catalog flag is set, and `core` records what was attested and the digest of the packet it covers. Edge marks
 * are kept. With `review` (a model review record, for a core no person audited), the auditor names the reviewing
 * models and says no person audited it, and approaches are never marked complete.
 */
export function coreOverlay(prev, rec, { auditor = null, nowMs, complete = false, review = null, packetSha = null }) {
  const { core } = rec;
  const humanAudit = !review;
  const done = humanAudit && Boolean(complete);
  const who = humanAudit ? auditor : `model review: ${reviewersText(review.review)}; no person audited it`;
  const items = {};
  for (const s of [...core.items, ...(core.transfer_reserve || [])]) items[s] = { audited: true, approaches_complete: done };
  return {
    auditor: who,
    audited_ms: nowMs,
    catalog_audited: true,
    items,
    edges: Array.isArray(prev?.edges) ? prev.edges : [],
    templates: [...new Set(core.templates || [])].sort(),
    core: {
      id: rec.id, sha256: rec.sha, packet_sha256: packetSha, human_audit: humanAudit, auditor: who, audited_ms: nowMs, approaches_complete: done,
      ...(review ? { review: { file: `catalog/cores/reviews/${rec.id}.json`, sha256: review.sha, reviewed_on: review.review.reviewed_on, reviewers: review.review.reviewers } } : {}),
      items: core.items.length, transfer_reserve: (core.transfer_reserve || []).length, templates: (core.templates || []).length,
      statement: humanAudit ? attestation(rec) : modelReviewStatement(rec),
    },
  };
}

/** The settings a core sets (settings_changed events, in this order). */
export function coreSettings(rec, { humanAudit = true, packetSha = null } = {}) {
  const { core } = rec;
  return [
    ['goal_skills', [...core.skills]],
    ['rung1_hints', Object.fromEntries(Object.entries(core.rung1_hints || {}).map(([k, v]) => [k, String(v).trim()]))],
    ['core', { id: rec.id, sha256: rec.sha, human_audit: humanAudit, ...(packetSha ? { packet_sha256: packetSha } : {}) }],
  ];
}
