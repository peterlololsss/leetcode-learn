# Catalog: the domain knowledge graph (spec)

The catalog is the shared, curated **domain model**. It ships with the plugin. `learnctl catalog build` loads it into `state.db` and versions it by the sha256 of its files.

It describes the domain only and **never holds learner state**. The learner's personal map is computed from events on top of it; see [docs/KNOWLEDGE.md](../docs/KNOWLEDGE.md).

| File | Contents |
|---|---|
| `kc-graph.json` | areas, nodes (knowledge components, KCs), edges |
| `items.json` | problems and their *alternative* approaches: which nodes each approach exercises (a CbKST skill function, not a one-label Q-matrix) |
| `check-templates.json` | templates for short, code-graded checks (trace, cost, classify, counterexample) and the reference implementations they rely on |
| `cores/<id>.json` | trial cores: small subsets, each with a model review in `cores/reviews/` (§Cores) |
| `cores/reviews/<id>.json` | a core's model review; without one that covers it, a core cannot be used (§Cores) |
| `validate_catalog.py` | stdlib-only validator. Exits 0 only if every ERROR rule passes; prints WARN lines and stats |

## Node kinds

Each kind has an id prefix and an allowed set of evidence forms. Evidence forms are the observable tasks that may produce evidence about a node (§Evidence forms).

| kind | prefix | what it is | allowed evidence forms |
|---|---|---|---|
| area | `area.` | a display cluster for the map | none |
| skill | `skill.` | one of the 25 ladder skills (DESIGN.md §3.5; `skill.<skill_id>`) | solve, resolve |
| technique | `tech.` | a leaf technique under a skill (e.g. variable-size sliding window) | solve, resolve, classify, trace, counterexample |
| ds | `ds.` | data-structure understanding: contract, invariant, cost model, library mapping | trace, cost, classify, solve |
| transform | `xf.` | an optimization move: a slower approach → a faster one, licensed by a trigger | optimize, solve, classify, cost, counterexample |
| modeling | `mod.` | a problem-modelling move (reduction, state design, reframing) | classify, solve |
| analysis | `an.` | complexity or correctness reasoning | cost, counterexample, classify |
| impl | `impl.` | implementation idioms and pitfalls | solve, trace |
| math | `math.` | mathematical tools | solve, cost, trace |
| process | `proc.` | problem-solving habits, observed from protocol events | event |

**Common fields:**
- `id`, `kind`, `name`;
- `aliases` `{en: [], zh: []}`: the words that name the node, used to **parse** learner answers and links;
- `leak_terms` `{en: [], zh: []}`: technique-revealing phrases used **only by the leak detector**. These are multi-word phrases, or single words from a technical allowlist (`heap`, `trie`, `dijkstra`, …). There are no single Chinese characters, no generic English words (`set`, `list`, `stack`, …), and none for structures that are the problem's own input (array, string, linked list, binary tree, grid);
- `summary`: at most 30 words, original wording;
- `parent`: an area or skill id; areas have none;
- `evidence_forms`;
- `sources`: where the node's existence comes from, e.g. `cs2023:AL`, `neetcode`, `cp-algorithms`, `usaco-guide`, `expert`;
- `in_scope`: default true;
- optional `misconceptions`: `[{id, text (≤ 30 words), shows_as}]`, where `shows_as` is the failing-input class or code smell it typically produces.

**Fields by kind:**

| kind | required fields |
|---|---|
| skill | `legacy_skill_id` (one of the 25), `family` (one of `arrays`, `search`, `linear-ds`, `trees`, `graphs`, `dp`, `misc`, as `skills.family` in schema.sql) |
| technique | `invariant`, `subgoals` (3–6 subgoal labels, for worked examples), `cues` (2–5; shown only after an attempt), `fails_when` (≥ 1), `complexity {time, space}` |
| ds | `operations [{op, cost}]` (mark amortized costs), `invariant`, `library {python, java, cpp}`, `pitfalls` |
| transform | `from` (a label of the slower approach, or a node id), `to` (the node the faster approach rests on), `trigger` (the structural property that makes the move valid), `gain` (e.g. `{"time": "O(n^2) -> O(n)"}`), `fails_when` |
| modeling | `cues`, `move` (one sentence) |
| analysis, impl, math | `details` (≤ 40 words); impl also has `pitfalls` |
| process | `observed_by` (which protocol events show it) |

## Edges

Every edge has `{type, from, to, source}`. `source` is one of `curriculum:<name>`, `expert`, `data` or `llm_proposed`. (`curriculum:research-03` in the data is the project's own working paper on the skill ladder, which is not published.) Edges with a published source are live as shipped. Edges with `source: llm_proposed` are inert until a shipped review covers them (none does yet), the same rule as the Q-matrix.

| type | meaning | extra fields | rule |
|---|---|---|---|
| `requires` | `to` should be learned before `from` is introduced. Used for sequencing and the outer fringe; never moves evidence | `strength`: `hard` or `soft` | acyclic |
| `uses` | `from`'s procedure uses `to` as a component (e.g. `tech.dijkstra` uses `ds.binary-heap`) | – | – |
| `encompasses` | practising `from` exercises `to`. Drives implicit review credit, **for scheduling only** | `weight` in (0, 1] | `to` must be reachable from `from` via `requires` ∪ `uses` |
| `contrasts` | a commonly confused pair | `discriminator` (≤ 30 words): what tells them apart | stored once per unordered pair |
| `cue_for` | a modelling move suggests a technique | – | `from` is `mod.*`; `to` is `tech.*`, `ds.*` or `skill.*` |
| `variant_of` | `from` specializes `to` | – | acyclic |

**Curated worked examples** (optional, technique nodes only): `worked_examples` is a list of `{id, slug, title, statement, example, subgoals, code, complexity, invariant_here, not_for?, review_note?}`.
- `id` is `we.<technique suffix>.<n>`, and `slug` is another problem solved with the technique.
- `statement` and `example` are in the curator's own words.
- `code` is Python whose comments are `# Subgoal k: <label>`, one per label of the node's `subgoals`, in order.
- `not_for` lists the items the example must never be shown for: a variant whose code solves them unchanged or after a one-line change, or an item whose answer has a different form (a count where the example stops at its first hit, or the reverse), with the reason in `review_note`.
- `review_note` is for reviewers and is never shown to the learner.

The tutor shows two of these in an e0 = 4 entry scaffold, and never fetches a solution at run time.

## Items

```json
{
  "slug": "longest-substring-without-repeating-characters",
  "title": "Longest Substring Without Repeating Characters",
  "difficulty": "Medium",
  "surface": "strings",
  "title_leaks": false,
  "pool": "general",
  "variant_group": null,
  "verified": true,
  "approaches": [
    {"id": "brute", "label": "restart the scan from every start index", "nodes": [{"id": "ds.hash-set", "role": "core"}],
     "time": "O(n^3); O(n * k) with an early stop at the first repeat", "space": "O(k)", "passes": false, "signature": ["nested_loop"], "skill": null},
    {"id": "window", "label": "variable window over the characters inside (a set, a last-seen map or a count table)",
     "nodes": [{"id": "tech.sliding-window-variable", "role": "core"}, {"id": "ds.hash-map", "role": "support"}],
     "time": "O(n)", "space": "O(k)", "passes": true, "signature": ["two_index"], "skill": "sliding-window"}
  ],
  "transforms": [{"node": "xf.nested-scan-to-window", "from_approach": "brute", "to_approach": "window"}]
}
```

**Item fields:**
- `surface`: the story or domain (strings, grid, intervals, scheduling, finance, games, …). It is used to pick transfer items with a different surface.
- `title_leaks: true`: the title names the technique (e.g. "Sliding Window Maximum"). Such an item is never placed in `transfer_reserve`.
- `pool`: `general`, `transfer_reserve` or `worked_example`.
- `passes`: whether that approach is accepted by the judge: `true`, `false` or `"unknown"`.

**Conventions used by the seed:**
- When a technique is core in an approach, its parent skill is listed as core too. This is redundant with crediting a node's skill, but explicit.
- For R11, a transform counts as covered by an item through that item's `transforms` entries.
- R7's reachability check ignores review status; it is a structural check.
- Each data file carries a top-level `audit` object. It says `unaudited`: the seed as a whole is model-drafted, and usable for Tier 0 simulation and content review only. The exception is a core that its model review covers (§Cores).

**Approach attribution** (KNOWLEDGE.md §4.1). Code attributes **every judged submission**, AC or not. It uses the file alone; the learner's plan plays no part, so a claim never decides credit:
1. Extract features from code reachable from the entry method, ignoring unused imports. The extractor is versioned, and in v1 it supports Python.
2. `sig_ok` = the approaches whose **non-empty** signature is contained in the features. An empty signature never matches.
3. Attribute by the size of `sig_ok`:
   - **one approach:** that approach;
   - **several:** credit only the intersection of their core nodes;
   - **none:** `UNKNOWN`, which credits **nothing**.

**Credit:**
- Ladder credit goes to core nodes of the laddered kinds (technique, ds, transform).
- At most one **skill** per submission: the approach's explicit `skill`, which must be the skill of one of its core techniques. `skill.*` nodes never appear in approaches.
- Outside Tier 0 simulation, only reviewed items give credit: the items of a core whose model review covers them (§Cores).

`verified: true` means only that the slug was found in LeetCode's problem list. It says nothing about the approach mapping, which a core's model review covers.

**Signature vocabulary.** These are code-checked features of the submitted file; the tutor implements them per language:

`hash_map`, `hash_set`, `counter` (counts kept per key, also through a helper that every call site hands the table and a +1 / -1 step; also a per-letter `s.count(c)`, or `s.find(c) == s.rfind(c)`, for every letter of an alphabet or of `set(s)`), `sort_call`, `heap`, `deque`, `deque_stack` (a deque pushed and popped only at its back inside a loop: a deque used as a stack; every `deque_stack` is also `deque`), `stack_list` (a list, or a string built with `+=` and cut with `[:-1]`, pushed and popped at its end; a deque used as a stack is `deque` and `deque_stack`, and an array with a top index is neither), `recursion`, `memo`, `dp_array`, `nested_loop`, `two_index`, `binary_search_loop`, `bisect_call`, `union_find`, `trie_node`, `bfs_queue`, `bit_ops`, `prefix_array`, `ordered_map`, `backtrack_undo` (a state change undone around a recursive call), `node_recursion` (recursion into a field of a parameter: tree or list recursion), `linked_nodes` (a learner-defined node class wired through two or more fields), `prefix_2d` (a 2-D prefix-sum build: the inclusion-exclusion recurrence, a running row total plus the cell above, or two one-axis cumulative passes over the same table (rows then columns, or the reverse; in place or on a copy); every `prefix_2d` is also `prefix_array`, and a per-row prefix is `prefix_array` alone), `sum_call` (a call to the builtin `sum()`, a Gauss product `n * (n + 1)`, or a loop that adds an input sequence's elements into one accumulator), `linear_scan` (one pass over an input sequence: `min`, `max`, `.index`, `.find` or `in` on the whole input, a bound `s.index` / `s.find` passed to a call such as `map`, or a loop over it that is neither inside nor around another loop), `query_before_store` (inside one loop, a counting table (dict, Counter, defaultdict, or a count list written at a computed key) is read before the statement of that loop that writes it: the one-pass lookup, as opposed to counting everything first and combining later), `loop_depth3` (three loops nested in one function with no pair amortized or bounded: an all-triples scan).

`linear_scan` and `sum_call` fire on most solutions that read their input once or add numbers up, so a signature that requires one of them also excludes the features of the item's other approaches (for example `["linear_scan", "!binary_search_loop", "!bisect_call"]`).

A signature entry `!feature` means the feature must be **absent**. Use it where one feature separates an approach from the item's common alternatives (`["sort_call", "!counter"]` for sort-and-compare against counting). A signature needs at least one required feature.

**Weak signatures.** `recursion`, `nested_loop`, `sort_call`, `hash_map`, `linear_scan` and `sum_call` are generic: almost any solution may recurse, nest loops, sort or keep a dict. A signature that requires exactly one of them and excludes nothing is weak: a match names the approach (so a TLE can still be the slower `from_approach` of a transform) but credits no node, no skill and is never a transform's `to_approach`. A weak match is set aside when a non-weak signature of the item also matches. Strengthen an approach by adding a second required feature or an exclusion that captures it; leave failing baselines (brute force, plain recursion) weak.

## Evidence forms

| form | task | grader (code) |
|---|---|---|
| `solve` | judge-verified AC on an item; the node is core in the attributed approach | LeetCode judge + attribution |
| `resolve` | delayed re-solve of a seen item | LeetCode judge |
| `optimize` | AC with the faster approach of an item transform, either where the slower approach fails or after a slower AC | judge + attribution |
| `trace` | predict a structure's state or an algorithm's output after given operations | reference implementation in the tutor |
| `cost` | state the time or space bound of an operation or snippet | normalized answer key |
| `classify` | name the technique or structure for an unlabeled statement or operation profile; any valid approach counts | key = core nodes of the passing approaches, parsed through aliases |
| `counterexample` | give an input on which a flawed procedure fails | run the flawed and the reference procedure on the input after validating it against the constraints |
| `event` | a habit observed in protocol events (e.g. custom tests run before the first submit) | event query |

## Check templates (`check-templates.json`)

```json
{
  "references": [{"id": "ref.min_heap", "contract": "list-backed binary min-heap; push/pop with sift; returns the array"}],
  "templates": [{
    "id": "chk.heap-push-pop-trace", "form": "trace", "nodes": ["ds.binary-heap"],
    "prompt": "Starting from an empty min-heap, apply {ops}. Write the heap's array after the last operation.",
    "generator": {"kind": "heap_ops", "n_ops": [5, 8], "values": [0, 50], "pop_ratio": 0.3},
    "grader": {"kind": "exact_list", "reference": "ref.min_heap"},
    "answer_parse": "int_list", "time_box_s": 240
  }]
}
```

Every template names its form, its nodes, a seeded generator (the same seed always gives the same instance), a grader with a declared reference, an answer parser and a time box. Prompt text is original.

## Cores (`cores/<id>.json`)

A core is a small subset of the catalog for a trial: `{id, title, description, skills, items, transfer_reserve, templates, rung1_hints}`.
- `items` are `general` items whose primary skill is a core skill, and `transfer_reserve` holds reserve items.
- `rung1_hints` maps each item to a rung-1 hint: one aspect of the problem, with no structure or technique name, no step and no complexity.
- `learnctl core show` validates the core and writes its review packet (for reviewers and maintainers, never the learner). It also checks what this validator cannot compute: that every core item's target technique has a curated example it may be shown, and that each rung-1 hint passes the tutor's rung-1 rule.
- `learnctl core use` chooses the core a learner home studies: it records the goal skills, the rung-1 hints and the core's file hash. Learn mode chooses the built-in core on first start.

**Model review (`cores/reviews/<id>.json`).** Models wrote the core, and an independent model reviewed every row. The record has these fields:
- `core` and `kind: "model_review"`;
- `reviewed_on` (`YYYY-MM-DD`), `reviewers` and `authors` (each `{role, model}`);
- `core_sha256`: the core file's hash;
- `rows_sha256`: the digest of the core's content rows (canonical JSON of what the review packet renders: techniques, worked examples, items, approaches, transforms, rung-1 hints and check templates with their references), without the packet's prose;
- `checks`, `findings`, `measurements` and `limits`: what was checked, what was found and fixed, and what the review cannot show;
- `evidence`: where the maintainers keep the review's working files. That folder is not published.

**Review coverage.** At catalog install, every core whose record matches the current core file and rows marks its items, reserves and templates reviewed. Any change to a covered row leaves the core uncovered until it is reviewed again, and `learnctl study` and learn mode refuse it outside Tier 0 simulation. The cores and review records are part of the catalog version.

## Validator rules

Every rule is an ERROR unless marked WARN.

- **R1.** Ids are unique, match `^[a-z]+\.[a-z0-9]+(-[a-z0-9]+)*$`, and the prefix matches the kind.
- **R2.** Every non-area node has an existing `parent`. Skill parents are areas. Technique parents are skills. Other kinds' parents are areas or skills.
- **R3.** The skill nodes are exactly the 25 legacy skills (the list in DESIGN.md §3.5).
- **R4.** Kind-specific required fields are present and non-empty. Summaries are at most 30 words. `evidence_forms` is non-empty (except for areas) and within the kind's allowed set.
- **R5.** Edge endpoints exist. No self-loops, no duplicate edges, and only known edge types. A `contrasts` pair is unordered-unique and has a discriminator.
- **R6.** `requires` and `variant_of` are acyclic. Report the longest `requires` chain.
- **R7.** An `encompasses` weight is in (0, 1], and `to` is reachable from `from` via `requires` ∪ `uses`.
- **R8.** A `cue_for` edge starts at a `mod.*` node.
- **R9.** Items (an approach with `passes: false` is a slow baseline and may have no core node):
  - slugs are unique;
  - each item has ≥ 1 approach, and each approach has ≥ 1 core node;
  - node refs exist and are not areas;
  - at least one approach has `passes: true`;
  - transform refs are `xf.*` nodes, and their `from_approach` / `to_approach` exist in the item;
  - an item with `title_leaks: true` is not in `transfer_reserve`.
- **R10.** Signature tokens are within the vocabulary. Every check template has a known form, existing nodes, a declared reference and a parser.
- **R11 (WARN).** Coverage:
  - every technique, ds and transform node is core in ≥ 2 items (3 preferred);
  - every skill has ≥ 4 items in which one of its techniques (or itself) is core in every passing approach, which the transfer gates need;
  - every skill has ≥ 2 `transfer_reserve` items.
- **R12 (WARN).** Alias collisions within a language across nodes, unless one node is the other's parent.
- **R13 (WARN).** List items with `verified: false` (slug not found through the API).
- **R14.** Every evidence use must be a form the node itself declares, within its kind's allowed set:
  - an item approach is `solve` evidence for each of its nodes;
  - an item transform is `optimize` evidence for its `xf` node;
  - a check template is evidence of its own form for each node it lists.

  For example, an analysis node may not appear in an approach, because solving does not evidence analysis.
- **R15 (WARN).** Coverage of attribution:
  - list passing approaches with an empty signature (not attributable by code);
  - list nested signatures with different core sets within an item (these under-credit).
- **R16.** Skill credit:
  - no `skill.*` node in any approach;
  - an approach with ≥ 1 core technique names exactly the `skill` of one of them;
  - an approach with none names no skill.
- **R17.** A hard `requires` edge points at a laddered (skill, technique, ds, transform), in-scope node.
- **R18.** `leak_terms` contain no single-character Chinese term and no generic English single word.
- **R19.** Curated worked examples:
  - they sit on technique nodes and have every required field;
  - ids are unique and named `we.<technique suffix>.<n>`, and no slug repeats within a technique;
  - `subgoals` equals the node's, and the code parses and carries exactly the node's labels as `# Subgoal k:` comments, in order;
  - the slug is not a `general` or `transfer_reserve` item;
  - a variant of a `transfer_reserve` item (same slug after dropping a `-ii`/`-iii`/`-iv`/`-v` suffix, or the same `variant_group`) is rejected, and a variant of a `general` item must list it in `not_for`.
- **R20.** Cores: the `id` matches the file name; skills, items and templates exist; items are in the `general` pool and reserves in `transfer_reserve`; nothing is listed twice. A model review names an existing core, has `kind: "model_review"`, reviewers with a role and a model, a date, and `core_sha256` and `rows_sha256`. A review whose `core_sha256` no longer matches the core file is a WARN (the core is then not covered); learnctl checks the rows digest.
- **LIMIT (WARN).** Counted over **live** edges only (not `llm_proposed`): more than 20 hard `requires`, or more than 12 `encompasses`. The validator prints the live decision edges separately.

**v1 activation.** v1 code reads evidence for skill, technique, ds and transform nodes only. Checks run in three forms: trace, classify on operation profiles, and counterexample. Checks produce **badges, never levels**. The other kinds' declared forms, and the `cost` templates, are kept for later versions.
- **Stats.** Counts by kind; edges by type; items by difficulty and pool; coverage per node; and the empty-learner outer fringe (nodes with no hard `requires`).
