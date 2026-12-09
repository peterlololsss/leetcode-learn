// Approach attribution (KNOWLEDGE §4.1, IMPLEMENTATION §4.1): which catalog approach a submitted file
// uses, decided from the code alone, and what that credits. `extractFeatures` runs the Python
// extractor (dist/attrib/features.py) as a subprocess; it parses the learner's code and never runs it.
// `attribute` is pure.
import { spawn } from 'node:child_process';
import { accessSync, statSync, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The code features a catalog signature may name (catalog/README.md, "Signature vocabulary"). */
export const SIGNATURE_VOCAB = Object.freeze([
  'backtrack_undo', 'bfs_queue', 'binary_search_loop', 'bisect_call', 'bit_ops', 'counter', 'deque',
  'deque_stack', 'dp_array', 'hash_map', 'hash_set', 'heap', 'linear_scan', 'linked_nodes', 'loop_depth3',
  'memo', 'nested_loop', 'node_recursion', 'ordered_map', 'prefix_2d', 'prefix_array', 'query_before_store',
  'recursion', 'sort_call', 'stack_list', 'sum_call', 'trie_node', 'two_index', 'union_find',
]);

/**
 * Features that say little about an algorithm on their own: nearly any solution may recurse, nest
 * two loops, sort, or keep a dict. A signature whose only requirement is one of these (no second
 * required feature, no exclusion) is WEAK: a match names the approach but credits nothing.
 */
export const GENERIC_FEATURES = Object.freeze(['recursion', 'nested_loop', 'sort_call', 'hash_map', 'linear_scan', 'sum_call']);

/** Split a signature into required features and excluded ("!feature") ones. */
export function parseSignature(signature) {
  const req = [];
  const excl = [];
  for (const t of signature ?? []) {
    if (typeof t === 'string' && t.startsWith('!')) excl.push(t.slice(1));
    else req.push(t);
  }
  return { req, excl };
}

/** A signature is weak when it requires exactly one generic feature and excludes nothing. */
export function isWeakSignature(signature) {
  const { req, excl } = parseSignature(signature);
  return req.length === 1 && GENERIC_FEATURES.includes(req[0]) && excl.length === 0;
}

/** Node kinds that earn ladder credit (KNOWLEDGE §4.2). */
export const LADDERED_KINDS = Object.freeze(['technique', 'ds', 'transform']);

/** Absolute path of the bundled extractor script. */
export const DEFAULT_SCRIPT_PATH = fileURLToPath(new URL('../attrib/features.py', import.meta.url));

const FALLBACK_VERSION = 'py-ast-8';

/** Versioned interpreters tried before the bare `python3`, newest first (learners write for LeetCode's Python 3.11+). */
export const PYTHON_CANDIDATES = Object.freeze(['python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10']);
/** Searched after PATH: Homebrew on Apple silicon and on Intel. */
export const PYTHON_EXTRA_DIRS = Object.freeze(['/opt/homebrew/bin', '/usr/local/bin']);

function isExecutableFile(p) {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The interpreter the extractor runs under: LEARNCTL_PYTHON if set; else the first of python3.14 … python3.10
 * found on PATH or in /opt/homebrew/bin, /usr/local/bin (as an absolute path); else the bare `python3`.
 * @param {Record<string, string|undefined>} [env]
 * @param {{extraDirs?: readonly string[]}} [opts]
 * @returns {string}
 */
export function findPython(env = process.env, { extraDirs = PYTHON_EXTRA_DIRS } = {}) {
  if (env.LEARNCTL_PYTHON) return env.LEARNCTL_PYTHON;
  const dirs = [...new Set([...(env.PATH ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d)), ...extraDirs])];
  for (const name of PYTHON_CANDIDATES) {
    for (const d of dirs) {
      const p = path.join(d, name);
      if (isExecutableFile(p)) return p;
    }
  }
  return 'python3';
}

let cachedPython = null;

/** findPython(process.env), computed once per process. */
export function resolvePython() {
  if (cachedPython === null) cachedPython = findPython(process.env);
  return cachedPython;
}

function zeroFeatures() {
  return Object.fromEntries(SIGNATURE_VOCAB.map((f) => [f, 0]));
}

function failure(error, version = FALLBACK_VERSION) {
  return { extractor_version: version, ok: false, features: zeroFeatures(), reachable: [], error };
}

/**
 * Run the Python feature extractor on one source text.
 * Never throws: a missing interpreter, a timeout or bad output gives `ok: false` with all-zero features.
 * @param {string} code learner source (Python)
 * @param {{entry?: string|null, python?: string, timeoutMs?: number, scriptPath?: string}} [opts] `python` defaults to resolvePython()
 * @returns {Promise<{extractor_version: string, ok: boolean, features: Record<string, 0|1>, reachable: string[], error: string|null}>}
 */
export async function extractFeatures(code, { entry = null, python = resolvePython(), timeoutMs = 5000, scriptPath = DEFAULT_SCRIPT_PATH } = {}) {
  if (typeof code !== 'string') return failure('code must be a string');
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    let child;
    try {
      child = spawn(python, ['-I', scriptPath], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '' } });
    } catch (e) {
      done(failure(`cannot start ${python}: ${e.message}`));
      return;
    }
    const out = [];
    const err = [];
    let outLen = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); done(failure(`extractor timed out after ${timeoutMs} ms`)); }, timeoutMs);
    child.on('error', (e) => done(failure(`cannot start ${python}: ${e.message}`)));
    child.stdout.on('data', (b) => { outLen += b.length; if (outLen <= 1 << 20) out.push(b); });
    child.stderr.on('data', (b) => { if (err.length < 16) err.push(b); });
    child.on('close', (status) => {
      const text = Buffer.concat(out).toString('utf8').trim();
      let res;
      try {
        res = JSON.parse(text);
      } catch {
        const tail = Buffer.concat(err).toString('utf8').trim().split('\n').slice(-1)[0] || `exit ${status}`;
        done(failure(`extractor produced no result: ${tail}`));
        return;
      }
      const features = zeroFeatures();
      for (const f of SIGNATURE_VOCAB) features[f] = res && res.features && res.features[f] ? 1 : 0;
      done({
        extractor_version: typeof res.extractor_version === 'string' ? res.extractor_version : FALLBACK_VERSION,
        ok: Boolean(res.ok),
        features: res.ok ? features : zeroFeatures(),
        reachable: Array.isArray(res.reachable) ? res.reachable : [],
        error: res.ok ? null : (res.error ?? 'extractor failed'),
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ code, entry: entry ?? null }));
  });
}

/**
 * The core nodes of an approach that earn ladder credit (kinds technique, ds, transform).
 * @param {{id: string, role: string}[]} approachNodes the approach's node rows from items.json
 * @param {((id: string) => string|undefined) | Map<string, string> | Record<string, string>} kindOf node kind lookup
 * @returns {string[]} sorted node ids
 */
export function coreLaddered(approachNodes, kindOf) {
  const kind = typeof kindOf === 'function' ? kindOf
    : kindOf instanceof Map ? (id) => kindOf.get(id)
      : (id) => (kindOf ? kindOf[id] : undefined);
  return (approachNodes ?? [])
    .filter((n) => n && n.role === 'core' && LADDERED_KINDS.includes(kind(n.id)))
    .map((n) => n.id)
    .sort();
}

function hasFeature(features, name) {
  if (!features) return false;
  if (features instanceof Set) return features.has(name);
  if (Array.isArray(features)) return features.includes(name);
  return Boolean(features[name]);
}

function intersect(lists) {
  if (lists.length === 0) return [];
  const [first, ...rest] = lists.map((l) => [...new Set(l ?? [])]);
  return first.filter((id) => rest.every((l) => l.includes(id))).sort();
}

function failsJudge(passes) {
  return passes === false || passes === 'false';
}

function signatureMatches(signature, features) {
  const { req, excl } = parseSignature(signature);
  return req.length > 0 && req.every((f) => hasFeature(features, f)) && !excl.some((f) => hasFeature(features, f));
}

/**
 * Attribute a feature vector to an item's approaches (KNOWLEDGE §4.1, pure).
 * A signature lists required features and may exclude features with "!feature"; it matches when every
 * required feature is present and no excluded one is (no required feature: never matches). Weak
 * matches (isWeakSignature) are set aside whenever a non-weak signature also matches. Rules:
 *   single                 one non-weak match: its laddered core nodes and its skill
 *   intersection           several non-weak matches: the intersection of their cores; a skill only if shared
 *   weak                   only weak matches: approach_id names the weak match ('AMBIGUOUS' if several) and
 *                          matched lists them, so it can serve as a TLE's slower from-approach; it credits
 *                          only what no match would (nothing, or the audited-complete fallback below) and
 *                          is never a transform's to-approach
 *   complete_intersection  no match on an audited, complete item: intersection over passing approaches
 *   unknown                no match otherwise: nothing
 * @param {{features: Record<string, 0|1|boolean> | string[] | Set<string>,
 *          approaches: {approach_id: string, signature: string[], passes: 'true'|'false'|'unknown'|boolean,
 *                       skill_id: string|null, core_laddered: string[]}[],
 *          item: {audited: boolean, approaches_complete: boolean}}} input
 * @returns {{approach_id: string, matched: string[], credited_nodes: string[], credited_skill: string|null,
 *            rule: 'single'|'intersection'|'weak'|'unknown'|'complete_intersection'}}
 */
export function attribute({ features, approaches, item }) {
  const aps = Array.isArray(approaches) ? approaches : [];
  const matchedAll = aps.filter((a) => Array.isArray(a.signature) && signatureMatches(a.signature, features));
  const weak = matchedAll.filter((a) => isWeakSignature(a.signature));
  const sigOk = matchedAll.filter((a) => !isWeakSignature(a.signature));
  const complete = Boolean(item && item.audited && item.approaches_complete);
  const completeCredit = () => {
    const pool = aps.filter((a) => !failsJudge(a.passes));
    // Same rule as several matches: a skill only if every approach in the pool credits it.
    const skills = new Set(pool.map((a) => a.skill_id ?? null));
    return { nodes: intersect(pool.map((a) => a.core_laddered)), skill: pool.length && skills.size === 1 ? [...skills][0] : null };
  };
  if (sigOk.length === 0 && weak.length > 0) {
    const c = complete ? completeCredit() : { nodes: [], skill: null };
    return {
      approach_id: weak.length === 1 ? weak[0].approach_id : 'AMBIGUOUS',
      matched: weak.map((a) => a.approach_id),
      credited_nodes: c.nodes,
      credited_skill: c.skill,
      rule: 'weak',
    };
  }
  if (sigOk.length === 1) {
    const a = sigOk[0];
    return {
      approach_id: a.approach_id,
      matched: [a.approach_id],
      credited_nodes: [...new Set(a.core_laddered ?? [])].sort(),
      credited_skill: a.skill_id ?? null,
      rule: 'single',
    };
  }
  if (sigOk.length > 1) {
    const skills = new Set(sigOk.map((a) => a.skill_id ?? null));
    const [skill] = [...skills];
    return {
      approach_id: 'AMBIGUOUS',
      matched: sigOk.map((a) => a.approach_id),
      credited_nodes: intersect(sigOk.map((a) => a.core_laddered)),
      credited_skill: skills.size === 1 ? skill : null,
      rule: 'intersection',
    };
  }
  if (complete) {
    const c = completeCredit();
    return { approach_id: 'UNKNOWN', matched: [], credited_nodes: c.nodes, credited_skill: c.skill, rule: 'complete_intersection' };
  }
  return { approach_id: 'UNKNOWN', matched: [], credited_nodes: [], credited_skill: null, rule: 'unknown' };
}
