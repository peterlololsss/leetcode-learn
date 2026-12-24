"""leetcode-learn approach-attribution feature extractor, version py-ast-7.

Protocol: read one JSON object {"code": str, "entry": str|null} on stdin and write one JSON object
{"extractor_version", "ok", "features": {name: 0|1 for all 29}, "reachable": [qualified names],
"error"} on stdout. The learner's code is parsed with the standard-library `ast` module and is never
executed or imported. Code that this interpreter cannot parse (a syntax error, or syntax newer than
the local Python) gives ok:false and all-zero features. Python 3.9 compatible, stdlib only.

REACHABILITY
- Entry points: if a `class Solution` exists, its method named `entry` (all public methods plus
  `__init__` when entry is null). Without a Solution class (design problems such as LRUCache), the
  public methods and `__init__` of every top-level class that no other code in the file
  instantiates; `entry` may also name a class, a method of any class, or a module-level function.
  An unknown entry falls back to the null-entry rule. LeetCode entry names never contain an
  underscore, so with a null entry a public snake_case method is treated as a helper whenever the
  class also has a public method without one.
- From each reachable function, follow: calls or references to nested functions and module-level
  functions (resolved by Python's scoping), `self.m` / `cls.m` / `ClassName.m` to methods (base
  classes included), `x.m(...)` inside class C to C.m (recursive node methods), and any reference to
  a class defined in the file (instantiation, `defaultdict(TrieNode)`): every method of a referenced
  class becomes reachable. Module-level statements, class bodies and `if __name__ == ...` blocks are
  not code; only reachable function bodies contribute features. Imports contribute nothing by
  themselves; a name counts only where reachable code uses it.
- Names that LeetCode's Python 3 judge pre-imports (heappush, deque, Counter, defaultdict,
  OrderedDict, bisect_left, accumulate, lru_cache, cache, SortedList, ...) and the modules heapq,
  collections, bisect, itertools, functools, sortedcontainers resolve without an import, unless the
  learner's code binds the same name.

NORMALIZATION (py-ast-4)
- An annotated assignment with a value (`seen: Dict[int, int] = {}`, `self.prev: Optional[Node] = None`)
  is read by every rule below as the plain assignment it performs at run time (`seen = {}`). A bare
  annotation (`x: int`) assigns nothing and is left as it is. Typed and untyped code therefore give the
  same features.

NORMALIZATION (py-ast-5)
- A table store spelled out, `T[i] = T[i] + x`, `T[i] = x + T[i]`, `T[i] = T[i] - x`, `T[i] = T[i] * x`,
  is read as the augmented store it performs (`T[i] += x`) by dp_array and prefix_array.
- A while loop whose test names a name that its body steps by a constant and that the function uses as
  a sequence index (`while i < n: ... s[i] ... i += 1`) is an index loop over that name, like a for
  loop over range(): dp_array, prefix_array (a) and (a'), and two_index (b) and (c) treat it as one.
  Binary-search loops and worklist (BFS) loops are not index loops. `reversed(A)` yields elements, not
  indices; only `reversed(range(...))` counts down an index.
- A name bound in a tuple-unpacking assignment (`count, seen = 0, {0: 1}`) is bound to the matching
  element, as if assigned alone.

NORMALIZATION (py-ast-6)
- Names unpacked from a comprehension or generator that builds one table per name
  (`a, b, c = ([0] * n for _ in range(3))`, the element not using the clause variable) are each bound to
  that table.
- A local bound once, to `len(A)` of an input sequence (`n = len(nums)`), stands for `len(A)` in a
  range() bound or a while test (linear_scan).

FEATURE RULES (each is evaluated over reachable code only; "loop" means for, while, async for, or one
`for` clause of a comprehension; "table" means a list the code builds itself: a list display,
list comprehension, `[x] * n`, list concatenation, a full copy of a sequence (`A[:]`, `list(A)`,
`A.copy()`, `copy.copy(A)`), a list returned by a local lambda or helper that only returns list
displays (`grid = make(m, n)`), or a name aliased to one. A copy of the input that no reachable code
writes reads like the input: it is not "another table" for dp_array and is a non-table operand for
prefix_array)
- sort_call: a call to builtin `sorted(...)` or to a `.sort(...)` method.
- heap: a call to heapq.heappush/heappop/heapify/heappushpop/heapreplace/nlargest/nsmallest/merge
  (or the _max variants), or construction of queue.PriorityQueue. `import heapq` alone is nothing.
- bisect_call: a call to bisect.bisect/bisect_left/bisect_right/insort/insort_left/insort_right.
  Methods of a SortedList are not bisect calls.
- ordered_map: construction of sortedcontainers SortedList/SortedDict/SortedSet/SortedKeyList (also
  as a defaultdict factory, `defaultdict(SortedDict)`), or
  keeping a list sorted under insertion: bisect.insort*, or `L.insert(i, x)` where i is a bisect
  position in L (inline or through a variable) or the result of a binary-search helper.
  Decision: insort counts as both bisect_call and ordered_map (it maintains an ordered container).
  OrderedDict is a hash_map, not an ordered_map.
- counter: a call to collections.Counter; or `D[k] += 1` / `D[k] -= 1`, or the spelled-out
  `D[k] = D[k] + 1` / `D[k] = 1 + D[k]` / `D[k] = D[k] - 1`, on a dict-like value
  (dict, defaultdict, Counter) or on a fixed-size count array (`[0] * C` or `[0 for _ in range(C)]`
  with C an integer constant), or on a zero-filled table sized from the data (`[0] * (max(A) + 1)`)
  when k is a value read from the input (`A[r]`, the element of `for x in A` or of
  `for i, x in enumerate(A)`, or one field of a row in `for w, l in A` unless reachable code also
  decrements the table, as Kahn's in-degrees; not a loop index, and not inside a worklist loop), or on a
  constant-size table filled with -1 (`[-1] * C`, `[-1 for _ in range(C)]`: -1 marks "not seen yet",
  py-ast-7); or
  `D[k] = D.get(k, 0) + 1` / `D[k] = D.setdefault(k, 0) + 1`; or the conditional forms
  `D[k] = D[k] + 1 if k in D else 1` / `D[k] = 1 if k not in D else D[k] + 1` (py-ast-7); or `s.count(c)` for every c of a loop
  over a constant alphabet or over `set(s)` (a per-letter count key), or `s.rfind(c)` beside
  `s.find(c)` (`s.rindex(c)` beside `s.index(c)`) in such a loop (`s.find(c) == s.rfind(c)`: does c
  occur exactly once?). The same calls for each element of `s` itself are a quadratic scan, not a count.
  Counts kept through a helper (py-ast-7): inside a function, method or closure, `T[e] += d`, `T[e] -= d`,
  `T[e] = T[e] + d` (or `- d`) or `T[e] = T.get(e, 0) + d` (or `- d`), where the table T is a closure
  variable of the kinds above (dict-like, or a fixed-size count array) or a parameter that every call site
  in reachable code binds to such a value (`self._bump(counts, ch, 1)` with `counts = [0] * 26`), and the
  step d is a literal 1 / -1 or a parameter that every call site binds to a literal 1 / -1; at least one
  of T and d is a parameter of the helper.
- hash_map: construction of a dict-like value (dict display, dict comprehension, dict(), dict.fromkeys(),
  defaultdict, OrderedDict, Counter), except (a) a dict used only as a memo cache (see memo) and
  (b) a constant lookup table: a non-empty display with constant keys and values that is never
  written (a display in a tuple-unpacking assignment is judged by the name it binds).
  A counting dict is both counter and hash_map.
- hash_set: construction of a set (set display, set comprehension, set(), frozenset(),
  defaultdict(set)), except a
  constant set display that is never written (a lookup table such as vowels).
- deque: construction of collections.deque, unless that deque is only ever used as a BFS queue
  (see bfs_queue) with no back operation (pop(), appendleft, extendleft, rotate, negative index).
- deque_stack (py-ast-7): a collections.deque that is pushed at the back (.append / .extend) and popped at
  the back (.pop() / .pop(-1)) inside a loop, by a pop that is not a backtracking undo, with no popleft,
  appendleft, extendleft or rotate on it anywhere in reachable code: a deque used only as a stack. Every
  deque_stack is also deque.
- bfs_queue: a FIFO worklist loop: a while loop whose test names a container Q and whose body pops
  Q from the front (Q.popleft(), Q.pop(0), Q.get()) and pushes onto Q; or a frontier loop
  (`while F:` whose body iterates `for x in F` and rebinds F); or `for x in Q` whose body appends
  to Q (a push may be made by a helper that receives Q); or a list walked by an index (`while h < len(Q): x = Q[h]; h += 1; ... Q.append(y)`).
  Heap-driven loops (Dijkstra) and LIFO stacks are not BFS.
- stack_list: a list (not a deque, set, dict or heap) that is both pushed (`.append`, `.extend`,
  `S += [x]`, `S = S + [x]`) and popped from the back (`.pop()`, `.pop(-1)`, `del S[-1]`,
  `del S[-c:]`, `S = S[:-1]`, `S = S[:len(S) - 1]`, or `S[-c:] = [...]` replacing the top), where some
  pop is not a backtracking undo (an undo is a pop statement preceded in the same block by a call into
  a recursive function). Also a string used as a stack: a name bound to a string literal (`res = ""`)
  and otherwise only to concatenations and slices, pushed (`res += ch`, `res = res + ch`) and popped
  (`res = res[:-1]`, `res = res[:len(res) - 1]`) inside loops, with a pop that is not an undo. A deque
  used as a stack is `deque`, never stack_list; an array with a top index (`out[top] = ch; top += 1`,
  `top -= 1`) is not stack_list either.
- query_before_store (py-ast-7): inside one loop body (nested loops included), a counting table is read
  (`T[k]`, `T.get(...)`, `k in T` / `k not in T`) in a statement that comes before the statement of that
  loop that writes it (`T[k] = ...`, `T[k] += ...`), as in the one-pass lookup
  `ans += cnt[(60 - r) % 60]; cnt[r] += 1`. A counting table is a dict, Counter or defaultdict, or a count
  list (`[0] * C`, `[-1] * C`, `[0] * (max(A) + 1)`) written at a computed key, not at a loop index. A read
  inside the storing statement itself (`T[k] = T.get(k, 0) + 1`) does not count; counting everything first
  and combining the counts in a later loop is not query_before_store.
- recursion: a reachable function that calls itself directly or through other functions (mutual
  recursion), excluding a union-find `find` (see union_find).
- memo: a reachable function decorated with functools.lru_cache/cache; or a cache inside a
  recursive function F: a dict or list K, not local to F, that F writes (`K[key] = v`) after (or
  with) a recursive call and returns from as a cache hit (`return K[...]`, `return K.get(...)`).
  K may be a parameter of F that F hands unchanged to its recursive calls (a cache passed down);
  the dict created for it by the caller is then not a hash_map either.
  A map written before the recursive call (clone-graph's old->new map) is a hash_map, not a memo.
- dp_array: a table T (a built list, or a dict, counting dicts included) written as `T[idx] = rhs`
  (or `T[idx] op= rhs`) inside an index loop, with idx using an enclosing loop's index, where rhs,
  a temporary assigned earlier in the same loop and used by rhs, or an `if` test guarding the store
  reads T at another index, reads T at two or more indices, or reads another table; not inside a
  worklist (BFS/Dijkstra) loop; and not prefix-shaped (see prefix_array). Also `T.append(e)` in an
  index loop where e reads T at two or more indices. A sequence the code did not build (the input,
  `self.grid = grid`) never gives dp_array.
- prefix_array: (a) a prefix-shaped table recurrence: `T[i+1] = T[i] op x` (one read of T, offset
  by one in exactly one dimension, plus a non-table operand; prefix sums, prefix max/min, prefix
  products, row prefixes), or a 2-D prefix sum (see prefix_2d), or an in-place pass `A[i] += A[i-1]`
  (also on the input itself, and `A[i] = A[i] + A[i-1]`) with one index loop per dimension of A, or a
  running accumulator bound before the loop and updated in it (`run *= x`, `top = max(top, v)`,
  `if h > top: top = h`) that is written into a table or pushed into a heap each iteration
  (`ans[i] = run`, `out.append(run)`, `heappush(h, (run, i))`, or chained: `run = ans[i] = run + x`),
  or `P[r].append(P[r][-1] + v)`;
  (b) `T.append(T[-1] op x)` in an index loop, x a non-table operand or a constant (a running count
  `bal.append(bal[-1] + 1)`); the last entry may also be read as `T[len(T) - 1]` or as `T[i - 1]` with
  i an enclosing index loop's index (`P = [nums[0]]` then `P.append(nums[i] + P[i - 1])`); (c) itertools.accumulate; (d) a running accumulator
  (`s += x`, bound before an index loop) used inside that loop as a dict/set key (`cnt[s - k]`,
  `s in seen`, `first.get(s)`, `first.setdefault(s, i)`), or a key computed each iteration as a
  sum or difference of such running sums (`diff = ones - zeros`): prefix sums keyed in a hash map;
  (e) a difference array: one loop body doing `T[a] += v` and `T[b] -= v` (or `T[a] = T[a] + v` and
  `T[b] = T[b] - v`) on the same table, or on a dict (`D[a] += v`, `D[a] = D.get(a, 0) + v`), later swept
  by a running prefix (`cur += x`, `cur -= x`, `cur = cur + x` or `cur = cur - x` with x read from T, in a
  for loop over T, enumerate(T), zip(T, ...) or reversed(T), or in a while loop; `T[i] += T[i-1]`,
  `T[i] = T[i] + T[i-1]`, `A[i] = A[i-1] + T[i]`, `P.append(P[-1] + T[i])`, or accumulate(T)). A dict
  counts as swept only when the prefix reads `D[i]` or `D.get(i, 0)` with i the index of
  `for i in range(...)` or a name in the while test, so a sweep over sorted keys stays an event sweep. Two
  separate tables (`on[a] += v`, `off[b] += v`) are not a difference array (py-ast-7: dicts, enumerate /
  zip / reversed, while loops); (f) the Fenwick idiom `i & -i`.
- prefix_2d: a 2-D prefix-sum build. Either the inclusion-exclusion recurrence on one cell, the reads
  at (-1, 0) and (0, -1) added and (-1, -1) subtracted (or the +1 mirror), plus the element: in one
  statement (`P[i][j] = P[i-1][j] + P[i][j-1] - P[i-1][j-1] + x`), through temporaries assigned
  earlier in the loop body, in place (`M[i][j] += M[i-1][j] + M[i][j-1] - M[i-1][j-1]`, operands
  under conditional expressions included), as guarded `+=` / `-=` statements on the same cell, or
  through a local helper whose return value reads those cells; or a running row total plus the cell
  above (`run += a[i][j]; P[i][j] = run + P[i-1][j]`, or `P[i][j] = run` then `P[i][j] += P[i-1][j]`);
  or (py-ast-7) two one-axis cumulative passes over the same table (rows then columns, or the reverse; in
  place or on a copy; in one method or across methods of a class): a store inside loops over both indices
  that adds the one read of the same table at (0, -1) / (0, +1) (`T[i][j] += T[i][j-1]`,
  `T[i][j] = T[i][j-1] + x`), and one that adds its read at (-1, 0) / (+1, 0); rows built as
  `list(accumulate(row))` count as the row pass. Two such stores in the same innermost loop count only
  when neither is under an `if` (a DP's guarded first-row and first-column cases are not two passes).
  Every prefix_2d is also prefix_array. A per-row prefix (`P[i][j+1] = P[i][j] + x`) is not.
- nested_loop: a loop immediately inside another loop of the same function, or a call inside a
  loop to a (non-recursive) helper that itself scans data (a top-level loop not exempt against the
  calling loop, a slice aggregate, or such a helper of its own, up to 3 levels), unless the pair
  is amortized or bounded: either loop iterates a constant (range of constants, a literal, a
  string constant, a name bound only to such a literal); the inner comprehension clause only
  replicates (its variable is unused); the outer loop is a worklist loop (its test or iterable
  names a container its body pops: BFS, Dijkstra, iterative DFS) or a frontier loop or a binary
  search loop; or the inner loop is a while loop that (A) steps or chases a pointer (named in its
  test, or used as a sequence index) that the outer loop never resets (sliding window
  `for r: while bad: drop(s[l]); l += 1`), (B) pops the container
  its test names (monotonic stack `while st and ...: st.pop()`), (C) advances two names of its test
  (two pointers inside a loop, e.g. 3sum), (D) takes a geometric step on a test name (`x //= 2`,
  `i += i & -i`, `n &= n - 1`: a log loop), or is a binary search loop. For a helper's loop, (A)
  applies only to a pointer that is not local to the helper or that the helper hands back. A hidden inner loop counts
  too: inside a loop, sum/max/min/any/all/sorted/set/list/Counter/math.prod over a slice (or
  functools.reduce whose iterable is a slice), also through a name bound to a slice in the same loop
  (`w = s[i:i + m]; Counter(w)`), or `x in` a slice or a list-valued name. A one-clause generator over
  a dict-like value whose element is that dict at the clause variable (`max(cnt[c] for c in cnt)`) is
  not a loop: it reads the same values as `max(cnt.values())`.
- two_index: (a) one loop body (not counting nested loops; binary-search loops excluded) advances
  two pointers, where a pointer is a name stepped by a constant (`l += 1`) and used as a sequence
  index, or chased (`slow = slow.next`, `fast = nums[nums[fast]]`, `a = a.next if a else b`); a
  pointer may also be advanced by a while loop nested directly in that loop, when the inner loop's
  test names it and the outer loop never resets it (`while r < n and a[r] == v: r += 1`; with no
  pointer advanced by the outer body itself, its test must name both pointers); or (b) an index loop
  plus a persistent second index: a name bound before the loop, reassigned inside it (nested loops
  included), and used inside it as a sequence index or in a subtraction with the loop's index itself
  (`r - l + 1`; not `cur - height[i]`), and not recomputed from scratch at the top of a loop body (a
  temporary such as `bit = (x >> b) & 1`), e.g. a sliding window, a read/write pointer or a Lomuto
  partition; a use only as a slice bound of a slice aggregate (`sum(A[l:r])`) is not an index use;
  a name the loop only ever sets to its own index and never subtracts from it (the position of the
  best element so far: `if h[i] > h[peak]: peak = i`) is not a second index (py-ast-6);
  or (c) a fixed window: an index loop over i that reads both A[i] (or the element of
  `enumerate(A)`, or a name unpacked from `enumerate(zip(A, B))`) and A[i - w] (or A[i + w], with
  integer constants allowed: A[i - w - 1], A[i + w - 1]) of the same sequence, w loop-invariant (a
  name that is no loop variable and is not assigned in the loop, or `len(B)` of such a name); a
  local assigned once in the loop as `i + w + c` (`end = start + w - 1`) stands for that index. When
  A is a table, both reads must be direct additive terms of one running sum (`cur += lost[i] -
  lost[i - w]`), not a prefix difference `pre[i + w] - pre[i]`.
- binary_search_loop: a while loop whose test compares two bound names (`lo <= hi`, `lo < hi`,
  `lo + 1 < hi`; for `while True:`, an `if` comparing two names whose body returns or breaks), whose
  body assigns a midpoint from both bounds (`// 2`, `>> 1`, `/ 2`), and
  assigns a bound from that midpoint; or a recursive binary search: a function that halves two of
  its parameters into mid and whose every self-call is a `return f(...)` passing mid (or mid +/- 1)
  as a bound (merge sort, which recurses on both halves, is not).
- union_find: a parent container P tested as `P[x] != x` / `P[x] == x` / `P.setdefault(x, x) != x`
  (a find, recursive or iterative) that reachable code also writes as `P[a] = b` with b different
  from a (union or path compression). A find function (the test is on its parameter) is excluded
  from recursion and memo.
- trie_node: a class whose `__init__` creates a children container (dict, defaultdict, list of
  None) on self, with reachable code inserting a new instance of that same class into it
  (`node.children[c] = TrieNode()`, `.setdefault(c, TrieNode())`, or access to a
  `defaultdict(TrieNode)`); or a nested-dict trie walked by `node = node.setdefault(c, {})` or by
  `node[c] = {}` with `node = node[c]`; or `T = lambda: defaultdict(T)`.
- backtrack_undo: in a recursive function, one block changes state, then (in a later statement of
  the same block) makes a recursive call, then reverts the change: `path.append(x)` ... `path.pop()`,
  `path.append(x)` ... `del path[-1]`, `seen.add(x)` ... `seen.remove(x)`,
  `board[r][c] = '#'` ... `board[r][c] = ch`, `k += v` ...
  `k -= v`. Building a new value per call (`go(s + '(')`) is recursion without undo.
- node_recursion: a recursive function that passes a field of one of its parameters to its
  recursive call (`f(node.left)`, `self.reverseList(head.next)`), or stores a recursive result in a
  field (`root.left = build(...)`): structural recursion over a tree or linked list.
- linked_nodes: a learner-defined class whose __init__ sets two or more fields to None (or to
  parameters defaulting to None), and reachable code outside that __init__ wires two or more of
  those fields to other values (`node.prev = self.head`, `self.head.next = node`): a hand-built
  doubly linked list or tree. A library OrderedDict is not linked_nodes.
- bit_ops: `& | ^ << >> ~` (binary, augmented or unary invert) on integers, or bin(),
  int.bit_count(), int.bit_length(). Not counted: an operand known to be a set, dict, Counter,
  sorted container or bool (a comparison, boolean operator, True/False, a name bound only to such
  values, or an element of a table built from booleans), set views (.keys/.items), and a midpoint
  `(lo + hi) >> 1` inside a binary-search loop. Operands of unknown type count as integers. A reference
  to operator.xor / and_ / or_ / lshift / rshift / inv / invert (`reduce(xor, nums)`) counts too.
- sum_call: a call to builtin sum() (or math.fsum), or a Gauss product `n * (n + 1)` / `n * (n - 1)`
  (a name or call times itself plus or minus one), or (py-ast-7) a loop that adds an input sequence's
  elements into one accumulator: a statement `acc += X[i]` directly in the body of `for i in range(...)`,
  or `acc += x` directly in the body of `for x in X[a:b]`, X an input sequence (a parameter) or a self
  attribute bound to one (`self.nums = nums`, or a copy).
- linear_scan: a linear pass over an input sequence (a parameter of a reachable function): min(A) or
  max(A) of the whole sequence, `A.index(x)`, `A.find(x)` (py-ast-7), a bound `A.index` / `A.find`
  passed as an argument (`map(s.index, s)`, py-ast-7), `x in A` outside any loop, or a loop that is neither
  inside nor around another loop and walks A (`for x in A`, `for i, x in enumerate(A)`, or
  `for i in range(len(A))` / `while i < len(A)` reading A[i]; `n = len(A)` bound once stands for
  `len(A)`: `for i in range(1, n)`). Binary-search loops are not scans.
- loop_depth3: three loops nested in one another in one function, where neither the outer nor the
  inner pair is amortized or bounded (the exemptions of nested_loop): an all-triples scan.
"""

import ast
import copy
import json
import sys

EXTRACTOR_VERSION = "py-ast-8"


class _AnnotatedToPlain(ast.NodeTransformer):
    """`x: T = v` becomes `x = v` (see NORMALIZATION); `x: T` without a value is kept."""

    def visit_AnnAssign(self, node):
        self.generic_visit(node)
        if node.value is None:
            return node
        return ast.copy_location(ast.Assign(targets=[node.target], value=node.value, type_comment=None), node)

FEATURES = (
    "backtrack_undo", "bfs_queue", "binary_search_loop", "bisect_call", "bit_ops", "counter", "deque",
    "deque_stack", "dp_array", "hash_map", "hash_set", "heap", "linear_scan", "linked_nodes", "loop_depth3",
    "memo", "nested_loop", "node_recursion", "ordered_map", "prefix_2d", "prefix_array", "query_before_store",
    "recursion", "sort_call", "stack_list", "sum_call", "trie_node", "two_index", "union_find",
)

KNOWN_MODULES = {"heapq", "collections", "bisect", "itertools", "functools", "sortedcontainers",
                 "queue", "math", "operator", "string", "random", "typing", "sys", "re"}

PREIMPORTED = {}
for _mod, _names in (
    ("heapq", "heappush heappop heapify heappushpop heapreplace nlargest nsmallest merge"),
    ("collections", "deque Counter defaultdict OrderedDict namedtuple"),
    ("bisect", "bisect_left bisect_right insort insort_left insort_right"),
    ("itertools", "accumulate permutations combinations product chain groupby"),
    ("functools", "lru_cache cache reduce cmp_to_key"),
    ("sortedcontainers", "SortedList SortedDict SortedSet SortedKeyList"),
    ("queue", "PriorityQueue Queue"),
):
    for _n in _names.split():
        PREIMPORTED[_n] = _mod + "." + _n

HEAP_FUNCS = {"heapq." + n for n in (
    "heappush", "heappop", "heapify", "heappushpop", "heapreplace", "nlargest", "nsmallest",
    "merge", "_heapify_max", "_heappop_max", "_heapreplace_max", "heappush_max", "heappop_max",
    "heapify_max", "heappushpop_max", "heapreplace_max")}
HEAP_POP_FUNCS = {"heapq.heappop", "heapq._heappop_max", "heapq.heappop_max", "heapq.heapreplace",
                  "heapq.heappushpop"}
HEAP_PUSH_FUNCS = {"heapq.heappush", "heapq.heappush_max", "heapq.heappushpop"}
BISECT_FUNCS = {"bisect.bisect", "bisect.bisect_left", "bisect.bisect_right", "bisect.insort",
                "bisect.insort_left", "bisect.insort_right"}
INSORT_FUNCS = {"bisect.insort", "bisect.insort_left", "bisect.insort_right"}
SORTED_TYPES = {"sortedcontainers.SortedList", "sortedcontainers.SortedDict",
                "sortedcontainers.SortedSet", "sortedcontainers.SortedKeyList"}
DICT_CTORS = {"dict", "collections.defaultdict", "collections.OrderedDict", "collections.Counter"}
SET_CTORS = {"set", "frozenset"}
MEMO_DECORATORS = {"functools.lru_cache", "functools.cache"}
OPERATOR_BIT_FUNCS = {"operator." + n for n in (
    "xor", "and_", "or_", "lshift", "rshift", "inv", "invert", "ixor", "iand", "ior", "ilshift", "irshift",
    "__xor__", "__and__", "__or__", "__lshift__", "__rshift__", "__inv__", "__invert__")}
SLICE_AGGREGATES = {"sum", "max", "min", "any", "all", "sorted", "set", "list", "collections.Counter",
                    "math.prod", "functools.reduce"}
CONST_STR_ATTRS = {"string.ascii_lowercase", "string.ascii_uppercase", "string.ascii_letters",
                   "string.digits", "string.hexdigits", "string.punctuation"}
DICTLIKE = {"dict", "counter", "ddint", "sorted"}
COUNT_KINDS = {"dict", "ddint", "counter", "countarr"}
NONINT = {"set", "dict", "counter", "ddint", "sorted", "bool"}
FUNC_NODES = (ast.FunctionDef, ast.AsyncFunctionDef)
SCOPE_NODES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
COMP_NODES = (ast.ListComp, ast.SetComp, ast.GeneratorExp, ast.DictComp)
LOOP_STMTS = (ast.For, ast.AsyncFor, ast.While)


# Python 3.15 leaves the default ctx=Load() out of ast.dump(), but the comparisons below turn a store into a
# load by that text. show_empty=True writes it out again.
DUMP_ARGS = {"show_empty": True} if sys.version_info >= (3, 15) else {}


def dump(node):
    return ast.dump(node, **DUMP_ARGS) if node is not None else ""


def _copy_expr(node):
    return copy.deepcopy(node)


class _Rename(ast.NodeTransformer):
    """Rename variables in a copied index expression (a helper's parameters to the caller's names)."""

    def __init__(self, mapping):
        self.mapping = mapping

    def visit_Name(self, node):
        if node.id in self.mapping:
            return ast.copy_location(ast.Name(id=self.mapping[node.id], ctx=node.ctx), node)
        return node


def walk_local(stmts):
    """All nodes under `stmts`, not descending into nested function or class bodies (their
    def/class node itself is yielded). Lambda bodies are part of the enclosing function."""
    stack = list(reversed(stmts))
    while stack:
        n = stack.pop()
        yield n
        if isinstance(n, SCOPE_NODES):
            continue
        stack.extend(reversed(list(ast.iter_child_nodes(n))))


def walk_expr(node):
    """Nodes of an expression or statement, not descending into nested scopes."""
    return walk_local([node])


def names_in(node):
    if node is None:
        return set()
    return {n.id for n in walk_expr(node) if isinstance(n, ast.Name)}


def direct_names(node):
    """Names in an expression that are not inside a nested subscript or call argument."""
    out = set()
    stack = [node]
    while stack:
        n = stack.pop()
        if isinstance(n, ast.Name):
            out.add(n.id)
        elif isinstance(n, (ast.Subscript, ast.Call)):
            continue
        else:
            stack.extend(ast.iter_child_nodes(n))
    return out


def flat_stmts(stmts):
    """Statements of a block, descending through if/with/try but not into loops or defs."""
    for s in stmts:
        yield s
        if isinstance(s, (ast.If,)):
            yield from flat_stmts(s.body)
            yield from flat_stmts(s.orelse)
        elif isinstance(s, (ast.With, ast.AsyncWith)):
            yield from flat_stmts(s.body)
        elif isinstance(s, ast.Try):
            yield from flat_stmts(s.body)
            for h in s.handlers:
                yield from flat_stmts(h.body)
            yield from flat_stmts(s.orelse)
            yield from flat_stmts(s.finalbody)


def int_const(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, int) and not isinstance(node.value, bool):
        return node.value
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        v = int_const(node.operand)
        return -v if v is not None else None
    return None


def is_const_literal(node):
    if isinstance(node, ast.Constant):
        return True
    if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        return all(is_const_literal(e) for e in node.elts)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        return is_const_literal(node.operand)
    return False


def is_boolish(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, bool):
        return True
    if isinstance(node, (ast.Compare, ast.BoolOp)):
        return True
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        return True
    return False


def offset_of(expr):
    """(base_dump, constant) for `e + c` / `e - c` / `e`."""
    if isinstance(expr, ast.BinOp) and isinstance(expr.op, (ast.Add, ast.Sub)):
        c = int_const(expr.right)
        if c is not None:
            base, c0 = offset_of(expr.left)
            return base, c0 + (c if isinstance(expr.op, ast.Add) else -c)
        c = int_const(expr.left)
        if c is not None and isinstance(expr.op, ast.Add):
            base, c0 = offset_of(expr.right)
            return base, c0 + c
    return dump(expr), 0


def index_offsets(store_idx, read_idx):
    """Per-dimension constant offsets of a read relative to a store, or None if not comparable."""
    if len(store_idx) != len(read_idx):
        return None
    out = []
    for a, b in zip(store_idx, read_idx):
        ba, ca = offset_of(a)
        bb, cb = offset_of(b)
        if ba != bb:
            return None
        out.append(cb - ca)
    return tuple(out)


def subscript_chain(node):
    """For T[i][j] return (T_expr, [i, j]); slices are kept as expressions."""
    idx = []
    while isinstance(node, ast.Subscript):
        sl = node.slice
        if sys.version_info < (3, 9) and isinstance(sl, ast.Index):  # pragma: no cover
            sl = sl.value
        idx.append(sl)
        node = node.value
    idx.reverse()
    return node, idx


def sub_slice(node):
    sl = node.slice
    if sys.version_info < (3, 9) and isinstance(sl, ast.Index):  # pragma: no cover
        sl = sl.value
    return sl


class Func(object):
    def __init__(self, node, qual, cls, parent):
        self.node = node
        self.qual = qual
        self.cls = cls
        self.parent = parent
        self.nested = {}
        self.locals = set()
        self.outer_decl = set()
        self.global_decl = set()
        self.params = []
        self.self_name = None
        self.first_bind = {}


class Klass(object):
    def __init__(self, node):
        self.node = node
        self.name = node.name
        self.methods = {}
        self.bases = [b.id for b in node.bases if isinstance(b, ast.Name)]


class Loop(object):
    """A statement loop or one `for` clause of a comprehension."""

    def __init__(self, kind, node, func, gen_index=None):
        self.kind = kind          # 'for' | 'while' | 'gen'
        self.node = node
        self.func = func
        self.gen_index = gen_index
        self.parent = None
        self.targets = set()
        self.index_vars = set()
        self.iter = None
        self.test = None
        self.body = []
        self.is_bs = False
        self.is_drain = False
        self.is_frontier = False
        self.const_bounded = False
        self.replication = False
        if kind == "gen":
            g = node.generators[gen_index]
            self.iter = g.iter
            self.targets = names_in(g.target)
        elif kind == "for":
            self.iter = node.iter
            self.targets = names_in(node.target)
            self.body = node.body
            self._index_vars(node.target, node.iter)
        else:
            self.test = node.test
            self.body = node.body

    def _index_vars(self, target, it):
        if isinstance(it, ast.Call) and isinstance(it.func, ast.Name):
            if it.func.id == "reversed" and it.args and isinstance(it.args[0], ast.Call) \
                    and isinstance(it.args[0].func, ast.Name) and it.args[0].func.id == "range":
                it = it.args[0]  # reversed(range(...)) counts down an index; reversed(A) yields elements
            if it.func.id == "range" and isinstance(target, ast.Name):
                self.index_vars.add(target.id)
            elif it.func.id == "enumerate" and isinstance(target, ast.Tuple) and target.elts \
                    and isinstance(target.elts[0], ast.Name):
                self.index_vars.add(target.elts[0].id)

    def inner_nodes(self):
        """Nodes executed per iteration (not descending into nested scopes)."""
        if self.kind == "gen":
            comp = self.node
            gens = comp.generators
            parts = list(gens[self.gen_index].ifs)
            for g in gens[self.gen_index + 1:]:
                parts.append(g.iter)
                parts.extend(g.ifs)
                parts.append(g.target)
            if isinstance(comp, ast.DictComp):
                parts.extend([comp.key, comp.value])
            else:
                parts.append(comp.elt)
            return list(walk_local(parts))
        parts = list(self.body)
        if self.test is not None:
            parts = [self.test] + parts
        return list(walk_local(parts))


class Extractor(object):
    def __init__(self, tree, entry):
        self.tree = tree
        self.entry = entry
        self.parent = {}
        for n in ast.walk(tree):
            for c in ast.iter_child_nodes(n):
                self.parent[c] = n
        self.funcs = {}          # id(def node) -> Func
        self.classes = {}        # name -> Klass
        self.module_funcs = {}   # name -> Func
        self.module_names = set()
        self.aliases = {}        # local import name -> canonical dotted name
        self.kinds = {}          # var key -> set of kinds
        self.const_keys = set()  # var keys bound only to constant literals
        self.lambdas = {}        # var key -> (lambda node, Func or None) for `make = lambda: ...`
        self.feat = dict((f, 0) for f in FEATURES)
        self._collect()

    # ------------------------------------------------------------------ program model
    def _collect(self):
        for n in ast.walk(self.tree):
            if isinstance(n, ast.Import):
                for a in n.names:
                    if a.asname:
                        self.aliases[a.asname] = a.name
                    else:
                        top = a.name.split(".")[0]
                        self.aliases[top] = top
            elif isinstance(n, ast.ImportFrom) and n.module:
                for a in n.names:
                    if a.name == "*":
                        for k, v in PREIMPORTED.items():
                            if v.startswith(n.module + "."):
                                self.aliases.setdefault(k, v)
                    else:
                        self.aliases[a.asname or a.name] = n.module + "." + a.name
        for st in self.tree.body:
            self._collect_stmt(st, None, None, "")
        for st in self.tree.body:
            if isinstance(st, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
                tg = st.targets if isinstance(st, ast.Assign) else [st.target]
                for t in tg:
                    self.module_names |= names_in(t)
            elif isinstance(st, (ast.For, ast.With)):
                for n in walk_expr(st):
                    if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store):
                        self.module_names.add(n.id)

    def _collect_stmt(self, st, cls, parent_func, prefix):
        if isinstance(st, FUNC_NODES):
            qual = prefix + st.name
            f = Func(st, qual, cls, parent_func)
            self.funcs[id(st)] = f
            if cls is not None and parent_func is None:
                cls.methods[st.name] = f
            elif parent_func is not None:
                parent_func.nested[st.name] = f
            else:
                self.module_funcs[st.name] = f
            self._scan_func(f)
            for n in walk_local(st.body):
                if isinstance(n, SCOPE_NODES):
                    self._collect_stmt(n, cls if isinstance(n, FUNC_NODES) else None, f, qual + ".")
        elif isinstance(st, ast.ClassDef):
            k = Klass(st)
            self.classes[st.name] = k
            if parent_func is not None:
                parent_func.locals.add(st.name)
            for b in st.body:
                if isinstance(b, SCOPE_NODES):
                    self._collect_stmt(b, k, None, st.name + ".")
                elif isinstance(b, (ast.Assign, ast.AnnAssign)):
                    tg = b.targets if isinstance(b, ast.Assign) else [b.target]
                    for t in tg:
                        if isinstance(t, ast.Name) and b.value is not None and is_const_literal(b.value):
                            self.const_keys.add("@" + st.name + "." + t.id)
        elif isinstance(st, (ast.If, ast.Try, ast.With)):
            for n in ast.iter_child_nodes(st):
                if isinstance(n, ast.stmt):
                    self._collect_stmt(n, cls, parent_func, prefix)
            if isinstance(st, ast.Try):
                for h in st.handlers:
                    for n in h.body:
                        self._collect_stmt(n, cls, parent_func, prefix)

    def _scan_func(self, f):
        node = f.node
        a = node.args
        params = [x.arg for x in getattr(a, "posonlyargs", [])] + [x.arg for x in a.args]
        params += [x.arg for x in a.kwonlyargs]
        if a.vararg:
            params.append(a.vararg.arg)
        if a.kwarg:
            params.append(a.kwarg.arg)
        f.params = params
        is_static = any(isinstance(d, ast.Name) and d.id == "staticmethod" for d in node.decorator_list)
        if f.cls is not None and f.parent is None and params and not is_static:
            f.self_name = params[0]
        for p in params:
            f.locals.add(p)
            f.first_bind[p] = node.lineno
        for n in walk_local(node.body):
            if isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Store, ast.Del)):
                f.locals.add(n.id)
                f.first_bind.setdefault(n.id, getattr(n, "lineno", node.lineno))
            elif isinstance(n, SCOPE_NODES) and n is not node:
                f.locals.add(n.name)
            elif isinstance(n, ast.Nonlocal):
                f.outer_decl.update(n.names)
            elif isinstance(n, ast.Global):
                f.global_decl.update(n.names)
            elif isinstance(n, ast.ExceptHandler) and n.name:
                f.locals.add(n.name)
        f.locals -= f.outer_decl
        f.locals -= f.global_decl

    # ------------------------------------------------------------------ name resolution
    def resolve(self, func, name):
        f = func
        while f is not None:
            if name in f.global_decl:
                f = None
                break
            if name in f.nested:
                return ("func", f.nested[name])
            if name in f.locals:
                if name in self.classes and any(
                        isinstance(n, ast.ClassDef) and n.name == name for n in walk_local(f.node.body)):
                    return ("class", self.classes[name])
                return ("var", (f.qual, name), f)
            f = f.parent
        if name in self.module_funcs:
            return ("func", self.module_funcs[name])
        if name in self.classes:
            return ("class", self.classes[name])
        if name in self.aliases:
            return ("import", self.aliases[name])
        if name in self.module_names:
            return ("var", ("<module>", name), None)
        if name in PREIMPORTED:
            return ("import", PREIMPORTED[name])
        if name in KNOWN_MODULES:
            return ("import", name)
        return ("builtin", name)

    def qualify(self, expr, func):
        if isinstance(expr, ast.Name):
            r = self.resolve(func, expr.id)
            if r[0] in ("import", "builtin"):
                return r[1]
            return None
        if isinstance(expr, ast.Attribute):
            base = self.qualify(expr.value, func)
            if base and (base in KNOWN_MODULES or "." in base or base in self.aliases.values()):
                return base + "." + expr.attr
        return None

    def callname(self, call, func):
        if isinstance(call.func, ast.Attribute) and call.func.attr == "fromkeys" \
                and self.qualify(call.func.value, func) in ("dict", "collections.OrderedDict"):
            return self.qualify(call.func.value, func)  # dict.fromkeys(keys, 0) builds a dict (py-ast-7)
        q = self.qualify(call.func, func)
        if q == "bisect":
            return "bisect.bisect"
        return q

    def self_class(self, func, name):
        """The class whose instance `name` is, if `name` is a method's self parameter in scope."""
        r = self.resolve(func, name)
        if r[0] == "var" and r[2] is not None and r[2].self_name == name and r[2].cls is not None:
            return r[2].cls
        return None

    def ekey(self, expr, func):
        if isinstance(expr, ast.Name):
            r = self.resolve(func, expr.id)
            if r[0] == "var":
                return "v:%s:%s" % r[1]
            return None
        if isinstance(expr, ast.Attribute) and isinstance(expr.value, ast.Name):
            c = self.self_class(func, expr.value.id)
            if c is not None:
                return "@%s.%s" % (c.name, expr.attr)
        return None

    def ckey(self, expr, func):
        k = self.ekey(expr, func)
        return k if k is not None else "d:" + dump(expr)

    def kinds_of(self, expr, func):
        k = self.ekey(expr, func)
        return self.kinds.get(k, set()) if k else set()

    def find_method(self, klass, name, seen=None):
        if name in klass.methods:
            return klass.methods[name]
        seen = seen or set()
        seen.add(klass.name)
        for b in klass.bases:
            if b in self.classes and b not in seen:
                m = self.find_method(self.classes[b], name, seen)
                if m:
                    return m
        return None

    def enclosing_class(self, func):
        f = func
        while f is not None:
            if f.cls is not None:
                return f.cls
            f = f.parent
        return None

    # ------------------------------------------------------------------ reachability
    def entries(self):
        sol = self.classes.get("Solution")
        e = self.entry
        if sol is not None:
            if e and e in sol.methods:
                return [sol.methods[e]]
            if not e or not self._entry_elsewhere(e):
                return self._public(sol)
        if e:
            hit = self._entry_elsewhere(e)
            if hit:
                return hit
        instantiated = set()
        for f in self.funcs.values():
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Name) and n.id in self.classes:
                    owner = self.enclosing_class(f)
                    if owner is None or owner.name != n.id:
                        instantiated.add(n.id)
        top = [st.name for st in self.tree.body if isinstance(st, ast.ClassDef)]
        design = [c for c in top if c not in instantiated] or top
        out = []
        for c in design:
            out += self._public(self.classes[c])
        if not out:
            out = list(self.module_funcs.values())
        return out

    @staticmethod
    def _public(klass):
        """Public methods plus __init__. LeetCode's entry names never contain an underscore, so
        when a class has public methods without one, snake_case public methods are helpers."""
        pub = [n for n in klass.methods if not n.startswith("_")]
        camel = [n for n in pub if "_" not in n]
        names = camel if camel else pub
        out = [klass.methods[n] for n in names]
        if "__init__" in klass.methods:
            out.append(klass.methods["__init__"])
        return out

    def _entry_elsewhere(self, e):
        if e in self.classes:
            k = self.classes[e]
            return [m for n, m in k.methods.items() if not n.startswith("_") or n == "__init__"]
        for k in self.classes.values():
            if e in k.methods:
                res = [k.methods[e]]
                if "__init__" in k.methods:
                    res.append(k.methods["__init__"])
                return res
        if e in self.module_funcs:
            return [self.module_funcs[e]]
        return None

    def callees(self, f, calls_only):
        out = []
        cls = self.enclosing_class(f)
        for n in walk_local(f.node.body):
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load):
                if calls_only and not (isinstance(self.parent.get(n), ast.Call) and self.parent[n].func is n):
                    continue
                r = self.resolve(f, n.id)
                if r[0] == "func":
                    out.append(r[1])
                elif r[0] == "class" and not calls_only:
                    out.extend(r[1].methods.values())
            elif isinstance(n, ast.Attribute) and isinstance(n.ctx, ast.Load):
                if calls_only and not (isinstance(self.parent.get(n), ast.Call) and self.parent[n].func is n):
                    continue
                target = None
                if isinstance(n.value, ast.Name):
                    sc = self.self_class(f, n.value.id)
                    if sc is None and n.value.id == "cls" and cls is not None:
                        sc = cls
                    if sc is not None:
                        target = self.find_method(sc, n.attr)
                    else:
                        r = self.resolve(f, n.value.id)
                        if r[0] == "class":
                            target = self.find_method(r[1], n.attr)
                if target is None and cls is not None and n.attr in cls.methods \
                        and isinstance(self.parent.get(n), ast.Call) and self.parent[n].func is n \
                        and ("obj:" + cls.name) in self.kinds_of(n.value, f):
                    target = cls.methods[n.attr]
                if target is not None:
                    out.append(target)
        return out

    def reachable_funcs(self):
        seen = {}
        order = []
        work = list(self.entries())
        while work:
            f = work.pop()
            if id(f.node) in seen:
                continue
            seen[id(f.node)] = f
            order.append(f)
            work.extend(self.callees(f, calls_only=False))
        return order

    # ------------------------------------------------------------------ kinds
    def kind_of(self, v, func):
        if isinstance(v, (ast.Dict, ast.DictComp)):
            return {"dict"}
        if isinstance(v, (ast.Set, ast.SetComp)):
            return {"set"}
        if isinstance(v, ast.List):
            k = {"list", "table"}
            if v.elts and all(is_boolish(e) for e in v.elts):
                k.add("booltable")
            return k
        if isinstance(v, ast.ListComp):
            k = {"list", "table"}
            elt = v.elt
            if is_boolish(elt) or (isinstance(elt, ast.BinOp) and self._bool_list_mult(elt)):
                k.add("booltable")
            g = v.generators[0]
            if len(v.generators) == 1 and int_const(elt) == 0:
                k.add("zerotable")
                if self._const_range(g.iter, func):
                    k.add("countarr")
            elif len(v.generators) == 1 and int_const(elt) == -1 and self._const_range(g.iter, func):
                k.add("countarr")  # py-ast-7: [-1 for _ in range(C)], -1 marking "not seen yet"
            return k
        if isinstance(v, ast.BinOp) and isinstance(v.op, (ast.Mult, ast.Add)):
            sides = [v.left, v.right]
            if any(isinstance(s, (ast.List, ast.ListComp)) or "table" in self.kind_of_shallow(s, func) for s in sides):
                k = {"list", "table"}
                if self._bool_list_mult(v):
                    k.add("booltable")
                if isinstance(v.op, ast.Mult):
                    lst = [s for s in sides if isinstance(s, ast.List)]
                    oth = [s for s in sides if not isinstance(s, ast.List)]
                    if lst and oth and lst[0].elts and all(int_const(e) == 0 for e in lst[0].elts):
                        if len(lst[0].elts) == 1:
                            k.add("zerotable")
                        if self._const_int(oth[0], func):
                            k.add("countarr")
                    elif lst and oth and len(lst[0].elts) == 1 and int_const(lst[0].elts[0]) == -1 \
                            and self._const_int(oth[0], func):
                        k.add("countarr")  # py-ast-7: [-1] * C, -1 marking "not seen yet"
                return k
            return set()
        if isinstance(v, ast.Call):
            q = self.callname(v, func)
            if q in ("dict", "collections.OrderedDict"):
                return {"dict"}
            if q == "collections.defaultdict":
                if v.args and isinstance(v.args[0], ast.Name) and v.args[0].id == "int":
                    return {"dict", "ddint"}
                return {"dict"}
            if q == "collections.Counter":
                return {"dict", "counter"}
            if q in SET_CTORS:
                return {"set"}
            if q == "collections.deque":
                return {"deque"}
            if q in SORTED_TYPES:
                return {"sorted"}
            if q == "list" and len(v.args) == 1 and isinstance(v.args[0], (ast.Name, ast.Attribute)) \
                    and not self.kind_of_shallow(v.args[0], func):
                return self._copy_kind(v.args[0], func)  # list(nums): a copy of the input
            if q in ("list", "sorted"):
                return {"list"}
            if q == "bool":
                return {"bool"}
            if q in ("copy.copy", "copy.deepcopy") and len(v.args) == 1:
                return self._copy_kind(v.args[0], func)
            if isinstance(v.func, ast.Name):
                r = self.resolve(func, v.func.id)
                if r[0] == "class":
                    return {"obj:" + r[1].name}
                if r[0] == "var" and self.ekey(v.func, func) in self.lambdas:
                    lam, lf = self.lambdas[self.ekey(v.func, func)]
                    return self.kind_of(lam.body, lf) & {"list", "table", "booltable", "countarr", "zerotable"}
                if r[0] == "func" and self._returns_table(r[1]):
                    return {"list", "table"}
            if isinstance(v.func, ast.Attribute) and v.func.attr == "copy" and not v.args:
                return self._copy_kind(v.func.value, func)
            if isinstance(v.func, ast.Attribute) and v.func.attr in ("keys", "items", "values"):
                return {"set"}
            return set()
        if isinstance(v, ast.Subscript) and isinstance(sub_slice(v), ast.Slice):
            sl = sub_slice(v)
            if sl.lower is None and sl.upper is None and sl.step is None:
                if isinstance(v.value, (ast.Name, ast.Attribute)):
                    return self._copy_kind(v.value, func)  # X[:] is a full copy
                if isinstance(v.value, ast.Subscript):
                    return self.kind_of(v.value, func)     # X[:][:]
            return set(self.kind_of_shallow(v.value, func))
        if isinstance(v, ast.Name) or isinstance(v, ast.Attribute):
            return set(self.kind_of_shallow(v, func))
        if is_boolish(v):
            return {"bool"}
        if isinstance(v, ast.IfExp):
            return self.kind_of(v.body, func) | self.kind_of(v.orelse, func)
        if isinstance(v, ast.BinOp) and isinstance(v.op, (ast.BitOr, ast.BitAnd, ast.BitXor, ast.Sub)):
            ks = self.kind_of(v.left, func) | self.kind_of(v.right, func)
            if "set" in ks:
                return {"set"}
        return set()

    def kind_of_shallow(self, v, func):
        k = self.ekey(v, func)
        return self.kinds.get(k, set()) if k else set()

    def _copy_kind(self, src, func):
        """A full copy of a sequence (X[:], list(X), X.copy(), copy.copy(X)) is a table the code
        builds itself; a copy of a set, dict, deque or sorted container keeps that container's kind."""
        ks = set(self.kind_of_shallow(src, func))
        if ks & {"set", "dict", "counter", "ddint", "deque", "sorted"}:
            return ks
        if "table" in ks:
            return ks
        return ks | {"list", "table", "copy"}

    def _returns_table(self, g):
        """A helper (or lambda body) whose every return value is a list display, comprehension or
        `[x] * n`: a table builder (`grid = make()`)."""
        rets = [n.value for n in walk_local(g.node.body) if isinstance(n, ast.Return)]
        return bool(rets) and all(r is not None and isinstance(r, (ast.List, ast.ListComp, ast.BinOp))
                                  and "table" in self.kind_of(r, g) for r in rets)

    def _bool_list_mult(self, v):
        for s in (v.left, v.right):
            if isinstance(s, ast.List) and s.elts and all(is_boolish(e) for e in s.elts):
                return True
            if isinstance(s, ast.BinOp) and self._bool_list_mult(s):
                return True
        return False

    def _const_int(self, node, func):
        if int_const(node) is not None:
            return True
        if isinstance(node, ast.Name):
            k = self.ekey(node, func)
            return k in self.const_keys
        if isinstance(node, ast.BinOp):
            return self._const_int(node.left, func) and self._const_int(node.right, func)
        return False

    def _const_range(self, it, func):
        if isinstance(it, ast.Call) and isinstance(it.func, ast.Name) and it.func.id in ("range", "reversed"):
            if it.func.id == "reversed":
                return bool(it.args) and self._const_range(it.args[0], func)
            return bool(it.args) and all(self._const_int(a, func) for a in it.args)
        return False

    def compute_kinds(self, funcs):
        assigns = []
        for f in funcs:
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Assign):
                    for t in n.targets:
                        assigns.extend(self._pairs(t, n.value, f))
                elif isinstance(n, ast.AnnAssign) and n.value is not None:
                    assigns.extend(self._pairs(n.target, n.value, f))
                elif isinstance(n, ast.NamedExpr):
                    assigns.extend(self._pairs(n.target, n.value, f))
        for st in self.tree.body:
            if isinstance(st, ast.Assign):
                for t in st.targets:
                    if isinstance(t, ast.Name) and is_const_literal(st.value):
                        self.const_keys.add("v:<module>:" + t.id)
                    if isinstance(t, ast.Name) and isinstance(st.value, ast.Lambda):
                        self.lambdas["v:<module>:" + t.id] = (st.value, None)
        for key, v, f in assigns:
            if isinstance(v, ast.Lambda):
                self.lambdas[key] = (v, f)
        # names bound only to constant literals (direction lists, alphabet sizes)
        const_ok = {}
        for key, v, f in assigns:
            const_ok[key] = const_ok.get(key, True) and is_const_literal(v)
        self.const_keys |= {k for k, ok in const_ok.items() if ok}
        for _ in range(3):
            for key, v, f in assigns:
                ks = self.kind_of(v, f)
                if ks:
                    self.kinds.setdefault(key, set()).update(ks)

    def _pairs(self, t, v, f):
        if isinstance(t, (ast.Tuple, ast.List)):
            if isinstance(v, (ast.Tuple, ast.List)) and len(v.elts) == len(t.elts):
                out = []
                for a, b in zip(t.elts, v.elts):
                    out.extend(self._pairs(a, b, f))
                return out
            if isinstance(v, (ast.ListComp, ast.GeneratorExp)) and len(v.generators) == 1 \
                    and isinstance(v.elt, (ast.List, ast.ListComp, ast.BinOp)) \
                    and not (names_in(v.elt) & names_in(v.generators[0].target)):
                # py-ast-6: `a, b, c = ([0] * n for _ in range(3))` binds each name to one fresh table
                out = []
                for a in t.elts:
                    out.extend(self._pairs(a, v.elt, f))
                return out
            return []
        k = self.ekey(t, f)
        return [(k, v, f)] if k else []

    # ------------------------------------------------------------------ loops
    def loops_of(self, f):
        loops = {}
        for n in walk_local(f.node.body):
            if isinstance(n, (ast.For, ast.AsyncFor)):
                loops[id(n)] = Loop("for", n, f)
            elif isinstance(n, ast.While):
                loops[id(n)] = Loop("while", n, f)
            elif isinstance(n, COMP_NODES):
                for i in range(len(n.generators)):
                    loops[(id(n), i)] = Loop("gen", n, f, i)
        return loops

    def enclosing(self, node, loops):
        """Enclosing loops of `node`, innermost first, within its function."""
        res = []
        child = node
        p = self.parent.get(node)
        path = [node]
        while p is not None and not isinstance(p, SCOPE_NODES + (ast.Module, ast.Lambda)):
            if isinstance(p, (ast.For, ast.AsyncFor)):
                if child in p.body:
                    res.append(loops[id(p)])
            elif isinstance(p, ast.While):
                if child in p.body or child is p.test:
                    res.append(loops[id(p)])
            elif isinstance(p, COMP_NODES):
                gens = p.generators
                if isinstance(child, ast.comprehension):
                    k = gens.index(child)
                    gc = path[-2] if len(path) >= 2 else None
                    upto = k if gc is child.iter else k + 1
                else:
                    upto = len(gens)
                for i in range(upto - 1, -1, -1):
                    res.append(loops[(id(p), i)])
            path.append(p)
            child = p
            p = self.parent.get(p)
        return res

    def containers_popped(self, nodes, f):
        front, back, pushed = set(), set(), set()
        for n in nodes:
            if not isinstance(n, ast.Call):
                continue
            fn = n.func
            if isinstance(fn, ast.Attribute):
                k = self.ckey(fn.value, f)
                if fn.attr == "popleft" or (fn.attr == "get" and not n.args and "dict" not in self.kinds_of(fn.value, f)):
                    front.add(k)
                elif fn.attr == "pop":
                    if n.args and int_const(n.args[0]) == 0:
                        front.add(k)
                    elif not n.args or int_const(n.args[0]) == -1:
                        back.add(k)
                elif fn.attr in ("append", "extend", "appendleft", "put", "add"):
                    pushed.add(k)
            for g in self.callees_of_call(n, f):
                params = g.params[1:] if g.self_name else g.params
                for i, a in enumerate(n.args):
                    if i < len(params) and self._param_pushed(g, params[i]):
                        pushed.add(self.ckey(a, f))
            q = self.callname(n, f)
            if q in HEAP_POP_FUNCS and n.args:
                back.add(self.ckey(n.args[0], f))
            if q in HEAP_PUSH_FUNCS and n.args:
                pushed.add(self.ckey(n.args[0], f))
        return front, back, pushed

    def _param_pushed(self, g, pname):
        for n in walk_local(g.node.body):
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) \
                    and n.func.attr in ("append", "extend", "appendleft") \
                    and isinstance(n.func.value, ast.Name) and n.func.value.id == pname:
                return True
        return False

    def referenced_containers(self, expr, f):
        out = set()
        if expr is None:
            return out
        for n in walk_expr(expr):
            if isinstance(n, (ast.Name, ast.Attribute)):
                out.add(self.ckey(n, f))
        return out

    def analyze_loops(self, f, loops):
        for L in loops.values():
            if L.kind == "gen":
                L.const_bounded = self._const_iter(L.iter, f)
                comp = L.node
                later = L.inner_nodes()
                used = set()
                for x in later:
                    if isinstance(x, ast.Name) and isinstance(x.ctx, ast.Load):
                        used.add(x.id)
                L.replication = not (L.targets & used)
                if L.gen_index > 0:
                    L.parent = loops[(id(comp), L.gen_index - 1)]
                else:
                    enc = self.enclosing(comp, loops)
                    L.parent = enc[0] if enc else None
                continue
            enc = self.enclosing(L.node, loops)
            L.parent = enc[0] if enc else None
            inner = L.inner_nodes()
            front, back, pushed = self.containers_popped(inner, f)
            ref = self.referenced_containers(L.test if L.kind == "while" else L.iter, f)
            L.is_drain = bool(ref & (front | back))
            if L.kind == "for":
                L.const_bounded = self._const_iter(L.iter, f)
            if L.kind == "while":
                L.is_bs = self._is_bs(L, f)
                if not L.is_bs:
                    # `while i < n: ... s[i] ... i += 1`: i is the loop's index, as a for loop's range variable is
                    adv = self.advanced(L.body)
                    L.index_vars = {x for x in names_in(L.test)
                                    if adv.get(x) == "step" and x in self._seq_index_names(f)}
                q = self._index_queue(L, f, pushed)
                if q is not None:
                    L.is_drain = True
                    self.bfs_keys.add(q)
                    self.feat["bfs_queue"] = 1
                for q in ref & front & pushed:
                    self.bfs_keys.add(q)
                    self.feat["bfs_queue"] = 1
                rebinds = set()
                for s in flat_stmts(L.body):
                    if isinstance(s, ast.Assign):
                        for t in s.targets:
                            rebinds.add(self.ckey(t, f))
                for s in walk_local(L.body):
                    if isinstance(s, (ast.For, ast.AsyncFor)):
                        ik = self.ckey(s.iter, f)
                        if ik in ref and ik in rebinds:
                            L.is_frontier = True
                            self.feat["bfs_queue"] = 1
                            self.bfs_keys.add(ik)
            else:
                ik = self.ckey(L.iter, f)
                if (isinstance(L.iter, (ast.Name, ast.Attribute))) and ik in pushed:
                    self.feat["bfs_queue"] = 1
                    self.bfs_keys.add(ik)

    def _index_queue(self, L, f, pushed):
        """`while h < len(Q): x = Q[h]; h += 1; ... Q.append(y)`: a FIFO walked by an index."""
        t = L.test
        if not (isinstance(t, ast.Compare) and len(t.ops) == 1 and isinstance(t.ops[0], ast.Lt)
                and isinstance(t.left, ast.Name) and isinstance(t.comparators[0], ast.Call)
                and isinstance(t.comparators[0].func, ast.Name) and t.comparators[0].func.id == "len"
                and t.comparators[0].args):
            return None
        h = t.left.id
        qexpr = t.comparators[0].args[0]
        qk = self.ckey(qexpr, f)
        if qk not in pushed or self.advanced(L.body).get(h) != "step":
            return None
        for n in L.inner_nodes():
            if isinstance(n, ast.Subscript) and self.ckey(n.value, f) == qk \
                    and isinstance(sub_slice(n), ast.Name) and sub_slice(n).id == h:
                return qk
        return None

    def _const_iter(self, it, f):
        if self._const_range(it, f):
            return True
        if is_const_literal(it):
            return True
        if isinstance(it, (ast.Tuple, ast.List, ast.Set)) and not any(isinstance(e, ast.Starred) for e in it.elts):
            return True  # a display has a fixed length
        if isinstance(it, (ast.Name, ast.Attribute)):
            k = self.ekey(it, f)
            if k in self.const_keys:
                return True
            q = self.qualify(it, f)
            if q in CONST_STR_ATTRS:
                return True
        return False

    def _is_bs(self, L, f):
        test_names = set()
        for n in walk_expr(L.test):
            if isinstance(n, ast.Compare):
                test_names |= names_in(n)
        if isinstance(L.test, ast.Constant) and L.test.value in (True, 1):
            # `while True:` whose body exits (return/break) when the two bounds meet
            for s in flat_stmts(L.body):
                if isinstance(s, ast.If) and isinstance(s.test, ast.Compare) and len(s.test.ops) == 1 \
                        and isinstance(s.test.left, ast.Name) and isinstance(s.test.comparators[0], ast.Name) \
                        and any(isinstance(b, (ast.Return, ast.Break)) for b in s.body):
                    test_names |= names_in(s.test)
        if len(test_names) < 2:
            return False
        mids = set()
        for s in flat_stmts(L.body):
            if isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.targets[0], ast.Name):
                v = s.value
                halving = False
                for n in walk_expr(v):
                    if isinstance(n, ast.BinOp):
                        if isinstance(n.op, ast.FloorDiv) and int_const(n.right) == 2:
                            halving = True
                        if isinstance(n.op, ast.RShift) and int_const(n.right) == 1:
                            halving = True
                        if isinstance(n.op, ast.Div) and int_const(n.right) == 2:
                            halving = True
                if halving and len(names_in(v) & test_names) >= 2:
                    mids.add(s.targets[0].id)
        if not mids:
            return False
        for s in flat_stmts(L.body):
            if isinstance(s, ast.Assign):
                for t in s.targets:
                    if names_in(t) & test_names and names_in(s.value) & mids:
                        return True
        return False

    def advanced(self, stmts):
        """name -> 'step' | 'chase' | 'self' | 'reset' for assignments in a loop body (no nested loops)."""
        out = {}

        def note(name, form):
            prev = out.get(name)
            rank = {"reset": 0, "self": 1, "step": 2, "chase": 3}
            if prev is None or rank[form] > rank[prev]:
                out[name] = form

        def assign(t, v):
            if isinstance(t, (ast.Tuple, ast.List)):
                if isinstance(v, (ast.Tuple, ast.List)) and len(v.elts) == len(t.elts):
                    for a, b in zip(t.elts, v.elts):
                        assign(a, b)
                else:
                    for a in t.elts:
                        if isinstance(a, ast.Name):
                            note(a.id, "reset")
                return
            if not isinstance(t, ast.Name):
                return
            x = t.id
            if x not in names_in(v):
                note(x, "reset")
                return
            if isinstance(v, ast.IfExp):
                v = v.body if x in names_in(v.body) else v.orelse
            base = v
            while isinstance(base, ast.Attribute):
                base = base.value
            if base is not v and isinstance(base, ast.Name) and base.id == x:
                note(x, "chase")
                return
            if isinstance(v, ast.Subscript):
                b, idx = subscript_chain(v)
                if not (isinstance(b, ast.Name) and b.id == x) and any(x in names_in(i) for i in idx):
                    note(x, "chase")
                    return
            if isinstance(v, ast.BinOp) and isinstance(v.op, (ast.Add, ast.Sub)):
                bs, c = offset_of(v)
                if bs == dump(ast.Name(id=x, ctx=ast.Load())) and c != 0:
                    note(x, "step")
                    return
            note(x, "self")

        for s in flat_stmts(stmts):
            if isinstance(s, ast.AugAssign) and isinstance(s.target, ast.Name):
                if isinstance(s.op, (ast.Add, ast.Sub)) and int_const(s.value) is not None:
                    note(s.target.id, "step")
                else:
                    note(s.target.id, "self")
            elif isinstance(s, ast.Assign):
                for t in s.targets:
                    assign(t, s.value)
        return out

    # ------------------------------------------------------------------ main analysis
    def run(self):
        funcs = self.reachable_funcs()
        self.reach = funcs
        self.bfs_keys = set()
        self.compute_kinds(funcs)
        feat = self.feat
        reach_ids = set(id(f.node) for f in funcs)

        # call graph, recursion, union-find finds
        edges = {}
        for f in funcs:
            edges[id(f.node)] = set(id(g.node) for g in self.callees(f, calls_only=True) if id(g.node) in reach_ids)
        recursive = set()
        for f in funcs:
            start = id(f.node)
            seen = set()
            stack = list(edges[start])
            while stack:
                x = stack.pop()
                if x == start:
                    recursive.add(start)
                    break
                if x in seen:
                    continue
                seen.add(x)
                stack.extend(edges.get(x, ()))
        self.recursive = recursive

        uf_parents = set()
        find_funcs = set()
        for f in funcs:
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Compare) and len(n.ops) == 1 and isinstance(n.ops[0], (ast.Eq, ast.NotEq, ast.Is, ast.IsNot)):
                    pair = (n.left, n.comparators[0])
                    for a, b in (pair, pair[::-1]):
                        container = None
                        if isinstance(a, ast.Subscript) and isinstance(b, ast.Name) \
                                and dump(sub_slice(a)) == dump(b):
                            container = a.value
                        elif isinstance(a, ast.Call) and isinstance(a.func, ast.Attribute) \
                                and a.func.attr in ("setdefault", "get") and len(a.args) == 2 \
                                and isinstance(b, ast.Name) and dump(a.args[0]) == dump(b) == dump(a.args[1]):
                            container = a.func.value
                        if container is not None:
                            uf_parents.add(self.ckey(container, f))
                            if b.id in f.params[1 if f.self_name else 0:]:
                                find_funcs.add(id(f.node))
        uf_store = False
        for f in funcs:
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Assign):
                    for t in n.targets:
                        if isinstance(t, ast.Subscript) and self.ckey(t.value, f) in uf_parents \
                                and dump(sub_slice(t)) != dump(n.value):
                            uf_store = True
        if uf_parents and uf_store:
            feat["union_find"] = 1
        else:
            find_funcs = set()
        self.find_funcs = find_funcs
        if recursive - find_funcs:
            feat["recursion"] = 1

        all_loops = {}
        self.loops_by_func = {}
        for f in funcs:
            loops = self.loops_of(f)
            self.analyze_loops(f, loops)
            self.loops_by_func[id(f.node)] = loops
            all_loops.update(loops)

        memo_keys = {}
        for f in funcs:
            for d in f.node.decorator_list:
                q = self.qualify(d.func if isinstance(d, ast.Call) else d, f.parent or f)
                if q in MEMO_DECORATORS:
                    feat["memo"] = 1
            if id(f.node) in recursive and id(f.node) not in find_funcs:
                for k in self._memo_keys(f, edges):
                    memo_keys.setdefault(k, set()).add(id(f.node))
        if memo_keys:
            feat["memo"] = 1
        # a dict created only to be handed to a memoising function as its cache argument
        self.memo_args = set()
        for f in funcs:
            for n in walk_local(f.node.body):
                if not isinstance(n, ast.Call):
                    continue
                for g in self.callees_of_call(n, f):
                    params = g.params[1:] if g.self_name else g.params
                    for i, a in enumerate(n.args):
                        if i < len(params) and "v:%s:%s" % (g.qual, params[i]) in memo_keys:
                            if isinstance(a, ast.Name):
                                k = self.ekey(a, f)
                                if k:
                                    self.memo_args.add(k)
                            elif isinstance(a, (ast.Dict, ast.Call)):
                                self.memo_args.add(id(a))  # a fresh cache passed inline

        self.bs_funcs = set()
        for f in funcs:
            if any(L.kind == "while" and L.is_bs for L in self.loops_by_func[id(f.node)].values()):
                self.bs_funcs.add(id(f.node))
            elif id(f.node) in recursive and self._recursive_bs(f):
                self.bs_funcs.add(id(f.node))
                feat["binary_search_loop"] = 1
        self.diff_candidates = set()
        self.sub_writes = set()
        self.decremented = set()
        self.axes = {}
        for f in funcs:
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Subscript) and isinstance(n.ctx, (ast.Store, ast.Del)):
                    k = self.ekey(subscript_chain(n)[0], f)
                    if k:
                        self.sub_writes.add(k)
                if isinstance(n, ast.AugAssign) and isinstance(n.op, ast.Sub) and isinstance(n.target, ast.Subscript):
                    self.decremented.add(self.ckey(subscript_chain(n.target)[0], f))
                elif isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Subscript) \
                        and isinstance(n.value, ast.BinOp) and isinstance(n.value.op, ast.Sub) \
                        and dump(n.value.left) == dump(n.targets[0]).replace("ctx=Store()", "ctx=Load()"):
                    self.decremented.add(self.ckey(subscript_chain(n.targets[0])[0], f))
        for f in funcs:
            self._scan_func_features(f, self.loops_by_func[id(f.node)], memo_keys, recursive)
        self._helper_counts(funcs)
        self._two_pass_2d(funcs)
        self._query_before_store(funcs)
        self._confirm_difference(funcs)
        self._container_features(funcs, memo_keys, recursive)
        self._trie(funcs)
        self._recursion_shapes(funcs, edges, recursive - find_funcs)
        self._linked_nodes(funcs)
        for f in funcs:
            self._scan_features(f, self.loops_by_func[id(f.node)])
        return feat

    def _scan_features(self, f, loops):
        """sum_call, linear_scan and loop_depth3."""
        feat = self.feat
        params = set(f.params[1:] if f.self_name else f.params)

        def is_param(e):
            if not (isinstance(e, ast.Name) and e.id in params):
                return False
            r = self.resolve(f, e.id)
            return r[0] == "var" and r[2] is f

        for n in walk_local(f.node.body):
            if isinstance(n, ast.Call):
                q = self.callname(n, f)
                if q in ("sum", "math.fsum"):
                    feat["sum_call"] = 1
                # min(A), max(A), A.index(x) over a whole input sequence
                if q in ("min", "max") and len(n.args) == 1 and not n.keywords and is_param(n.args[0]):
                    feat["linear_scan"] = 1
                if isinstance(n.func, ast.Attribute) and n.func.attr in ("index", "find") and is_param(n.func.value):
                    feat["linear_scan"] = 1  # A.index(x); py-ast-7: A.find(x)
                # py-ast-7: a bound A.index / A.find passed as an argument (`map(s.index, s)`)
                if any(isinstance(a, ast.Attribute) and a.attr in ("index", "find") and is_param(a.value)
                       for a in n.args):
                    feat["linear_scan"] = 1
            elif isinstance(n, ast.BinOp) and isinstance(n.op, ast.Mult):
                # Gauss: n * (n + 1), (n - 1) * n
                for a, b in ((n.left, n.right), (n.right, n.left)):
                    base, c = offset_of(b)
                    if c in (1, -1) and base == dump(a) and isinstance(a, (ast.Name, ast.Call)):
                        feat["sum_call"] = 1
            elif isinstance(n, ast.Compare) and any(isinstance(o, (ast.In, ast.NotIn)) for o in n.ops) \
                    and any(is_param(c) for c in n.comparators) and not self.enclosing(n, loops):
                feat["linear_scan"] = 1  # x in A
        # py-ast-7 sum_call, accumulator form: `for i in range(...): acc += X[i]` or `for x in X[a:b]: acc += x`
        # as a statement of the loop body, X an input sequence or a self attribute bound to one
        def is_input(e):
            return is_param(e) or (isinstance(e, ast.Attribute) and self.ekey(e, f) in self._input_attrs())
        for L in loops.values():
            if L.kind != "for" or not isinstance(L.node.target, ast.Name):
                continue
            i = L.node.target.id
            it = L.iter
            ranged = isinstance(it, ast.Call) and self.callname(it, f) == "range"
            sliced = isinstance(it, ast.Subscript) and isinstance(sub_slice(it), ast.Slice) and is_input(it.value)
            for st in L.body:
                if not (isinstance(st, ast.AugAssign) and isinstance(st.op, ast.Add) and isinstance(st.target, ast.Name)):
                    continue
                v = st.value
                if ranged and isinstance(v, ast.Subscript) and is_input(v.value) \
                        and isinstance(sub_slice(v), ast.Name) and sub_slice(v).id == i:
                    feat["sum_call"] = 1
                elif sliced and isinstance(v, ast.Name) and v.id == i:
                    feat["sum_call"] = 1
        # a local bound once, to len(A) of an input sequence (`n = len(nums)`), stands for len(A) (py-ast-6)
        stores, len_alias = {}, {}
        for n in walk_local(f.node.body):
            if isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Store, ast.Del)):
                stores[n.id] = stores.get(n.id, 0) + 1
            elif isinstance(n, ast.Assign):
                for t in n.targets:
                    pairs = zip(t.elts, n.value.elts) if isinstance(t, (ast.Tuple, ast.List)) \
                        and isinstance(n.value, (ast.Tuple, ast.List)) and len(t.elts) == len(n.value.elts) \
                        else [(t, n.value)]
                    for a, v in pairs:
                        if isinstance(a, ast.Name) and isinstance(v, ast.Call) and self.callname(v, f) == "len" \
                                and len(v.args) == 1 and is_param(v.args[0]):
                            len_alias[a.id] = v.args[0]

        def len_of_param(a):
            """The input sequence A when `a` is len(A), or a local bound only to len(A)."""
            if isinstance(a, ast.Call) and self.callname(a, f) == "len" and a.args and is_param(a.args[0]):
                return a.args[0]
            if isinstance(a, ast.Name) and a.id in len_alias and stores.get(a.id) == 1 and a.id not in params:
                return len_alias[a.id]
            return None

        # a loop over an input sequence that is neither inside nor around another loop
        for L in loops.values():
            if L.kind not in ("for", "while") or L.parent is not None or L.is_bs:
                continue
            if any(M.parent is L for M in loops.values()):
                continue
            it = L.iter
            scanned = None
            if L.kind == "for":
                if is_param(it):
                    scanned = it
                elif isinstance(it, ast.Call) and self.callname(it, f) == "enumerate" and it.args and is_param(it.args[0]):
                    scanned = it.args[0]
                elif isinstance(it, ast.Call) and self.callname(it, f) in ("range", "reversed"):
                    for a in it.args:
                        # range(len(A) - 1), range(n - 1, -1, -1): a bound that is len(A) plus or minus an
                        # integer constant still scans A once (py-ast-8).
                        if isinstance(a, ast.BinOp) and isinstance(a.op, (ast.Add, ast.Sub)) \
                                and isinstance(a.right, ast.Constant) and isinstance(a.right.value, int):
                            a = a.left
                        if len_of_param(a) is not None:
                            scanned = len_of_param(a)
            elif L.index_vars:
                for a in walk_expr(L.test):
                    if len_of_param(a) is not None:
                        scanned = len_of_param(a)
            if scanned is None:
                continue
            if L.kind == "for" and it is scanned:
                feat["linear_scan"] = 1
                continue
            for n in L.inner_nodes():
                if isinstance(n, ast.Subscript) and isinstance(n.ctx, ast.Load) and dump(n.value) == dump(scanned) \
                        and names_in(sub_slice(n)) & (L.targets | L.index_vars):
                    feat["linear_scan"] = 1
            if L.kind == "for" and it is not scanned and isinstance(L.node.target, ast.Tuple):
                feat["linear_scan"] = 1  # for i, x in enumerate(A)
        # three loops nested in one another, no pair of them amortized or bounded
        for L in loops.values():
            M = L.parent
            if M is None or M.parent is None:
                continue
            if not self._pair_exempt(M, L, f) and not self._pair_exempt(M.parent, M, f):
                feat["loop_depth3"] = 1

    def _input_attrs(self):
        """Keys of self attributes bound to an input sequence (`self.nums = nums`, or a copy of it) by reachable code."""
        if getattr(self, "_inattrs", None) is None:
            self._inattrs = set()
            for g in self.reach:
                params = set(g.params[1:] if g.self_name else g.params)
                for n in walk_local(g.node.body):
                    if not (isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Attribute)):
                        continue
                    v = n.value
                    if isinstance(v, ast.Call) and self.callname(v, g) == "list" and len(v.args) == 1:
                        v = v.args[0]
                    elif isinstance(v, ast.Subscript) and isinstance(sub_slice(v), ast.Slice) \
                            and sub_slice(v).lower is None and sub_slice(v).upper is None:
                        v = v.value
                    if isinstance(v, ast.Name) and v.id in params:
                        k = self.ekey(n.targets[0], g)
                        if k:
                            self._inattrs.add(k)
        return self._inattrs

    def _recursion_shapes(self, funcs, edges, recursive):
        """backtrack_undo and node_recursion, both read off the self-calls of recursive functions."""
        feat = self.feat
        for f in funcs:
            if id(f.node) not in recursive:
                continue
            rec_calls = set()
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Call):
                    for g in self.callees_of_call(n, f):
                        if id(g.node) in recursive and self._reaches(id(g.node), id(f.node), edges):
                            rec_calls.add(id(n))
            if not rec_calls:
                continue
            params = set(f.params[1:] if f.self_name else f.params)
            # node_recursion: recursing into a field of a parameter, or linking a recursive result
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Call) and id(n) in rec_calls:
                    for a in list(n.args) + [k.value for k in n.keywords]:
                        if isinstance(a, ast.Attribute) and isinstance(a.value, ast.Name) and a.value.id in params:
                            feat["node_recursion"] = 1
                elif isinstance(n, ast.Assign) and any(isinstance(t, ast.Attribute) for t in n.targets) \
                        and any(isinstance(c, ast.Call) and id(c) in rec_calls for c in walk_expr(n.value)):
                    feat["node_recursion"] = 1
            # backtrack_undo: a block that changes state, recurses, then reverts the change
            for blk in self._blocks(f.node.body):
                for j, srec in enumerate(blk):
                    if not any(isinstance(c, ast.Call) and id(c) in rec_calls for c in walk_expr(srec)):
                        continue
                    before, after = blk[:j], blk[j + 1:]
                    if any(self._undoes(a, b, f) for a in before for b in after):
                        feat["backtrack_undo"] = 1

    def _blocks(self, stmts):
        yield stmts
        for s in stmts:
            if isinstance(s, SCOPE_NODES):
                continue
            for field in ("body", "orelse", "finalbody"):
                sub = getattr(s, field, None)
                if isinstance(sub, list) and sub and isinstance(sub[0], ast.stmt):
                    yield from self._blocks(sub)
            for h in getattr(s, "handlers", []) or []:
                yield from self._blocks(h.body)

    def _undoes(self, a, b, f):
        """Is statement b the inverse of statement a (push/pop, add/remove, set/reset, +=/-=)?"""
        if isinstance(a, ast.Expr) and isinstance(b, ast.Expr) and isinstance(a.value, ast.Call) \
                and isinstance(b.value, ast.Call) and isinstance(a.value.func, ast.Attribute) \
                and isinstance(b.value.func, ast.Attribute) and dump(a.value.func.value) == dump(b.value.func.value):
            pa, pb = a.value.func.attr, b.value.func.attr
            if pa in ("append", "appendleft") and pb == "pop":
                return True
            if pa == "add" and pb in ("remove", "discard"):
                return True
        if isinstance(a, ast.Expr) and isinstance(a.value, ast.Call) and isinstance(a.value.func, ast.Attribute) \
                and a.value.func.attr == "append" and isinstance(b, ast.Delete) and len(b.targets) == 1 \
                and isinstance(b.targets[0], ast.Subscript) and int_const(sub_slice(b.targets[0])) == -1 \
                and dump(b.targets[0].value) == dump(a.value.func.value):
            return True  # path.append(x) ... del path[-1]
        if isinstance(a, ast.Assign) and isinstance(b, ast.Assign) and len(a.targets) == 1 and len(b.targets) == 1 \
                and isinstance(a.targets[0], (ast.Subscript, ast.Attribute, ast.Name)) \
                and dump(a.targets[0]) == dump(b.targets[0]) and dump(a.value) != dump(b.value):
            return self._restores(a.targets[0], a.value, b.value, f)
        if isinstance(a, ast.AugAssign) and isinstance(b, ast.AugAssign) and dump(a.target) == dump(b.target) \
                and dump(a.value) == dump(b.value):
            inv = {ast.Add: ast.Sub, ast.Sub: ast.Add, ast.BitXor: ast.BitXor}
            return inv.get(type(a.op)) is type(b.op)
        return False

    def _restores(self, target, changed, back, f):
        """Does `target = back` put back the value that `target = changed` overwrote? Yes when back is
        a name saved from the target, when both are booleans, or when back is the constant the
        table was filled with (a three-colour DFS that moves 1 -> 2 does not restore)."""
        if isinstance(back, ast.Name):
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == back.id for t in n.targets) \
                        and dump(n.value) == dump(target).replace("ctx=Store()", "ctx=Load()"):
                    return True
            return False
        if not (isinstance(back, ast.Constant) and isinstance(changed, ast.Constant)):
            return False
        if isinstance(back.value, bool) and isinstance(changed.value, bool):
            return True
        if isinstance(target, ast.Subscript):
            base, _ = subscript_chain(target)
            init = self._fill_constant(base, f)
            return init is not None and init == back.value and type(init) is type(back.value)
        return False

    def _fill_constant(self, base, f):
        """The constant a table was built from: [c] * n, [c for _ in ...], [[c] * n for _ in ...]."""
        key = self.ekey(base, f)
        if key is None:
            return None
        def const_of(v):
            if isinstance(v, ast.BinOp) and isinstance(v.op, ast.Mult):
                for side in (v.left, v.right):
                    if isinstance(side, ast.List) and len(side.elts) == 1:
                        e = side.elts[0]
                        return e.value if isinstance(e, ast.Constant) else const_of(e)
            if isinstance(v, ast.ListComp):
                return v.elt.value if isinstance(v.elt, ast.Constant) else const_of(v.elt)
            return None
        for g in self.reach:
            for n in walk_local(g.node.body):
                if isinstance(n, ast.Assign) and len(n.targets) == 1 and self.ekey(n.targets[0], g) == key:
                    c = const_of(n.value)
                    if c is not None:
                        return c
        return None

    def _linked_nodes(self, funcs):
        """A learner-defined node class whose instances are linked through two or more fields that
        its __init__ starts at None (prev/next, left/right), with reachable code wiring them."""
        reach = set(id(f.node) for f in funcs)
        link_fields = {}
        for k in self.classes.values():
            init = k.methods.get("__init__")
            if init is None or id(init.node) not in reach:
                continue
            fields = set()
            for n in walk_local(init.node.body):
                if isinstance(n, ast.Assign):
                    tgts = []
                    for t in n.targets:
                        tgts.extend(t.elts if isinstance(t, ast.Tuple) else [t])
                    vals = n.value.elts if isinstance(n.value, ast.Tuple) else [n.value] * len(tgts)
                    for t, v in zip(tgts, vals):
                        if isinstance(t, ast.Attribute) and isinstance(t.value, ast.Name) and t.value.id == init.self_name:
                            if isinstance(v, ast.Constant) and v.value is None:
                                fields.add(t.attr)
                            elif isinstance(v, ast.Name) and v.id in init.params[1:]:
                                for d in init.node.args.defaults:
                                    if isinstance(d, ast.Constant) and d.value is None:
                                        fields.add(t.attr)
            if len(fields) >= 2:
                link_fields[k.name] = fields
        if not link_fields:
            return
        allf = set().union(*link_fields.values())
        wired = set()
        for f in funcs:
            if f.qual.endswith(".__init__") and f.cls is not None and f.cls.name in link_fields:
                continue
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Assign):
                    tgts = []
                    for t in n.targets:
                        tgts.extend(t.elts if isinstance(t, ast.Tuple) else [t])
                    vals = n.value.elts if isinstance(n.value, ast.Tuple) else [n.value] * len(tgts)
                    for t, v in zip(tgts, vals):
                        if isinstance(t, ast.Attribute) and t.attr in allf and isinstance(v, (ast.Name, ast.Attribute)):
                            wired.add(t.attr)
        if any(len(wired & fs) >= 2 for fs in link_fields.values()):
            self.feat["linked_nodes"] = 1

    def _memo_keys(self, f, edges):
        rec_calls_lines = []
        targets = edges.get(id(f.node), set())
        for n in walk_local(f.node.body):
            if isinstance(n, ast.Call):
                for g in self.callees_of_call(n, f):
                    if id(g.node) in targets and self._reaches(id(g.node), id(f.node), edges):
                        rec_calls_lines.append(n.lineno)
        if not rec_calls_lines:
            return set()
        first = min(rec_calls_lines)
        # a cache parameter handed unchanged to the recursive calls is not local to one call
        passed = set()
        for n in walk_local(f.node.body):
            if isinstance(n, ast.Call) and n.lineno in rec_calls_lines:
                for a in list(n.args) + [k.value for k in n.keywords]:
                    if isinstance(a, ast.Name) and a.id in f.params:
                        passed.add(a.id)
        stores, lookups = set(), set()
        for n in walk_local(f.node.body):
            if isinstance(n, ast.Assign):
                for t in n.targets:
                    if isinstance(t, ast.Subscript):
                        base, _ = subscript_chain(t)
                        k = self.ekey(base, f)
                        if k is None or (k.startswith("v:%s:" % f.qual) and k.split(":")[-1] not in passed):
                            continue
                        has_rec = any(isinstance(c, ast.Call) and c.lineno in rec_calls_lines for c in walk_expr(n.value))
                        if n.lineno >= first or has_rec:
                            stores.add(k)
            elif isinstance(n, ast.Return) and isinstance(n.value, ast.Subscript):
                base, _ = subscript_chain(n.value)
                k = self.ekey(base, f)
                if k:
                    lookups.add(k)
            elif isinstance(n, ast.Return) and isinstance(n.value, ast.Call) \
                    and isinstance(n.value.func, ast.Attribute) and n.value.func.attr in ("get", "setdefault"):
                k = self.ekey(n.value.func.value, f)
                if k:
                    lookups.add(k)
        return stores & lookups

    def _recursive_bs(self, f):
        """A recursive binary search: mid halves two parameters, and every self-call returns
        directly with mid (or mid +/- 1) in place of a bound, one call per return."""
        params = set(f.params)
        mids = set()
        for n in walk_local(f.node.body):
            if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name):
                halving = any(isinstance(x, ast.BinOp) and ((isinstance(x.op, ast.FloorDiv) and int_const(x.right) == 2)
                                                            or (isinstance(x.op, ast.RShift) and int_const(x.right) == 1))
                              for x in walk_expr(n.value))
                if halving and len(names_in(n.value) & params) >= 2:
                    mids.add(n.targets[0].id)
        if not mids:
            return False
        calls = [n for n in walk_local(f.node.body) if isinstance(n, ast.Call)
                 and any(g is f for g in self.callees_of_call(n, f))]
        if not calls:
            return False
        for c in calls:
            if not isinstance(self.parent.get(c), ast.Return):
                return False
            if not any(names_in(a) & mids for a in c.args):
                return False
        return True

    def _reaches(self, a, b, edges):
        seen, stack = set(), [a]
        while stack:
            x = stack.pop()
            if x == b:
                return True
            if x in seen:
                continue
            seen.add(x)
            stack.extend(edges.get(x, ()))
        return False

    def callees_of_call(self, call, f):
        fn = call.func
        cls = self.enclosing_class(f)
        if isinstance(fn, ast.Name):
            r = self.resolve(f, fn.id)
            return [r[1]] if r[0] == "func" else []
        if isinstance(fn, ast.Attribute):
            if isinstance(fn.value, ast.Name):
                sc = self.self_class(f, fn.value.id)
                if sc is not None:
                    m = self.find_method(sc, fn.attr)
                    return [m] if m else []
                r = self.resolve(f, fn.value.id)
                if r[0] == "class":
                    m = self.find_method(r[1], fn.attr)
                    return [m] if m else []
                if r[0] == "import":
                    return []
            if cls is not None and fn.attr in cls.methods and ("obj:" + cls.name) in self.kinds_of(fn.value, f):
                return [cls.methods[fn.attr]]
        return []

    def _is_table(self, expr, f):
        return "table" in self.kinds_of(expr, f)

    def _seq_index_names(self, f):
        cache = self.__dict__.setdefault("_seq_cache", {})
        if id(f.node) in cache:
            return cache[id(f.node)]
        out = cache[id(f.node)] = set()
        for n in walk_local(f.node.body):
            if isinstance(n, ast.Subscript):
                ks = self.kinds_of(n.value, f)
                if ks & {"dict", "counter", "ddint", "set"}:
                    continue
                if isinstance(sub_slice(n), ast.Slice) and self._aggregate_arg(self.parent.get(n), f) is n:
                    continue  # a slice bound of sum(A[l:r]) / Counter(A[l:r]) is a recount, not a pointer
                out |= names_in(sub_slice(n))
        return out

    def _scan_func_features(self, f, loops, memo_keys, recursive):
        feat = self.feat
        nodes = list(walk_local(f.node.body))
        seq_idx = self._seq_index_names(f)

        for n in nodes:
            if isinstance(n, ast.Call):
                q = self.callname(n, f)
                if q == "sorted" or (isinstance(n.func, ast.Attribute) and n.func.attr == "sort"
                                     and not (self.kinds_of(n.func.value, f) & {"sorted"})):
                    feat["sort_call"] = 1
                if q in HEAP_FUNCS or q == "queue.PriorityQueue":
                    feat["heap"] = 1
                if q in BISECT_FUNCS:
                    feat["bisect_call"] = 1
                if q in INSORT_FUNCS or q in SORTED_TYPES:
                    feat["ordered_map"] = 1
                if q == "collections.defaultdict" and n.args and self.qualify(n.args[0], f) in SORTED_TYPES:
                    feat["ordered_map"] = 1  # defaultdict(SortedDict): the factory builds sorted containers
                if q == "collections.Counter":
                    feat["counter"] = 1
                if q == "itertools.accumulate":
                    feat["prefix_array"] = 1
                if q == "bin" or (isinstance(n.func, ast.Attribute) and n.func.attr in ("bit_count", "bit_length")):
                    feat["bit_ops"] = 1
                if isinstance(n.func, ast.Attribute) and n.func.attr == "insert" and len(n.args) == 2 \
                        and self._sorted_slot(n.args[0], n.func.value, f, nodes):
                    feat["ordered_map"] = 1
            elif isinstance(n, ast.AugAssign) and isinstance(n.target, ast.Subscript):
                if isinstance(n.op, (ast.Add, ast.Sub)) and int_const(n.value) in (1, -1) \
                        and self._count_store(n.target, f, loops):
                    feat["counter"] = 1
            elif isinstance(n, ast.Assign) and isinstance(n.value, ast.BinOp) and isinstance(n.value.op, (ast.Add, ast.Sub)):
                for t in n.targets:
                    if isinstance(t, ast.Subscript):
                        sides = ((n.value.left, n.value.right),)
                        if isinstance(n.value.op, ast.Add):
                            sides += ((n.value.right, n.value.left),)
                        for side, other in sides:
                            if int_const(other) != 1:
                                continue
                            # D[k] = D.get(k, 0) + 1, D[k] = D.setdefault(k, 0) + 1
                            if isinstance(side, ast.Call) \
                                    and isinstance(side.func, ast.Attribute) and side.func.attr in ("get", "setdefault") \
                                    and dump(side.func.value) == dump(t.value) and len(side.args) == 2 \
                                    and int_const(side.args[1]) == 0:
                                feat["counter"] = 1
                            # D[k] = D[k] + 1, D[k] = 1 + D[k], D[k] = D[k] - 1
                            if isinstance(side, ast.Subscript) and dump(side) == dump(t).replace("ctx=Store()", "ctx=Load()") \
                                    and self._count_store(t, f, loops):
                                feat["counter"] = 1
            elif isinstance(n, ast.Assign) and isinstance(n.value, ast.IfExp) and isinstance(n.value.test, ast.Compare) \
                    and len(n.value.test.ops) == 1 and isinstance(n.value.test.ops[0], (ast.In, ast.NotIn)):
                # py-ast-7: D[k] = D[k] + 1 if k in D else 1, D[k] = 1 if k not in D else D[k] + 1
                ie, test = n.value, n.value.test
                inc, init = (ie.body, ie.orelse) if isinstance(test.ops[0], ast.In) else (ie.orelse, ie.body)
                for t in n.targets:
                    if not isinstance(t, ast.Subscript) or int_const(init) != 1 \
                            or not isinstance(inc, ast.BinOp) or not isinstance(inc.op, ast.Add):
                        continue
                    base, idx = subscript_chain(t)
                    if len(idx) != 1 or dump(test.left) != dump(idx[0]).replace("ctx=Store()", "ctx=Load()") \
                            or dump(test.comparators[0]) != dump(t.value).replace("ctx=Store()", "ctx=Load()"):
                        continue
                    load_t = dump(t).replace("ctx=Store()", "ctx=Load()")
                    if any(dump(a) == load_t and int_const(b) == 1 for a, b in ((inc.left, inc.right), (inc.right, inc.left))) \
                            and self._count_store(t, f, loops):
                        feat["counter"] = 1
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in ("count", "rfind", "rindex") \
                    and len(n.args) == 1 and isinstance(n.args[0], ast.Name):
                # s.count(c) for every letter c of an alphabet, or every distinct c of set(s): a
                # per-letter count tuple or map (not x.count(x) for each element, a quadratic scan).
                # py-ast-6: s.rfind(c) beside s.find(c) in that loop (or rindex beside index) asks the same
                # question, "does c occur exactly once?"
                for L in self.enclosing(n, loops):
                    if n.args[0].id in L.targets and L.kind in ("for", "gen") and (
                            self._const_iter(L.iter, f) or (
                                isinstance(L.iter, ast.Call) and self.callname(L.iter, f) == "set"
                                and len(L.iter.args) == 1 and dump(L.iter.args[0]) == dump(n.func.value))):
                        if n.func.attr == "count":
                            feat["counter"] = 1
                            continue
                        first = "find" if n.func.attr == "rfind" else "index"
                        if any(isinstance(m, ast.Call) and isinstance(m.func, ast.Attribute) and m.func.attr == first
                               and dump(m.func.value) == dump(n.func.value) and len(m.args) == 1
                               and dump(m.args[0]) == dump(n.args[0]) for m in L.inner_nodes()):
                            feat["counter"] = 1
            if isinstance(n, (ast.BinOp, ast.AugAssign, ast.UnaryOp)):
                self._bit_op(n, f, loops)
            elif isinstance(n, (ast.Name, ast.Attribute)) and isinstance(n.ctx, ast.Load) \
                    and self.qualify(n, f) in OPERATOR_BIT_FUNCS:
                feat["bit_ops"] = 1  # reduce(operator.xor, nums)

        # dp_array / prefix_array (a) over table stores
        for n in nodes:
            if isinstance(n, (ast.Assign, ast.AugAssign)):
                targets = n.targets if isinstance(n, ast.Assign) else [n.target]
                for t in targets:
                    if isinstance(t, ast.Subscript):
                        self._table_store(n, t, f, loops)
            elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "append" \
                    and len(n.args) == 1 and self._is_table(n.func.value, f):
                self._table_append(n, f, loops)
            elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "append" \
                    and len(n.args) == 1 and isinstance(n.func.value, ast.Subscript) \
                    and self._is_table(subscript_chain(n.func.value)[0], f):
                recv = dump(n.func.value)
                reads = [x for x in walk_expr(n.args[0]) if isinstance(x, ast.Subscript)
                         and dump(x.value) == recv]
                enc = self.enclosing(n, loops)
                if any(L.kind == "for" for L in enc) and len(reads) == 1 and int_const(sub_slice(reads[0])) == -1:
                    feat["prefix_array"] = 1
            elif isinstance(n, ast.BinOp) and isinstance(n.op, ast.BitAnd):
                for a, b in ((n.left, n.right), (n.right, n.left)):
                    if isinstance(b, ast.UnaryOp) and isinstance(b.op, ast.USub) and dump(b.operand) == dump(a):
                        feat["prefix_array"] = 1

        # per-loop rules
        for L in loops.values():
            if L.kind in ("for", "while") and not L.is_bs:
                adv = self.advanced(L.body)
                ptrs = set(x for x, form in adv.items() if form == "chase" or (form == "step" and x in seq_idx))
                # a pointer that a while loop nested directly in L advances, names in its test and uses as a
                # sequence index, and that L never resets (runs: `while r < n and a[r] == v: r += 1`)
                inner_ptrs = set()
                for I in loops.values():
                    if I.parent is L and I.kind == "while" and not I.is_bs:
                        tn = names_in(I.test)
                        for x, form in self.advanced(I.body).items():
                            if form in ("step", "chase") and x in tn and (x in seq_idx or form == "chase") \
                                    and x not in L.targets and adv.get(x) != "reset":
                                inner_ptrs.add(x)
                if len(ptrs) >= 2:
                    feat["two_index"] = 1
                elif len(ptrs | inner_ptrs) >= 2 and (
                        ptrs or (L.kind == "while" and inner_ptrs <= names_in(L.test))):
                    feat["two_index"] = 1
            if L.kind == "while" and L.is_bs:
                feat["binary_search_loop"] = 1
            if L.kind == "for" or (L.kind == "while" and L.index_vars and not (L.is_drain or L.is_frontier)):
                self._for_rules(L, f, seq_idx)
            self._difference_array(L, f)
        self._nested(f, loops, nodes)

    def _for_rules(self, L, f, seq_idx):
        """Rules for a loop over an index: a for loop, or a while loop whose test names an index that
        its body steps by a constant (`while i < n: ... i += 1`)."""
        feat = self.feat
        inner = L.inner_nodes()
        assigned_in = {}
        for n in inner:
            if isinstance(n, ast.AugAssign) and isinstance(n.target, ast.Name):
                assigned_in.setdefault(n.target.id, "aug")
            elif isinstance(n, (ast.Assign,)):
                for t in n.targets:
                    for x in walk_expr(t):
                        if isinstance(x, ast.Name) and isinstance(x.ctx, ast.Store):
                            assigned_in.setdefault(x.id, "set")
        loop_targets = set(L.targets) | L.index_vars
        for n in inner:
            if isinstance(n, (ast.For, ast.AsyncFor)):
                loop_targets |= names_in(n.target)
        # a name the loop recomputes from scratch at the top level of some loop body is a temporary
        fresh = set()
        for n in inner:
            if isinstance(n, ast.Assign) and isinstance(self.parent.get(n), LOOP_STMTS) \
                    and n in self.parent[n].body:
                for t in n.targets:
                    for x in walk_expr(t):
                        if isinstance(x, ast.Name) and x.id not in names_in(n.value):
                            fresh.add(x.id)
        for s in L.body:
            if isinstance(s, ast.Assign):
                for t in s.targets:
                    for x in walk_expr(t):
                        if isinstance(x, ast.Name) and x.id not in names_in(s.value):
                            fresh.add(x.id)
        before = {x for x in assigned_in
                  if x not in loop_targets and x not in fresh and f.first_bind.get(x, 10 ** 9) < L.node.lineno}
        index_name = lambda e: isinstance(e, ast.Name) and e.id in L.index_vars

        def uses(x):
            """(used as a sequence index or in a subtraction with the loop index, used as a key)"""
            used_index = used_key = False
            for n in inner:
                if isinstance(n, ast.Subscript):
                    if x in direct_names(sub_slice(n)):
                        p = self.parent.get(n)
                        if isinstance(sub_slice(n), ast.Slice) and self._aggregate_arg(p, f) is n:
                            continue  # only a slice bound of sum(A[l:r]) / Counter(A[l:r]): a recount
                        ks = self.kinds_of(n.value, f)
                        if ks & {"dict", "counter", "ddint", "set"}:
                            used_key = True
                        else:
                            used_index = True
                elif isinstance(n, ast.BinOp) and isinstance(n.op, ast.Sub):
                    l, r = n.left, n.right
                    for a, b in ((l, r), (r, l)):
                        if isinstance(a, ast.Name) and a.id == x \
                                and any(offset_of(b)[0] == dump(ast.Name(id=i, ctx=ast.Load())) for i in L.index_vars):
                            used_index = True  # r - l + 1 (the loop index itself, not height[i])
                elif isinstance(n, ast.Compare) and any(isinstance(o, (ast.In, ast.NotIn)) for o in n.ops):
                    if x in direct_names(n.left) and any(self.kinds_of(c, f) & {"dict", "counter", "ddint", "set"}
                                                     for c in n.comparators):
                        used_key = True
                elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in ("get", "setdefault") \
                        and n.args and x in direct_names(n.args[0]) \
                        and self.kinds_of(n.func.value, f) & {"dict", "counter", "ddint"}:
                    used_key = True
            return used_index, used_key

        def arg_best(x):
            """py-ast-6: a name the loop only ever sets to its own index (`if h[i] > h[peak]: peak = i`) and
            never subtracts from it is the position of the best element so far, not a second pointer."""
            for n in inner:
                if isinstance(n, ast.AugAssign) and x in names_in(n.target):
                    return False
                if isinstance(n, ast.Assign):
                    for t in n.targets:
                        pairs = zip(t.elts, n.value.elts) if isinstance(t, (ast.Tuple, ast.List)) \
                            and isinstance(n.value, (ast.Tuple, ast.List)) and len(t.elts) == len(n.value.elts) \
                            else [(t, n.value)]
                        for a, v in pairs:
                            if x in names_in(a) and not (isinstance(a, ast.Name) and index_name(v)):
                                return False
                elif isinstance(n, ast.BinOp) and isinstance(n.op, ast.Sub) and x in direct_names(n):
                    return False
                elif isinstance(n, (ast.For, ast.AsyncFor, ast.comprehension, ast.NamedExpr)) \
                        and x in names_in(n.target):
                    return False
            return True

        # (b) persistent second index, and prefix (d) running key
        running = set()
        for x in before:
            used_index, used_key = uses(x)
            if used_index and not arg_best(x):
                feat["two_index"] = 1
            if assigned_in.get(x) == "aug" or self._self_update(x, inner):
                running.add(x)
                if used_key:
                    feat["prefix_array"] = 1
        # prefix (d) through a key derived from running sums each iteration (diff = ones - zeros)
        sums = {n.target.id for n in inner if isinstance(n, ast.AugAssign) and isinstance(n.target, ast.Name)
                and isinstance(n.op, (ast.Add, ast.Sub))} & running
        for st in flat_stmts(L.body):
            if isinstance(st, ast.Assign) and len(st.targets) == 1 and isinstance(st.targets[0], ast.Name) \
                    and isinstance(st.value, ast.BinOp) and self._additive(st.value):
                d = st.targets[0].id
                srcs = names_in(st.value)
                if d not in srcs and srcs and srcs <= sums and uses(d)[1]:
                    feat["prefix_array"] = 1
        # prefix (a'): a running accumulator (s += x / s *= x) written into a table each iteration
        accs = set()
        for st in flat_stmts(L.body):
            if isinstance(st, ast.AugAssign) and isinstance(st.target, ast.Name) \
                    and isinstance(st.op, (ast.Add, ast.Mult, ast.BitXor, ast.Sub)) and int_const(st.value) is None:
                accs.add(st.target.id)
            elif isinstance(st, ast.Assign) and len(st.targets) == 1 and isinstance(st.targets[0], ast.Name):
                x = st.targets[0].id
                guard = self.parent.get(st)
                if x in names_in(st.value) or (isinstance(guard, ast.If) and st in guard.body and x in names_in(guard.test)):
                    accs.add(x)
        for st in flat_stmts(L.body):
            val, tgt = None, None
            if isinstance(st, (ast.Assign, ast.AugAssign)):
                tgts = st.targets if isinstance(st, ast.Assign) else [st.target]
                tgt = next((t for t in tgts if isinstance(t, ast.Subscript)), None)
                val = st.value
            elif isinstance(st, ast.Expr) and isinstance(st.value, ast.Call) \
                    and isinstance(st.value.func, ast.Attribute) and st.value.func.attr == "append" \
                    and len(st.value.args) == 1:
                tgt, val = st.value.func, st.value.args[0]
            elif isinstance(st, ast.Expr) and isinstance(st.value, ast.Call) \
                    and self.callname(st.value, f) in HEAP_PUSH_FUNCS and len(st.value.args) == 2:
                v = st.value.args[1]
                elems = v.elts if isinstance(v, ast.Tuple) else [v]
                if any(isinstance(e, ast.Name) and e.id in accs and e.id in before for e in elems):
                    feat["prefix_array"] = 1  # prefix values kept in a heap
            if tgt is not None and isinstance(val, ast.Name) and val.id in accs and val.id in before \
                    and self._is_table(tgt.value, f):
                feat["prefix_array"] = 1
            # py-ast-6: the chained form `run = T[i] = run + x` updates the accumulator and stores it at once
            if isinstance(st, ast.Assign) and tgt is not None and isinstance(val, ast.BinOp) \
                    and self._is_table(tgt.value, f) \
                    and any(isinstance(t, ast.Name) and t.id in before and t.id in names_in(val) for t in st.targets):
                feat["prefix_array"] = 1
        # (c) fixed window A[i] and A[i - w]
        if L.index_vars:
            plain, shifted = set(), set()
            reads = {}
            loaded = {n.id for n in inner if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load)}
            if L.kind == "for":
                it, tg = L.node.iter, L.node.target
                if isinstance(it, ast.Call) and isinstance(it.func, ast.Name) and it.func.id == "enumerate" and it.args \
                        and isinstance(tg, ast.Tuple) and len(tg.elts) == 2:
                    el = tg.elts[1]
                    if isinstance(el, ast.Name):
                        if el.id in loaded:
                            plain.add(dump(it.args[0]))
                    elif isinstance(el, (ast.Tuple, ast.List)) and isinstance(it.args[0], ast.Call) \
                            and isinstance(it.args[0].func, ast.Name) and it.args[0].func.id == "zip":
                        # for i, (c, g) in enumerate(zip(A, B)): c stands for A[i]
                        for e, a in zip(el.elts, it.args[0].args):
                            if isinstance(e, ast.Name) and e.id in loaded:
                                plain.add(dump(a))

            outer_vars = set()
            for M in self.enclosing(L.node, self.loops_by_func.get(id(f.node), {})):
                outer_vars |= M.targets | M.index_vars

            def invariant(e):
                """A window width fixed for the whole scan: not a loop variable, not assigned in the loop."""
                if isinstance(e, ast.Name):
                    return e.id not in loop_targets and e.id not in assigned_in and e.id not in outer_vars
                if isinstance(e, ast.Call) and isinstance(e.func, ast.Name) and e.func.id == "len" and len(e.args) == 1 \
                        and isinstance(e.args[0], ast.Name):
                    return e.args[0].id not in assigned_in
                return False

            def strip(e):
                while isinstance(e, ast.BinOp) and isinstance(e.op, (ast.Add, ast.Sub)) and int_const(e.right) is not None:
                    e = e.left
                return e

            # a local assigned once in the loop as index +/- invariant (end = start + w - 1)
            counts = {}
            for n in inner:
                if isinstance(n, (ast.Assign, ast.AugAssign)):
                    for t in (n.targets if isinstance(n, ast.Assign) else [n.target]):
                        for x in walk_expr(t):
                            if isinstance(x, ast.Name) and isinstance(x.ctx, ast.Store):
                                counts[x.id] = counts.get(x.id, 0) + 1
            alias = {}
            for n in inner:
                if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name) \
                        and counts.get(n.targets[0].id) == 1:
                    b = strip(n.value)
                    if isinstance(b, ast.BinOp) and isinstance(b.op, (ast.Add, ast.Sub)) and index_name(b.left) \
                            and invariant(b.right):
                        alias[n.targets[0].id] = n.value
            for n in inner:
                if isinstance(n, ast.Subscript) and isinstance(n.ctx, ast.Load):
                    if self.kinds_of(n.value, f) & DICTLIKE:
                        continue
                    sl = sub_slice(n)
                    if isinstance(sl, ast.Name) and sl.id in alias:
                        sl = alias[sl.id]
                    bk = dump(n.value)
                    base, c = offset_of(sl)
                    b = strip(sl)
                    if any(base == dump(ast.Name(id=i, ctx=ast.Load())) for i in L.index_vars):
                        plain.add(bk)
                        reads.setdefault(bk, []).append(("p", n))
                    elif isinstance(b, ast.BinOp) and isinstance(b.op, (ast.Sub, ast.Add)) and index_name(b.left) \
                            and invariant(b.right):
                        shifted.add(bk)
                        reads.setdefault(bk, []).append(("s", n))

            def acc_targets(node):
                """Names updated additively with this read as a direct term (cur += A[i] - A[i - w])."""
                cur, p = node, self.parent.get(node)
                while (isinstance(p, ast.BinOp) and isinstance(p.op, (ast.Add, ast.Sub))) \
                        or (isinstance(p, ast.UnaryOp) and isinstance(p.op, ast.USub)):
                    cur, p = p, self.parent.get(p)
                if isinstance(p, ast.AugAssign) and p.value is cur and isinstance(p.target, ast.Name):
                    return {p.target.id}
                if isinstance(p, ast.Assign) and p.value is cur and len(p.targets) == 1 and isinstance(p.targets[0], ast.Name):
                    return {p.targets[0].id}
                return set()

            for bk in plain & shifted:
                if not any(self._is_table(n.value, f) for _, n in reads.get(bk, [])):
                    feat["two_index"] = 1
                    break
                # a built table counts only when both reads feed one running sum (not pre[i + w] - pre[i])
                pa = set().union(set(), *[acc_targets(n) for k, n in reads[bk] if k == "p"])
                sa = set().union(set(), *[acc_targets(n) for k, n in reads[bk] if k == "s"])
                if pa & sa & before:
                    feat["two_index"] = 1
                    break

    def _sorted_slot(self, idx, recv, f, nodes):
        """Is `idx` a bisect position in `recv` (directly, through a variable, or from a
        binary-search helper)?"""
        def is_slot(v):
            if not isinstance(v, ast.Call):
                return False
            if self.callname(v, f) in BISECT_FUNCS and v.args and dump(v.args[0]) == dump(recv):
                return True
            return any(id(g.node) in self.bs_funcs for g in self.callees_of_call(v, f))
        if is_slot(idx):
            return True
        if isinstance(idx, ast.Name):
            for n in nodes:
                if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == idx.id for t in n.targets) \
                        and is_slot(n.value):
                    return True
        return False

    def _call_sites(self, funcs):
        """id(function node) -> [(call, calling function)] over reachable code."""
        if getattr(self, "_sites", None) is None:
            self._sites = {}
            for f in funcs:
                for n in walk_local(f.node.body):
                    if isinstance(n, ast.Call):
                        for g in self.callees_of_call(n, f):
                            self._sites.setdefault(id(g.node), []).append((n, f))
        return self._sites

    def _bound_args(self, g, pname, funcs):
        """[(argument, calling function)] bound to parameter pname of g at every call site of g in reachable
        code, or None when g has no call site or some site does not bind pname plainly."""
        out = []
        for call, f in self._call_sites(funcs).get(id(g.node), []):
            params = g.params
            if g.self_name:
                fn = call.func
                if not (isinstance(fn, ast.Attribute) and isinstance(fn.value, ast.Name)
                        and self.resolve(f, fn.value.id)[0] != "class"):
                    return None
                params = g.params[1:]  # a bound call: self.m(...), node.m(...)
            if any(isinstance(a, ast.Starred) for a in call.args):
                return None
            arg = None
            if pname in params and params.index(pname) < len(call.args):
                arg = call.args[params.index(pname)]
            for kw in call.keywords:
                if kw.arg is None:
                    return None
                if kw.arg == pname:
                    arg = kw.value
            if arg is None:
                return None
            out.append((arg, f))
        return out or None

    def _plain_param(self, e, g):
        """Is e a parameter of g that g never rebinds?"""
        if not (isinstance(e, ast.Name) and e.id in g.params and e.id != g.self_name):
            return False
        r = self.resolve(g, e.id)
        if not (r[0] == "var" and r[2] is g):
            return False
        return not any(isinstance(n, ast.Name) and n.id == e.id and isinstance(n.ctx, (ast.Store, ast.Del))
                       for n in walk_local(g.node.body))

    def _helper_counts(self, funcs):
        """py-ast-7: counter for a count table updated through a helper. In a function, method or closure g,
        a store `T[e] += d`, `T[e] -= d`, `T[e] = T[e] + d` (or `- d`) or `T[e] = T.get(e, 0) + d` (or `- d`)
        where T is a dict-like value or a fixed-size count array (a closure variable of that kind, or a
        parameter that every call site binds to one) and d is a literal 1 / -1 or a parameter that every
        call site binds to a literal 1 / -1. At least one of T and d is a parameter of g (the other forms are
        the plain counter rules)."""
        feat = self.feat
        if feat["counter"]:
            return
        for g in funcs:
            if not g.params:
                continue
            for n in walk_local(g.node.body):
                t = d = None
                if isinstance(n, ast.AugAssign) and isinstance(n.op, (ast.Add, ast.Sub)) \
                        and isinstance(n.target, ast.Subscript):
                    t, d = n.target, n.value
                elif isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Subscript) \
                        and isinstance(n.value, ast.BinOp) and isinstance(n.value.op, (ast.Add, ast.Sub)):
                    t = n.targets[0]
                    load = dump(t).replace("ctx=Store()", "ctx=Load()")
                    key = dump(sub_slice(t)).replace("ctx=Store()", "ctx=Load()")

                    def same(x):
                        if dump(x) == load:
                            return True
                        return isinstance(x, ast.Call) and isinstance(x.func, ast.Attribute) \
                            and x.func.attr == "get" and dump(x.func.value) == dump(t.value) \
                            and len(x.args) == 2 and dump(x.args[0]) == key and int_const(x.args[1]) == 0
                    if same(n.value.left):
                        d = n.value.right
                    elif isinstance(n.value.op, ast.Add) and same(n.value.right):
                        d = n.value.left
                if t is None or d is None:
                    continue
                base, idx = subscript_chain(t)
                if len(idx) != 1 or isinstance(idx[0], ast.Slice):
                    continue
                t_param, d_param = self._plain_param(base, g), self._plain_param(d, g)
                if not (t_param or d_param):
                    continue
                if t_param:
                    b = self._bound_args(g, base.id, funcs)
                    if not b or not all(self.kind_of(a, cf) & COUNT_KINDS for a, cf in b):
                        continue
                elif not (self.kinds_of(base, g) & COUNT_KINDS):
                    continue
                if d_param:
                    b = self._bound_args(g, d.id, funcs)
                    if not b or not all(int_const(a) in (1, -1) for a, cf in b):
                        continue
                elif int_const(d) not in (1, -1):
                    continue
                feat["counter"] = 1
                return

    def _query_before_store(self, funcs):
        """py-ast-7 query_before_store: inside one loop body, a counting table (a dict, Counter or defaultdict,
        or a count list such as `[0] * 60` written at a computed key, not at a loop index) is read
        (`T[k]`, `T.get(...)`, `k in T`) in a statement before the statement of that loop that writes it
        (`T[k] = ...`, `T[k] += ...`): the one-pass lookup `ans += cnt[(60 - r) % 60]; cnt[r] += 1`."""
        for f in funcs:
            for L in self.loops_by_func[id(f.node)].values():
                if L.kind not in ("for", "while"):
                    continue
                nodes = L.inner_nodes()
                idx_names = set()
                for M in self.loops_by_func[id(f.node)].values():
                    idx_names |= M.index_vars
                writes = []
                for n in nodes:
                    t = None
                    if isinstance(n, ast.AugAssign) and isinstance(n.target, ast.Subscript):
                        t = n.target
                    elif isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Subscript):
                        t = n.targets[0]
                    if t is None:
                        continue
                    base, idx = subscript_chain(t)
                    if len(idx) != 1 or isinstance(idx[0], ast.Slice):
                        continue
                    ks = self.kinds_of(base, f)
                    if not (ks & {"dict", "ddint", "counter"}):
                        if not (ks & {"countarr", "zerotable"}) or (isinstance(idx[0], ast.Name) and idx[0].id in idx_names):
                            continue
                    writes.append((self.ckey(base, f), n))
                for key, w in writes:
                    inside = set(id(x) for x in ast.walk(w))
                    at = (w.lineno, w.col_offset)
                    for n in nodes:
                        if id(n) in inside or not hasattr(n, "lineno") or (n.lineno, n.col_offset) >= at:
                            continue
                        read = None
                        if isinstance(n, ast.Subscript) and isinstance(n.ctx, ast.Load):
                            read = n.value
                        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "get":
                            read = n.func.value
                        elif isinstance(n, ast.Compare) and len(n.ops) == 1 and isinstance(n.ops[0], (ast.In, ast.NotIn)):
                            read = n.comparators[0]
                        if read is not None and self.ckey(read, f) == key:
                            self.feat["query_before_store"] = 1
                            return

    def _count_store(self, t, f, loops):
        """Is the subscript store t (`D[k]`, incremented or decremented by one) a count? Yes on a
        dict-like value or a fixed-size count array, and on a zero-filled table sized from the data
        (`[0] * (max(A) + 1)`) when k is a value read from a sequence: A[r], or the element of
        `for x in A` (not a loop index)."""
        base, idx = subscript_chain(t)
        ks = self.kinds_of(base, f)
        if ks & {"dict", "ddint", "counter", "countarr"}:
            return True
        if "zerotable" not in ks or len(idx) != 1:
            return False
        k = idx[0]
        enc = self.enclosing(t, loops)
        if any(L.is_drain or L.is_frontier for L in enc):
            return False  # indeg[v] -= 1 in a BFS is bookkeeping, not counting the data
        data = lambda e: isinstance(e, (ast.Name, ast.Attribute)) and not (
            self.kinds_of(e, f) & {"table", "dict", "counter", "ddint", "set", "deque", "sorted"})
        if isinstance(k, ast.Subscript):
            return not isinstance(sub_slice(k), ast.Slice) and data(k.value)
        if isinstance(k, ast.Name):
            for L in enc:
                if L.kind not in ("for", "gen") or k.id not in L.targets or k.id in L.index_vars:
                    continue
                tg = L.node.target if L.kind == "for" else L.node.generators[L.gen_index].target
                it = L.iter
                if isinstance(tg, ast.Tuple) and len(tg.elts) == 2 and isinstance(tg.elts[1], ast.Name) \
                        and tg.elts[1].id == k.id and isinstance(it, ast.Call) and self.callname(it, f) == "enumerate" \
                        and it.args:
                    tg, it = tg.elts[1], it.args[0]  # for i, x in enumerate(A)
                if isinstance(tg, ast.Name) and data(it):
                    return True
                if isinstance(tg, ast.Tuple) and data(it) \
                        and any(isinstance(e, ast.Name) and e.id == k.id for e in tg.elts) \
                        and self.ckey(base, f) not in self.decremented:
                    # py-ast-7: for w, l in matches (a field of each input row); not an in-degree table that
                    # reachable code also decrements (Kahn: `for a, b in edges: indeg[a] += 1`, then
                    # `indeg[v] -= 1` in a worklist loop or a recursive release)
                    return True
        return False

    def _self_update(self, x, inner):
        for n in inner:
            if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == x for t in n.targets):
                if x in names_in(n.value):
                    return True
        return False

    def _difference_array(self, L, f):
        if L.kind == "gen":
            return
        adds, subs = {}, {}
        for s in flat_stmts(L.body):
            if isinstance(s, ast.AugAssign) and isinstance(s.target, ast.Subscript) \
                    and (self._is_table(s.target.value, f) or self.kinds_of(s.target.value, f) & {"dict", "ddint"}):
                k = self.ckey(s.target.value, f)
                d = dump(sub_slice(s.target))
                if isinstance(s.op, ast.Add):
                    adds.setdefault(k, set()).add(d)
                elif isinstance(s.op, ast.Sub):
                    subs.setdefault(k, set()).add(d)
            # the spelled-out forms T[a] = T[a] + v and T[b] = T[b] - v
            elif isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.targets[0], ast.Subscript) \
                    and self._is_table(s.targets[0].value, f) and isinstance(s.value, ast.BinOp) \
                    and isinstance(s.value.op, (ast.Add, ast.Sub)) \
                    and dump(s.value.left) == dump(s.targets[0]).replace("ctx=Store()", "ctx=Load()"):
                k = self.ckey(s.targets[0].value, f)
                d = dump(sub_slice(s.targets[0]))
                (adds if isinstance(s.value.op, ast.Add) else subs).setdefault(k, set()).add(d)
            # D[k] = D.get(k, 0) + v and D[k] = D.get(k, 0) - v on a dict
            if isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.targets[0], ast.Subscript) \
                    and self.kinds_of(s.targets[0].value, f) & {"dict", "ddint"} and isinstance(s.value, ast.BinOp) \
                    and isinstance(s.value.op, (ast.Add, ast.Sub)) and isinstance(s.value.left, ast.Call) \
                    and isinstance(s.value.left.func, ast.Attribute) and s.value.left.func.attr == "get" \
                    and s.value.left.args \
                    and dump(s.value.left.func.value) == dump(s.targets[0].value).replace("ctx=Store()", "ctx=Load()") \
                    and dump(s.value.left.args[0]) == dump(sub_slice(s.targets[0])).replace("ctx=Store()", "ctx=Load()"):
                k = self.ckey(s.targets[0].value, f)
                d = dump(sub_slice(s.targets[0]))
                (adds if isinstance(s.value.op, ast.Add) else subs).setdefault(k, set()).add(d)
        for k in adds:
            if k in subs and (adds[k] | subs[k]) != (adds[k] & subs[k]):
                self.diff_candidates.add(k)

    def _confirm_difference(self, funcs):
        """A difference array is one whose updates are later swept by a running prefix."""
        if not self.diff_candidates:
            return
        for f in funcs:
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Call) and self.callname(n, f) == "itertools.accumulate" and n.args \
                        and self.ckey(n.args[0], f) in self.diff_candidates:
                    self.feat["prefix_array"] = 1
                elif isinstance(n, (ast.For, ast.AsyncFor, ast.While)):
                    # a for loop over T, enumerate(T), zip(T, ...) or reversed(T) sweeps T; a while loop
                    # sweeps through the reads in its body
                    if isinstance(n, ast.While):
                        iter_keys, tvars = set(), set()
                        # names a dict may be read at: the names in the while test (`while i <= m`)
                        dict_idx = {x.id for x in ast.walk(n.test) if isinstance(x, ast.Name)}
                    else:
                        iter_keys = {self.ckey(n.iter, f)}
                        if isinstance(n.iter, ast.Call) and isinstance(n.iter.func, ast.Name) \
                                and n.iter.func.id in ("enumerate", "zip", "reversed"):
                            iter_keys |= {self.ckey(a, f) for a in n.iter.args}
                        tvars = names_in(n.target)
                        # a dict is swept only by `for i in range(...)` reading D[i] / D.get(i, 0)
                        dict_idx = names_in(n.target) if isinstance(n.target, ast.Name) and isinstance(n.iter, ast.Call) \
                            and isinstance(n.iter.func, ast.Name) and n.iter.func.id == "range" else set()
                    iter_key = next((k for k in iter_keys if k in self.diff_candidates), None)
                    for s in flat_stmts(n.body):
                        # a running value kept as x += v, x -= v, x = x + v or x = x - v
                        run_val = None
                        if isinstance(s, ast.AugAssign) and isinstance(s.target, ast.Name) and isinstance(s.op, (ast.Add, ast.Sub)):
                            run_val = s.value
                        elif isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.targets[0], ast.Name) \
                                and isinstance(s.value, ast.BinOp) and isinstance(s.value.op, (ast.Add, ast.Sub)) \
                                and isinstance(s.value.left, ast.Name) and s.value.left.id == s.targets[0].id:
                            run_val = s.value.right
                        if run_val is not None:
                            if iter_key in self.diff_candidates and names_in(run_val) & tvars:
                                self.feat["prefix_array"] = 1
                            for x in walk_expr(run_val):
                                if isinstance(x, ast.Subscript) and self.ckey(x.value, f) in self.diff_candidates:
                                    if not self.kinds_of(x.value, f) & {"dict", "ddint"} \
                                            or (isinstance(sub_slice(x), ast.Name) and sub_slice(x).id in dict_idx):
                                        self.feat["prefix_array"] = 1
                                elif isinstance(x, ast.Call) and isinstance(x.func, ast.Attribute) and x.func.attr == "get" \
                                        and self.ckey(x.func.value, f) in self.diff_candidates and x.args \
                                        and isinstance(x.args[0], ast.Name) and x.args[0].id in dict_idx:
                                    self.feat["prefix_array"] = 1
                        elif isinstance(s, ast.AugAssign) and isinstance(s.target, ast.Subscript) \
                                and self.ckey(s.target.value, f) in self.diff_candidates \
                                and isinstance(s.value, ast.Subscript) and self.ckey(s.value.value, f) == self.ckey(s.target.value, f):
                            self.feat["prefix_array"] = 1
                        # T[i] = T[i] + T[i-1] in place, or A[i] = A[i-1] + T[i] into a second table
                        elif isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.targets[0], ast.Subscript) \
                                and isinstance(s.value, ast.BinOp) and isinstance(s.value.op, ast.Add):
                            tk = self.ckey(s.targets[0].value, f)
                            reads = [x for x in walk_expr(s.value) if isinstance(x, ast.Subscript)]
                            keys = [self.ckey(x.value, f) for x in reads]
                            if len(reads) == 2 and tk in keys and any(k in self.diff_candidates for k in keys):
                                self.feat["prefix_array"] = 1
                        # P.append(P[-1] + T[i]) (or + x with x iterating T) over a difference table T
                        elif isinstance(s, ast.Expr) and isinstance(s.value, ast.Call) and isinstance(s.value.func, ast.Attribute) \
                                and s.value.func.attr == "append" and len(s.value.args) == 1 \
                                and isinstance(s.value.args[0], ast.BinOp) and isinstance(s.value.args[0].op, ast.Add):
                            recv = dump(s.value.func.value)
                            arg = s.value.args[0]
                            reads = [x for x in walk_expr(arg) if isinstance(x, ast.Subscript)]
                            last = [x for x in reads if dump(x.value) == recv and int_const(sub_slice(x)) == -1]
                            from_diff = any(self.ckey(x.value, f) in self.diff_candidates for x in reads) \
                                or (iter_key in self.diff_candidates and names_in(arg) & tvars)
                            if len(last) == 1 and from_diff:
                                self.feat["prefix_array"] = 1

    def _table_reads(self, expr, f, tkey):
        same, other = [], []
        for n in walk_expr(expr):
            if isinstance(n, ast.Subscript) and isinstance(n.ctx, ast.Load) \
                    and not isinstance(self.parent.get(n), ast.Subscript):
                base, idx = subscript_chain(n)
                k = self.ekey(base, f)
                if k is None:
                    continue
                if k == tkey:
                    same.append(idx)
                elif "table" in self.kinds.get(k, set()) and not self._readonly_copy(k):
                    other.append(idx)
        return same, other

    def _readonly_copy(self, k):
        """A copy of the input (`a = nums[:]`) that no reachable code writes reads like the input."""
        return "copy" in self.kinds.get(k, set()) and k not in self.sub_writes

    def _as_aug(self, st, t):
        """(aug?, op, rhs) of a store: `T[i] op= x` as it is; `T[i] = T[i] + x`, `T[i] = x + T[i]`,
        `T[i] = T[i] - x` and `T[i] = T[i] * x` read as the augmented store they spell."""
        if isinstance(st, ast.AugAssign):
            return True, st.op, st.value
        v = st.value
        if isinstance(v, ast.BinOp) and isinstance(v.op, (ast.Add, ast.Sub, ast.Mult)):
            me = dump(t).replace("ctx=Store()", "ctx=Load()")
            if dump(v.left) == me:
                return True, v.op, v.right
            if isinstance(v.op, (ast.Add, ast.Mult)) and dump(v.right) == me:
                return True, v.op, v.left
        return False, None, v

    def _read_sign(self, n, stop):
        """+1 or -1: the sign with which the value read at n enters the statement `stop`."""
        sign, cur, p = 1, n, self.parent.get(n)
        while p is not None and p is not stop:
            if isinstance(p, ast.BinOp) and isinstance(p.op, ast.Sub) and p.right is cur:
                sign = -sign
            elif isinstance(p, ast.UnaryOp) and isinstance(p.op, ast.USub):
                sign = -sign
            cur, p = p, self.parent.get(p)
        if isinstance(stop, ast.AugAssign) and isinstance(stop.op, ast.Sub) and stop.value is cur:
            sign = -sign
        return sign

    def _signed_reads(self, expr, stmt, f, tkey, rename=None):
        """[(idx, sign)] for the reads of table tkey in expr (inside statement stmt)."""
        out = []
        for n in walk_expr(expr):
            if isinstance(n, ast.Subscript) and isinstance(n.ctx, ast.Load) \
                    and not isinstance(self.parent.get(n), ast.Subscript):
                base, idx = subscript_chain(n)
                if self.ekey(base, f) == tkey and not any(isinstance(i, ast.Slice) for i in idx):
                    if rename:
                        idx = [_Rename(rename).visit(_copy_expr(i)) for i in idx]
                    out.append((idx, self._read_sign(n, stmt)))
        return out

    def _cell_group(self, st, t, f, enc):
        """The stores to the same cell as st in the body of st's innermost loop (flat): `P[i][j] = s`
        followed by `if i: P[i][j] += P[i - 1][j]`, or guarded `+=` / `-=` statements on one cell."""
        inner = enc[0]
        if inner.kind == "gen":
            return [st]
        me = dump(t)
        group = []
        for s2 in flat_stmts(inner.body):
            if isinstance(s2, (ast.Assign, ast.AugAssign)):
                tg = s2.targets if isinstance(s2, ast.Assign) else [s2.target]
                if any(dump(x) == me for x in tg):
                    group.append(s2)
        return group or [st]

    def _prefix_2d(self, st, t, idx, f, tkey, enc):
        """Is the cell built as a 2-D prefix sum? Either the inclusion-exclusion recurrence (reads at
        (-1, 0) and (0, -1) added, (-1, -1) subtracted, or the +1 mirror), written in one statement, as
        `+=` in place, as guarded `+=` / `-=` statements on the cell, or through a local helper that
        returns it; or a running row total plus the cell above (`run += a[i][j]; P[i][j] = run + P[i - 1][j]`)."""
        if len(idx) != 2:
            return False
        reads = []
        acc_ops = []
        inner = enc[0]
        running = set()
        if inner.kind != "gen":
            for s2 in flat_stmts(inner.body):
                if isinstance(s2, ast.AugAssign) and isinstance(s2.target, ast.Name) and isinstance(s2.op, ast.Add):
                    running.add(s2.target.id)
        operand = False  # the element itself: the cell updated in place, a non-table term, or a helper
        for s2 in self._cell_group(st, t, f, enc):
            aug, op, rhs = self._as_aug(s2, s2.targets[0] if isinstance(s2, ast.Assign) else s2.target)
            reads += self._signed_reads(s2.value, s2, f, tkey)
            if aug or self._non_table_operand(s2.value, f, tkey):
                operand = True
            # temporaries assigned earlier in the loop body (top = P[i - 1][j] ... P[i][j] = x + top - ...)
            if inner.kind != "gen":
                for x in walk_expr(s2.value):
                    if not (isinstance(x, ast.Name) and isinstance(x.ctx, ast.Load)):
                        continue
                    sx = self._read_sign(x, s2)
                    for s3 in flat_stmts(inner.body):
                        if s3 is s2:
                            break
                        if isinstance(s3, ast.Assign) and len(s3.targets) == 1 and isinstance(s3.targets[0], ast.Name) \
                                and s3.targets[0].id == x.id:
                            reads += [(r, sx * sg) for r, sg in self._signed_reads(s3.value, s3, f, tkey)]
            if isinstance(s2.value, ast.Call):
                for g in self.callees_of_call(s2.value, f):
                    params = g.params[1:] if g.self_name else g.params
                    if len(params) == len(s2.value.args) and all(isinstance(a, ast.Name) for a in s2.value.args):
                        ren = dict((p, a.id) for p, a in zip(params, s2.value.args))
                        operand = True
                        for n in walk_local(g.node.body):
                            if isinstance(n, (ast.Assign, ast.AugAssign, ast.Return)) and n.value is not None:
                                reads += self._signed_reads(n.value, n, g, tkey, ren)
            for x in walk_expr(rhs if aug else s2.value):
                if isinstance(x, ast.Name) and x.id in running and self._read_sign(x, s2) > 0:
                    acc_ops.append(x.id)
        signed = {}
        for r, sign in reads:
            o = index_offsets(idx, r)
            if o is None:
                return False
            if any(o):
                signed.setdefault(o, set()).add(sign)
        offs = set(signed)
        for a, b, c in (((-1, 0), (0, -1), (-1, -1)), ((1, 0), (0, 1), (1, 1))):
            if offs == {a, b, c} and signed[a] == {1} and signed[b] == {1} and signed[c] == {-1} and operand:
                return True
        if len(offs) == 1 and acc_ops:
            o = next(iter(offs))
            dims = [d for d in range(2) if o[d]]
            if signed[o] == {1} and len(dims) == 1 and abs(o[dims[0]]) == 1 and inner.kind != "gen" \
                    and not (names_in(idx[dims[0]]) & (inner.targets | inner.index_vars)):
                return True  # the row above plus a running total along the row
        return False

    def _record_axis(self, st, t, idx, f, tkey, enc):
        """py-ast-7: note a one-step cumulative store along one axis of a 2-D table (or of the input matrix,
        in place), made inside loops over both indices: `T[i][j] += T[i][j - 1]`, `T[i][j] = T[i][j - 1] + x`
        or `x + T[i][j - 1]` (the row axis; reads at (0, -1) or (0, +1)), and the same along the column axis
        (reads at (-1, 0) or (+1, 0)). The one read of T is added. See _two_pass_2d."""
        if len(idx) != 2:
            return
        stmt_loops = [L for L in enc if L.kind in ("for", "while")]
        if not stmt_loops:
            return
        v0, v1 = names_in(idx[0]), names_in(idx[1])
        if v0 & v1 or not any(v0 & (A.targets | A.index_vars) and v1 & (B.targets | B.index_vars)
                              for A in stmt_loops for B in stmt_loops if A is not B):
            return
        aug, op, rhs = self._as_aug(st, t)
        if aug:
            if not isinstance(op, ast.Add) or not isinstance(rhs, ast.Subscript):
                return
            read = rhs
        else:
            v = st.value
            if not (isinstance(v, ast.BinOp) and isinstance(v.op, ast.Add)):
                return
            read = None
            for a, b in ((v.left, v.right), (v.right, v.left)):
                if isinstance(a, ast.Subscript) and self.ekey(subscript_chain(a)[0], f) == tkey \
                        and not self._signed_reads(b, st, f, tkey):
                    read = a
            if read is None:
                return
        base, ridx = subscript_chain(read)
        if self.ekey(base, f) != tkey or len(self._signed_reads(rhs if aug else st.value, st, f, tkey)) != 1:
            return
        o = index_offsets(idx, ridx)
        axis = {(0, -1): "row", (0, 1): "row", (-1, 0): "col", (1, 0): "col"}.get(o)
        if axis is None:
            return
        inner = stmt_loops[0]
        guarded, p = False, self.parent.get(st)
        while p is not None and p is not inner.node and not isinstance(p, SCOPE_NODES):
            if isinstance(p, ast.If):
                guarded = True
            p = self.parent.get(p)
        self.axes.setdefault(tkey, []).append((axis, id(inner.node), guarded))

    def _two_pass_2d(self, funcs):
        """py-ast-7 prefix_2d: a 2-D table (or the input matrix, in place) that gets a one-step cumulative pass
        along each axis (_record_axis), in either order, in place or on a copy, in one method or across methods
        of a class; rows built as `list(accumulate(row))` count as the row pass. Two cumulative stores that sit
        in the same innermost loop count only when neither is under an `if` (a DP's first-row / first-column
        cases, `if i == 0: dp[i][j] = dp[i][j - 1] + g` ... `elif j == 0: ...`, are not two passes)."""
        for f in funcs:
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.value, ast.ListComp) \
                        and len(n.value.generators) == 1:
                    e = n.value.elt
                    if isinstance(e, ast.Call) and self.callname(e, f) == "list" and len(e.args) == 1:
                        e = e.args[0]
                    if isinstance(e, ast.Call) and self.callname(e, f) == "itertools.accumulate" and len(e.args) == 1 \
                            and dump(e.args[0]) == dump(n.value.generators[0].target).replace("ctx=Store()", "ctx=Load()"):
                        k = self.ekey(n.targets[0], f)
                        if k:
                            self.axes.setdefault(k, []).append(("row", None, False))
        for entries in self.axes.values():
            rows = [e for e in entries if e[0] == "row"]
            cols = [e for e in entries if e[0] == "col"]
            if any(r[1] != c[1] or not (r[2] or c[2]) for r in rows for c in cols):
                self.feat["prefix_2d"] = 1
                self.feat["prefix_array"] = 1
                return

    def _table_store(self, st, t, f, loops):
        base, idx = subscript_chain(t)
        if any(isinstance(i, ast.Slice) for i in idx):
            return
        tkey = self.ekey(base, f)
        tk = self.kinds.get(tkey, set()) if tkey else set()
        if tkey is None:
            return
        # a sequence the code did not build (the input, `self.grid = grid`) is read only for in-place prefix
        # passes over it; it never gives dp_array
        in_place = not tk
        if not in_place and not (tk & {"table", "dict"}):
            return
        enc = self.enclosing(st, loops)
        idx_loops = [L for L in enc if L.kind == "for" or (L.kind == "while" and L.index_vars)]
        if not idx_loops or any(L.is_drain or L.is_frontier for L in enc):
            return
        loop_vars = set()
        for L in idx_loops:
            loop_vars |= L.targets | L.index_vars
        if not (set().union(*[names_in(i) for i in idx]) & loop_vars):
            return
        self._record_axis(st, t, idx, f, tkey, enc)
        feat = self.feat
        if self._prefix_2d(st, t, idx, f, tkey, enc):
            feat["prefix_array"] = 1
            feat["prefix_2d"] = 1
            return
        aug, op, rhs = self._as_aug(st, t)
        stmt_loops = [L for L in enc if L.kind != "gen"]
        if in_place:
            # A[i] += A[i - 1] over one loop, or P[i][j] += P[i][j - 1] with one loop per dimension
            same, other = self._table_reads(rhs, f, tkey)
            if aug and isinstance(op, ast.Add) and len(same) == 1 and isinstance(rhs, ast.Subscript) \
                    and len(idx_loops) == len(stmt_loops) == len(idx):
                o = index_offsets(idx, same[0])
                if o is not None and sum(1 for x in o if x) == 1 and max(abs(x) for x in o) == 1:
                    feat["prefix_array"] = 1
            return
        same, other = self._table_reads(rhs, f, tkey)
        # reads in the conditions guarding the store inside its loop
        p = self.parent.get(st)
        while p is not None and not isinstance(p, LOOP_STMTS + SCOPE_NODES):
            if isinstance(p, ast.If):
                s2, o2 = self._table_reads(p.test, f, tkey)
                same += s2
                other += o2
            p = self.parent.get(p)
        # temporaries assigned earlier in the same loop body and used by rhs
        used = names_in(rhs)
        inner = enc[0]
        if inner.kind != "gen":
            for s in flat_stmts(inner.body):
                if s is st:
                    break
                if isinstance(s, ast.Assign) and any(isinstance(x, ast.Name) and x.id in used for x in s.targets):
                    s2, o2 = self._table_reads(s.value, f, tkey)
                    same += s2
                    other += o2
        explicit = list(same)
        if aug:
            same = same + [idx]
        distinct = {}
        for r in same:
            distinct[tuple(dump(x) for x in r)] = r
        offs = [index_offsets(idx, r) for r in distinct.values()]
        nonzero = [o for o in offs if o is None or any(o)]
        if not other and not nonzero:
            return
        # prefix-shaped?
        if not other:
            if not aug and len(offs) == 1 and offs[0] is not None and sorted(abs(x) for x in offs[0])[-1] == 1 \
                    and sum(1 for x in offs[0] if x) == 1 and self._non_table_operand(rhs, f, tkey):
                feat["prefix_array"] = 1
                return
            if aug and isinstance(op, ast.Add) and len(explicit) == 1 and isinstance(rhs, ast.Subscript) \
                    and len(idx_loops) == 1 and len(stmt_loops) == 1:
                o = index_offsets(idx, explicit[0])
                if o is not None and sum(1 for x in o if x) == 1 and max(abs(x) for x in o) == 1:
                    feat["prefix_array"] = 1
                    return
        feat["dp_array"] = 1

    def _table_append(self, call, f, loops):
        enc = self.enclosing(call, loops)
        if not any(L.kind == "for" or (L.kind == "while" and L.index_vars) for L in enc) \
                or any(L.is_drain for L in enc):
            return
        tkey = self.ekey(call.func.value, f)
        arg = call.args[0]
        same, other = self._table_reads(arg, f, tkey)
        idxs = {tuple(dump(x) for x in r) for r in same}
        if len(idxs) >= 2:
            self.feat["dp_array"] = 1
        elif len(idxs) == 1:
            r = same[0]
            if len(r) == 1 and self._last_entry(r[0], call.func.value, enc):
                # T.append(T[-1] + x), or a running count T.append(T[-1] + 1) / T.append(T[-1] - 1)
                step = isinstance(arg, ast.BinOp) and isinstance(arg.op, (ast.Add, ast.Sub)) \
                    and isinstance(arg.left, ast.Subscript) and self.ekey(arg.left.value, f) == tkey \
                    and is_const_literal(arg.right)
                if step or self._non_table_operand(arg, f, tkey):
                    self.feat["prefix_array"] = 1

    @staticmethod
    def _last_entry(i, recv, enc):
        """Does the index `i` read the entry before the one an append in these loops adds? `T[-1]`,
        `T[len(T) - 1]`, or `T[k - 1]` with k the index of an enclosing index loop (py-ast-6: a table
        seeded with its first entry, `P = [nums[0]]`, then `P.append(nums[i] + P[i - 1])` for i from 1)."""
        if int_const(i) == -1:
            return True
        if not (isinstance(i, ast.BinOp) and isinstance(i.op, ast.Sub) and int_const(i.right) == 1):
            return False
        a = i.left
        if isinstance(a, ast.Call) and isinstance(a.func, ast.Name) and a.func.id == "len" and len(a.args) == 1 \
                and dump(a.args[0]) == dump(recv).replace("ctx=Store()", "ctx=Load()"):
            return True
        return isinstance(a, ast.Name) and any(a.id in L.index_vars for L in enc if L.kind in ("for", "while"))

    def _non_table_operand(self, rhs, f, tkey):
        for n in walk_expr(rhs):
            if isinstance(n, ast.Subscript):
                base, _ = subscript_chain(n)
                k = self.ekey(base, f)
                if k != tkey and not (k and "table" in self.kinds.get(k, set()) and not self._readonly_copy(k)):
                    return True
            elif isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load):
                p = self.parent.get(n)
                if isinstance(p, ast.Call) and p.func is n:
                    continue
                if isinstance(p, ast.Subscript) and p.value is n:
                    continue
                if isinstance(p, ast.Attribute):
                    continue
                k = self.ekey(n, f)
                if k == tkey or (k and "table" in self.kinds.get(k, set())):
                    continue
                if self._inside_index(n):
                    continue
                return True
        return False

    def _inside_index(self, n):
        child, p = n, self.parent.get(n)
        while p is not None and not isinstance(p, ast.stmt):
            if isinstance(p, ast.Subscript) and child is not p.value:
                return True
            child, p = p, self.parent.get(p)
        return False

    def _additive(self, e):
        if isinstance(e, ast.BinOp):
            return isinstance(e.op, (ast.Add, ast.Sub)) and self._additive(e.left) and self._additive(e.right)
        return True

    def _has_sub(self, e):
        return any(isinstance(n, ast.BinOp) and isinstance(n.op, ast.Sub) for n in walk_expr(e))

    def _bit_op(self, n, f, loops):
        bitops = (ast.BitAnd, ast.BitOr, ast.BitXor, ast.LShift, ast.RShift)
        if isinstance(n, ast.UnaryOp):
            if isinstance(n.op, ast.Invert) and not self._nonint(n.operand, f):
                self.feat["bit_ops"] = 1
            return
        if not isinstance(n.op, bitops):
            return
        if isinstance(n, ast.AugAssign):
            operands = [n.target, n.value]
        else:
            operands = [n.left, n.right]
        if any(self._nonint(o, f) for o in operands):
            return
        if isinstance(n, ast.BinOp) and isinstance(n.op, ast.RShift) and int_const(n.right) == 1 \
                and isinstance(n.left, ast.BinOp) and isinstance(n.left.op, (ast.Add, ast.Sub)):
            enc = self.enclosing(n, loops)
            if enc and enc[0].kind == "while" and enc[0].is_bs:
                return
        self.feat["bit_ops"] = 1

    def _nonint(self, e, f):
        if is_boolish(e):
            return True
        if isinstance(e, (ast.Set, ast.SetComp, ast.Dict, ast.DictComp)):
            return True
        if isinstance(e, ast.Call):
            q = self.callname(e, f)
            if q in SET_CTORS or q in DICT_CTORS or q in SORTED_TYPES or q == "bool":
                return True
            if isinstance(e.func, ast.Attribute) and e.func.attr in ("keys", "items", "values"):
                return True
            return False
        if isinstance(e, ast.Subscript):
            base, _ = subscript_chain(e)
            return "booltable" in self.kinds_of(base, f)
        if isinstance(e, ast.BinOp):
            return self._nonint(e.left, f) or self._nonint(e.right, f)
        ks = self.kinds_of(e, f)
        if ks and ks <= NONINT | {"booltable"}:
            return True
        if ks & {"set", "dict", "counter", "sorted"}:
            return True
        return False

    def _nested(self, f, loops, nodes):
        feat = self.feat
        if feat["nested_loop"]:
            return
        for L in loops.values():
            O = L.parent
            if O is None:
                continue
            if self._pair_exempt(O, L, f):
                continue
            feat["nested_loop"] = 1
            return
        # a call, inside a loop, to a helper that itself scans the data
        for n in nodes:
            if not isinstance(n, ast.Call):
                continue
            enc = self.enclosing(n, loops)
            if not enc:
                continue
            O = enc[0]
            if O.is_drain or O.is_bs or O.is_frontier or O.const_bounded:
                continue
            for g in self.callees_of_call(n, f):
                if self._linear_work(O, g, 3):
                    feat["nested_loop"] = 1
                    return
        # hidden inner loops: aggregates over a slice, or membership in a slice / list
        for n in nodes:
            hidden = False
            arg = self._aggregate_arg(n, f)
            if arg is not None:
                if isinstance(arg, ast.Subscript) and isinstance(sub_slice(arg), ast.Slice):
                    hidden = True
                elif isinstance(arg, ast.Name):
                    # piece = s[i:i + m]; Counter(piece): a slice bound to a name in the same loop
                    en = self.enclosing(n, loops)
                    for a in nodes:
                        if isinstance(a, ast.Assign) and len(a.targets) == 1 and isinstance(a.targets[0], ast.Name) \
                                and a.targets[0].id == arg.id and isinstance(a.value, ast.Subscript) \
                                and isinstance(sub_slice(a.value), ast.Slice):
                            ea = self.enclosing(a, loops)
                            if en and ea and en[0] is ea[0]:
                                hidden = True
            elif isinstance(n, ast.Compare) and any(isinstance(o, (ast.In, ast.NotIn)) for o in n.ops):
                for c in n.comparators:
                    if isinstance(c, ast.Subscript) and isinstance(sub_slice(c), ast.Slice):
                        hidden = True
                    elif isinstance(c, (ast.Name, ast.Attribute)):
                        ks = self.kinds_of(c, f)
                        if "list" in ks and not (ks & {"set", "dict", "counter", "ddint", "deque", "sorted"}):
                            hidden = True
            if not hidden:
                continue
            enc = self.enclosing(n, loops)
            if enc and not (enc[0].is_drain or enc[0].is_bs or enc[0].is_frontier):
                feat["nested_loop"] = 1
                return

    def _returns_name(self, f, x):
        return any(isinstance(n, ast.Return) and n.value is not None and x in names_in(n.value)
                   for n in walk_local(f.node.body))

    def _aggregate_arg(self, n, f):
        """The iterable that an aggregate call (sum/max/min/any/all/sorted/set/list/Counter/math.prod,
        or functools.reduce's second argument) walks, or None."""
        if not isinstance(n, ast.Call) or not n.args:
            return None
        q = self.callname(n, f)
        if q not in SLICE_AGGREGATES:
            return None
        if q == "functools.reduce":
            return n.args[1] if len(n.args) >= 2 else None
        return n.args[0]

    def _slice_aggregate(self, n, f):
        arg = self._aggregate_arg(n, f)
        return arg is not None and isinstance(arg, ast.Subscript) and isinstance(sub_slice(arg), ast.Slice)

    def _linear_work(self, O, g, depth):
        """Does one call of helper g scan data (a loop not exempt against the caller's loop O, or an
        aggregate over a slice), directly or through the helpers it calls? Recursive helpers and
        union-find finds are not loops."""
        if depth <= 0 or id(g.node) not in self.loops_by_func or id(g.node) in self.recursive:
            return False
        if id(g.node) in self.find_funcs:
            return False
        for I in self.loops_by_func[id(g.node)].values():
            if I.parent is None and not self._pair_exempt(O, I, g, interproc=True):
                return True
        gl = self.loops_by_func[id(g.node)]
        for n in walk_local(g.node.body):
            if isinstance(n, ast.Call) and not self.enclosing(n, gl):
                if self._slice_aggregate(n, g):
                    return True
                for h in self.callees_of_call(n, g):
                    if h is not g and self._linear_work(O, h, depth - 1):
                        return True
        return False

    def _values_view(self, I, f):
        """`max(cnt[c] for c in cnt)`: a one-clause generator over a dict-like value whose element is
        just that dict at the clause variable. It reads the same values as `max(cnt.values())`, which
        is a call rather than a loop, so the two spellings give the same features."""
        comp = I.node
        if len(comp.generators) != 1 or isinstance(comp, ast.DictComp):
            return False
        g = comp.generators[0]
        it = g.iter
        if isinstance(it, ast.Call) and isinstance(it.func, ast.Attribute) and it.func.attr == "keys" and not it.args:
            it = it.func.value
        if not isinstance(it, (ast.Name, ast.Attribute)) or not (self.kinds_of(it, f) & {"dict", "counter", "ddint"}):
            return False
        if g.ifs or not isinstance(g.target, ast.Name):
            return False
        e = comp.elt
        return isinstance(e, ast.Subscript) and dump(e.value) == dump(it) \
            and isinstance(sub_slice(e), ast.Name) and sub_slice(e).id == g.target.id

    def _pair_exempt(self, O, I, f, interproc=False):
        if I.const_bounded or O.const_bounded:
            return True
        if I.kind == "gen" and I.replication:
            return True
        if I.kind == "gen" and self._values_view(I, f):
            return True
        if O.is_drain or O.is_bs or O.is_frontier:
            return True
        if I.kind == "while":
            if I.is_bs:
                return True
            test_names = names_in(I.test)
            adv = self.advanced(I.body)
            # (D) a geometric step on a test name (x //= 2, i += i & -i, n &= n - 1): a log loop
            for st in flat_stmts(I.body):
                if isinstance(st, ast.AugAssign) and isinstance(st.target, ast.Name) and st.target.id in test_names:
                    if isinstance(st.op, (ast.FloorDiv, ast.Div, ast.Mult, ast.RShift, ast.LShift, ast.BitAnd)) \
                            or any(isinstance(x, ast.BinOp) and isinstance(x.op, ast.BitAnd) for x in walk_expr(st.value)):
                        return True
            moved = {x for x, form in adv.items() if form in ("step", "chase", "self")}
            # (C) two names of the test advanced
            if len(test_names & moved) >= 2:
                return True
            # (B) drains the container its test names
            front, back, pushed = self.containers_popped(I.inner_nodes(), f)
            if self.referenced_containers(I.test, f) & (front | back):
                return True
            # (A) a pointer (named in the test, or used as a sequence index) that the inner loop
            # advances and the outer loop never resets: amortized over the outer loop
            outer_adv = self.advanced(O.body) if O.kind != "gen" else {}
            seq_idx = self._seq_index_names(f)
            for x, form in adv.items():
                if form not in ("step", "chase") or x in O.targets or outer_adv.get(x) == "reset":
                    continue
                if interproc and x in f.locals and not (x in f.params and self._returns_name(f, x)):
                    continue  # a helper's local pointer starts afresh on every call, unless handed back
                if x in test_names or x in seq_idx:
                    return True
        return False

    def _container_features(self, funcs, memo_keys, recursive):
        feat = self.feat
        # uses of each key, per function, to decide memo-only dicts
        uses = {}
        writes = set()
        stack_push, stack_pop, heap_used, deque_back = set(), [], set(), set()
        deque_front = set()  # deques used at the front too (py-ast-7 deque_stack)
        # names bound to a string literal (`res = ""`): a string used as a stack (py-ast-6)
        str_bound, other_bound = set(), set()
        for f in funcs:
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Assign):
                    for t in n.targets:
                        for k, v, _ in self._pairs(t, n.value, f):
                            if isinstance(v, ast.Constant) and isinstance(v.value, str):
                                str_bound.add(k)
                            elif not (isinstance(v, ast.BinOp) and isinstance(v.op, ast.Add)) \
                                    and not (isinstance(v, ast.Subscript) and isinstance(sub_slice(v), ast.Slice)):
                                other_bound.add(k)
        str_keys = str_bound - other_bound
        str_push, str_pop = set(), []
        for f in funcs:
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Subscript):
                    base, idx = subscript_chain(n)
                    k = self.ekey(base, f)
                    if k:
                        uses.setdefault(k, set()).add(id(f.node))
                        if isinstance(n.ctx, (ast.Store, ast.Del)):
                            writes.add(k)
                        if any(int_const(i) is not None and int_const(i) < 0 for i in idx):
                            deque_back.add(k)
                elif isinstance(n, ast.Compare):
                    for c in n.comparators:
                        k = self.ekey(c, f)
                        if k:
                            uses.setdefault(k, set()).add(id(f.node))
                elif isinstance(n, ast.AugAssign):
                    k = self.ekey(n.target, f)
                    if k:
                        writes.add(k)
                        if isinstance(n.op, ast.Add) and isinstance(n.value, (ast.List, ast.Tuple)) and n.value.elts:
                            stack_push.add(k)  # S += [x]
                        elif isinstance(n.op, ast.Add) and k in str_keys and self._in_loop(n):
                            str_push.add(k)  # res += ch on a string
                elif isinstance(n, ast.Delete):
                    for t in n.targets:
                        if isinstance(t, ast.Subscript) and self._top_index(sub_slice(t)):
                            k = self.ekey(t.value, f)
                            if k:
                                stack_pop.append((k, n, f))  # del S[-1], del S[-2:]
                elif isinstance(n, ast.Assign) and len(n.targets) == 1:
                    t, v = n.targets[0], n.value
                    k = self.ekey(t, f)
                    if k and isinstance(v, ast.Subscript) and self.ekey(v.value, f) == k \
                            and isinstance(sub_slice(v), ast.Slice) and sub_slice(v).lower is None \
                            and sub_slice(v).step is None and self._drops_top(sub_slice(v).upper, v.value):
                        stack_pop.append((k, n, f))  # S = S[:-1], S = S[:len(S) - 1]
                        if k in str_keys and self._in_loop(n):
                            str_pop.append((k, n, f))
                    if k and isinstance(v, ast.BinOp) and isinstance(v.op, ast.Add) and self.ekey(v.left, f) == k \
                            and isinstance(v.right, (ast.List, ast.Tuple)) and v.right.elts:
                        stack_push.add(k)  # S = S + [x]
                    elif k and k in str_keys and isinstance(v, ast.BinOp) and isinstance(v.op, ast.Add) \
                            and self.ekey(v.left, f) == k and self._in_loop(n):
                        str_push.add(k)  # res = res + ch on a string
                    if isinstance(t, ast.Subscript) and isinstance(sub_slice(t), ast.Slice) and self._top_index(sub_slice(t)):
                        k = self.ekey(t.value, f)
                        if k:
                            stack_pop.append((k, n, f))  # S[-2:] = [r]: the top two replaced by one
                elif isinstance(n, ast.Call):
                    q = self.callname(n, f)
                    if q in HEAP_FUNCS and n.args:
                        k = self.ekey(n.args[0], f)
                        if k:
                            heap_used.add(k)
                    if isinstance(n.func, ast.Attribute):
                        k = self.ekey(n.func.value, f)
                        if k:
                            uses.setdefault(k, set()).add(id(f.node))
                            a = n.func.attr
                            if a in ("update", "pop", "setdefault", "add", "append", "discard", "remove",
                                     "clear", "popitem", "extend", "insert", "move_to_end", "appendleft"):
                                writes.add(k)
                            if a in ("append", "extend"):
                                stack_push.add(k)
                            if a in ("appendleft", "extendleft", "rotate"):
                                deque_back.add(k)
                            if a in ("appendleft", "extendleft", "rotate", "popleft"):
                                deque_front.add(k)
                            if a == "pop" and (not n.args or int_const(n.args[0]) == -1):
                                deque_back.add(k)
                                stack_pop.append((k, n, f))
        memo_only = set()
        for k, fs in memo_keys.items():
            if uses.get(k, set()) <= fs:
                memo_only.add(k)
        for k in self.memo_args:
            if not uses.get(k):
                memo_only.add(k)

        for f in funcs:
            for n in walk_local(f.node.body):
                site = None
                if isinstance(n, (ast.Dict, ast.DictComp)):
                    site = "dict"
                elif isinstance(n, (ast.Set, ast.SetComp)):
                    site = "set"
                elif isinstance(n, ast.Call):
                    q = self.callname(n, f)
                    if q in DICT_CTORS:
                        site = "dict"
                        if q == "collections.defaultdict" and n.args and isinstance(n.args[0], ast.Name) \
                                and n.args[0].id in SET_CTORS:
                            feat["hash_set"] = 1
                    elif q in SET_CTORS:
                        site = "set"
                    elif q == "collections.deque":
                        site = "deque"
                if site is None:
                    continue
                key = None
                p = self.parent.get(n)
                if isinstance(p, (ast.Assign, ast.AnnAssign)) and p.value is n:
                    tg = p.targets if isinstance(p, ast.Assign) else [p.target]
                    if len(tg) == 1:
                        key = self.ekey(tg[0], f)
                elif isinstance(p, (ast.Tuple, ast.List)) and isinstance(self.parent.get(p), ast.Assign) \
                        and self.parent[p].value is p and len(self.parent[p].targets) == 1:
                    # `count, seen = 0, {0: 1}`: the display binds the matching name of the unpacking
                    tg = self.parent[p].targets[0]
                    if isinstance(tg, (ast.Tuple, ast.List)) and len(tg.elts) == len(p.elts):
                        key = self.ekey(tg.elts[p.elts.index(n)], f)
                if site == "dict":
                    if key in memo_only or id(n) in self.memo_args:
                        continue
                    if isinstance(n, ast.Dict) and n.keys and all(k is not None and is_const_literal(k) for k in n.keys) \
                            and all(is_const_literal(v) or isinstance(v, (ast.Name, ast.Attribute, ast.Lambda)) for v in n.values) \
                            and (key is None or key not in writes):
                        continue
                    feat["hash_map"] = 1
                elif site == "set":
                    if isinstance(n, ast.Set) and is_const_literal(n) and (key is None or key not in writes):
                        continue
                    feat["hash_set"] = 1
                elif site == "deque":
                    if key is not None and key in self.bfs_keys and key not in deque_back:
                        continue
                    feat["deque"] = 1

        # py-ast-7 deque_stack: a deque pushed at the back and popped at the back inside a loop, never used at
        # the front (no popleft, appendleft, extendleft or rotate): a deque used as a stack
        for k, call, f in stack_pop:
            if feat["deque"] and "deque" in self.kinds.get(k, set()) and k in stack_push and k not in deque_front \
                    and isinstance(call, ast.Call) and self._in_loop(call) and not self._is_undo(call, f, recursive):
                feat["deque_stack"] = 1
                break
        for k, call, f in stack_pop:
            ks = self.kinds.get(k, set())
            if ks & {"deque", "set", "dict", "counter", "ddint", "sorted"}:
                continue
            if k in heap_used or k not in stack_push:
                continue
            if self._is_undo(call, f, recursive):
                continue
            feat["stack_list"] = 1
            break
        # a string used as a stack: pushed (`res += ch`, `res = res + ch`) and popped (`res = res[:-1]`)
        # inside loops; a backtracking undo (`path = path[:-1]` after a recursive call) is not a pop
        for k, st, f in str_pop:
            if k in str_push and not self._is_undo(st, f, recursive):
                feat["stack_list"] = 1
                break

    def _in_loop(self, node):
        """Is `node` inside a for/while loop body of its own function?"""
        child, p = node, self.parent.get(node)
        while p is not None and not isinstance(p, SCOPE_NODES + (ast.Module, ast.Lambda)):
            if isinstance(p, LOOP_STMTS) and child in p.body:
                return True
            child, p = p, self.parent.get(p)
        return False

    @staticmethod
    def _drops_top(upper, seq):
        """The upper bound of `S[:upper]` that drops the top: a negative constant, or `len(S) - c`."""
        if (int_const(upper) or 0) < 0:
            return True
        return isinstance(upper, ast.BinOp) and isinstance(upper.op, ast.Sub) and (int_const(upper.right) or 0) > 0 \
            and isinstance(upper.left, ast.Call) and isinstance(upper.left.func, ast.Name) \
            and upper.left.func.id == "len" and len(upper.left.args) == 1 and dump(upper.left.args[0]) == dump(seq)

    @staticmethod
    def _top_index(sl):
        """The top of a stack: index -1, or a slice `-c:`."""
        if int_const(sl) == -1:
            return True
        return isinstance(sl, ast.Slice) and sl.upper is None and sl.step is None \
            and int_const(sl.lower) is not None and int_const(sl.lower) < 0

    def _is_undo(self, call, f, recursive):
        """Is this pop (a `.pop()` call, or a `del S[-1]` / `S = S[:-1]` statement) a backtracking undo?"""
        st = call if isinstance(call, (ast.Delete, ast.Assign)) else self.parent.get(call)
        if not isinstance(st, (ast.Expr, ast.Delete, ast.Assign)):
            return False
        block = None
        p = self.parent.get(st)
        for field in ("body", "orelse", "finalbody"):
            lst = getattr(p, field, None)
            if isinstance(lst, list) and st in lst:
                block = lst
                break
        if block is None:
            return False
        for s in block[:block.index(st)]:
            for n in walk_expr(s):
                if isinstance(n, ast.Call):
                    for g in self.callees_of_call(n, f):
                        if id(g.node) in recursive:
                            return True
        return False

    def _trie(self, funcs):
        feat = self.feat
        children = {}  # attr -> (class name, auto class or None)
        for k in self.classes.values():
            init = k.methods.get("__init__")
            if init is None:
                continue
            for n in walk_local(init.node.body):
                if isinstance(n, ast.Assign):
                    for t in n.targets:
                        if isinstance(t, ast.Attribute) and isinstance(t.value, ast.Name) and t.value.id == init.self_name:
                            v = n.value
                            auto = None
                            ok = isinstance(v, (ast.Dict, ast.DictComp))
                            if isinstance(v, ast.Call):
                                q = self.callname(v, init)
                                if q in ("dict", "collections.defaultdict"):
                                    ok = True
                                    if q == "collections.defaultdict" and v.args and isinstance(v.args[0], ast.Name):
                                        auto = v.args[0].id
                            if isinstance(v, ast.List) and v.elts and all(isinstance(e, ast.Constant) and e.value is None for e in v.elts):
                                ok = True
                            if isinstance(v, ast.BinOp) and isinstance(v.op, ast.Mult) and any(
                                    isinstance(s, ast.List) and s.elts and all(isinstance(e, ast.Constant) and e.value is None for e in s.elts)
                                    for s in (v.left, v.right)):
                                ok = True
                            if isinstance(v, ast.ListComp) and isinstance(v.elt, ast.Constant) and v.elt.value is None:
                                ok = True
                            if ok:
                                children.setdefault(t.attr, []).append((k.name, auto))
        lam_names = set()
        for f in funcs + [None]:
            nodes = walk_local(f.node.body) if f else walk_local(self.tree.body)
            for n in nodes:
                if isinstance(n, ast.Assign) and isinstance(n.value, ast.Lambda) and len(n.targets) == 1 \
                        and isinstance(n.targets[0], ast.Name):
                    b = n.value.body
                    if isinstance(b, ast.Call) and b.args and isinstance(b.args[0], ast.Name) \
                            and b.args[0].id == n.targets[0].id:
                        lam_names.add(n.targets[0].id)
        for f in funcs:
            for n in walk_local(f.node.body):
                if isinstance(n, ast.Assign):
                    for t in n.targets:
                        if isinstance(t, ast.Subscript) and isinstance(t.value, ast.Attribute) \
                                and t.value.attr in children and isinstance(n.value, ast.Call) \
                                and isinstance(n.value.func, ast.Name):
                            if any(c == n.value.func.id for c, _ in children[t.value.attr]):
                                feat["trie_node"] = 1
                        if isinstance(t, ast.Subscript) and isinstance(t.value, ast.Name) \
                                and isinstance(n.value, ast.Dict) and not n.value.keys:
                            nm = t.value.id
                            for m in walk_local(f.node.body):
                                if isinstance(m, ast.Assign) and any(isinstance(x, ast.Name) and x.id == nm for x in m.targets) \
                                        and isinstance(m.value, ast.Subscript) and isinstance(m.value.value, ast.Name) \
                                        and m.value.value.id == nm:
                                    feat["trie_node"] = 1
                    if len(n.targets) == 1 and isinstance(n.targets[0], ast.Name) and isinstance(n.value, ast.Call) \
                            and isinstance(n.value.func, ast.Attribute) and n.value.func.attr == "setdefault" \
                            and isinstance(n.value.func.value, ast.Name) and n.value.func.value.id == n.targets[0].id \
                            and len(n.value.args) == 2 and (isinstance(n.value.args[1], ast.Dict) or (
                                isinstance(n.value.args[1], ast.Call) and isinstance(n.value.args[1].func, ast.Name)
                                and n.value.args[1].func.id in lam_names | {"dict"})):
                        feat["trie_node"] = 1
                elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "setdefault" \
                        and isinstance(n.func.value, ast.Attribute) and n.func.value.attr in children \
                        and len(n.args) == 2 and isinstance(n.args[1], ast.Call) and isinstance(n.args[1].func, ast.Name) \
                        and any(c == n.args[1].func.id for c, _ in children[n.func.value.attr]):
                    feat["trie_node"] = 1
                elif isinstance(n, ast.Subscript) and isinstance(n.value, ast.Attribute) and n.value.attr in children:
                    if any(auto is not None and auto == c for c, auto in children[n.value.attr]):
                        feat["trie_node"] = 1
                elif isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in lam_names:
                    feat["trie_node"] = 1


def zero_features():
    return dict((f, 0) for f in FEATURES)


def extract(code, entry=None):
    """Return the protocol object for one source text."""
    out = {"extractor_version": EXTRACTOR_VERSION, "ok": False, "features": zero_features(),
           "reachable": [], "error": None}
    if not isinstance(code, str):
        out["error"] = "code must be a string"
        return out
    if entry is not None and not isinstance(entry, str):
        entry = None
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        out["error"] = "syntax error: %s (line %s)" % (e.msg, e.lineno)
        return out
    except (ValueError, RecursionError, MemoryError) as e:
        out["error"] = "parse error: %s" % type(e).__name__
        return out
    try:
        tree = ast.fix_missing_locations(_AnnotatedToPlain().visit(tree))
        ex = Extractor(tree, entry)
        feats = ex.run()
        out["features"] = dict((f, 1 if feats[f] else 0) for f in FEATURES)
        out["reachable"] = sorted(f.qual for f in ex.reach)
        out["ok"] = True
    except RecursionError:
        out["error"] = "code too deeply nested"
    except Exception as e:  # never let a learner file crash the tutor
        out["error"] = "internal: %s: %s" % (type(e).__name__, e)
    return out


def main():
    try:
        sys.setrecursionlimit(5000)
        raw = sys.stdin.read()
        req = json.loads(raw)
        if not isinstance(req, dict):
            raise ValueError("request must be an object")
        res = extract(req.get("code"), req.get("entry"))
    except Exception as e:
        res = {"extractor_version": EXTRACTOR_VERSION, "ok": False, "features": zero_features(),
               "reachable": [], "error": "bad request: %s" % e}
    sys.stdout.write(json.dumps(res))
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
