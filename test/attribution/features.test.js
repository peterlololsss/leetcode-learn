// The Python feature extractor, driven through extractFeatures(): every feature, the known traps,
// reachability (dead code, helpers, design classes, entry selection) and failure modes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { extractFeatures, SIGNATURE_VOCAB, DEFAULT_SCRIPT_PATH, resolvePython } from '../../dist/lib/attribution.js';

const FIX = fileURLToPath(new URL('./fixtures/', import.meta.url));
const src = (name) => readFileSync(path.join(FIX, name), 'utf8');
// Features added in py-ast-5. They are checked through the script's own output (PY_AST_5 below) and kept out
// of `on`, so the expectations here hold whether or not SIGNATURE_VOCAB lists them yet.
const NEW_FEATURES = ['linear_scan', 'loop_depth3', 'prefix_2d', 'sum_call'];
// Features added in py-ast-7, checked the same way through PY_AST_7 below.
const PY7_FEATURES = ['deque_stack', 'query_before_store'];
const on = (r) => SIGNATURE_VOCAB.filter((f) => r.features[f] === 1 && !NEW_FEATURES.includes(f) && !PY7_FEATURES.includes(f));

// Exact feature sets. Comments name the rule or trap each fixture pins down.
const EXPECT = {
  // traps
  'window_longest_unique.py': ['hash_map', 'two_index'],
  'window_while_shrink.py': ['two_index'],                 // for r: while invalid: l += 1 is not nested_loop
  'window_count_shrink.py': ['counter', 'hash_map', 'two_index'], // while count[s[r]] > 1: count[s[l]] -= 1; l += 1 (l not in the test)
  'char_replacement_if.py': ['counter', 'hash_map', 'two_index'],
  'monostack_daily.py': ['stack_list'],                    // for: while stack and ...: pop() is not nested_loop
  'trap_stack.py': ['stack_list'],
  'threesum_sort_pointers.py': ['sort_call', 'two_index'], // converging pointers inside a for loop
  'two_sum_ii_bisect.py': ['binary_search_loop'],          // binary search inside a for loop is not nested
  'binsearch_answer_shift.py': ['binary_search_loop'],     // (lo+hi)>>1 midpoint is not bit_ops; sum() inside a bs loop is not nested
  'memo_dict_stairs.py': ['memo', 'recursion'],            // a memo dict is not hash_map
  'memo_self_dict.py': ['memo', 'recursion'],
  'memo_lru_robber.py': ['memo', 'recursion'],
  'memo_cache_bare.py': ['memo', 'recursion'],             // pre-imported @cache
  'memo_functools_attr.py': ['memo', 'recursion'],
  'clone_graph_dfs.py': ['hash_map', 'recursion'],         // map written before recursing is a hash_map, not a memo
  'heap_import_unused.py': ['sort_call'],                  // import heapq / deque unused
  'dead_helper_heap.py': ['sort_call'],                    // unreachable module helper and private method use a heap
  'dead_nested.py': ['sort_call'],                         // an uncalled nested function
  'counter_array26.py': ['counter'],                       // [0]*26 incremented by index
  'counter_collections.py': ['counter', 'hash_map'],
  'counter_dict_get.py': ['counter', 'hash_map'],
  'bisect_patience.py': ['bisect_call'],
  'insort_median.py': ['bisect_call', 'ordered_map'],      // insort maintains an ordered list
  'sortedlist_window.py': ['ordered_map', 'two_index'], // nums[i - indexDiff - 1] leaves the fixed window (py-ast-5 rule (c))
  'binsearch_basic.py': ['binary_search_loop'],
  'bfs_deque_grid.py': ['bfs_queue', 'hash_set', 'nested_loop'], // a BFS-only deque is not `deque`; grid loops are nested
  'bfs_list_pop0.py': ['bfs_queue'],
  'bfs_frontier.py': ['bfs_queue'],
  'level_order_bfs.py': ['bfs_queue'],
  'kahn.py': ['bfs_queue'],
  'deque_monotonic.py': ['deque'],
  'deque_recent_calls.py': ['deque'],
  'recursion_direct.py': ['node_recursion', 'recursion'],
  'recursion_mutual.py': ['recursion'],
  'backtrack_subsets.py': ['backtrack_undo', 'recursion'],                   // path.append/recurse/path.pop is not stack_list
  'nqueens_sets.py': ['backtrack_undo', 'hash_set', 'recursion'],
  'dp_table_robber.py': ['dp_array'],
  'stairs_table.py': ['dp_array'],
  'dp_rolling_coins.py': ['dp_array', 'nested_loop'],
  'dp_lcs_2d.py': ['dp_array', 'nested_loop'],
  'dp_bool_knapsack.py': ['dp_array', 'nested_loop'],      // |= on a boolean table is not bit_ops
  'lis_quadratic.py': ['dp_array', 'nested_loop'],
  'coin_change_dp.py': ['dp_array', 'nested_loop'],
  'word_break_table.py': ['dp_array', 'hash_set', 'nested_loop'], // dependency read in the guarding if
  'jump_vi_deque.py': ['deque', 'dp_array'],
  'counting_bits_dp.py': ['bit_ops', 'dp_array'],
  'prefix_sum_array.py': ['prefix_array'],
  'prefix_accumulate.py': ['prefix_array'],
  'prefix_append.py': ['prefix_array'],
  'prefix_2d.py': ['nested_loop', 'prefix_array'],
  'prefix_hash_count.py': ['counter', 'hash_map', 'prefix_array'],
  'difference_array.py': ['prefix_array'],
  'trap_prefix_max.py': ['prefix_array'],
  'product_except_self.py': ['prefix_array'],
  'fenwick.py': ['bit_ops', 'prefix_array'],
  'uf_class.py': ['union_find'],                           // recursive find is not `recursion` or `memo`
  'uf_iterative.py': ['union_find'],
  'islands_uf.py': ['hash_map', 'nested_loop', 'union_find'],
  'accounts_uf.py': ['hash_map', 'nested_loop', 'sort_call', 'union_find'],
  'trie_class.py': ['hash_map', 'trie_node'],
  'trie_dict_of_dicts.py': ['hash_map', 'nested_loop', 'trie_node'],
  'bit_trie.py': ['bit_ops', 'trie_node'],                 // inner for over range(31, -1, -1) is bounded
  'word_search_ii.py': ['backtrack_undo', 'hash_map', 'nested_loop', 'recursion', 'trie_node'],
  'sort_call.py': ['sort_call'],
  'bits_xor.py': ['bit_ops'],
  'missing_xor.py': ['bit_ops'],
  'subsets_bitmask.py': ['bit_ops', 'nested_loop'],
  'bits_set_ops_not_bits.py': ['hash_set'],                // & | on sets and on comparisons are not bit_ops
  'two_pointers_opposite.py': ['two_index'],
  'trap_two_pointers.py': ['two_index'],
  'fast_slow.py': ['two_index'],
  'remove_nth_gap.py': ['two_index'],
  'remove_nth_two_pass.py': [],                            // a length counter plus one pointer is not two_index
  'merge_two_dummy.py': ['two_index'],
  'merge_two_recursive.py': ['node_recursion', 'recursion'],
  'reverse_iterative.py': [],
  'reverse_recursive.py': ['node_recursion', 'recursion'],
  'fixed_window.py': ['two_index'],
  'perm_in_string.py': ['counter', 'two_index'],
  'lps_expand.py': ['two_index'],
  'lps_dp.py': ['dp_array', 'nested_loop'],
  'kth_quickselect.py': ['nested_loop', 'two_index'],
  'mergesort_helpers.py': ['recursion', 'two_index'],
  'mixed_sort_heap.py': ['heap', 'sort_call', 'two_index'],
  'heap_topk.py': ['heap'],
  'heap_nlargest_preimported.py': ['counter', 'hash_map', 'heap'],
  'swm_heap.py': ['heap'],
  'merge_k_heap.py': ['heap'],
  'median_two_heaps.py': ['heap'],
  'dijkstra.py': ['hash_map', 'heap'],                     // a heap worklist is not BFS and not nested
  'brute_pairs.py': ['nested_loop'],
  'koko_scan.py': ['nested_loop'],                         // generator inside while True
  'lsw_brute.py': ['hash_set', 'nested_loop'],
  'threesum_hash.py': ['hash_set', 'nested_loop', 'sort_call'],
  'hash_two_sum.py': ['hash_map'],
  'cd_set.py': ['hash_set'],
  'cd_sort.py': ['sort_call'],
  'va_sort.py': ['sort_call'],
  'llc_set.py': ['hash_set'],
  'ga_sorted_key.py': ['hash_map', 'sort_call'],
  'ga_count_key.py': ['counter', 'hash_map', 'nested_loop'],
  'mws_window.py': ['counter', 'hash_map', 'two_index'],
  'task_formula.py': ['counter', 'hash_map'],
  'module_helper.py': ['counter', 'hash_map'],             // module-level helper reached from the entry
  'lookup_tables_only.py': ['stack_list'],                 // constant dict/set displays are lookup tables
  'design_lru.py': ['hash_map', 'linked_nodes'],
  'lru_ordered.py': ['hash_map'],
  'design_minstack.py': ['stack_list'],                    // self.items.pop() inside method pop() is not recursion
  'kth_bst_stack.py': ['stack_list'],
  'islands_dfs.py': ['nested_loop', 'recursion'],
  'islands_iterative_dfs.py': ['nested_loop', 'stack_list'],
  'course_dfs_colour.py': ['recursion'],                   // 1 -> 2 colouring is not an undo
  'lca_recursive.py': ['node_recursion', 'recursion'],
  'rotting_bfs_multi.py': ['bfs_queue', 'nested_loop'],    // BFS distance relaxation is not dp_array
  'stairs_rolling.py': [],
  'house_robber_rolling.py': [],
  'kadane.py': [],
  'missing_gauss.py': [],
  'shadow_names.py': [],                                   // a learner-defined heappush is not heapq
  // held-out style variants
  'ho_two_sum_get.py': ['hash_map'],
  'ho_lsw_set_window.py': ['hash_set', 'two_index'],       // while x in window: remove(s[l]); l += 1 is not nested
  'ho_product_running.py': ['prefix_array'],               // running product written into the answer table
  'ho_stairs_dict_dp.py': ['dp_array', 'hash_map'],        // a dict used as the DP table
  'ho_kahn_index_queue.py': ['bfs_queue'],                 // a list queue walked by an index
  'ho_kth_heapify.py': ['heap'],
  'ho_anagram_defaultdict.py': ['counter', 'hash_map'],
  'ho_rotated_min.py': ['binary_search_loop'],
  'ho_min_stack_two.py': ['stack_list'],
  'ho_word_ladder.py': ['bfs_queue', 'hash_map', 'hash_set', 'nested_loop'],
  'ho_house_robber_memo_list.py': ['memo', 'recursion'],   // list memo with a sentinel
  'ho_permutations_used.py': ['backtrack_undo', 'recursion'],
  'ho_hand_straights_sort.py': ['counter', 'hash_map', 'nested_loop', 'sort_call'],
  'ho_koko_bisect_key.py': ['binary_search_loop'],
  'ho_cycle_tortoise.py': ['two_index'],                   // t = nums[t]; h = nums[nums[h]]
  // py-ast-2 rules
  'v2_recursive_bs.py': ['binary_search_loop', 'recursion'],   // recursive halving with one tail call per branch
  'v2_mergesort_not_bs.py': ['recursion', 'sort_call'],        // both halves recursed: not a binary search
  'v2_memo_param.py': ['memo', 'recursion'],                   // cache passed down as a parameter (inline {})
  'v2_memo_param_named.py': ['memo', 'recursion'],
  'v2_underscore_helper.py': ['sort_call'],                    // snake_case public method is a helper, not the entry
  'v2_bfs_helper_push.py': ['bfs_queue'],                      // pushes made by a helper that receives the queue
  'v2_stack_extend.py': ['stack_list'],                        // extend() counts as a push
  'v2_prefix_heap.py': ['heap', 'prefix_array'],               // running prefix sums kept in a heap
  'v2_prefix_max_conditional.py': ['prefix_array'],            // conditional running minimum written into a table
  'v2_prefix_rows.py': ['nested_loop', 'prefix_array'],        // rows[r].append(rows[r][-1] + v)
  'v2_window_enumerate.py': ['hash_set', 'two_index'],         // enumerate element x stands for nums[i]
  'v2_nested_via_helper.py': ['nested_loop'],                  // loop calling a helper that scans the data
  'v2_helper_bs_not_nested.py': ['binary_search_loop', 'prefix_array', 'sort_call'], // helper binary search is not a scan
  'v2_const_outer_loop.py': ['bit_ops'],                       // a constant outer loop (32 bits) is not nested_loop
  'v2_defaultdict_set.py': ['hash_map', 'hash_set', 'nested_loop'],
  'v2_ifexp_pointers.py': ['two_index'],                       // a = a.next if a else headB
  'v2_counting_dict_dp.py': ['dp_array', 'hash_map', 'nested_loop'], // defaultdict(int) as a DP table
  'v2_insert_bisect_var.py': ['bisect_call', 'ordered_map'],   // insert at a position found by bisect
  // py-ast-3 structural features
  'v3_parens_concat.py': ['recursion'],                        // a new string per call: recursion without undo
  'v3_board_mark.py': ['backtrack_undo', 'nested_loop', 'recursion'], // mark, recurse, restore the saved cell
  'v2_fenwick_loop_in_loop.py': ['bit_ops', 'hash_map', 'hash_set', 'prefix_array', 'sort_call'], // lowbit loops are log loops
  // py-ast-5 spellings of existing features
  'v5_backtrack_del_undo.py':        ['backtrack_undo', 'recursion'], // append ... recurse ... del path[-1] is an undo, not stack_list
  'v5_bitops_operator.py':           ['bit_ops'], // reduce(xor, nums)
  'v5_brute_prod.py':                ['nested_loop'], // math.prod over slices inside a comprehension
  'v5_bs_while_true.py':             ['binary_search_loop'], // while True with the bounds test inside
  'v5_counter_data_sized.py':        ['counter', 'two_index'], // [0] * (max(A) + 1) counted by the enumerate element
  'v5_counter_plainplus.py':         ['counter', 'hash_map'], // d[c] = d[c] + 1 / d[c] = d[c] - 1 count
  'v5_counter_setdefault.py':        ['counter', 'hash_map'], // d[x] = d.setdefault(x, 0) + 1
  'v5_counter_strcount.py':          ['counter', 'hash_map'], // w.count(c) for every letter: a count key
  'v5_difference_nonaug.py':         ['prefix_array'], // D[a] = D[a] + v / D[b] = D[b] - v, swept by capacity -= x
  'v5_difference_recurrence.py':     ['prefix_array'], // D[i] = D[i] + D[i - 1] is the in-place prefix, not dp_array
  'v5_hash_tuple_unpack.py':         ['counter', 'hash_map', 'prefix_array'], // a dict display bound by a tuple unpacking
  'v5_interval_dp_not_window.py':    ['dp_array', 'nested_loop'], // j = i + length - 1 with length an outer loop variable is not a window
  'v5_linear_min.py':                [], // min(nums)
  'v5_ordered_defaultdict.py':       ['hash_map', 'ordered_map'], // defaultdict(SortedDict)
  'v5_peak_split.py':                [], // level - height[i] is not a second index; reversed(A) yields elements
  'v5_prefix_2d_conditional.py':     ['nested_loop', 'prefix_array'], // += of conditional-expression terms on a copied grid
  'v5_prefix_2d_inplace.py':         ['nested_loop', 'prefix_array'], // guarded += / -= on one cell of the input matrix
  'v5_prefix_2d_lambda_helper.py':   ['nested_loop', 'prefix_array'], // table built by a module lambda, cell computed by a helper
  'v5_prefix_2d_running_row.py':     ['nested_loop', 'prefix_array'], // running row total plus the cell above
  'v5_prefix_append_count.py':       ['hash_map', 'prefix_array'], // bal.append(bal[-1] + (1 if x else -1))
  'v5_prefix_copy_table.py':         ['prefix_array'], // tables started as height[:] and list(height)
  'v5_prefix_derived_key.py':        ['hash_map', 'prefix_array'], // key = ones - zeros, both running sums
  'v5_prefix_diff_not_window.py':    ['prefix_array'], // pre[i + minutes] - pre[i] inside max() is not a window
  'v5_prefix_inplace_input.py':      ['counter', 'hash_map', 'prefix_array'], // nums[i] += nums[i - 1] on the input
  'v5_prefix_setdefault_key.py':     ['hash_map', 'prefix_array'], // i - first.setdefault(bal, i)
  'v5_prefix_while.py':              ['prefix_array'], // prefix and suffix passes written as while loops
  'v5_recount_named_slice.py':       ['counter', 'hash_map', 'nested_loop'], // piece = s2[i:i + m]; Counter(piece) is a hidden loop
  'v5_recount_slice_bound.py':       ['counter', 'hash_map', 'nested_loop'], // Counter(s2[lo:hi]): slice bounds are not pointers
  'v5_row_prefix_not_2d.py':         ['nested_loop', 'prefix_array'], // per-row prefix: prefix_array, not prefix_2d
  'v5_stack_del.py':                 ['stack_list'], // del stack[-1] is a pop
  'v5_stack_pluseq_sliceassign.py':  ['stack_list'], // S += [x] / S[-2:] = [r]
  'v5_stack_slice_concat.py':        ['stack_list'], // S = S + [x] / S = S[:-1]
  'v5_sum_gauss.py':                 [], // n * (n + 1) // 2 - sum(nums)
  'v5_triple_loop.py':               ['hash_set', 'nested_loop', 'sort_call'], // all triples
  'v5_two_index_nested_while.py':    ['two_index'], // outer while steps write, nested while steps read
  'v5_two_index_skip_whiles.py':     ['two_index'], // sibling inner whiles step lo and hi
  'v5_window_built_table.py':        ['two_index'], // cur += lost[i]; cur -= lost[i - minutes] on a built table
  'v5_window_gen_values.py':         ['counter', 'hash_map', 'two_index'], // max(count[c] for c in count) reads like count.values()
  'v5_window_len_inline.py':         ['counter', 'two_index'], // s2[i - len(s1)] leaves the window
  'v5_window_start_based.py':        ['two_index'], // end = start + minutes - 1 and start - 1
  'v5_window_while_while.py':        ['counter', 'hash_map', 'two_index'], // while hi < n with a nested while stepping lo
  'v5_window_zip_enumerate.py':      ['two_index'], // for i, (c, g) in enumerate(zip(...)) and customers[i - minutes]
  // py-ast-6 spellings of existing features
  'v6_prefix_append_prev_index.py':  ['prefix_array'], // P = [nums[0]]; P.append(P[i - 1] + nums[i])
  'v6_prefix_append_len_index.py':   ['prefix_array'], // P.append(P[len(P) - 1] + x)
  'v6_stack_string.py':              ['stack_list'], // a string as a stack: kept += ch / kept = kept[:-1]
  'v6_stack_string_len_slice.py':    ['stack_list'], // out = out + s[i] / out = out[:len(out) - 1]
  'v6_stack_string_parens.py':       ['stack_list'], // st += ch / st = st[:-1] (the constant pair map is no hash_map)
  'v6_stack_list_len_slice.py':      ['stack_list'], // st = st[:len(st) - 1] on a list
  'v6_string_undo_not_stack.py':     ['recursion'], // path += c; recurse; path = path[:-1] is an undo, not stack_list
  'v6_string_trim_not_stack.py':     [], // one trim after the loop is not a stack pop
  'v6_linear_scan_len_alias.py':     ['binary_search_loop'], // linear_scan through n = len(nums) (see PY_AST_5)
  'v6_counter_find_rfind.py':        ['counter'], // s.find(c) == s.rfind(c) over a constant alphabet
  'v6_counter_index_rindex_set.py':  ['counter', 'hash_set'], // s.index(c) == s.rindex(c) over set(s)
  'v6_find_rfind_per_position.py':   [], // the same test for each position of s is a quadratic scan, not a count
  'v6_difference_chained.py':        ['prefix_array'], // run = seats[i] = run + seats[i]
  'v6_difference_two_tables.py':     ['prefix_array'], // tables unpacked from a generator; cur += opens[i]; out[i] = cur
  'v6_window_reset_start.py':        ['two_index'], // start = i with i - start + 1 is still a window
  // fixer files of tech.prefix-range-sum (findings PRS-11, PRS-12, PRS-13, PRS-15)
  'v6_prs11_j_while.py':             ['prefix_array'], // all-while prefix and suffix passes
  'v6_prs11_p10_while.py':           ['prefix_array'],
  'v6_prs11_while_two_arrays.py':    ['prefix_array'],
  'v6_prs11_while_running.py':       ['prefix_array'],
  'v6_prs12_brute_prod.py':          ['nested_loop'], // prod over two slices per index
  'v6_prs12_brute_math_prod.py':     ['nested_loop'], // math.prod over two slices per index
  'v6_prs13_init_slice_copy.py':     ['prefix_array'], // tables started as height[:]
  'v6_prs13_init_list_copy.py':      ['prefix_array'], // list(height)
  'v6_prs13_init_copy_method.py':    ['prefix_array'], // height.copy()
  'v6_prs13_copy_zip_sum.py':        ['prefix_array'],
  'v6_prs13_one_loop_arrays.py':     ['dp_array', 'prefix_array'], // R[n - 1 - i] = max(R[n - i], ...) reads as a recurrence
  'v6_prs13_while_arrays.py':        ['prefix_array'],
  'v6_prs15_peak.py':                [], // peak split: cur - height[i] is not a second index
  'v6_prs15_peak_split.py':          [],
  'v6_prs15_peak_slices.py':         [],
  'v6_prs15_peak_index.py':          [], // peak = i (argmax so far) is not a second index (py-ast-6)
  // py-ast-7 spellings of existing features (round-3 review findings)
  'v7_missing_fromkeys.py':          ['hash_map', 'sort_call'], // dict.fromkeys(nums) builds a dict (Tier 0 r3-hashing-040)
  'v7_counter_condexpr.py':          ['counter', 'hash_map'], // d[c] = d[c] + 1 if c in d else 1 (R3-FC-4)
  'v7_counter_fromkeys_zero.py':     ['counter', 'hash_map'], // dict.fromkeys(alphabet, 0), then d[c] += 1 (R3-FC-4)
  'v7_counter_minus1_array.py':      ['counter'], // [-1] * C, -1 marking "never played" (R3-FC-5)
  'v7_counter_tuple_loop.py':        ['counter'], // loss[l] += 1 in `for w, l in matches`, data-sized table (R3-FC-5)
  'v7_difference_enumerate.py':      ['prefix_array'], // load += x over enumerate(D) (difference-array F1)
  'v7_difference_while.py':          ['prefix_array'], // while i < 1001: load += D[i] (F1)
  'v7_difference_dict_get.py':       ['hash_map', 'prefix_array'], // dict table swept by D.get(i, 0) over range (F1)
  'v7_difference_sorted_keys_events.py': ['hash_map', 'sort_call'], // a sweep over sorted keys stays an event sweep (F1)
  'v7_prefix_2d_two_pass.py':        ['dp_array', 'nested_loop', 'prefix_array'], // row pass, then column pass (prefix_2d: PY_AST_5)
  'v7_prefix_2d_two_pass_colfirst.py': ['dp_array', 'nested_loop', 'prefix_array'], // column pass, then row pass
  'v7_prefix_2d_two_pass_inplace.py': ['nested_loop', 'prefix_array'], // both passes in place on the input matrix
  'v7_prefix_2d_accumulate_rows.py': ['dp_array', 'nested_loop', 'prefix_array'], // list(accumulate(row)) rows, then a column pass
  'v7_dp_path_not_2d.py':            ['dp_array', 'nested_loop', 'prefix_array'], // guarded first-row / first-column cases of a DP are not two passes
  'v7_window_count_helper.py':       ['counter', 'two_index'], // counts[...] += 1 in a helper given the [0] * 26 table (r3-swv-02)
  'v7_window_count_helper_step.py':  ['counter', 'two_index'], // freq[...] += step, every call passes freq and +1 / -1
  'v7_window_count_closure_step.py': ['counter', 'hash_map', 'two_index'], // closure: counts[ch] = counts.get(ch, 0) + d, d = +1 / -1
  'v7_deque_stack.py':               ['deque'], // a deque used as a stack (deque_stack: PY_AST_7)
  'v7_deque_output_not_stack.py':    ['deque'], // appendleft output only: no deque_stack
  'v7_query_before_store.py':        ['counter'], // pairs += count[(60 - r) % 60] before count[r] += 1 (PY_AST_7)
  'v7_count_then_combine.py':        ['counter', 'two_index'], // count first, combine later: no query_before_store
  'v7_iso_map_index.py':             [], // map(s.index, s): linear_scan only (PY_AST_5)
  'v7_iso_find_comp.py':             [], // [s.find(c) for c in s]: linear_scan only
  'v7_sum_accumulator_loop.py':      [], // s += self.nums[i] over range(left, right + 1): sum_call only
};

for (const [file, want] of Object.entries(EXPECT)) {
  test(`features of ${file}`, async () => {
    const r = await extractFeatures(src(file));
    assert.equal(r.ok, true, r.error);
    assert.equal(r.error, null);
    assert.equal(r.extractor_version, 'py-ast-8');
    assert.deepEqual(Object.keys(r.features).sort(), [...SIGNATURE_VOCAB].sort());
    assert.deepEqual(on(r), [...want].sort());
  });
}

// py-ast-5 vocabulary (prefix_2d, sum_call, linear_scan, loop_depth3), read from the script's stdout: the exact
// set of these features each fixture gives (py-ast-6 rows included).
const PY_AST_5 = {
  'v5_backtrack_del_undo.py':        [],
  'v5_bitops_operator.py':           [],
  'v5_brute_prod.py':                [],
  'v5_bs_while_true.py':             [],
  'v5_counter_data_sized.py':        ['linear_scan'],
  'v5_counter_plainplus.py':         ['linear_scan'],
  'v5_counter_setdefault.py':        ['linear_scan'],
  'v5_counter_strcount.py':          [],
  'v5_difference_nonaug.py':         ['linear_scan'],
  'v5_difference_recurrence.py':     ['linear_scan'],
  'v5_hash_tuple_unpack.py':         ['linear_scan'],
  'v5_interval_dp_not_window.py':    [],
  'v5_linear_min.py':                ['linear_scan'],
  'v5_ordered_defaultdict.py':       [],
  'v5_peak_split.py':                ['linear_scan'],
  'v5_prefix_2d_conditional.py':     ['prefix_2d'],
  'v5_prefix_2d_inplace.py':         ['prefix_2d'],
  'v5_prefix_2d_lambda_helper.py':   ['prefix_2d'],
  'v5_prefix_2d_running_row.py':     ['prefix_2d'],
  'v5_prefix_append_count.py':       ['linear_scan'],
  'v5_prefix_copy_table.py':         ['linear_scan', 'sum_call'],   // py-ast-6: for i in range(1, n), n = len(height)
  'v5_prefix_derived_key.py':        ['linear_scan'],
  'v5_prefix_diff_not_window.py':    ['linear_scan', 'sum_call'],   // py-ast-6: for i in range(n) reads customers[i]
  'v5_prefix_inplace_input.py':      ['linear_scan'],
  'v5_prefix_setdefault_key.py':     ['linear_scan'],
  'v5_prefix_while.py':              ['linear_scan'],                // py-ast-6: while i < n, n = len(nums)
  'v5_recount_named_slice.py':       [],
  'v5_recount_slice_bound.py':       [],
  'v5_row_prefix_not_2d.py':         [],
  'v5_stack_del.py':                 ['linear_scan'],
  'v5_stack_pluseq_sliceassign.py':  ['linear_scan'],
  'v5_stack_slice_concat.py':        [],
  'v5_sum_gauss.py':                 ['sum_call'],
  'v5_triple_loop.py':               ['loop_depth3'],
  'v5_two_index_nested_while.py':    [],
  'v5_two_index_skip_whiles.py':     [],
  'v5_window_built_table.py':        ['sum_call'],
  'v5_window_gen_values.py':         [],
  'v5_window_len_inline.py':         ['linear_scan'],
  'v5_window_start_based.py':        ['sum_call'],
  'v5_window_while_while.py':        [],
  'v5_window_zip_enumerate.py':      [],
  'prefix_2d.py':                    ['prefix_2d'],                   // the padded inclusion-exclusion build
  'v2_prefix_rows.py':               ['sum_call'],                    // per-row prefix only: no prefix_2d
  'missing_gauss.py':                ['sum_call'],
  'threesum_hash.py':                [],                              // pair loop plus a set: no loop_depth3
  'ho_rotated_min.py':               [],                              // a binary search is not a linear scan
  // py-ast-6
  'v6_linear_scan_len_alias.py':     ['linear_scan'],                 // for i in range(1, n) with n = len(nums)
  'v6_prefix_append_prev_index.py':  ['linear_scan'],
  'v6_stack_string.py':              ['linear_scan'],
  'v6_string_undo_not_stack.py':     [],
  'v6_counter_find_rfind.py':        ['linear_scan'],                 // py-ast-7: s.find(c) scans s, as s.index(c) does
  'v6_find_rfind_per_position.py':   ['linear_scan'],                 // names first-unique's scan-count approach
  'v6_prs13_while_arrays.py':        ['linear_scan'],
  'v6_prs15_peak_index.py':          ['linear_scan'],
  // py-ast-7
  'v7_iso_map_index.py':             ['linear_scan'],                 // a bound s.index passed to map()
  'v7_iso_find_comp.py':             ['linear_scan'],                 // s.find(c), like s.index(c)
  'v7_sum_accumulator_loop.py':      ['sum_call'],                    // accumulator form of sum_call
  'v7_prefix_2d_two_pass.py':        ['prefix_2d'],
  'v7_prefix_2d_two_pass_colfirst.py': ['prefix_2d'],
  'v7_prefix_2d_two_pass_inplace.py': ['prefix_2d'],
  'v7_prefix_2d_accumulate_rows.py': ['prefix_2d'],
  'v7_dp_path_not_2d.py':            [],
  'v7_window_count_helper.py':       [],
  'v7_deque_output_not_stack.py':    [],
};

// py-ast-7 vocabulary (deque_stack, query_before_store), read from the script's stdout: the exact set of these
// features each fixture gives.
const PY_AST_7 = {
  'v7_deque_stack.py':               ['deque_stack'],                 // append on a letter, pop() on a star
  'v7_deque_output_not_stack.py':    [],                              // appendleft output: not a stack
  'deque_monotonic.py':              [],                              // popleft too: a monotonic deque, not a stack
  'deque_recent_calls.py':           [],
  'jump_vi_deque.py':                [],
  'bfs_deque_grid.py':               [],
  'v7_query_before_store.py':        ['query_before_store'],          // read count[(60 - r) % 60], then count[r] += 1
  'v7_count_then_combine.py':        [],                              // counts written first, read in a later loop
  'v7_counter_minus1_array.py':      ['query_before_store'],          // the -1 test precedes the store
  'v7_counter_condexpr.py':          [],                              // the read is inside the storing statement
  'prefix_hash_count.py':            ['query_before_store'],          // cnt[s - k] read before cnt[s] += 1
  'counter_dict_get.py':             [],
  'kahn.py':                         [],
};

for (const [file, want] of Object.entries(PY_AST_7)) {
  test(`py-ast-7 features of ${file}`, () => {
    const p = spawnSync('python3', ['-I', DEFAULT_SCRIPT_PATH], { input: JSON.stringify({ code: src(file), entry: null }), encoding: 'utf8' });
    assert.equal(p.status, 0);
    const res = JSON.parse(p.stdout);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.extractor_version, 'py-ast-8');
    assert.deepEqual(PY7_FEATURES.filter((f) => res.features[f] === 1), [...want].sort());
  });
}

for (const [file, want] of Object.entries(PY_AST_5)) {
  test(`py-ast-5 features of ${file}`, () => {
    const p = spawnSync('python3', ['-I', DEFAULT_SCRIPT_PATH], { input: JSON.stringify({ code: src(file), entry: null }), encoding: 'utf8' });
    assert.equal(p.status, 0);
    const res = JSON.parse(p.stdout);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.extractor_version, 'py-ast-8');
    assert.deepEqual(NEW_FEATURES.filter((f) => res.features[f] === 1), [...want].sort());
  });
}

// Python 3.15 leaves the default ctx=Load() out of ast.dump(); a store and the same load must still compare equal.
test('a count written as c[x] = c[x] + 1 is a counter on every Python version', () => {
  const code = 'def f(a):\n    c = {}\n    for x in a:\n        if x not in c:\n            c[x] = 0\n        c[x] = c[x] + 1\n    return c\n';
  const p = spawnSync('python3', ['-I', DEFAULT_SCRIPT_PATH], { input: JSON.stringify({ code, entry: null }), encoding: 'utf8' });
  assert.equal(p.status, 0);
  const res = JSON.parse(p.stdout);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.features.counter, 1);
});

// py-ast-4: an annotated assignment (`x: T = v`) is read as the plain assignment it performs, so typed code
// gives the features of its untyped twin. Before py-ast-4, the typed LRU cache had no linked_nodes and the
// typed binary search on the answer had no binary_search_loop.
const TYPED = {
  'a hand-built doubly linked list': [['hash_map', 'linked_nodes'], `from typing import Dict, Optional


class Node:
    def __init__(self, key: int = 0, val: int = 0) -> None:
        self.key: int = key
        self.val: int = val
        self.prev: Optional["Node"] = None
        self.next: Optional["Node"] = None


class LRUCache:
    def __init__(self, capacity: int) -> None:
        self.cap: int = capacity
        self.where: Dict[int, Node] = {}
        self.first: Node = Node()
        self.last: Node = Node()
        self.first.next = self.last
        self.last.prev = self.first

    def get(self, key: int) -> int:
        node: Optional[Node] = self.where.get(key)
        if node is None:
            return -1
        node.prev.next = node.next
        node.next.prev = node.prev
        return node.val
`],
  'a binary search on the answer': [['binary_search_loop'], `from typing import List


class Solution:
    def minEatingSpeed(self, piles: List[int], h: int) -> int:
        lo: int = 1
        hi: int = max(piles)
        while lo < hi:
            mid: int = (lo + hi) // 2
            hours: int = sum((p + mid - 1) // mid for p in piles)
            if hours <= h:
                hi = mid
            else:
                lo = mid + 1
        return lo
`],
  'a DP table': [['dp_array'], `from typing import List


class Solution:
    def rob(self, nums: List[int]) -> int:
        n: int = len(nums)
        best: List[int] = [0] * (n + 1)
        best[1] = nums[0]
        for i in range(2, n + 1):
            best[i] = max(best[i - 1], best[i - 2] + nums[i - 1])
        return best[n]
`],
};

for (const [name, [want, typed]] of Object.entries(TYPED)) {
  test(`annotated assignments read as plain ones: ${name}`, async () => {
    const plain = typed.replace(/^(\s*[\w.]+): [^=\n]+= /gm, '$1 = ');
    assert.notEqual(plain, typed, 'the twin drops the annotations');
    const a = await extractFeatures(typed);
    const b = await extractFeatures(plain);
    assert.equal(a.ok, true, a.error);
    assert.deepEqual(on(a), on(b));
    assert.deepEqual(on(a), [...want].sort());
  });
}

test('syntax error gives ok:false and all-zero features', async () => {
  const r = await extractFeatures(src('syntax_error.py'));
  assert.equal(r.ok, false);
  assert.match(r.error, /syntax error/);
  assert.deepEqual(on(r), []);
  assert.equal(Object.keys(r.features).length, SIGNATURE_VOCAB.length);
});

test('syntax newer than the local parser gives ok:false', async (t) => {
  const v = spawnSync(resolvePython(), ['-I', '-c', 'import sys; print(sys.version_info[1])'], { encoding: 'utf8' });
  if (Number(v.stdout.trim()) >= 10) { t.skip('the extractor\'s python parses match statements'); return; }
  const r = await extractFeatures(src('match_statement.py'));
  assert.equal(r.ok, false);
  assert.deepEqual(on(r), []);
});

test('entry selects one Solution method', async () => {
  const code = src('entry_select.py');
  const heap = await extractFeatures(code, { entry: 'viaHeap' });
  const sort = await extractFeatures(code, { entry: 'viaSort' });
  const all = await extractFeatures(code, { entry: null });
  assert.deepEqual(on(heap), ['heap']);
  assert.deepEqual(heap.reachable, ['Solution.viaHeap']);
  assert.deepEqual(on(sort), ['sort_call']);
  assert.deepEqual(on(all), ['heap', 'sort_call']);
});

test('an unknown entry falls back to all public methods', async () => {
  const r = await extractFeatures(src('entry_select.py'), { entry: 'noSuchMethod' });
  assert.deepEqual(on(r), ['heap', 'sort_call']);
});

test('a __main__ block is not reachable code', async () => {
  const r = await extractFeatures(src('main_block.py'), { entry: 'kSmallest' });
  assert.deepEqual(on(r), ['sort_call']);
  assert.deepEqual(r.reachable, ['Solution.kSmallest']);
});

test('reachable lists helpers, nested functions and instantiated classes', async () => {
  const uf = await extractFeatures(src('uf_class.py'), { entry: 'findRedundantConnection' });
  assert.deepEqual(uf.reachable, ['DSU.__init__', 'DSU.find', 'DSU.union', 'Solution.findRedundantConnection']);
  const helper = await extractFeatures(src('module_helper.py'));
  assert.deepEqual(helper.reachable, ['Solution.canConstruct', 'freq']);
  const dead = await extractFeatures(src('dead_helper_heap.py'));
  assert.deepEqual(dead.reachable, ['Solution.findKthLargest']);
  const nested = await extractFeatures(src('memo_dict_stairs.py'));
  assert.deepEqual(nested.reachable, ['Solution.climbStairs', 'Solution.climbStairs.ways']);
});

test('design classes: every public method and __init__ is an entry; helper classes follow', async () => {
  const lru = await extractFeatures(src('design_lru.py'));
  assert.deepEqual(lru.reachable, ['LRUCache.__init__', 'LRUCache._push_front', 'LRUCache._unlink', 'LRUCache.get', 'LRUCache.put', 'Node.__init__']);
  const trie = await extractFeatures(src('trie_class.py'));
  assert.ok(trie.reachable.includes('TrieNode.__init__'));
  assert.ok(trie.reachable.includes('Trie._walk'));
  const byClass = await extractFeatures(src('design_minstack.py'), { entry: 'MinStack' });
  assert.deepEqual(on(byClass), ['stack_list']);
});

test('unused helper class contributes nothing', async () => {
  const code = `
import heapq
class Unused:
    def __init__(self):
        self.h = []
    def push(self, x):
        heapq.heappush(self.h, x)
class Solution:
    def f(self, nums):
        return sorted(nums)
`;
  const r = await extractFeatures(code);
  assert.deepEqual(on(r), ['sort_call']);
});

test('the extractor never runs learner code', async () => {
  const code = 'import os\nos.system("touch /tmp/should-not-exist")\nraise SystemExit(3)\nclass Solution:\n    def f(self):\n        return 1\n';
  const r = await extractFeatures(code);
  assert.equal(r.ok, true);
  assert.deepEqual(on(r), []);
});

test('bad inputs never throw', async () => {
  const notString = await extractFeatures(42);
  assert.equal(notString.ok, false);
  const empty = await extractFeatures('');
  assert.equal(empty.ok, true);
  assert.deepEqual(on(empty), []);
  const deep = await extractFeatures('x = ' + '('.repeat(500) + '1' + ')'.repeat(500));
  assert.equal(typeof deep.ok, 'boolean');
  assert.equal(Object.keys(deep.features).length, SIGNATURE_VOCAB.length);
});

test('a missing interpreter gives ok:false', async () => {
  const r = await extractFeatures('class Solution: pass', { python: '/nonexistent/python3' });
  assert.equal(r.ok, false);
  assert.match(r.error, /cannot start/);
  assert.deepEqual(on(r), []);
});

test('a timeout gives ok:false', async () => {
  const r = await extractFeatures(src('word_search_ii.py'), { timeoutMs: 1 });
  assert.equal(r.ok, false);
  assert.match(r.error, /timed out/);
});

test('a broken script path gives ok:false', async () => {
  const r = await extractFeatures('class Solution: pass', { scriptPath: path.join(FIX, 'no-such-script.py') });
  assert.equal(r.ok, false);
});

test('the script speaks the stdin/stdout protocol directly', () => {
  const p = spawnSync('python3', ['-I', DEFAULT_SCRIPT_PATH], { input: JSON.stringify({ code: src('heap_topk.py'), entry: 'findKthLargest' }), encoding: 'utf8' });
  assert.equal(p.status, 0);
  const res = JSON.parse(p.stdout);
  assert.deepEqual(Object.keys(res).sort(), ['error', 'extractor_version', 'features', 'ok', 'reachable']);
  assert.equal(res.features.heap, 1);
  const bad = spawnSync('python3', ['-I', DEFAULT_SCRIPT_PATH], { input: 'not json', encoding: 'utf8' });
  assert.equal(JSON.parse(bad.stdout).ok, false);
});

test('extractor runs under ~300 ms per call', async () => {
  // The fastest of several calls measures the extractor itself (interpreter start, compile,
  // analysis), not contention from other test processes on a busy machine.
  const files = ['word_search_ii.py', 'design_lru.py', 'fenwick.py', 'prefix_2d.py', 'accounts_uf.py', 'trie_class.py'];
  const big = files.map(src).join('\n\n');
  let best = Infinity;
  for (let i = 0; i < 6; i++) {
    const t0 = performance.now();
    const r = await extractFeatures(big);
    best = Math.min(best, performance.now() - t0);
    assert.equal(r.ok, true);
  }
  assert.ok(best < 300, `fastest call ${best.toFixed(0)} ms`);
});
