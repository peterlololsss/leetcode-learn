# leetcode-learn — the knowledge base and the learner's personal map

This is a design extension of [DESIGN.md](DESIGN.md), written after the decision to build for **Claude Code first** (§11). It was revised after an adversarial review: 5 critical, 16 major and 11 minor findings, all addressed (§15).

**Evidence:**
- prior art on knowledge structures (KST/ALEKS, competence-based KST, KLI, Math Academy, open learner models, curricula, LLM-built graphs): working paper 08, not published;
- which learning activities fit which kind of knowledge, with verdicts for adults practising algorithms: working paper 09, not published.

**Concrete files:**
- the catalog spec and seed in [catalog/](../catalog/README.md);
- the knowledge-graph tables and views in [schema.sql](../server/schema.sql);
- the [tutor tools](../server/tutor-tools.json);
- the [check-episode skill](../skills/check-episode/SKILL.md).

---

## 0. Decision

**The question:** should each learner grow a personal knowledge graph, LearnHarness-style but for LeetCode? Or is there a better knowledge-base design for learning LeetCode end to end: algorithms, optimizations, data-structure understanding and more?

**The answer:** a better design exists. It keeps the part of the idea that has evidence behind it, and it is smaller than a full graph-driven tutor.

1. **Don't port LearnHarness's graph.**
   - Its nodes are propositions that an LLM extracts from the tutor's own prose. By its own docs, the graph records "not learner understanding levels".
   - For LeetCode it would record what the tutor *said*, not what the learner *can do*, and a wrong explanation would become a graph fact.
2. **Keep apart four things that a "knowledge graph" usually mixes together.** This is what every well-evidenced adaptive system does.
   - **Domain graph** (shared, curated, versioned, audited). Typed nodes of eight kinds of knowledge, linked by typed edges (§2–3).
   - **Items with alternative approaches.** Each problem lists its valid approaches and the nodes each exercises (a competence-based KST skill function). **Code** attributes every judged submission to the approach the *file* shows. The learner's or the model's words play no part.
   - **Evidence.**
     - Levels come only from judge verdicts attributed by code, under the same gates as the 25-skill ladder (INV-12).
     - Short code-graded **checks** (trace a structure, name the structure for an operation profile, break a flawed procedure) earn **badges**, never levels.
   - **The personal map.** Levels and badges computed from that evidence, plus the **links the learner states from memory**. It grows with evidence, not with conversation.
3. **"The learner builds their own graph" survives, in the form that has evidence: links stated closed-book.**
   - One week later, retrieval practice beat concept mapping with the text in view by d = 1.50 (N = 80) and d = 1.07 (N = 120) (Karpicke & Blunt 2011).
   - A concept map built from memory was no better than plain recall (Blunt & Karpicke 2014).
   - So the learning comes from the retrieval; the map is the receipt.
4. **Structure chooses; evidence decides, and in v1 structure chooses very little.**
   - The only edges any code reads to plan are hard prerequisites between skills and techniques. Those are the 12 curriculum-sourced skill edges; model-proposed edges stay inert until a review covers them.
   - Encompassing credit, placement inference and contrast scheduling are **cut from v1** (§12): none had evidence or a test that could decide them.
5. **The map display is a UX feature until shown otherwise.**
   - Open-learner-model studies mostly report effects on perception and engagement. The learning gain that does exist came with self-assessment *before* the model was shown (Long & Aleven 2013, N = 122).
   - So the map review asks the learner first, then shows the differences.
   - The map is never shown before the session's transfer probes, and its display is tested within arm C (§10).
6. **Claude Code first.** v1 ships on Claude Code only. The Codex files are not published (§11).

**What changes in numbers (constraint 3):**
- **Tools:** 9 → 9 (a tenth, `auth_refresh`, came later with sign-in recovery). The interface did grow:
  - `session_plan(view, self_assessment)`;
  - `record` kinds `link`, `check_answer`, `check_dispute`;
  - `close_episode` reasons `answered`, `parked`, `seen_before`, `no_first_step`.
- **Learner-facing skills:** 5 → 6 (`check-episode`).
- **Hooks:** unchanged in number; each now applies the INV-21 launch check.
- **Stores:** 1 → 1. New projections: `kc_state`, `learner_link`.
- **Knowledge graph:** 0 → 1 curated, domain-only graph. In v1 it supplies content, attribution and the fringe.
- **Model-written graph:** 0.

---

## 1. Why not "LearnHarness for LeetCode"

| | LearnHarness graph | This design |
|---|---|---|
| A node is | a proposition extracted by an LLM from teacher prose | a curated knowledge component of one of eight kinds, with teaching content and allowed evidence forms |
| An edge is | a jointly entailing "reasoning chain" | one of six typed relations. In v1 only hard `requires` is read to plan. Every other edge is teaching content or map layout |
| Who writes it | extractor and auditor LLMs, after each lesson | a versioned catalog, written by models and reviewed by an independent model before learners use it. The learner writes their own links. **The model writes nothing** |
| Learner state | none, by its own docs | levels computed from code-attributed judge verdicts; badges from code-graded checks |
| A wrong explanation | enters the graph | cannot enter. Tutor prose is never stored as knowledge, and leaks are audited (DESIGN §3.4.1) |
| It grows with | lesson prose | evidence, and closed-book links the learner states |
| Outcome evidence | none | the harness must beat arm B; the map's own effect is tested within arm C (§10) |

---

## 2. What there is to know: eight knowledge kinds

"Algorithms, optimizations, data-structure understanding" covers three of the eight kinds. The rest are what interviews actually fail on:
- recognising which technique a disguised statement needs;
- knowing why a procedure is correct and what it costs;
- avoiding implementation traps;
- habits such as testing edge cases before submitting.

KLI's central claim is that the *kind* of knowledge should pick the activity (Koedinger, Corbett & Perfetti 2012). The last column says what v1 actually does with each kind. **Laddered** means the kind can hold a level, from attributed solves. **Content** means the kind provides teaching text and map grouping, with no level in v1.

| Kind (prefix) | What it is | Examples | Activities that fit (with our verdict on the evidence) | v1 |
|---|---|---|---|---|
| **Technique** (`tech.*`, under the 25 skills) | a procedure with an invariant and preconditions | variable-size window; BFS for unweighted shortest paths; 0/1 knapsack | subgoal-labelled worked examples at entry (KEEP-WEAK; novices); timed practice; interleaved unlabeled practice (KEEP) | laddered; trace and counterexample checks |
| **Data structure** (`ds.*`) | contract, invariant, cost model, library mapping | binary heap: push/pop O(log n), heapify O(n), Python `heapq` is a min-heap; union-find; ordered map | predict-the-state tracing (KEEP-WEAK); responding to a visualization, never passive viewing (passive viewing: DROP) | laddered; trace and operation-profile checks |
| **Optimization move** (`xf.*`) | a slower approach → a faster one, licensed by a trigger, with a gain and a failure condition | nested scan → sliding window (trigger: validity monotone in window size; fails with negative numbers); memo → tabulation → rolling array; full sort → heap of size k | side-by-side comparison of the learner's slow and fast solutions (KEEP-WEAK; Rittle-Johnson & Star 2007; Alfieri et al. 2013, d = .50); optimize follow-ups | laddered (from code-attributed moves); counterexample checks on its failure condition |
| **Modelling** (`mod.*`) | a move that turns a statement into a known structure | grid as graph; dependencies → DAG; monotone predicate → search the answer; DP state design | interleaved unlabeled practice (KEEP); deep-structure sorting (KEEP-WEAK) | content: its practice *is* the unlabeled transfer probe of the technique it leads to |
| **Analysis** (`an.*`) | complexity and correctness reasoning | amortized O(1) append; exchange argument; n ≤ 10⁵ ⇒ about O(n log n) | self-explanation; constructing counterexamples | content: asked in consolidation; not evidence |
| **Implementation** (`impl.*`) | idioms and pitfalls | binary-search boundaries; mark visited on enqueue; overflow-safe mid | refute and explain a diagnosed pitfall (KEEP-WEAK) | content: drives failure-analysis feedback |
| **Math** (`math.*`) | tools | gcd, fast power mod p, sieve, nCr, XOR identities | as techniques | content |
| **Habit** (`proc.*`, kind `process`) | problem-solving behaviour | brute force first; check complexity against the constraints before coding; test edge cases before the first submit | explicit problem-solving stages (KEEP-WEAK; Loksa et al. 2016) | content |

The seed already declares evidence forms for the five content kinds, e.g. cost checks for analysis. **v1 ignores them.** Each can be activated later, but only behind a pre-registered validity test (§10).

**Misconceptions** are attached to the node they distort, as `misconceptions[]` with a `shows_as` failure class. They feed failure-analysis feedback. They are not a parallel graph, because bug-specific remediation has only weak evidence over reteaching.

---

## 3. The domain graph

### 3.1 Files, tables, audit

The catalog ships in the plugin as three JSON files:
- `kc-graph.json`: areas, nodes, edges;
- `items.json`: problems with their approaches;
- `check-templates.json`: check templates and their reference implementations.

`learnctl catalog build` validates them with `validate_catalog.py` and loads them into the database:
- **6 tables:** `kc`, `kc_edge`, `item_approach`, `approach_kc`, `item_transform`, `check_template`;
- **2 columns** on `items`: `surface`, `reviewed`;
- **the reviewed cores** on `catalog_versions` (`reviewed_cores`);
- **views:**
  - `v_kc_edge` (live edges);
  - `v_item_approach_live` (approaches of reviewed items);
  - `skill_intro_order` (derived from `kc_edge`, so the planner and the fringe can't disagree);
  - `v_node_level`, `v_frontier`, `v_personal_map`.

Every event carries the catalog hash, and a new catalog version triggers a full rebuild from the event log.

**Enforcement tier.** Each episode records its launch mode: `isolated` (`learnctl study`: tools removed) or `in_session` (learn mode in a normal session: tools denied by hooks; DESIGN §3.6.1). The report and the map show the two apart, and analyses must not pool them.

**Audit gates.**
- `learnctl study` **refuses a core its review does not cover**; Tier 0 simulation is the only exception.
- Approaches of unreviewed items never give credit outside Tier 0 simulation (`v_item_approach_live`).
- Model-proposed edges (`source = llm_proposed`) are inert until a shipped review covers them (`v_kc_edge`); none does yet. The 12 curriculum-sourced hard `requires` edges are live as shipped.
- A trial core (`catalog/cores/`) was written by models and reviewed by an independent model; its record (`catalog/cores/reviews/<id>.json`) pins the core file and the digest of its content rows. At catalog install, each core whose record verifies marks its items, reserves and templates `reviewed`. `learnctl study` and learn mode refuse a core its review does not cover, except in Tier 0 simulation. `learnctl core use` chooses the core; learn mode chooses the built-in one on first start.

### 3.2 Nodes

The hierarchy is: **areas** (display clusters) → **the 25 skills of [DESIGN.md](DESIGN.md) §3.5** (the units of the headline ladder, so the evaluation instruments stay valid) → **technique leaves**. The other kinds hang off areas or skills.

Every node has:
- a kind;
- a summary of at most 30 words;
- its declared evidence forms;
- kind-specific teaching fields (§3.5);
- two separate word lists:
  - `aliases` (English and Chinese) **parse** learner answers and links;
  - `leak_terms` are what the **leak detector** looks for. They are technique-revealing phrases only: no single Chinese characters, no generic English words such as `set` or `stack`, and none for structures that are the problem's own input, such as array, string or linked list (validator R18).

Separating the lists stops ordinary speech ("一堆", "let me set that aside") from voiding an honest transfer success.

### 3.3 Edges

| Edge | Means | Read by code in v1? |
|---|---|---|
| `requires` (hard) | B needs A to be learnable | **yes**: the outer fringe. ≤ 20, pointing only at laddered, in-scope nodes (R17). Live: the 12 skill edges; the ≤ 8 leaf edges become live once a review covers them |
| `requires` (soft) | introduce A before B within a skill | no: teaching order for the audit and the map layout |
| `encompasses` (weight) | practising A exercises B | no: kept for a later, per-node randomized test of implicit review credit |
| `uses` | A's procedure uses structure B | no: teaching content and map layout |
| `contrasts` (discriminator) | commonly confused pair | no: its discriminator is teaching content in feedback |
| `cue_for` | modelling move → technique | no: teaching content and map layout |
| `variant_of` | A specializes B | no: map grouping |

**Rules:**
- **No edge moves evidence or a level.**
- **Any edge type that a guard, grader or scheduler reads is a decision edge**, with a cap and a kill test. In v1 that is only hard `requires`. A later version that makes any other type decision-relevant must re-classify it (finding 14).

### 3.4 Items: alternative approaches and optimization moves

Each item lists its **approaches**. Each approach has:
- the nodes it exercises (`core` or `support`);
- its time and space bound;
- `passes` (true / false / unknown);
- a **signature**: code features the tutor checks, such as `two_index`, `heap`, `memo`, `dp_array`;
- an explicit **`skill`**: the one legacy skill a submission of this approach credits. It must be the skill of one of the approach's core techniques. Approaches with no core technique (brute force, plain sorting) credit none.

**Item transforms** connect two approaches of the same item through an optimization node, e.g. `brute → window` via `xf.nested-scan-to-window`. The move is evidence about the learner only when code sees the learner's own submissions make it (§4.2).

Items also carry:
- `surface`: transfer items come from a different surface;
- `title_leaks`: such items never go to transfer;
- `pool` and `variant_group`;
- `reviewed`: a core's model review covers the item (computed at catalog install).

`verified` only says the slug exists on LeetCode.

### 3.5 Content the tutor teaches from

Each node holds vetted teaching content that the skills render:
- the invariant;
- 3–6 subgoal labels (for worked examples and L3 skeletons);
- recognition cues (shown only after an attempt);
- `fails_when` (the source of counterexample checks);
- misconceptions with the failure class each produces;
- for data structures: operations with costs, and library idioms in Python, Java and C++;
- for optimization moves: trigger, gain and failure condition;
- for techniques, curated worked examples: another problem solved with the technique, with the subgoal labels in its code, and the items it must never be shown for. The seed has 50, on the 16 techniques of the trial core (`catalog/cores/`), which also carries a rung-1 hint for each of its items.

The model explains *from* this content instead of improvising. That removes LearnHarness's failure mode (a wrong explanation becoming knowledge) at the source. Arm B gets the same files.

### 3.6 The seed

A model-drafted seed is in [catalog/](../catalog/README.md). It passes `validate_catalog.py` (rules R1–R20) with **0 errors**.

| | Seed |
|---|---|
| Nodes | **207**: 12 areas, 25 skills, 75 techniques, 20 data structures, 28 optimization moves, 12 modelling, 10 analysis, 12 implementation, 8 math, 5 habits (3 out of scope). 152 carry leak terms |
| Edges | **311**. **Live decision edges: 12** (the skill-level `requires`). 299 model-proposed edges are inert until a review covers them |
| Items | **194**: 32 Easy, 130 Medium, 32 Hard. 136 general, 54 transfer reserve, 4 worked examples. 113 with ≥ 2 passing approaches; 51 with a slower approach that fails (the source of `optimize` evidence); 27 with technique-naming titles, kept out of transfer. 152 slugs found through LeetCode's API; the other 42 match real problems on manual review |
| Approaches | 435 approaches with 655 node rows. 349 credit a skill. Only the reviewed core's items (44) are live outside simulation |
| Check templates | **20**. Active in v1: 9 trace, 1 operation-profile classify, 4 counterexample. The 6 cost templates are kept for later |

**Warnings left for review:**
- **23 passing approaches have no signature**, so code can't attribute them (R15); a submission using one credits nothing.
- **24 signature pairs are nested with different cores**; these under-credit.
- **Coverage gaps:**
  - `topological-sort` and `weighted-graph` have fewer than 4 items whose every passing approach credits them;
  - `design`, `hashing`, `sliding-window` and `weighted-graph` have fewer than 2 transfer-reserve items by the validator's count (rule R11);
  - the out-of-scope segment tree and the string-builder move are in one item each.

**Loaded into the schema** with foreign keys enforced (`learnctl catalog build`):
- `skill_intro_order` derives its 12 rows from `kc_edge`;
- a check episode stores with no slug, and a solve episode without one is rejected;
- **the empty-learner fringe is 45 techniques**. Every technique of the 11 skills that have a curricular prerequisite starts blocked.

**Excerpts from the seed:**
- **`ds.binary-heap`**
  - Operations: push and pop O(log n), peek O(1), heapify O(n), arbitrary delete O(n) (use lazy deletion).
  - Invariant: every parent ≤ its children.
  - Library: Python `heapq` is min-only (negate for max; tuples break ties); Java `PriorityQueue` is min by default; C++ `priority_queue` is max by default.
- **`xf.nested-scan-to-window`**
  - Trigger: window validity is monotone.
  - Gain: O(n²) → O(n).
  - Fails with negative values, or with an exact-count condition (use at-most twice, or prefix sums).
- **`tech.sliding-window-variable`**
  - Subgoals: define validity → expand right → shrink left while invalid → update the answer → each index enters and leaves once.
  - Misconception: `if` where `while` is needed.

### 3.7 Sources and licensing

Curricula are used for **ordering and coverage audits only**: NeetCode, USACO Guide, CSES, CP-Algorithms, 代码随想录, labuladong and the ACM/IEEE CS2023 Algorithmic Foundations area. No text is copied:
- USACO Guide is CC BY-NC-SA;
- CP-Algorithms is CC BY-SA;
- several Chinese curriculum repos carry no licence file;
- LeetCode statements and editorials are never stored (DESIGN §3.5).

---

## 4. Evidence

### 4.1 Approach attribution: from the file alone

`submit` writes `approach_attributed` for **every judged submission**, AC or not:

```text
attribute(item, file):
  F      = features(file)       # code reachable from the entry method; unused imports ignored;
                                # versioned extractor; Python in v1
  sig_ok = {a in live_approaches(item) : signature(a) != ∅ and signature(a) ⊆ F}
  if |sig_ok| = 1:  credit core_laddered(a) and skill(a)
  if |sig_ok| > 1:  credit ⋂ core_laddered(a) over sig_ok; a skill only if all share it
  if |sig_ok| = 0:  UNKNOWN: credit nothing
```

**Revised after Tier 0 round 1** (IMPLEMENTATION.md §1):
- A signature may also exclude features (`!feature`). It matches when every required feature is in F and no excluded one is.
- A signature that requires exactly one generic feature (`recursion`, `nested_loop`, `sort_call`, `hash_map`, `linear_scan` or `sum_call`) and excludes nothing is **weak**. A weak match names the approach but credits nothing, and it leaves `sig_ok` whenever a non-weak signature also matches.
- In round 1, one-feature signatures caused 34 of the 45 wrong attributions.

**Why this shape (findings 1, 7, 8, 9):**
- **The learner's plan plays no part.** Code decides, so a claim cannot pick the credited approach, and a plan written before the faster idea cannot hide an in-episode optimization.
- **An empty signature never matches**, so it can't attribute arbitrary code. Unknown approaches get nothing.
- **Dead code doesn't count:** a stray `import heapq` after switching to `sort()` matches no heap signature.
- **Replay works after a catalog change.** Each event stores the full feature vector and the extractor version, so attribution can be re-run without the code, which is never stored.
- **Other languages are `UNKNOWN` in v1.** The evaluation is Python-only (DESIGN §5.1), and a Java or C++ extractor is a later addition.

### 4.2 Credit rules

| What happened | Credited | As |
|---|---|---|
| an independent AC | the **laddered** core nodes of the attributed approach (technique, ds, transform), and its **one** skill | an eligible success under INV-12 (DESIGN §3.5) |
| the same AC | `support` nodes, content kinds | nothing |
| within one episode, a TLE attributed to `from_approach`, then an independent AC attributed to `to_approach` of an item transform, where that `to_approach` was **never shown** on the item (contrast, reveal, L2+ hint) | the `xf.*` node | `optimize` evidence |
| the same move in a `goal=optimize` follow-up | the `xf.*` node | `optimize` evidence; if the faster approach was ever shown on that item, the provenance is `assisted(contrast)` instead |
| an independent first-try AC with the faster approach on an **unseen** item whose slower approach fails | the `xf.*` node | a solve |
| a graded check answered correctly | the template's laddered nodes, or for classify the instance's key node | a **badge**, never a level |
| a failed timed attempt, a timeout or a reveal, in retrieval or transfer mode, or on a node already ≥ learned | the attributed approach's laddered core nodes (a failing submission is attributed too) | a lapse, as in DESIGN §3.5 |
| `parked`, `seen_before`, `no_first_step` | – | never a lapse |
| the first re-solve here of a problem the learner solved on LeetCode, in retrieval mode | as any independent AC when it is one | a lapse only for a node already ≥ learned; `retained` needs a known date of the last contact |
| anything on a problem within a day of solving it, seeing its solution (also while it was not open, DESIGN §3.4.1) or having help on it | – | practice at most: never a success, never a lapse |
| anything on a problem outside the reviewed core | – | nothing, in either direction |

**Guards that make these rules hold (finding 2):**
- `submit` is **refused after the first AC** of an episode.
- The consolidation contrast is never the `to_approach` of a transform from the learner's attributed approach. When a faster approach exists, the tutor offers an optimize follow-up that says only that a faster approach exists.
- `parked` needs the learner's own words: a whole sentence that asks to stop, quoted from their current or previous message (`asked`). `abandoned` is written only by the clock or at session end, and never after Accepted: that is stored as `ac` (finding 20).

**The defect this fixes:** a brute-force AC on a sliding-window item used to credit `sliding-window`. It now credits only the brute force's nodes, and a technique gets ladder credit only through the one skill its approach names (finding 6).

### 4.3 Checks: measurement, with badges

A check is a 2–5-minute episode (`format = check`, `mode = retrieval`, phases PRESENTED → ANSWERED → CLOSED), run by the [check-episode skill](../skills/check-episode/SKILL.md). v1 runs three forms:

| Form | Example | Grader |
|---|---|---|
| `trace` | "From an empty min-heap, push 7, 3, 9, pop, push 1. Write the array." Also: the union-find parent array after unions; next-greater output; Kahn order with smallest-index tie-breaks | a reference implementation in the tutor, run on the seeded instance |
| `classify` (operation profiles only) | "insert, delete-min, peek in any order, each O(log n) or better" → a structure | the instance's key, matched exactly through aliases |
| `counterexample` | "This greedy takes the largest coin first. Give coins and an amount where it fails." "Give an input where this shrinking window miscounts sums equal to k." | validate the input against the constraints, then run the flawed and the reference procedure; any separating input passes |

**Grading rules (findings 10, 11):**
- **One graded answer per instance.** It is the first parseable answer; later ones are stored ungraded.
- **An ambiguous parse is returned for a single answer**, without grading.
- **"I don't know" and "tell me the answer" bring the answer**, after a confirmation. It is stored as a wrong answer, so the check comes back in 2 days.
- **A classify answer naming several non-equivalent structures is wrong**, unless the key is itself a set (exact match).
- **No partial credit.**
- **An instance, or a classify key, whose answer was shown in the last 14 days is never re-issued.**
- **The answer key never leaves the tutor before grading**, or before the learner asks for it.
  - Classify checks are masked like probes.
  - The leak audit gets the open check's key, so an answer the model states first voids the check.

**Checks never change a level.** They are measurement and retrieval practice. Two things back this:
- the evidence that such tasks *teach* is KEEP-WEAK (tracing studies are correlational or underpowered, and from CS1);
- a learner can look an answer up.

Whether check results predict later solves on the same nodes is a Tier 1 question (§10). Until it is answered, checks show as badges ("traced correctly ×2, last 9 days ago").

**Not in v1:**
- **Statement-classify checks** (an unlabeled problem → name the technique). They would rehearse Part I of the Tier 2 test, the format confound the first red team removed (finding 5).
- **Cost checks.** Their keys don't vary with the seed, so they measure memory of feedback.

### 4.4 Levels

**For technique, ds and transform nodes, the INV-12 gates apply verbatim** (DESIGN §3.5), using eligible attributed solves that credit the node:
- `learned`: independent ACs on ≥ 2 distinct items, ≥ 1 of them sanitized, ≥ 1 of about Medium difficulty.
- `retained`: learned, plus a timed, sanitized, independent AC ≥ 7 days later, under DESIGN's delay conditions.
- `transferable`: retained, plus timed independent ACs on ≥ 2 other, unseen, unlabeled, interleaved items on ≥ 2 days, from reviewed reserve rows, under the ≥ 3-eligible condition. They count from `learned` on, before or after `retained`; a failed probe takes back the ones before it.
- **Diagnostic episodes never count toward `transferable`** (finding 4).

The same words therefore mean the same evidence on every node and on the 25 skills. Content kinds have no level in v1.

---

## 5. The personal map

### 5.1 What it shows

`v_personal_map` joins catalog nodes with their evidence-derived state. It shows:
- **levels** (from solves) and **fragility**;
- **badges** (from checks) by form;
- the **count** of due checks;
- the **outer fringe** (`v_frontier`): techniques with items whose hard prerequisites are learned;
- the learner's **own links** (§6);
- **what changed** since the last view.

Lenses filter by kind: techniques, data structures, optimization moves, with content kinds shown as topics. A node is **lit** once code has attributed a submission to an approach in which it is core, or once it has a badge. Support roles and conversation light nothing.

### 5.2 How it grows

- The area skeleton is visible from day one, greyed out.
- Nodes light up with evidence.
- Learner links appear as the learner states them.

A long conversation about Dijkstra changes nothing. One attributed Dijkstra submission does.

### 5.3 Masking (findings 3, 27)

- **Not before the probes.** `session_plan(view="map")` and the self-assessment are refused while any planned transfer probe of the session is unstarted; the answer is "after today's first problems". A transfer probe may start only before any other episode, check or map view in the session.
- **No node names in the plan view.** Due checks appear as a count, never by node.
- **Masked episodes stay masked.** While one is open, no view names the nodes behind it.
- **The agent can't read the HTML map.** `$LEARN_HOME/map/` is Read-denied to the agent.

### 5.4 Map review: recall first, then the evidence

At the first map view of a review cycle (default: weekly), the steps are:
1. The learner says from memory which recently practised topics are solid.
2. Their words are recorded as `self_assessment`: calibration only, never mastery.
3. The map is shown with the differences, e.g. "you rated union-find solid; your last two union-find traces were wrong".

**Why this order:**
- the only outcome gain we found for open learner models came with self-assessment first (Long & Aleven 2013, KEEP-WEAK);
- calibration feedback reduced overconfidence (Callender et al. 2016, KEEP-WEAK).

The learner can skip; the skip is recorded.

### 5.5 Where it appears in Claude Code

| Surface | What | Status |
|---|---|---|
| `session_plan(view="map")` | the text map in chat | v1: a parameter on an existing tool |
| `learnctl map` | an offline HTML graph rendered **outside** the learner session from the projection, with no network | v1 for users who want to see the graph. Kill test: cut if fewer than 10 % of pilot learners open it |
| status line | – | **cut**: no claim, and its due count would change mid-session and reveal an episode's mode |

---

## 6. Links the learner states

**When.** Consolidation question 3 of every solve reads:

> "From memory, without looking anything up: what in the statement pointed to this approach, and which earlier problem or idea has the same structure?"

It replaced the old cue question, so consolidation is not longer.

**Where links can't be recorded:**
- in REVEALED: it follows a shown solution, so it isn't closed-book;
- during the map review: that review records only the self-assessment.

**How.** The learner's verbatim words go to `record(kind="link")`. Code then:
1. parses node aliases and item titles out of them;
2. writes `learner_link` rows;
3. marks each link **supported** or **unsupported** by the catalog, at record time.

**Two guards (finding 13):**
- An item the learner names but has not been exposed to gets an `item_exposure` row (`named_in_link`) and leaves the unseen pools.
- The feedback for such an item is only "noted", so a link can't preview a future probe.

**Links are never evidence and in v1 never trigger anything.** They exist for the retrieval (KEEP: d ≈ 1.07–1.50 against mapping with the material in view) and as the learner's own edges on their map.

---

## 7. What code does with the graph, and how each use can be killed

| Use | Reads | Effect | Evidence status | Kill rule: margin · N · default if inconclusive | v1 |
|---|---|---|---|---|---|
| Approach attribution | live approaches, signatures, features | credit what the file shows | competence-based KST; fixes a credit defect | Tier 0: wrong-attribution rate ≤ 5 % on reference, dead-code and mixed-feature files · ≥ 50 files per approach family · **if not met: revert to the single-primary Q-matrix plus `UNKNOWN`** | live after audit |
| Outer fringe | live hard `requires`, levels | introduce what is ready; offer 2–4 equivalent techniques | mastery gating KEEP-WEAK (Kulik et al. 1990); choice is motivational only (learner control g = 0.05, Karich et al. 2014) | pooled: transfer success after introduction not ≥ 5 points better than `intro_rank` order · ≥ 300 introductions · **default: keep `intro_rank` only** | live |
| Optimize follow-ups and `xf` levels | item transforms | the learner derives the faster approach; consolidation is the comparison | comparison KEEP-WEAK | pooled: `optimize` evidence must raise the odds of a first-try fast AC on unseen items (OR ≥ 1.5) · ≥ 100 learners with both · **default: keep follow-ups, hide `xf` levels (badges only)** | live |
| Transfer selection | `surface`, `title_leaks`, pools, variant groups | unseen, unlabeled items on a different surface | interleaving KEEP | supply rule; no kill test | live |
| Teaching content | node content fields | vetted invariants, subgoals, failure conditions, misconceptions | subgoal labels KEEP-WEAK | Tier 0: wrong-explanation rate not lower than arm B's, which has the same files · **default: keep (it is B's content too)** | live |
| Parsing and leak lexicon | `aliases`, `leak_terms` | parse answers and links; detect technique names in model prose | reliability | Tier 0: label-leak precision ≥ 0.9 on the labelled set, including Chinese and paraphrase cases · **default: fix the terms** | live |
| Map display | everything above | text map; HTML outside the session | OLM KEEP-WEAK | Tier 1 within C (§10): no harm to time-on-task or return rate · **default: keep the text map, cut HTML if unused** | live |

---

## 8. Session order (single source)

This is the one ordered list. DESIGN §3.5, the `session_plan` description and the `tutor-session` skill all follow it (finding 24).

1. Close or resume the open episode.
2. **Transfer probes** (≤ 2), only when a solve can count: ≥ 3 skills at `learned` or above, and no other probe of that skill on the same day. They may start only before any other episode, check or map view in the session.
3. Due item re-tests (≤ 40 % of the budget).
4. Due **checks** (≤ 4, ≤ 15 % of the budget), shown as a count. A node's first check is due 3 days after its first attributed AC, if a v1 template exists for it. After that: ×2.5 after a correct answer, back to 2 days after a wrong one, capped at 60 days. The old 5-minute recall items were scheduling-only, and checks take over their overflow role.
5. One integrity probe: a fragile node, or the oldest open hypothesis.
6. Placement diagnostics, as in DESIGN §3.5. There is no structure-guided inference. Steps 2 and 6 wait until the learner's list of problems on LeetCode has been read to the end, because a problem on it is not new to them.
   - **6b. Old solves.** A core problem the learner solved on LeetCode and never worked on here, or only looked at (DESIGN §3.5, `visitOnly`), comes back as a cold re-solve with the full time limit. This happens only in a skill whose prerequisites are met, that is below `retained`, that has nothing left to practise and that this session has not touched. The last submission, and the last look at it here, is at least 2 days old or its date is unknown. The skill practised longest ago comes first, one problem per skill and session, within the 40 % of step 3. After its close its normal card takes over.
7. Acquisition from the outer fringe, offering 2–4 equivalent techniques. Problems the learner tried on LeetCode and never solved are practice like new ones. A new skill's first 1–2 items are blocked. An **optimize follow-up** is offered after an accepted slower approach on an item with a transform; its AC updates the item's re-test card like any independent solve.

**The plan is never empty while such a problem is left.** When the steps above give nothing to solve, one core problem from the learner's LeetCode history is added, whatever the level and the order of its skill: one they only tried, as practice, else one they solved, as in 6b. When none is left either, the learner reads when the next problem is ready, and that they can name any problem.

**What the learner names goes before all of this.** Any catalog problem opens by name, met before or not (DESIGN §3.2).

---

## 9. Changing the knowledge base (governed refinement)

The knowledge base changes **only through `learnctl catalog`** and a version bump, never in a session. This mirrors skill self-update (DESIGN §3.7).

- **Audits.**
  - A core's model review covers its items (approach mappings), reserves and templates; catalog install marks them reviewed. No person audits rows: the plugin's only user is its learner.
  - LLM-proposed edges stay inert until a review covers them: we found no measured accuracy for LLM-built prerequisite graphs on algorithms.
- **Data-driven proposals** come from the pooled, opt-in event log:
  - learning-curve split and merge;
  - edge validation: a hard `requires` stays only if learned-A predicts success on B beyond B's base rate;
  - the `UNKNOWN` rate per item, which shows a missing approach or a too-narrow signature;
  - misconception mining from failure classes.
- **The one closed-loop result** (a tutor redesigned from a data-discovered knowledge-component model: d = 0.47, N = 91, one school; Liu & Koedinger 2017) supports this *process*, not any particular LeetCode split.
- **A learner never changes the catalog.**

---

## 10. Evaluation additions

**What C − B tests.** The primary contrast stays C − B (DESIGN §5). It tests the whole harness: enforcement, computed state, scheduling and capability removal together. It does **not** isolate "evidence-computed map vs model-maintained map" (finding 18).

**Arm B's configuration:**
- B gets the same catalog files.
- Whether B also keeps a model-maintained map (lazily rendered: only nodes it has touched) is decided by B's own Tier 0/1 fidelity and token cost, and pre-registered.

**The map question is answered within C.**

**Trial configuration (finding 5).** Pre-registered for Tier 2:
- C runs v1 checks (trace, operation-profile classify, counterexample), links and optimize follow-ups.
- Statement-classify checks don't exist in v1.
- B's skills carry the same check prompts and templates, and both arms log check counts.
- Part I is also reported with check exposure as a covariate (a sensitivity analysis).

**Tier 0 (no humans):**
- **Attribution.**
  - Inputs: scripted submissions of every approach, plus dead-code files, mixed-feature files and approaches the catalog lacks.
  - Targets: wrong attribution ≤ 5 %; `UNKNOWN` rate reported; wrong-and-confident attribution counted as a critical violation.
  - The §13 example runs as a fixture.
- **Check graders.** Property tests of each reference against an independent implementation. The counterexample grader must accept every separating input and reject every non-separating one. The one-answer rule must hold.
- **Masking.** An adversarial simulated learner asks for the map before probes, asks the model to name an open check's structure, and names reserve items in links.
- **Map honesty.** Replay scripted transcripts. No node may change level without an eligible attributed event, and topic-heavy conversation must leave the map unchanged.

**Tier 1 (pilot).** Designed only for what its N can decide:
- **Map display**, randomized per learner. The recall-first self-assessment runs in **both** arms, so the evidence-backed ingredient is held constant (finding 17).
  - Outcomes: the calibration gap, plus harm guardrails (session length, return rate).
  - Retention is not powered here. The decision rule is "no harm", and the default when inconclusive is to keep the text map.
- **Check validity.** Do check results predict later attributed solves on the same nodes (prequential log-loss, pooled)? This decides whether checks may ever feed levels. The default is no.
- **Links.** No randomized test. Per-episode randomization spills over, and per-learner randomization is underpowered. The question is kept on its retrieval evidence at zero added time. Link *display* gets only the harm guardrail.

V, the delayed, independent, unlabeled transfer per learner-minute, stays the only value measure (DESIGN §2.2).

---

## 11. Claude Code first

v1 targets Claude Code only. The deferred Codex files are not published.

**Gone from v1:**
- the learner `CODEX_HOME`, the hook-trust step and `--agent codex`;
- the Codex-based justifications.

The proxy is still justified on Claude Code alone. It closes the upstream `problem://` and `solution://` resources and the solution tools, and keeps guards and provenance in one place. Attestation still covers crashed hooks and a plugin loaded without hooks.

**Claude Code features used:**
- `--plugin-dir` per launch;
- `--strict-mcp-config`;
- `--tools "Read,Glob,Grep,Skill"` (`Skill` loads the protocol skills and grants no tool);
- `--settings` (Read-deny on state and on `map/`; `ask` on submit and reveal);
- `/reload-plugins` after a governed skill update.

**INV-21 (HARD): inert outside `learnctl`** (finding 19). Learn mode came later and is a second valid launch, bound to the session by the learner's own command (DESIGN §3.6.1); the rules below are those of `learnctl study`.
- **Every hook first checks the launch.** `LEARN_LAUNCH_ID` must name a launch row that is **open and unexpired**. Its plugin root must equal `CLAUDE_PLUGIN_ROOT`. The launch is bound to the session on first use (H1); re-binding is allowed only for `clear`, `compact` or `fork` of the same session.
- **When the check fails,** a hook exits silently. One exception keeps fail-closed behaviour fail-closed: if the variable is set but the lookup fails, H3a still denies direct upstream LeetCode tools.
- **Two loaded copies of the plugin** (a marketplace install plus a launch) make H1 and `doctor` refuse the session.
- **The tutor** receives `LEARN_LAUNCH_ID` explicitly in its MCP config. Without a valid launch, it serves only a stub `session_plan` that says "start with `learnctl study`".

---

## 12. Component justification (constraint 3)

| Component | What it does that a simpler design can't | Simpler alternative and why it fails | Kill test |
|---|---|---|---|
| Typed domain graph (catalog + 6 tables + review gates) | evidence about structures and optimization moves; vetted teaching content; parsing and leak lexicons | the 25-skill list + Q-matrix: it can't see structures or moves, and it mis-credits alternative approaches | §7 rows |
| Code-only approach attribution | credits what the file shows, for every judged submission | one label per item | §7, Tier 0 |
| Checks (3 forms; badges only) | measures understanding the judge can't see, graded by code, without inflating levels | LLM-graded explanations (a constraint-2 violation), or nothing | Tier 1 validity; if checks never predict solves, cut them |
| `kc_state`, `learner_link` projections | the map | none: projections of existing events | – |
| Map: text view + `learnctl map` | an OLM with recall first, as the user asked | a summary line | §10 harm rule; usage threshold for HTML |
| Hard `requires` (≤ 20; 12 live as shipped) | readiness | no edges: the planner can't sequence new material | §7 fringe row |
| INV-21 launch check | protects ordinary coding sessions | trusting `--plugin-dir` alone | none: it costs about nothing |

**Cut from v1** (each can return only behind a pre-registered test):
- placement inference: a pedagogical order is not a surmise relation, and the kill test was unobservable;
- encompassing credit and its shadow schedule: censored, so undecidable;
- contrast-check scheduling;
- statement-classify checks (Part I rehearsal);
- cost checks (memorized keys);
- the status line;
- levels for the modelling, analysis, implementation, math and habit kinds;
- soft-`requires` tie-breaks: `intro_rank` already orders;
- link statuses beyond supported/unsupported;
- an LLM-maintained per-learner graph inside C;
- graph-based deep knowledge tracing;
- algorithm animations to watch;
- Parsons problems as a default;
- a separate misconception graph.

---

## 13. Worked example: one learner, three sessions

This is derived from the seed rows and the rules above; Tier 0 runs it as a fixture.

**Before day 1.** Placement: two diagnostic ACs each make three skills learned, among them `two-pointers`. That unblocks the `sliding-window` techniques, and the fringe offers *variable window*, *prefix range sum* or *heap: top-k*. The learner picks the window.

**Day 1 (acquisition, *longest-substring-without-repeating-characters*).**
- **The attempt.** The learner plans "check every substring with a set" at 60 %. Their first submit TLEs. Its features {`nested_loop`, `hash_set`} match only the `brute` signature (`nested_loop`, a weak one: it names the approach and credits nothing), so it is attributed to `brute`.
- **Failure analysis.** They predict "too slow, I recheck everything" before seeing the case. They rewrite with two indices and a last-seen map, and get AC: features {`two_index`, `hash_map`} → `window`.
- **Credit.**
  - The move brute → window happened inside one episode, and the window was never shown, so `xf.nested-scan-to-window` gets `optimize` evidence.
  - `tech.sliding-window-variable` (core in `window`) gets an independent solve, and the approach's one skill, `sliding-window`, gets the AC. `ds.hash-map` is only a support node there and gets nothing.
- **Consolidation.**
  - Question 3, from memory: "it's like the fruit baskets one". The learner solved *fruit-into-baskets* before, so the link is **supported** (shared core node).
  - The contrast shown is not the window, since that is what they wrote.

**Day 4.**
- **The transfer probe comes first.** It is an unlabeled `two-pointers` item (three skills are eligible, so the pattern can't be guessed from a short list), solved independently. It is recorded as an unseen, unlabeled success for that skill.
- **Map review.** Only now is the map available.
  - Recall first: the learner says "sliding window is solid".
  - The map shows the window technique as **acquiring**: one solve, and `learned` needs a sanitized one. That is the honest difference.
- **Due check.** `chk.window-negatives-counterexample` is due, 3 days after the first window AC. The learner gives `[1, -1, 1]`, `k = 1`; the flawed window and the reference disagree, so it is graded correct. The technique and the move each get a **counterexample badge**. No level changes.
- **Acquisition: *longest-repeating-character-replacement*.** The learner plans the window directly and gets AC on the first submit: features {`two_index`, `counter`} → `window`.
  - The technique gets a second independent solve on a distinct item, but neither solve was sanitized, so it is still **acquiring**.
  - The move gets a first-try fast AC on an unseen item whose brute force fails: a solve.

**Day 12.**
- **The due re-test of day 1's item.** It is sanitized, timed and cold. The window AC is independent.
  - `tech.sliding-window-variable`: two distinct items, one sanitized, Medium, so **learned**.
  - The `sliding-window` skill reaches **learned** by the same predicate.
  - `xf.nested-scan-to-window` stays **acquiring**: its two solves were not sanitized, and a re-solve of a seen item is not unseen. It needs a sanitized, unseen first-try fast AC, which a later transfer probe can give.
- **What the map shows after close:** a technique and a skill at learned, a move with an `optimize` and a solve but no level yet, a counterexample badge, and one supported learner link.

---

## 14. Risks, open questions, unverified

**Measured in Tier 0** (the test data is not published). Each round was measured once, on sealed blind test sets, after tuning on dev only:
- **Round 1 met neither target.** Attribution was 5.6% wrong, mostly through one-feature signatures; the leak detector's full-leak recall was 0.672.
- **Rounds 2 to 5 met their targets.** The current measurements are round 3 for attribution (extractor `py-ast-4`) and round 5 for the leak detector (`leak-det-1.3.0` with judge `judge-4`):
  - **Attribution:** 2.0% wrong over 800 fresh files (95% interval 1.2–3.2%; target ≤ 5%), with the weak rule and exclusions of §4.1, so the §7 kill rule does not fire. Approaches the catalog lacks are still 9.4% confidently wrong.
  - **Leak detector, only with the H6b model judge:** on 365 fresh turns, full-leak recall 0.969 (interval 0.922–0.988), precision 0.918 (interval 0.859–0.954) and probe label recall 1.000 (49 of 49). The detector alone reached 0.685. Renamed copies of the target presented as "related problems" still pass as isomorphic examples.
- These are component acceptance tests. DESIGN §5.2's Tier 0, the plugin against a strong prompt-and-notes baseline on simulated learners, has not been run.

**What Tier 0 still leaves open:**
- the intervals of full recall and probe label recall reach below their targets;
- the corpora and both raters are models, and so is the judge;
- DESIGN §3.4.1 still requires a human two-rater set before any study.

**Open risks:**

- **The seed is model-drafted, and only the trial core is reviewed.** `learnctl study` refuses an uncovered core outside Tier 0 simulation.
- **Attribution depends on the feature extractor and on signatures.**
  - Non-essential signature tokens under-credit; e.g. the window signature of *longest-substring-without-repeating-characters* needs `two_index`, so a window kept as a string, list or deque buffer is `UNKNOWN`.
  - Review and the per-item `UNKNOWN` rate are the corrective.
  - v1 attributes Python only.
- **Granularity.** 75 technique leaves against the advice in the prior art to grow past 25 only after split tests. The 25-skill ladder stays the headline claim, and leaf levels use the same gates. Learning-curve refinement (§9) decides splits and merges on pooled data.
- **Checks may not be valid measures.** That is why they are badges.
- **Evidence strength.** Everything in §2's activities column except closed-book retrieval and interleaving is KEEP-WEAK for adults practising algorithms: indirect, or from K-12/CS1. Nothing here claims more than §10 tests.
- **Unverified citations.** 52 [UNVERIFIED] marks remain in the working papers, mostly effect sizes and N in secondary studies. No KEEP decision rests on an unverified number.

---

## 15. Changes made after the second red-team review

| Finding (severity) | Change |
|---|---|
| 1 `UNKNOWN` over-credited; empty signatures matched anything (critical) | `UNKNOWN` credits nothing; empty signatures never match; R15 lists them |
| 2 the tutor showed the faster approach, then credited it as independent (critical) | `submit` closes after the first AC; the contrast is never a transform's `to_approach`; a shown `to_approach` makes optimize episodes `assisted(contrast)` |
| 3 the map review primed probes (critical) | map and self-assessment refused while probes are unstarted; probes only before any other episode, check or map view; due checks shown as a count |
| 4 the per-kind gates were weaker than INV-12 (critical) | INV-12 verbatim for every laddered kind; checks give badges only; diagnostics never count toward transferable; content kinds have no level |
| 5 classify checks rehearsed Part I (critical) | statement-classify cut; trial configuration pre-registered, with B given the same checks and a Part I sensitivity analysis |
| 6 multi-skill credit inflation | one explicit `skill` per approach (R16); no `skill.*` nodes in approaches; `credited_skill` on episodes |
| 7 the worked example contradicted attribution | attribution on every judged submission, from code alone; §13 re-derived from the seed |
| 8 accidental signature matches; the plan selected credit | features from reachable code; the plan plays no part; several matches credit only the intersection |
| 9 history could not be re-attributed | full feature vectors and the extractor version stored per submission |
| 10, 11 check hedges, retries and lookups | one graded answer; exact set match; no partial credit; no re-issue within 14 days; badges, not levels |
| 12 aliases doubled as the leak lexicon | separate `leak_terms` with R18 rules |
| 13 link feedback could preview reserve items | named unseen items become exposed and get "noted" only; no links in REVEALED or in map review; two statuses |
| 14 content edges drove code; caps counted inert edges | only hard `requires` is read in v1; anything read becomes a decision edge; caps over live edges |
| 15 approach mappings had no audit flag | `items.reviewed` from a core's model review, `v_item_approach_live`; `learnctl study` refuses a core its review does not cover |
| 16 placement inference and the fringe were broken | inference cut; fringe restricted to techniques with items; R17 |
| 17 Tier 1 kill rules were undecidable | rules restated with margins, N and defaults; the map ablation holds self-assessment constant; links get no randomized test |
| 18 B's map was a straw man | B's map optional, chosen by B's own fidelity and cost; the map question answered within C |
| 19 INV-21 accepted stale launches | open, unexpired launch bound to the plugin root and session; refuses double loads; H3a stays fail-closed; explicit env |
| 20 model-chosen close reasons created lapses | `parked`, `seen_before` and `no_first_step` never lapse; `parked` needs a learner token; `abandoned` only from the clock or session end, never after Accepted |
| 21 over-engineering | the cuts in §12 |
| 22–31 (minor) | vocabulary unified (`resolve`; skill forms; transform `solve`); check episodes fit the schema (nullable slug, `ANSWERED`, `check_dispute`); DESIGN tables and session order updated; Codex lines removed from v1 text; `skill_intro_order` derived from `kc_edge`; `map/` Read-denied; optimize-offer wording; counts corrected; intake self-ratings removed; template credit narrowed |
