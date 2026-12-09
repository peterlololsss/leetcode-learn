// Reference implementations, one per `ref.*` id that an active v1 template
// uses (catalog/check-templates.json, `references[].contract`). Each follows
// its written contract, including tie-breaks. All functions are pure.

// ---------------------------------------------------------------- trace refs

/**
 * ref.min_heap: list-backed binary min-heap. push appends and sifts up; pop
 * moves the last element to the root and sifts down, choosing the smaller
 * child and the left one on ties; a swap happens only on strict inequality.
 * @param {Array<{op: 'push', v: number}|{op: 'pop'}>} ops
 * @returns {number[]} the stored array after the last operation
 */
export function minHeap(ops) {
  const h = [];
  for (const o of ops) {
    if (o.op === 'push') {
      h.push(o.v);
      let i = h.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (h[i] < h[p]) { [h[i], h[p]] = [h[p], h[i]]; i = p; } else break;
      }
    } else if (o.op === 'pop') {
      if (!h.length) throw new Error('pop from empty heap');
      const last = h.pop();
      if (h.length) {
        h[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          if (l >= h.length) break;
          const c = r < h.length && h[r] < h[l] ? r : l; // left on ties
          if (h[c] < h[i]) { [h[c], h[i]] = [h[i], h[c]]; i = c; } else break;
        }
      }
    } else throw new Error(`unknown heap op ${o.op}`);
  }
  return h;
}

/**
 * ref.union_find_pc: parent[i] = i; find(x) compresses every node on its path
 * to point at the root; union(a, b) sets parent[find(b)] = find(a) unless the
 * roots are equal (no rank). union's two finds compress too.
 * @param {number} n
 * @param {Array<{op: 'union', a: number, b: number}|{op: 'find', x: number}>} ops
 * @param {{compressInUnion?: boolean, compress?: boolean}} [opt] variants used
 *   by the generator to reject instances whose answer depends on reading the
 *   prompt one way or the other; the contract is the default (both true)
 * @returns {number[]} the parent array
 */
export function unionFindPC(n, ops, opt = {}) {
  const compress = opt.compress ?? true;
  const compressInUnion = opt.compressInUnion ?? true;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x, c) => {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    if (c) {
      while (parent[x] !== root) { const nx = parent[x]; parent[x] = root; x = nx; }
    }
    return root;
  };
  for (const o of ops) {
    if (o.op === 'find') find(o.x, compress);
    else if (o.op === 'union') {
      const ra = find(o.a, compress && compressInUnion);
      const rb = find(o.b, compress && compressInUnion);
      if (ra !== rb) parent[rb] = ra;
    } else throw new Error(`unknown uf op ${o.op}`);
  }
  return parent;
}

/**
 * ref.next_greater: monotonic stack of indices; for each index the next
 * strictly greater value to its right, or -1.
 * @param {number[]} a
 * @returns {number[]}
 */
export function nextGreater(a) {
  const out = new Array(a.length).fill(-1);
  const st = [];
  for (let i = 0; i < a.length; i++) {
    while (st.length && a[st[st.length - 1]] < a[i]) out[st.pop()] = a[i];
    st.push(i);
  }
  return out;
}

/**
 * ref.window_max_deque: monotonic deque of indices, values decreasing front to
 * back, ties evicted from the back; the maximum of every full window of size k.
 * @param {number[]} a
 * @param {number} k
 * @returns {number[]}
 */
export function windowMaxDeque(a, k) {
  const dq = [];
  let head = 0;
  const out = [];
  for (let i = 0; i < a.length; i++) {
    while (dq.length > head && a[dq[dq.length - 1]] <= a[i]) dq.pop();
    dq.push(i);
    if (dq[head] <= i - k) head++;
    if (i >= k - 1) out.push(a[dq[head]]);
  }
  return out;
}

/**
 * ref.lower_bound_trace: half-open lower_bound with mid = (lo + hi) // 2.
 * @param {number[]} a sorted ascending
 * @param {number} target
 * @returns {{pairs: Array<[number, number]>, final: number}} (lo, hi) at the
 *   start of every loop pass, then the final lo
 */
export function lowerBoundTrace(a, target) {
  let lo = 0, hi = a.length;
  const pairs = [];
  while (lo < hi) {
    pairs.push([lo, hi]);
    const mid = Math.floor((lo + hi) / 2);
    if (a[mid] < target) lo = mid + 1; else hi = mid;
  }
  return { pairs, final: lo };
}

/**
 * ref.bfs_order: BFS from source over adjacency lists sorted ascending,
 * visited marked on enqueue; nodes in dequeue order.
 * @param {number} n
 * @param {Array<[number, number]>} edges undirected
 * @param {number} source
 * @returns {number[]}
 */
export function bfsOrder(n, edges, source) {
  const adj = Array.from({ length: n }, () => []);
  for (const [u, v] of edges) { adj[u].push(v); adj[v].push(u); }
  for (const l of adj) l.sort((x, y) => x - y);
  const seen = new Array(n).fill(false);
  const q = [source];
  seen[source] = true;
  const order = [];
  for (let h = 0; h < q.length; h++) {
    const u = q[h];
    order.push(u);
    for (const v of adj[u]) if (!seen[v]) { seen[v] = true; q.push(v); }
  }
  return order;
}

/** Tiny binary min-heap of numbers, used by kahnMin. */
function heapPush(h, v) {
  h.push(v);
  let i = h.length - 1;
  while (i > 0) { const p = (i - 1) >> 1; if (h[i] < h[p]) { [h[i], h[p]] = [h[p], h[i]]; i = p; } else break; }
}
function heapPop(h) {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      if (l >= h.length) break;
      const c = r < h.length && h[r] < h[l] ? r : l;
      if (h[c] < h[i]) { [h[c], h[i]] = [h[i], h[c]]; i = c; } else break;
    }
  }
  return top;
}

/**
 * ref.kahn_min: Kahn's algorithm, always removing the smallest-index node with
 * in-degree zero (min-heap). Parallel edges count separately.
 * @param {number} n
 * @param {Array<[number, number]>} edges directed u -> v
 * @returns {number[]|null} the order, or null if a cycle leaves nodes unremoved
 */
export function kahnMin(n, edges) {
  const adj = Array.from({ length: n }, () => []);
  const indeg = new Array(n).fill(0);
  for (const [u, v] of edges) { adj[u].push(v); indeg[v]++; }
  const h = [];
  for (let i = 0; i < n; i++) if (indeg[i] === 0) heapPush(h, i);
  const order = [];
  while (h.length) {
    const u = heapPop(h);
    order.push(u);
    for (const v of adj[u]) if (--indeg[v] === 0) heapPush(h, v);
  }
  return order.length === n ? order : null;
}

/**
 * ref.lcs_table: LCS table over prefix lengths, dp[0][*] = dp[*][0] = 0.
 * @param {string} a
 * @param {string} b
 * @returns {number[][]} dp with (a.length + 1) rows and (b.length + 1) columns
 */
export function lcsTable(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp;
}

/**
 * ref.bst_insert: unbalanced BST insertion in the given order, duplicates
 * ignored.
 * @param {number[]} values
 * @returns {{inorder: number[], preorder: number[]}}
 */
export function bstInsert(values) {
  let root = null;
  for (const v of values) {
    if (!root) { root = { v, l: null, r: null }; continue; }
    let cur = root;
    for (;;) {
      if (v === cur.v) break;
      const side = v < cur.v ? 'l' : 'r';
      if (!cur[side]) { cur[side] = { v, l: null, r: null }; break; }
      cur = cur[side];
    }
  }
  const inorder = [], preorder = [];
  const stack = [];
  // pre-order iteratively, in-order iteratively
  if (root) stack.push(root);
  while (stack.length) {
    const nd = stack.pop();
    preorder.push(nd.v);
    if (nd.r) stack.push(nd.r);
    if (nd.l) stack.push(nd.l);
  }
  let cur = root;
  const st2 = [];
  while (cur || st2.length) {
    while (cur) { st2.push(cur); cur = cur.l; }
    cur = st2.pop();
    inorder.push(cur.v);
    cur = cur.r;
  }
  return { inorder, preorder };
}

// ------------------------------------------------------------- classify ref

/**
 * The fixed operation-profile bank behind ref.op_profile_key.
 *
 * `ops` are the bounds shown in the prompt (no structure names; a test checks
 * that no alias of an accepted node occurs in them).
 *
 * `slots` defines the key: an answer's set of named nodes S is correct iff
 * every node in S lies in some slot and every slot contains a node of S.
 * Nodes inside one slot are names for the same structure (e.g. ds.binary-heap
 * and skill.heap, whose aliases are "heap" / "priority queue"), so naming two
 * of them is not a multi-answer. A two-slot key is a combination: both parts
 * must be named (or a node that is the combination itself, which sits in
 * both slots, like tech.design-lru).
 *
 * `key_nodes` are the laddered nodes a correct answer badges.
 */
export const OP_PROFILES = Object.freeze({
  insert_extract_min_peek: {
    ops: [
      'insert a value: O(log n)',
      'remove and return the smallest value: O(log n)',
      'read the smallest value without removing it: O(1)',
      'build the structure from n unsorted values: O(n) total',
    ],
    slots: [['ds.binary-heap', 'skill.heap', 'impl.heapq-idioms']],
    key_nodes: ['ds.binary-heap'],
  },
  floor_ceiling_with_inserts: {
    ops: [
      'insert a key: O(log n) worst case',
      'delete a key: O(log n) worst case',
      'find the largest stored key that is <= a query value: O(log n) worst case',
      'find the smallest stored key that is >= a query value: O(log n) worst case',
    ],
    slots: [['ds.ordered-map']],
    key_nodes: ['ds.ordered-map'],
  },
  prefix_count_queries: {
    ops: [
      'add a lowercase word of length L: O(L)',
      'given a string s, count the stored words that begin with s: O(|s|)',
    ],
    slots: [['ds.trie', 'skill.trie', 'tech.trie-prefix-insert-search']],
    key_nodes: ['ds.trie'],
  },
  lru_get_put_evict: {
    ops: [
      'get(key) returns the stored value or -1: O(1)',
      'put(key, value) inserts or updates an entry: O(1)',
      'when a put goes over a fixed capacity, drop the entry whose last get or put is the oldest: O(1)',
    ],
    slots: [
      ['tech.design-lru', 'ds.hash-map'],
      ['tech.design-lru', 'ds.linked-list-doubly'],
    ],
    key_nodes: ['tech.design-lru', 'ds.hash-map', 'ds.linked-list-doubly'],
  },
  membership_count_unordered: {
    ops: [
      'add one copy of an item: expected O(1)',
      'remove one copy of an item: expected O(1)',
      'report how many copies of a given item are held: expected O(1)',
      'no ordered queries are ever needed',
    ],
    slots: [['ds.hash-map', 'tech.frequency-count']],
    key_nodes: ['ds.hash-map'],
  },
});

/**
 * ref.op_profile_key: the key of one profile.
 * @param {string} profileId
 * @returns {{slots: string[][], key_nodes: string[]}}
 */
export function opProfileKey(profileId) {
  const p = OP_PROFILES[profileId];
  if (!p) throw new Error(`unknown operation profile ${profileId}`);
  return { slots: p.slots.map((s) => s.slice()), key_nodes: p.key_nodes.slice() };
}

/**
 * Does a set of named nodes match a slot key? (see OP_PROFILES)
 * @param {string[]} named
 * @param {string[][]} slots
 * @returns {boolean}
 */
export function matchesSlots(named, slots) {
  if (!named.length) return false;
  const everyNamedFits = named.every((n) => slots.some((s) => s.includes(n)));
  const everySlotCovered = slots.every((s) => s.some((n) => named.includes(n)));
  return everyNamedFits && everySlotCovered;
}

// ------------------------------------------------------- counterexample refs

const isInt = (x) => Number.isInteger(x);
const isIntList = (x) => Array.isArray(x) && x.every(isInt);

/**
 * Each counterexample reference: `fields` (canonical input fields and the
 * words a learner may use for them), `validate(input) → string[]` (constraint
 * violations, empty when valid), `flawed(input)`, `reference(input)`,
 * `same(a, b)` comparing their outputs, `example` (one known separating
 * input), and `code` (the flawed procedure shown in the prompt when the
 * template asks for it; it is exactly what `flawed` runs).
 */
export const COUNTEREXAMPLES = Object.freeze({
  'ref.coin_greedy_vs_dp': {
    fields: { coins: { type: 'list', words: ['coins', 'coin set', 'coin', 'denominations', 'set', 'c'] },
      amount: { type: 'int', words: ['amount', 'target', 'total', 'sum', 'n'] } },
    /** @param {{coins: number[], amount: number}} x */
    validate(x) {
      const v = [];
      if (!isIntList(x.coins) || !x.coins.length) v.push('coins must be a non-empty list of integers');
      else {
        if (new Set(x.coins).size !== x.coins.length) v.push('coins must be distinct');
        if (x.coins.some((c) => c < 1 || c > 50)) v.push('every coin must be in [1, 50]');
        if (!x.coins.includes(1)) v.push('the coin set must include 1');
      }
      if (!isInt(x.amount) || x.amount < 1 || x.amount > 200) v.push('amount must be an integer in [1, 200]');
      return v;
    },
    /** Greedy: repeatedly take the largest coin not exceeding the remainder. */
    flawed({ coins, amount }) {
      const cs = coins.slice().sort((p, q) => q - p);
      let rem = amount, count = 0;
      while (rem > 0) {
        const c = cs.find((x) => x <= rem);
        if (c === undefined) return -1;
        rem -= c; count++;
      }
      return count;
    },
    /** DP minimum coin count, or -1. */
    reference({ coins, amount }) {
      const INF = Infinity;
      const dp = new Array(amount + 1).fill(INF);
      dp[0] = 0;
      for (let s = 1; s <= amount; s++) for (const c of coins) if (c <= s && dp[s - c] + 1 < dp[s]) dp[s] = dp[s - c] + 1;
      return dp[amount] === INF ? -1 : dp[amount];
    },
    same: (p, q) => p === q,
    example: { coins: [1, 3, 4], amount: 6 },
    code: null,
    constraints: 'coins are distinct integers in [1, 50] and include 1; amount is an integer in [1, 200].',
  },

  'ref.window_count_vs_prefix': {
    fields: { nums: { type: 'list', words: ['nums', 'array', 'arr', 'values', 'list', 'input'] },
      k: { type: 'int', words: ['k', 'target', 'sum'] } },
    validate(x) {
      const v = [];
      if (!isIntList(x.nums) || !x.nums.length) v.push('nums must be a non-empty list of integers');
      else {
        if (x.nums.length > 12) v.push('nums may have at most 12 entries');
        if (x.nums.some((e) => e < -10 || e > 10)) v.push('every value must be in [-10, 10]');
      }
      // k >= 1: with k <= 0 the shown code can also count an empty window (sum 0), a
      // second bug that separates on all-positive input and hides real failures.
      if (!isInt(x.k) || x.k < 1 || x.k > 1000) v.push('k must be an integer in [1, 1000]');
      return v;
    },
    /** Shrinking window, exactly as `code` below. */
    flawed({ nums, k }) {
      let count = 0, left = 0, s = 0;
      for (let right = 0; right < nums.length; right++) {
        s += nums[right];
        while (s > k && left <= right) { s -= nums[left]; left++; }
        if (s === k) count++;
      }
      return count;
    },
    /** Prefix-sum hash-map count. */
    reference({ nums, k }) {
      const seen = new Map([[0, 1]]);
      let s = 0, count = 0;
      for (const x of nums) {
        s += x;
        count += seen.get(s - k) ?? 0;
        seen.set(s, (seen.get(s) ?? 0) + 1);
      }
      return count;
    },
    same: (p, q) => p === q,
    example: { nums: [1, -1, 1], k: 1 },
    code: [
      'def count_k(nums, k):',
      '    count = left = s = 0',
      '    for right in range(len(nums)):',
      '        s += nums[right]',
      '        while s > k and left <= right:',
      '            s -= nums[left]',
      '            left += 1',
      '        if s == k:',
      '            count += 1',
      '    return count',
    ].join('\n'),
    constraints: 'nums has 1 to 12 integers in [-10, 10]; k is an integer in [1, 1000].',
  },

  'ref.two_pointer_vs_hash': {
    fields: { nums: { type: 'list', words: ['nums', 'array', 'arr', 'values', 'list', 'input'] },
      target: { type: 'int', words: ['target', 't', 'k', 'sum'] } },
    validate(x) {
      const v = [];
      if (!isIntList(x.nums)) v.push('nums must be a list of integers');
      else {
        if (x.nums.length < 2 || x.nums.length > 10) v.push('nums must have 2 to 10 entries');
        if (x.nums.some((e) => e < -20 || e > 20)) v.push('every value must be in [-20, 20]');
      }
      if (!isInt(x.target) || Math.abs(x.target) > 1000) v.push('target must be an integer with |target| <= 1000');
      return v;
    },
    /** Converging pointers on the unsorted array, exactly as `code`. */
    flawed({ nums, target }) {
      let l = 0, r = nums.length - 1;
      while (l < r) {
        const s = nums[l] + nums[r];
        if (s === target) return true;
        if (s < target) l++; else r--;
      }
      return false;
    },
    /** Hash-set pair check over two distinct positions. */
    reference({ nums, target }) {
      const seen = new Set();
      for (const x of nums) {
        if (seen.has(target - x)) return true;
        seen.add(x);
      }
      return false;
    },
    same: (p, q) => p === q,
    example: { nums: [3, 2, 1], target: 5 },
    code: [
      'def has_pair(nums, target):',
      '    l, r = 0, len(nums) - 1',
      '    while l < r:',
      '        s = nums[l] + nums[r]',
      '        if s == target:',
      '            return True',
      '        if s < target:',
      '            l += 1',
      '        else:',
      '            r -= 1',
      '    return False',
    ].join('\n'),
    constraints: 'nums has 2 to 10 integers in [-20, 20]; target is an integer with |target| <= 1000.',
  },

  'ref.bs_step_capped': {
    fields: { a: { type: 'list', words: ['a', 'array', 'arr', 'nums', 'values', 'list', 'input'] },
      t: { type: 'int', words: ['t', 'target', 'k', 'x'] } },
    validate(x) {
      const v = [];
      if (!isIntList(x.a) || !x.a.length) v.push('a must be a non-empty list of integers');
      else {
        if (x.a.length > 10) v.push('a may have at most 10 entries');
        for (let i = 1; i < x.a.length; i++) if (x.a[i] < x.a[i - 1]) { v.push('a must be sorted in non-decreasing order'); break; }
        if (x.a.some((e) => Math.abs(e) > 1000)) v.push('values must satisfy |v| <= 1000');
      }
      if (!isInt(x.t) || Math.abs(x.t) > 1000) v.push('t must be an integer with |t| <= 1000');
      return v;
    },
    /**
     * The flawed search, exactly as `code`, capped at 64 loop passes.
     * @returns {{result: number|null, capped: boolean}}
     */
    flawed({ a, t }) {
      let lo = 0, hi = a.length - 1, steps = 0;
      while (lo < hi) {
        if (++steps > 64) return { result: null, capped: true };
        const mid = Math.floor((lo + hi) / 2);
        if (a[mid] <= t) lo = mid; else hi = mid - 1;
      }
      return { result: a[lo] <= t ? lo : -1, capped: false };
    },
    /** Linear scan: the last index with a[i] <= t, or -1. */
    reference({ a, t }) {
      let ans = -1;
      for (let i = 0; i < a.length; i++) if (a[i] <= t) ans = i;
      return { result: ans, capped: false };
    },
    same: (p, q) => !p.capped && !q.capped && p.result === q.result,
    example: { a: [1, 2], t: 1 },
    code: [
      'def last_at_most(a, t):',
      '    lo, hi = 0, len(a) - 1',
      '    while lo < hi:',
      '        mid = (lo + hi) // 2',
      '        if a[mid] <= t:',
      '            lo = mid',
      '        else:',
      '            hi = mid - 1',
      '    return lo if a[lo] <= t else -1',
    ].join('\n'),
    constraints: 'a is sorted in non-decreasing order with 1 to 10 integers, each with |v| <= 1000; t is an integer with |t| <= 1000.',
  },
});

/**
 * Run a counterexample reference on one input.
 * @param {string} refId
 * @param {object} input canonical fields
 * @returns {{valid: boolean, violations: string[], flawed?: any, reference?: any, separates: boolean}}
 */
export function runCounterexample(refId, input) {
  const ce = COUNTEREXAMPLES[refId];
  if (!ce) throw new Error(`unknown counterexample reference ${refId}`);
  const violations = ce.validate(input);
  if (violations.length) return { valid: false, violations, separates: false };
  const flawed = ce.flawed(input);
  const reference = ce.reference(input);
  return { valid: true, violations: [], flawed, reference, separates: !ce.same(flawed, reference) };
}

/** Map from ref id to the reference function (trace and classify refs). */
export const REFS = Object.freeze({
  'ref.min_heap': minHeap,
  'ref.union_find_pc': unionFindPC,
  'ref.next_greater': nextGreater,
  'ref.window_max_deque': windowMaxDeque,
  'ref.lower_bound_trace': lowerBoundTrace,
  'ref.bfs_order': bfsOrder,
  'ref.kahn_min': kahnMin,
  'ref.lcs_table': lcsTable,
  'ref.bst_insert': bstInsert,
  'ref.op_profile_key': opProfileKey,
  'ref.coin_greedy_vs_dp': (input) => runCounterexample('ref.coin_greedy_vs_dp', input),
  'ref.window_count_vs_prefix': (input) => runCounterexample('ref.window_count_vs_prefix', input),
  'ref.two_pointer_vs_hash': (input) => runCounterexample('ref.two_pointer_vs_hash', input),
  'ref.bs_step_capped': (input) => runCounterexample('ref.bs_step_capped', input),
});
