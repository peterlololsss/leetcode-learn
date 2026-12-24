// learnctl core: a small subset of the catalog that models wrote and models reviewed (research/11 §5, TRIAL.md).
// A core lists skills, practice items, transfer reserves, check templates and a rung-1 hint per item. Its review
// record (catalog/cores/reviews/<id>.json) pins the digest of its content rows (packetRows); at catalog install,
// reviewCoverage marks the rows of every core whose record verifies as reviewed. `core show` validates a core and
// writes its review packet (for reviewers and maintainers, never the learner); `core use` records which core the
// learner studies (goal skills, rung-1 hints).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { CATALOG_DIR } from '../paths.js';
import { openDb, migrate } from '../db.js';
import { readCatalog, installCatalog, catalogStatus, kcRow, approachesFor, transformsFor, templateById } from '../catalog.js';
import { targetNode, workedExamplesFor, officialHintCheck } from '../content.js';
import { instantiate } from '../checks/index.js';
import { checkCtx } from '../planner.js';
import { sha256, pj } from '../util.js';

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

/** The shipped catalog in memory, with nothing marked reviewed: what a review checks. */
export function catalogDb(catalogDir = CATALOG_DIR) {
  const db = openDb(':memory:');
  migrate(db);
  const cat = readCatalog(catalogDir);
  installCatalog(db, cat);
  return { db, version: cat.version };
}

const coverageCache = new Map();

/**
 * Which shipped rows a model review covers: for every core in <catalogDir>/cores whose record verifies against the
 * core file and its content rows (and which validates without errors), its items, reserves and templates.
 * Cached per catalog version.
 * @returns {{cores: string[], items: Set<string>, templates: Set<string>, edges: Set<string>, problems: Record<string,string[]>}}
 */
export function reviewCoverage(catalogDir = CATALOG_DIR) {
  const version = readCatalog(catalogDir).version;
  const key = `${catalogDir}|${version}`;
  if (coverageCache.has(key)) return coverageCache.get(key);
  const out = { cores: [], items: new Set(), templates: new Set(), edges: new Set(), problems: {} };
  const coresDir = path.join(catalogDir, 'cores');
  const cores = listCores(coresDir);
  if (cores.length) {
    const { db } = catalogDb(catalogDir);
    try {
      for (const rec of cores) {
        const v = validateCore(db, rec.core);
        const rv = readReview(rec.id, path.join(coresDir, 'reviews'));
        const st = v.errors.length ? { ok: false, problems: v.errors } : reviewStatus(rec, rv, rowsDigest(db, rec, v, { contracts: referenceContracts(catalogDir) }));
        if (!st.ok) { out.problems[rec.id] = st.problems; continue; }
        out.cores.push(rec.id);
        for (const slug of [...(rec.core.items || []), ...(rec.core.transfer_reserve || [])]) out.items.add(slug);
        for (const id of rec.core.templates || []) out.templates.add(id);
      }
    } finally { db.close(); }
  }
  coverageCache.set(key, out);
  return out;
}

/** The shipped catalog with its review coverage, ready for installCatalog. */
export function loadCatalog(catalogDir = CATALOG_DIR) {
  return { ...readCatalog(catalogDir), coverage: reviewCoverage(catalogDir) };
}

/**
 * Check a core against an installed catalog. Errors make `core use` refuse and leave the core uncovered; warnings are printed.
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

// ------------------------------------------------------------------ the review packet

const md = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const list = (xs) => (xs && xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- (none)');

/**
 * Everything the packet shows that a review checks, as plain data: the core's techniques (content, leak terms,
 * curated worked examples), its items (rung-1 hint, transforms, approaches) and its check templates (an instance
 * from seed 1, graded key, contract). The packet's content sections render from this object alone, and
 * rowsDigest hashes it, so a review covers exactly these values (test: core/review.test.js).
 */
export function packetRows(db, rec, v, { contracts = referenceContracts() } = {}) {
  const { core } = rec;
  const techs = new Map();
  for (const r of v.rows) if (r.node) { if (!techs.has(r.node.kc_id)) techs.set(r.node.kc_id, { node: r.node, rows: [] }); techs.get(r.node.kc_id).rows.push(r); }
  const bySkill = new Map();
  for (const t of techs.values()) {
    const sk = t.node.parent_id?.replace(/^skill\./, '') || '(none)';
    if (!bySkill.has(sk)) bySkill.set(sk, []);
    bySkill.get(sk).push(t);
  }
  const order = [...(core.skills || []), ...[...bySkill.keys()].filter((s) => !(core.skills || []).includes(s))].filter((s) => bySkill.has(s));
  const technique = ({ node, rows }) => {
    const c = node.content || {};
    return {
      kc_id: node.kc_id, name: node.name,
      summary: c.summary ?? null, invariant: c.invariant ?? null, subgoals: c.subgoals || [], cues: c.cues || [], fails_when: c.fails_when || [],
      complexity: c.complexity ? { time: c.complexity.time, space: c.complexity.space } : null,
      misconceptions: (c.misconceptions || []).map((m) => ({ text: m.text, shows_as: m.shows_as })),
      leak_terms: { en: node.leak_terms?.en || [], zh: node.leak_terms?.zh || [] },
      items: rows.map((r) => ({ slug: r.slug, title: r.title, difficulty: r.difficulty, pool: r.pool, examples: r.examples })),
      worked_examples: (c.worked_examples || []).map((e) => ({ id: e.id, title: e.title, slug: e.slug, statement: e.statement, example: e.example, complexity: e.complexity,
        invariant_here: e.invariant_here, not_for: e.not_for || [], review_note: e.review_note ?? null, code: e.code })),
      item_details: rows.map((r) => ({
        slug: r.slug, title: r.title, difficulty: r.difficulty, pool: r.pool, hint: r.hint || null,
        transforms: transformsFor(db, r.slug).map((t) => ({ kc_id: t.kc_id, from_approach: t.from_approach, to_approach: t.to_approach })),
        approaches: approachesFor(db, r.slug, { simulation: true }).map((a) => ({ approach_id: a.approach_id, label: a.label, time_bound: a.time_bound,
          passes: a.passes, core_all: a.core_all, signature: a.signature })),
      })),
    };
  };
  const cctx = checkCtx(db);
  const templates = [];
  for (const id of core.templates || []) {
    const t = templateById(db, id);
    if (!t) continue;
    const ref = t.grader?.reference || '?';
    let instance;
    try { const inst = instantiate(t, 1, cctx); instance = { prompt: String(inst.prompt).trim(), display_key: inst.display_key }; } catch (e) { instance = { error: e.message }; }
    templates.push({ id: t.id, form: t.form, nodes: t.nodes || [], grader_kind: t.grader?.kind || '?', reference: ref, contract: contracts[ref] || null, time_box_s: t.time_box_s ?? null, instance });
  }
  return { core: rec.id, skills: order.map((sk) => ({ skill: sk, techniques: bySkill.get(sk).map(technique) })), templates };
}

/** Canonical JSON (sorted keys) of a value. */
function stable(x) {
  if (Array.isArray(x)) return `[${x.map(stable).join(',')}]`;
  if (x && typeof x === 'object') return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${stable(x[k])}`).join(',')}}`;
  return JSON.stringify(x ?? null);
}

/** The digest a review pins: sha256 of the canonical JSON of packetRows. Prose around the rows is not covered. */
export function rowsDigest(db, rec, v, opts = {}) {
  return sha256(stable(packetRows(db, rec, v, opts)));
}

function techniqueSection(t) {
  const out = [`### ${t.name} (\`${t.kc_id}\`)`, ''];
  out.push(`- **Summary:** ${t.summary || '(none)'}`);
  out.push(`- **Invariant:** ${t.invariant || '(none)'}`);
  out.push(`- **Subgoals (rung 3, and the labels in every worked example):** ${t.subgoals.map((s, i) => `${i + 1}. ${s}`).join('  ')}`);
  out.push(`- **Cues:** ${t.cues.join('; ') || '(none)'}`);
  out.push(`- **Fails when:** ${t.fails_when.join('; ') || '(none)'}`);
  out.push(`- **Complexity:** ${t.complexity ? `${t.complexity.time} time, ${t.complexity.space} space` : '(none)'}`);
  out.push(`- **Misconceptions:** ${t.misconceptions.map((m) => `${m.text} (shows as: ${m.shows_as})`).join('; ') || '(none)'}`);
  out.push(`- **Leak terms (en / zh):** ${t.leak_terms.en.join(', ') || '-'} / ${t.leak_terms.zh.join('、') || '-'}`);
  out.push('');
  out.push('**Items that target it**', '');
  out.push('| Item | Difficulty | Pool | Worked examples it can be shown |', '|---|---|---|---|');
  for (const r of t.items) out.push(`| ${md(r.title)} (\`${r.slug}\`) | ${r.difficulty} | ${r.pool === 'general' ? 'practice' : 'transfer reserve'} | ${r.examples} |`);
  out.push('');
  const wes = t.worked_examples;
  out.push(`**Curated worked examples (${wes.length})**`, '');
  if (!wes.length) out.push('None. An e0 = 4 entry scaffold falls back to the subgoal skeleton, and rung 4 offers the skeleton again.', '');
  for (const e of wes) {
    out.push(`#### ${e.id}: ${e.title} (\`${e.slug}\`)`, '');
    out.push(`- **Statement (own words):** ${e.statement}`);
    out.push(`- **Example:** ${e.example}`);
    out.push(`- **Complexity:** ${e.complexity}`);
    out.push(`- **Invariant here:** ${e.invariant_here}`);
    if (e.not_for.length) out.push(`- **Never shown for:** ${e.not_for.map((s) => `\`${s}\``).join(', ')}`);
    if (e.review_note) out.push(`- **Review note:** ${e.review_note}`);
    out.push('', '```python', e.code.replace(/\n+$/, ''), '```', '');
  }
  return out.join('\n');
}

function itemSection(r) {
  const out = [`#### ${r.title} (\`${r.slug}\`), ${r.difficulty}, ${r.pool === 'general' ? 'practice' : 'transfer reserve'}`, ''];
  out.push(`- **Rung-1 hint:** ${r.hint || "(none: LeetCode's first hint if it passes the filter, else a fixed prompt)"}`);
  if (r.transforms.length) out.push(`- **Transforms:** ${r.transforms.map((t) => `${t.kc_id} (${t.from_approach} → ${t.to_approach})`).join('; ')}`);
  out.push('', '| Approach | Label | Time | Passes | Core nodes | Signature |', '|---|---|---|---|---|---|');
  for (const a of r.approaches) {
    out.push(`| ${a.approach_id} | ${md(a.label)} | ${md(a.time_bound)} | ${a.passes} | ${a.core_all.join(', ') || '-'} | ${a.signature.join(', ') || '(empty)'} |`);
  }
  out.push('');
  return out.join('\n');
}

/** The packet's content sections, rendered from packetRows alone (what a review covers). */
export function renderRows(rows) {
  const out = [];
  out.push('## Techniques, worked examples and items', '');
  for (const sk of rows.skills) {
    out.push(`## Skill: ${sk.skill}`, '');
    for (const t of sk.techniques) {
      out.push(techniqueSection(t), '');
      out.push('**Item details**', '');
      for (const r of t.item_details) out.push(itemSection(r));
    }
  }

  out.push('## Check templates', '');
  out.push('Code grades each check against a reference in `dist/lib/checks/refs.js`. One instance per template is shown, from seed 1; learners get other seeds.', '');
  for (const t of rows.templates) {
    out.push(`### ${t.id} (${t.form})`, '');
    out.push(`- **Nodes:** ${t.nodes.join(', ')}`);
    out.push(`- **Graded by:** ${t.grader_kind} against \`${t.reference}\`: ${t.contract || '(no contract recorded)'}`);
    out.push(`- **Time box:** ${t.time_box_s ?? '?'} s`, '');
    if (t.instance.error) out.push(`The template does not instantiate: ${t.instance.error}`, '');
    else {
      out.push('**Example instance (seed 1), as the learner sees it:**', '', t.instance.prompt, '');
      out.push(`**Graded key:** ${t.instance.display_key}`, '');
    }
  }
  return out.join('\n');
}

/** The check references' contracts ({id: contract}), from the shipped check-templates.json. */
export function referenceContracts(catalogDir = CATALOG_DIR) {
  return Object.fromEntries((readCatalog(catalogDir).templates.references || []).map((r) => [r.id, r.contract]));
}

/** The review packet as Markdown: everything the core shows a learner, except the problem statements. For reviewers and maintainers; the learner must not read it. */
export function corePacket(db, rec, v, { catalogVersion, nowMs = Date.now(), contracts = referenceContracts(), review = null } = {}) {
  const { core } = rec;
  const out = [`# Review packet: ${core.title}`, ''];
  out.push(`Core \`${rec.id}\`, file sha256 \`${rec.sha.slice(0, 16)}…\`; shipped catalog \`${String(catalogVersion).slice(0, 16)}…\`; written ${new Date(nowMs).toISOString()}.`, '');
  out.push('This packet is for the models that review the core and for maintainers. The learner who studies with the core must not read it: it holds every worked example and hint.', '');
  out.push(`A review covers the content rows below (their digest, \`rows_sha256\`, is pinned in \`catalog/cores/reviews/${rec.id}.json\`). Any change to a row needs a new review before learners get it.`, '');
  out.push('## What a review checks', '');
  out.push(list([
    'Each item: its approaches are right, each signature matches how a correct solution is written, and the target technique (the section it sits in) is the one to teach.',
    'Each technique: the invariant, the subgoal labels, the cues and the misconceptions are right.',
    'Each worked example: the code is correct (tested against brute force), its subgoal comments fit, and it does not solve an item it may be shown for. `not_for` lists the items it is hidden from; review notes say where the fit is loose.',
    'Each rung-1 hint names an aspect of the problem, not the technique, a step, or the complexity.',
    'Each check template: the prompt and its graded key are right.',
  ]), '');

  out.push('## Validation', '');
  out.push(v.errors.length ? `**${v.errors.length} error(s): \`core use\` refuses this core.**` : 'No errors.', '');
  if (v.errors.length) out.push(list(v.errors), '');
  out.push(`${v.warnings.length} warning(s).`, '');
  if (v.warnings.length) out.push(list(v.warnings), '');

  const rows = packetRows(db, rec, v, { contracts });
  const practice = v.rows.filter((r) => r.pool === 'general');
  const reserve = v.rows.filter((r) => r.pool !== 'general');
  const techList = rows.skills.flatMap((s) => s.techniques);
  const nEx = techList.reduce((n, t) => n + t.worked_examples.length, 0);
  out.push('## Summary', '');
  out.push('| Skills | Practice items | Transfer reserves | Techniques | Worked examples | Check templates | Rung-1 hints |', '|---|---|---|---|---|---|---|');
  out.push(`| ${(core.skills || []).join(', ')} | ${practice.length} | ${reserve.length} | ${techList.length} | ${nEx} | ${(core.templates || []).length} | ${v.rows.filter((r) => r.hint).length} |`, '');

  out.push(renderRows(rows));
  if (review) out.push(reviewSection(rec, review), '');
  return out.join('\n');
}

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Whether a model review record covers this core: it names the core and its reviewers, and pins exactly the current
 * core file and content rows (`digest` is rowsDigest).
 * @returns {{ok: boolean, problems: string[]}}
 */
export function reviewStatus(rec, rv, digest) {
  const problems = [];
  const r = rv?.review;
  if (!r || typeof r !== 'object') return { ok: false, problems: [`no model review record for core ${rec.id} (catalog/cores/reviews/${rec.id}.json)`] };
  if (r.core !== rec.id) problems.push(`the record is for core ${JSON.stringify(r.core)}, not ${rec.id}`);
  if (r.kind !== 'model_review') problems.push('kind must be "model_review"');
  if (!Array.isArray(r.reviewers) || !r.reviewers.length || r.reviewers.some((x) => !x || !x.role || !x.model)) problems.push('reviewers must list each reviewer\'s role and model');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.reviewed_on || ''))) problems.push('reviewed_on must be a date (YYYY-MM-DD)');
  if (!HEX64.test(String(r.core_sha256 || ''))) problems.push('core_sha256 must be a sha256');
  else if (r.core_sha256 !== rec.sha) problems.push(`the core file changed since the review (now ${rec.sha.slice(0, 12)}…, reviewed ${r.core_sha256.slice(0, 12)}…)`);
  if (!HEX64.test(String(r.rows_sha256 || ''))) problems.push('rows_sha256 must be a sha256');
  else if (r.rows_sha256 !== digest) problems.push(`a row the review covers changed since the review (rows now ${digest.slice(0, 12)}…, reviewed ${r.rows_sha256.slice(0, 12)}…)`);
  return { ok: problems.length === 0, problems };
}

const reviewersText = (r) => (r.reviewers || []).map((x) => `${x.model} (${x.role})`).join(', ');

function reviewSection(rec, { rv, status }) {
  const r = rv.review;
  const out = ['## Model review', ''];
  out.push(status.ok ? `The model review in \`catalog/cores/reviews/${rec.id}.json\` covers these content rows.` : `**The model review in \`catalog/cores/reviews/${rec.id}.json\` does not cover these content rows:** ${status.problems.join('; ')}.`, '');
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
 * Why learnctl study and learn mode may not use the chosen core outside Tier 0 simulation, or null when they may:
 * a core is chosen, its file is the one chosen, the installed catalog is the shipped one, and the core's model
 * review covers its rows (catalog install computed that).
 */
export function coreProblem(db, { catalogDir = CATALOG_DIR } = {}) {
  const core = pj(db.prepare("SELECT value FROM settings WHERE key = 'core'").get()?.value, null);
  if (!core) return 'no core is chosen; learnctl core list shows the shipped cores and learnctl core use --id CORE chooses one';
  const rec = readCore(core.id, path.join(catalogDir, 'cores'));
  if (!rec) return `core ${core.id} is chosen, but catalog/cores/${core.id}.json is missing`;
  const st = catalogStatus(db);
  if (!st || st.catalog_version !== readCatalog(catalogDir).version) return 'the installed catalog is not the shipped one; the next learn start or learnctl study installs it';
  if (!st.reviewed_cores.includes(core.id)) return `core ${core.id}'s model review does not cover its current rows (learnctl core list says why)`;
  if (rec.sha !== core.sha256) return `core ${core.id} changed since it was chosen; the next learn start or learnctl study goes on with the new one`;
  return null;
}

/** The settings `core use` records (settings_changed events, in this order). */
export function coreSettings(rec) {
  const { core } = rec;
  return [
    ['goal_skills', [...core.skills]],
    ['rung1_hints', Object.fromEntries(Object.entries(core.rung1_hints || {}).map(([k, v]) => [k, String(v).trim()]))],
    ['core', { id: rec.id, sha256: rec.sha }],
  ];
}
