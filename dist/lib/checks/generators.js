// Instance generators, one per `generator.kind`. A generator draws from the
// seeded rng and returns {data, vars}: `data` is the structured instance the
// reference runs on; `vars` fills the template's {placeholders}. Generators
// never compute or format the key.
import { OP_PROFILES } from './refs.js';

/** Format a list the way prompts show it: [1, 3, 9]. */
export const fmtList = (a) => `[${a.join(', ')}]`;

const range = (spec, fallback) => (Array.isArray(spec) ? spec : fallback);

/** heap_ops: push/pop sequence; a pop is drawn only when the heap is non-empty. */
function heapOps(g, rng) {
  const [nlo, nhi] = range(g.n_ops, [5, 8]);
  const [vlo, vhi] = range(g.values, [0, 50]);
  const p = g.pop_ratio ?? 0.3;
  const n = rng.int(nlo, nhi);
  const ops = [];
  let size = 0;
  for (let i = 0; i < n; i++) {
    if (size > 0 && rng.chance(p)) { ops.push({ op: 'pop' }); size--; }
    else { ops.push({ op: 'push', v: rng.int(vlo, vhi) }); size++; }
  }
  return { data: { ops }, vars: { ops: ops.map((o) => (o.op === 'push' ? `push ${o.v}` : 'pop')).join(', ') } };
}

/** uf_ops: union(a, b) with a != b, or find(x). */
function ufOps(g, rng) {
  const [nlo, nhi] = range(g.n, [6, 9]);
  const [olo, ohi] = range(g.n_ops, [5, 8]);
  const fr = g.find_ratio ?? 0.3;
  const n = rng.int(nlo, nhi);
  const m = rng.int(olo, ohi);
  const ops = [];
  for (let i = 0; i < m; i++) {
    if (rng.chance(fr)) ops.push({ op: 'find', x: rng.int(0, n - 1) });
    else {
      const a = rng.int(0, n - 1);
      let b = rng.int(0, n - 2);
      if (b >= a) b++;
      ops.push({ op: 'union', a, b });
    }
  }
  const text = ops.map((o) => (o.op === 'find' ? `find(${o.x})` : `union(${o.a}, ${o.b})`)).join(', ');
  return { data: { n, ops }, vars: { ops: text, n_minus_1: n - 1, n } };
}

/** int_list: a list of integers, duplicates allowed or not. */
function intList(g, rng) {
  const [llo, lhi] = range(g.length, [7, 10]);
  const [vlo, vhi] = range(g.values, [1, 20]);
  const len = rng.int(llo, lhi);
  let values;
  if (g.allow_duplicates === false) {
    const pool = [];
    for (let v = vlo; v <= vhi; v++) pool.push(v);
    values = rng.sample(pool, Math.min(len, pool.length));
  } else values = Array.from({ length: len }, () => rng.int(vlo, vhi));
  return { data: { values }, vars: { values: fmtList(values) } };
}

/** int_list_with_k: a list and a window width k <= length. */
function intListWithK(g, rng) {
  const { data } = intList({ ...g, allow_duplicates: true }, rng);
  const [klo, khi] = range(g.k, [2, 4]);
  const k = Math.min(rng.int(klo, khi), data.values.length);
  return { data: { values: data.values, k }, vars: { values: fmtList(data.values), k } };
}

/** sorted_list_with_target: sorted list (duplicates allowed) and a target. */
function sortedListWithTarget(g, rng) {
  const [llo, lhi] = range(g.length, [7, 12]);
  const [vlo, vhi] = range(g.values, [0, 40]);
  const len = rng.int(llo, lhi);
  const values = Array.from({ length: len }, () => rng.int(vlo, vhi)).sort((x, y) => x - y);
  let target;
  if (rng.chance(g.target_present_ratio ?? 0.5)) target = rng.choice(values);
  else {
    const absent = [];
    for (let v = vlo; v <= vhi + 1; v++) if (!values.includes(v)) absent.push(v);
    target = absent.length ? rng.choice(absent) : vhi + 1;
  }
  return { data: { values, target }, vars: { values: fmtList(values), target } };
}

/** random_graph: connected undirected simple graph (random spanning tree + extra edges). */
function randomGraph(g, rng) {
  const [nlo, nhi] = range(g.nodes, [6, 9]);
  const [elo, ehi] = range(g.edges, [7, 12]);
  const n = rng.int(nlo, nhi);
  const maxE = (n * (n - 1)) / 2;
  const m = Math.min(Math.max(rng.int(elo, ehi), n - 1), maxE);
  const perm = rng.shuffle([...Array(n).keys()]);
  const key = (u, v) => (u < v ? `${u},${v}` : `${v},${u}`);
  const seen = new Set();
  const edges = [];
  for (let i = 1; i < n; i++) {
    const u = perm[i], v = perm[rng.int(0, i - 1)];
    seen.add(key(u, v));
    edges.push([u, v]);
  }
  while (edges.length < m) {
    const u = rng.int(0, n - 1), v = rng.int(0, n - 1);
    if (u === v || seen.has(key(u, v))) continue;
    seen.add(key(u, v));
    edges.push([u, v]);
  }
  const shown = rng.shuffle(edges).map(([u, v]) => (rng.chance(0.5) ? [u, v] : [v, u]));
  const source = rng.int(0, n - 1);
  return {
    data: { n, edges: shown, source },
    vars: { edges: shown.map(([u, v]) => `${u}-${v}`).join(', '), source, n_minus_1: n - 1 },
  };
}

/** random_dag: edges along a random topological order; with cycle_ratio, one back edge. */
function randomDag(g, rng) {
  const [nlo, nhi] = range(g.nodes, [6, 8]);
  const [elo, ehi] = range(g.edges, [6, 10]);
  const n = rng.int(nlo, nhi);
  const wantCycle = rng.chance(g.cycle_ratio ?? 0.15);
  const maxE = (n * (n - 1)) / 2;
  const m = Math.min(rng.int(elo, ehi) - (wantCycle ? 1 : 0), maxE);
  const order = rng.shuffle([...Array(n).keys()]);
  const seen = new Set();
  const edges = [];
  let guard = 0;
  while (edges.length < m && guard++ < 10000) {
    let i = rng.int(0, n - 1), j = rng.int(0, n - 1);
    if (i === j) continue;
    if (i > j) [i, j] = [j, i];
    const u = order[i], v = order[j];
    if (seen.has(`${u},${v}`)) continue;
    seen.add(`${u},${v}`);
    edges.push([u, v]);
  }
  if (wantCycle) {
    // A back edge from a later to an earlier node, preferring one that closes
    // a path (the acceptance check confirms a cycle exists).
    const [u, v] = rng.choice(edges);
    const later = order.indexOf(v);
    const succ = edges.filter(([x]) => x === v).map(([, y]) => y);
    const w = succ.length ? rng.choice(succ) : order[Math.min(later, n - 1)];
    edges.push([w, u]);
  }
  const shown = rng.shuffle(edges);
  return {
    data: { n, edges: shown, wantCycle },
    vars: { edges: shown.map(([u, v]) => `${u} -> ${v}`).join(', '), n_minus_1: n - 1, n },
  };
}

/** two_strings_cell: two strings over an alphabet and a cell (i, j), 2 <= i, j. */
function twoStringsCell(g, rng) {
  const [llo, lhi] = range(g.length, [5, 8]);
  const alpha = [...(g.alphabet ?? 'abcd')];
  const word = () => Array.from({ length: rng.int(llo, lhi) }, () => rng.choice(alpha)).join('');
  const a = word(), b = word();
  const i = rng.int(Math.min(2, a.length), a.length);
  const j = rng.int(Math.min(2, b.length), b.length);
  return { data: { a, b, i, j }, vars: { a, b, i, j } };
}

/** op_profile_bank: one profile from the template's list; bound order shuffled. */
function opProfileBank(g, rng) {
  const ids = (g.profiles ?? Object.keys(OP_PROFILES)).filter((p) => OP_PROFILES[p]);
  if (!ids.length) throw new Error('op_profile_bank: no known profiles');
  const profile_id = rng.choice(ids);
  const ops = rng.shuffle(OP_PROFILES[profile_id].ops);
  return { data: { profile_id }, vars: { profile: ops.join('; ') } };
}

/** fixed_task: the instance is the template itself (seeded only for the id). */
function fixedTask() {
  return { data: {}, vars: {} };
}

/** generator.kind -> generator(generatorSpec, rng) -> {data, vars} */
export const GENERATORS = Object.freeze({
  heap_ops: heapOps,
  uf_ops: ufOps,
  int_list: intList,
  int_list_with_k: intListWithK,
  sorted_list_with_target: sortedListWithTarget,
  random_graph: randomGraph,
  random_dag: randomDag,
  two_strings_cell: twoStringsCell,
  op_profile_bank: opProfileBank,
  fixed_task: fixedTask,
});

/**
 * Fill {placeholders}. Throws on a placeholder with no value, so a template
 * that cannot be fully instantiated is never shown.
 * @param {string} prompt
 * @param {Record<string, string|number>} vars
 * @returns {string}
 */
export function fillPrompt(prompt, vars) {
  return prompt.replace(/\{([a-z_][a-z0-9_]*)\}/gi, (whole, name) => {
    if (!(name in vars)) throw new Error(`no value for placeholder {${name}}`);
    return String(vars[name]);
  });
}
