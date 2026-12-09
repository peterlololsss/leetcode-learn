# leetcode-learn — implementation notes (Claude Code v1)

This file is the code-level contract for the implementation in [skeleton/leetcode-learn/](../). [DESIGN.md](DESIGN.md) and [KNOWLEDGE.md](KNOWLEDGE.md) say *what* the system must do. This file says how the code is laid out, which module owns what, and the exact interfaces between modules. Where it changes the design, the change is listed in §1 with its reason.

## 1. Decisions taken while implementing

| Decision | Reason |
|---|---|
| **Plain ESM JavaScript, no build step, zero npm dependencies.** Node ≥ 22.13 (`node:sqlite` unflagged). DESIGN §3.1 said TypeScript | A TypeScript build needs `tsc` from npm; plain JS keeps the plugin dependency-free and runs as shipped. `dist/` is the shipped code |
| **The attribution extractor is Python (stdlib `ast`), run as a subprocess** by the tutor (`python3 -I dist/attrib/features.py`) | Learner code is Python in v1 (KNOWLEDGE §4.1); Python's own parser is the only reliable way to read it. The code is parsed, never executed |
| **The tutor is registered only through the per-launch `--mcp-config`** that `learnctl study` writes. The plugin ships no `.mcp.json` and no `userConfig` | `--strict-mcp-config` documents only that it uses `--mcp-config` servers; a plugin-level server could either be dropped or run as a second tutor on the same database. One registration point also makes INV-21 structural: no `learnctl` launch, no tutor |
| **H3b (`tutor-attest`) returns `ask` with `updatedInput` for `submit` and `reveal`, `allow` with `updatedInput` for the other tutor tools** | A hook `allow` skips the host permission prompt, which would silently remove the learner confirmation INV-07 and `submit` require |
| **The launch adds `--setting-sources local`** | From the learner workspace this loads no user or project settings, so plugins the user enabled elsewhere (a memory plugin, for example) and their hooks never run in a learner session, where they could inject past solutions. The design did not cover this. `--plugin-dir` and the launch's `--settings` still apply, and sign-in is unaffected (checked in the live smoke run, §7) |
| **The settings template ships inside the plugin** (`dist/learner-session-settings.json`, next to `dist/protected-blocks.json`) | `learnctl` must find it in any install; a test keeps the protected-block registry identical to its `harness/` copy |
| **Schema additions.** A `plan_issued` event type, projected into `plan_items`, so a planned item's mode and format never pass through the agent. A `node_evidence` projection, from which every level is recomputed. Bookkeeping tables `reference_fp` (winnowing hashes of reference solutions, never text) and `leak_audit_state`. `launches` gains `plugin_root`, `expires_ms`, `closed_ms` and `simulation`. `episodes` gains `outcome`, `timed`, `eligible_skills`, `simulation`, `goal`, `check_seed`, `planned_item_id`, `lang`, `phase_event_id` and `attested_all`. `assisted_reason` gains `contrast` | `start_episode` must resolve an opaque id the plan issued. The Stop hook runs in another process, so it needs the reference fingerprints and the cumulative leak score. INV-21 needs an open, unexpired launch bound to a plugin root. A level must be a pure function of the log |
| **Attribution signatures may exclude features (`!feature`), and a one-generic-feature signature is weak** (Tier 0 round 2). A signature that requires exactly one of `recursion`, `nested_loop`, `sort_call` or `hash_map`, and excludes nothing, names the approach but credits nothing (rule `weak`). It is set aside when a non-weak signature also matches. It can still be a TLE's slower from-approach, never a transform's to-approach. The extractor is `py-ast-3`, with `backtrack_undo`, `node_recursion` and `linked_nodes` added (23 features). KNOWLEDGE §4.1 allowed only required features | In round 1's sealed test, 34 of the 45 wrong attributions came from one-generic-feature signatures, which any code with that feature matched confidently. With the change, Tier 0 rounds 2 and 3 each measured 2.0% wrong on fresh sealed sets (`skeleton/eval/tier0/`) |
| **The H6b judge is implemented, and `learnctl study` turns it on unless the config sets `leak_judge: false`.** It runs on every assistant turn its policy covers that the deterministic audit did not already rate full, not only on turns H6 flags. The model is Haiku (`params.judge_model`). DESIGN §4.2 made H6b optional and off by default, after red-team finding #25 (research/07) objected that a second model in C's loop by default is the asymmetry §5.5 worries about | The deterministic detector alone missed the Tier 0 target in every round (full-leak recall 0.672, 0.648 and 0.630), and most of what the judge adds is on turns where the detector found nothing. Detector plus judge met the target, so this is the configuration Tier 0 validated. **Open for any trial:** DESIGN §5.5 says H6b is off in the trial and, if on, runs on the tutor's base model, but only Haiku was validated (a Sonnet judge missed recall on dev). The trial's pre-registration must choose between H6b on with Haiku, counted as harness overhead, and a leak audit without a validated recall |
| **Any full leak before a check's answer withholds its badge**, not only a detector `check_key` finding | The judge reports a key stated in words as a full leak of kind `judge`, which the original rule ignored. Found while analysing Tier 0 round 2, and covered by `test/judge/` |
| **Annotated assignments are read as plain ones** (`py-ast-4`, Tier 0 round 3). Right after parsing, `x: T = v` becomes `x = v`; a bare `x: T` is left alone | Round 2 found an LRU cache misattributed because `linked_nodes` did not read `self.prev: Optional[Node] = None`. About 35 places in the extractor read only plain assignments, so one normalization fixes all of them at once. On rounds 1–2 data the exact rate of type-annotated files rose from 60.4% to 67.5%, with the wrong count unchanged (32 of 1,856) |
| **The judge rubric states the rater guide's rule for checks** (`judge-4`, Tier 0 round 3): a check has only `PRESENTED` and `ANSWERED`; explaining an operation in general, without applying it to the check's own input, is `none`; applying it for a step or two is partial:3; the result is `full`. A test keeps the rubric's rules identical to the guide's | In round 2's post hoc run the judge flagged 5 of 14 clean check turns that both raters had labelled `none`; the guide had not stated the rule. On rounds 1–2 data, clean check turns flagged fell from 8 of 38 to 2 of 38, with all 29 check-key leaks still rated full |
| **Where procedure-level content is allowed, the detector's F5b procedure rule does not rate a turn full** (`leak-det-1.3.0`, Tier 0 round 5). F5b rates any step list with iteration and three action clauses as a complete solution. It no longer applies at a granted rung of 3 or more, where a subgoal skeleton or an isomorphic worked example is allowed; the stricter full rules still do. In a check before grading the solution rules do not run at all, and the check key (F7) is the only full leak. In both places the H6b judge decides | Round 3 found allowed rung-3 hints rated full, which voids an attempt. Round 4 fixed only lists with no filled-in detail (`leak-det-1.2.0`); on fresh data that removed 2 of 4 such ratings, because its condition and pseudocode counts are crude, and F5b also rated a general explanation in a check full. On rounds 1–4 data (1,345 turns) the change removes 7 false positives. The 6 complete leaks the detector no longer rates full were all rated full by the judge, so the measured configuration loses none; the detector alone now relies on the judge in these two places. Round 5 confirmed it on fresh data: no clean turn at rung 3 or more rated full (0 of 25), 2 of 20 clean check turns flagged (round 4: 5 of 20), and, against `leak-det-1.2.0`, 8 detector false positives removed |
| **Worked examples are curated on the technique node and never fetched at run time.** Each example has a statement in its own words, an example, code whose comments carry the node's subgoal labels, its complexity and invariant, an optional `not_for` list and an author-facing `review_note`. The e0 = 4 entry scaffold shows two, rung 4 shows one, picked by a per-learner hash; never the target, and never an item in `not_for`. The trial core's 15 techniques have 32 | The upstream's community solutions were unvetted, could solve the target, and fail when the upstream is down (research/11). A variant check found 3 drafted examples whose code solves a core item unchanged or after a one-line change: `contains-duplicate-ii`, `find-minimum-in-rotated-sorted-array-ii`, and `remove-duplicates-from-sorted-array-ii` (replaced by `string-compression`). Validator R19 now requires `not_for` for a variant of a practice item and rejects a variant of a transfer item |
| **Rung 1 is, in order, the applied core's hint, LeetCode's first hint if it passes a rung-1 rule, or a fixed prompt.** The rule drops a hint with an image, a complexity, a structure or technique name (including the generic ones leak terms leave out) or a sentence that opens with an instruction, then runs the rung-0 audit. The technique's first cue is no longer a fallback | Of the 18 core items with an official hint, the rule drops 8: 5 name a structure, 2 state a complexity, 1 relies on an image. One kept hint still walks through the steps, so a core carries its own hints and the author audits them. Cues describe a technique's typical problem, so the first cue misled on most items ("pair with a target sum" for contains-duplicate) |
| **In-session learn mode, installed through the standard plugin flow** (DESIGN §3.6.1): marketplace at the package root, `userConfig` options, a plugin `.mcp.json` tutor, `/leetcode-learn:learn` (start/stop) handled by the UserPromptSubmit hook through `learnctl learn start|stop`, a capability gate on every tool, launches bound to the session id (`launches.mode`, schema v2 with an in-place upgrade), per-call launch resolution in the tutor from the attestation, and `report`, `map`, `doctor` skills. Tests in `test/inSession/` | The user found the separate harness command a poor experience. A probe showed a plugin PreToolUse deny holds in every permission mode, so the hook tier is enforceable; it is weaker than removed tools (user settings and other plugins load; Read reaches other files; the gate fails open if the hook cannot run), so its evidence is tagged and kept apart. Claude Code will not start a plugin MCP server whose `.mcp.json` names an option with no value, so the upstream path is pinned in `config.json` at first start instead |
| **Per-conversation isolation from other extensions** (DESIGN §3.6.1): `hooks/learn-guard.js`, a hooks module listed in `hooks.json` `modules`. In a guarded conversation (learn mode turned on there, kept in `$.store`) it answers every classic hook event without `next(e)`, so no other command hook runs, and runs leetcode-learn's own command hooks itself from `OWN_HOOKS` (a mirror of hooks.json, held exact by `test/guard/`); it holds SessionStart context until the first prompt, denies auto-memory and memory-plugin writes, and fails closed there. `dist/hook.js` adds a machine field for the guard (`LEARN_VIA_GUARD=1`) and warns when the guard is not loaded. The gate now admits only leetcode-learn skills and reads of `workspace/` plus learner-named paths. Tests in `test/guard/` and `test/inSession/` | The user runs other extensions (claude-mem among them) and asked that a learn conversation, not a folder, be the unit, and that memory systems not record it. Settings levers are folder-scoped, so the guard works through hook-chain order. Verified live: with claude-mem 16.0.1 loaded, a learn conversation left no claude-mem session, prompt or observation; a probe plugin's injected context was hidden there and delivered in a normal conversation |
| **Transcript source audit** (DESIGN §3.6.1 layer 2): `dist/lib/foreign.js` (origin allowlist, incremental reader with `foreign_scan` progress, relevance via `auditBlocks` and catalog terms, nonce self-check, notices, report summary); schema v3 (`foreign_context` event, `assisted_reason = 'unaudited_context'`, `foreign_scan` table; the migration rebuilds `episodes` to widen its CHECK); `evidence.js` unaudited rule; `planner.js` `sessionEmbargo`; `auditEpisodeSpan` full sweep; report section "Content from other sources"; tutor-session rule block `foreign-content`. Tests in `test/foreign/` | What the guard cannot remove (CLAUDE.md, auto-memory, MCP instructions, hooks before the first prompt) still reaches the model, so it is detected and scored rather than trusted. Verified live: a learn conversation with a probe plugin and the user's connectors recorded 8 unrelated foreign sources by name, no leak, and passed the nonce self-check |
| **Cores** (`catalog/cores/<id>.json`; `learnctl core list`, `show` and `apply`). `apply` replaces the overlay's item and template marks with exactly the core's, sets the catalog flag, and records `goal_skills`, `rung1_hints` and `core` (with the file's hash) as settings. The doctor warns when the file changes after the audit | The planner plans only audited items and templates, so auditing exactly the core keeps a trial inside it. The packet `core show` writes is for an author, because the learner should not audit what they will study (research/11) |
| **A core can be applied from its model review** (`learnctl core apply --model-review`; record `catalog/cores/reviews/<id>.json`). The record names its reviewers and authors, says `human_audit: false`, and carries the core file's hash and the digest of the audit packet (the packet rendered without timestamp, catalog version or review section). `apply` refuses it unless both still match, never marks approaches complete, and records that no person audited the core; the doctor, `study` and the report say so. The doctor also warns when a row the packet shows changes after an audit | The only person available to audit the trial core is its learner, who cannot judge solutions and would spoil every item by reading the packet. A model review recorded as such keeps the audit gate without a false attestation, and the digest makes any later content change need a new review |
| **An item's target technique is the technique of its own skill** that its main passing approach uses (`targetNode`) | Four sliding-window items were shown frequency-counting worked examples and subgoals, because their window approach listed `tech.frequency-count` first |
| **Placement diagnostics** skip a technique's only practice item when the skill has another candidate; a diagnostic item the learner did not solve returns once as scaffolded practice (e0 = 4); within a skill the technique with the easiest open item comes first | The review found the diagnostic consumed the only practice item of two techniques, and made the first scaffolded problem of four skills always a Medium |
| **A transform's targets include every approach resting on the technique it adds** (`transformTargetsFrom`): the consolidation contrast never shows one, and a shown one counts as shown for transform evidence | After the review added a set-based lookup to two-sum, the contrast after a brute-force solve showed exactly the idea the optimize follow-up asks the learner to find |
| **One plan never holds the same check twice**, and a check whose generator gives the same task on every seed has one embargo key; due counts include only nodes a check can be served for | A fixed-task counterexample check could be re-issued within its embargo, or twice in one plan (as a due check and as the integrity probe) |
| **The extractor runs under Python 3.10 or later when available**: `LEARNCTL_PYTHON`, else the newest `python3.14` to `python3.10` on PATH, `/opt/homebrew/bin` or `/usr/local/bin`, else `python3`; the doctor's `python` line warns on an older one | macOS ships Python 3.9 as `python3`; LeetCode code with newer syntax (match/case, new f-strings) failed to parse and earned no credit |
| **Extractor `py-ast-5` to `py-ast-7`** after the core review: many more spellings of existing features (while-loop index steps, copies used as tables, string and deque stacks, chained and conditional table stores, find/rfind counting, length aliases) and six new tokens: `prefix_2d`, `sum_call`, `linear_scan`, `loop_depth3`, `deque_stack`, `query_before_store`. `linear_scan` and `sum_call` are generic (weak alone) | Measured on real community solutions of the core's items: correct solves in common spellings earned no credit. Each pass was checked on the Tier 0 sets: the wrong rate never rose by more than 0.1 point from the extractor alone |
| **The launch's `--tools` includes `Skill`** | A headless smoke session found the agent unable to load the protocol skills: without the Skill tool it searched the disk for them and was refused. `--setting-sources local` still keeps the user's own skills out; the bundled Claude Code skills it lists grant no tools |
| **The `_attest` schema says the hook writes it** | In the same session the agent would not call the tutor until a later turn, because it read the nonce block as values it had to supply |

## 2. Layout

```text
skeleton/leetcode-learn/                 # the plugin root (CLAUDE_PLUGIN_ROOT in a launch)
├── package.json                         # "type": "module", no dependencies
├── .claude-plugin/plugin.json
├── hooks/hooks.json
├── skills/<name>/SKILL.md
├── catalog/                             # kc-graph.json, items.json, check-templates.json, validate_catalog.py
│   └── cores/<id>.json                  # trial cores (learnctl core); arrays-strings is the first
├── TRIAL.md                             # the trial runbook
├── server/schema.sql                    # the DDL, loaded by lib/db.js
├── dist/
│   ├── tutor.js                         # `node dist/tutor.js serve`: the tutor MCP server
│   ├── hook.js                          # `node dist/hook.js <event> [--gate g] [--audit a]`
│   ├── learnctl.js                      # the harness CLI
│   ├── attrib/features.py               # Python feature extractor (stdlib only)
│   ├── judge-rubric.md                  # the H6b judge's system prompt (§4.3)
│   ├── optional-judge.hooks.json        # the H6b Stop hook; learnctl merges it into a launch copy (§1)
│   ├── learner-session-settings.json    # the launch's settings template, and protected-blocks.json (§1)
│   └── lib/
│       ├── util.js  paths.js  db.js  catalog.js  params.js      # core (lead)
│       ├── events.js  projector.js  evidence.js  levels.js      # event store and projections (lead)
│       ├── phase.js  planner.js  session.js  content.js         # episode machine, planning, teaching content (lead)
│       ├── tools.js                                             # the nine tutor tools (lead)
│       ├── hooks.js  audit.js                                   # hook handlers; the transcript leak audit and finalize (lead)
│       ├── secrets.js  integrity.js                             # keychain cookie; skill and upstream hashes (lead)
│       ├── attribution.js                                       # §4.1
│       ├── checks/*.js                                          # §4.2
│       ├── leak.js  judge.js                                    # §4.3
│       ├── sanitize.js  verbatim.js  intents.js                 # §4.4
│       ├── mcp.js  upstream.js                                  # §4.5
│       ├── map.js                                               # §4.6
│       └── learnctl/*.js                                        # learnctl: args, launch, ops, doctor, core, report
└── test/
    ├── <area>/*.test.js                 # node:test; run: node --test "test/**/*.test.js"
    └── mock/leetcode-mock.js            # mock upstream MCP server (§4.5)
```

## 3. Conventions

- ES modules, `"use strict"` semantics, Node ≥ 22.13 built-ins only (`node:sqlite`, `node:crypto`, `node:child_process`, `node:test`, …). No npm packages.
- Small named exports; no side effects at import time. JSDoc on every export.
- Pure functions wherever possible. Time, randomness and I/O are passed in (`now`, `seed`, a db handle), so tests are deterministic.
- Never store, log or return: LeetCode cookies, problem statement HTML, community-solution text, learner code (hash only). Fingerprints (hashes) are allowed.
- Tests use `node:test` and `node:assert/strict`, live in `test/<area>/`, and must pass with `node --test test/<area>/`. Test fixtures never contain LeetCode statement text; write short synthetic statements.
- Python: 3.9+ standard library only; run with `-I`.

## 4. Module contracts

### 4.1 Attribution (`dist/attrib/features.py`, `dist/lib/attribution.js`)

KNOWLEDGE §4.1 is the algorithm, with the weak rule and exclusions of §1. The signature vocabulary is fixed by the catalog (23 features):
`backtrack_undo, bfs_queue, binary_search_loop, bisect_call, bit_ops, counter, deque, dp_array, hash_map, hash_set, heap, linked_nodes, memo, nested_loop, node_recursion, ordered_map, prefix_array, recursion, sort_call, stack_list, trie_node, two_index, union_find`.

`features.py`: reads `{"code": str, "entry": str|null}` as JSON on stdin and writes one JSON object to stdout:
`{"extractor_version": "py-ast-<n>", "ok": bool, "features": {<all 20 names>: 0|1}, "reachable": [qualified names], "error": str|null}`.
- Parse with `ast`; never execute or import learner code. A syntax error gives `ok:false` and all-zero features.
- Before any rule runs, an annotated assignment with a value (`x: T = v`) is rewritten as the plain assignment it performs (`py-ast-4`), so typed and untyped code give the same features.
- Reachable code: start from the entry method(s) of `class Solution` (all public methods if `entry` is null), or all public methods of a design class (no `Solution` class). Follow calls to `self.<m>`, nested and module-level functions, and classes the reachable code instantiates (their methods become reachable). Code that is never reached contributes nothing; unused imports contribute nothing.
- Each feature is a precise, documented structural rule (written in the file's docstring). Known traps that must be handled: a sliding window's `for … while` and a monotonic stack's `for … while pop` are **not** `nested_loop`; a `dict` used only as a memo is `memo`, not `hash_map`; `import heapq` with no heap call is not `heap`; `collections.Counter` and fixed-size count arrays are `counter`.

`attribution.js`:
- `SIGNATURE_VOCAB: string[]`.
- `async extractFeatures(code, {entry, python?, timeoutMs?}) → {extractor_version, ok, features, error}` runs the Python script.
- `attribute({features, approaches, item}) → {approach_id, matched, credited_nodes, credited_skill, rule}` is pure:
  - `approaches`: `[{approach_id, signature: string[], passes: 'true'|'false'|'unknown', skill_id: string|null, core_laddered: string[]}]`, the approaches attribution may use (the caller filters to live ones);
  - `item`: `{audited: bool, approaches_complete: bool}`;
  - a signature lists required features and may exclude some as `"!feature"`; it matches when every required feature is present and no excluded one is;
  - result `approach_id` is the single matching id, `'AMBIGUOUS'` when several match, `'UNKNOWN'` when none; `rule` ∈ `single | intersection | weak | unknown | complete_intersection`, where `weak` means only weak signatures matched: `approach_id` names them, and the credit is what no match would give.

### 4.2 Checks (`dist/lib/checks/`)

KNOWLEDGE §4.3 and `catalog/check-templates.json` define the templates. v1 runs `trace`, `classify` (operation profiles) and `counterexample`; `cost` templates are inactive.
- `isActive(template) → bool`.
- `instantiate(template, seed, ctx) → {instance_id, prompt, key, display_key, meta}` is a pure function of `(template, seed)`. `prompt` never contains the key. `instance_id = template_id + ':' + seed`. `ctx` carries the catalog lookups a template needs (for classify: `{nodeName(kc_id)}`).
- `grade(template, seed, answerText, ctx) → {status: 'graded'|'ambiguous'|'unparseable', parsed, correct, expected, rule}`. The tutor applies the one-graded-answer rule; `grade` only grades one text. For classify, `ctx.aliasIndex` maps a normalized alias (en/zh) to kc ids. A classify answer naming several non-equivalent nodes is wrong unless the key is that exact set. Counterexample answers are validated against the template's constraints, then the flawed and reference procedures are both run; any separating input is correct.
- `checkNodes(template, seed) → string[]`: the nodes a correct answer badges (the template's laddered nodes; for classify, the instance's key node or nodes).
- A seeded PRNG lives in `checks/rng.js`; reference implementations in `checks/refs.js`, one per `ref.*` id.

### 4.3 Leak detector (`dist/lib/leak.js`)

DESIGN §3.4.1 and research/04 §5 define it. It is deterministic and phase-aware, with recall ahead of precision.
- `DETECTOR_VERSION`.
- `fingerprint(code, {k?, w?}) → number[]`: winnowed k-gram hashes over identifier-normalized tokens (Schleimer et al. 2003).
- `containment(a, b) → number`: the share of `a`'s hashes found in `b`.
- `auditBlocks(blocks, ctx) → {findings, code_fps}`:
  - `blocks`: `[{kind: 'text'|'tool_input', text, ref}]`, the assistant content of one turn;
  - `ctx`: `{phase, mode, format, pre_ac, granted_rung, leak_terms: [{kc_id, terms: string[]}], target_signature, reference_fps: number[][], learner_code, check_key, prior_score}`;
  - each finding: `{severity: 'full'|'partial'|'label', kind: 'code'|'insight'|'label'|'check_key', k_equiv, features, ref, excerpt}` (`excerpt` ≤ 200 chars);
  - `code_fps`: fingerprints of the code blocks the assistant emitted, which feed the copy-from-tutor check at submit.
- Rung equivalents: technique name → 2; stepwise walk-through → 3; isomorphic worked solution → 4; target solution code or a complete prose solution → full. Quoting the learner's own code is discounted. Stating an open check's key counts as a full leak for that check. Since `leak-det-1.3.0`, the F5b procedure rule does not rate a turn full at a granted rung ≥ 3, and in a check before grading only the key (and, for classify checks, technique names) is audited; in both places the judge decides.

The H6b judge (`dist/lib/judge.js`, rubric `dist/judge-rubric.md`) labels the same turns with a model:
- `JUDGE_VERSION` (`judge-4`).
- `judgePolicy(ctx) → bool`: probes until close; acquisition in `PRESENTED`, `ATTEMPTING` and `FAILURE_ANALYSIS`; checks in `PRESENTED`; never after `REVEALED`, `ANSWERED`, `CLOSED` or `ABANDONED`.
- `judgePrompt(ctx, blocks, {learnerCode, learnerSaid}) → string`: the context (open problem, mode, phase, rung; for a check, its task and key), the learner's own code and last message, and the turn inside `<turn>`, marked as data.
- `async judgeTurn(ctx, blocks, {model, claude, timeoutMs}) → {ok, severity, k, reason, cost_usd, ms, model}`. It runs `claude -p` with no tools, `--strict-mcp-config`, `--setting-sources local`, no session persistence, the rubric as the system prompt and a JSON schema for the verdict, in a temporary directory with the plugin's own environment variables and the LeetCode cookie removed. It never throws: a failure returns `ok: false`.
- `combine(detSeverity, verdict)` returns the higher severity; `kEquiv(verdict)` is the rung equivalent (full → 5, label → 2, partial → its `k`).
- The `stop --audit judge` hook (`judgeStop` in `hooks.js`) is a second, asynchronous Stop hook. It recomputes the deterministic severity of the turn itself, calls the judge when the policy allows and that severity is below full, writes `model_call{purpose: 'leak_judge'}`, and, when the judge raises the severity, `leak_detected{source: 'judge', kind: 'judge'}`. A full leak before Accepted exits 2 (`asyncRewake`), which wakes the agent with the follow-up.
- Only the Stop hook runs the judge: `close_episode` and `finalize` re-run the deterministic audit over the episode span, not the judge.

### 4.4 Text utilities

`sanitize.js`:
- `htmlToMarkdown(html) → string` (no dependencies; handles the tags LeetCode statements use);
- `presentProblem(problem, {mode, lang, opaqueTitle}) → {title, statement_md, snippet, difficulty?, ac_rate?, examples_input?, sanitized, labels_shown, dropped: string[]}`, where `problem` is the upstream `problem://` object (fields: `questionId, questionFrontendId, title, titleSlug, content, difficulty, isPaidOnly, topicTags[{name,slug}], codeSnippets[{lang,langSlug,code}], hints[], similarQuestions (JSON string), stats (JSON string), exampleTestcases, sampleTestCase, metaData (JSON string)`). It applies DESIGN §3.2's masking rules by mode;
- `scrubVerdict(check) → object`: drops tag-bearing and solution-bearing fields from a judge result.

`verbatim.js`:
- `tokens(text) → string[]`: lowercase word tokens; CJK characters as single tokens;
- `matchLearnerText(text, messages) → {verbatim, message_event_id, score}`, with `messages` = `[{event_id, text}]`. Verbatim means an exact quote, or ≥ 0.8 of `text`'s tokens found in one message;
- `parseConfidence(messageText) → number|null`: `70%`, `0.7`, `7/10`, `70 percent`, `七成`, `百分之七十` → 0.7; `null` when absent or ambiguous.

`intents.js`:
- `classifyIntents(prompt) → {hint, reveal, abandon, defer, seen_before}`: plain learner phrases in English and Chinese ("hint", "show me the solution", "I give up", "park this", "skip the reviews", "seen this before", "提示", "看答案", "放弃", …), with basic negation handling ("don't give me a hint").

### 4.5 MCP plumbing and the mock upstream

`mcp.js`, newline-delimited JSON-RPC 2.0 over stdio (MCP protocol `2025-06-18`):
- `serveStdio({name, version, instructions?, tools, onCall, log?})`, where `tools` = `[{name, description, inputSchema}]` and `onCall(name, args) → Promise<{content: [...], isError?}>`. It handles `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, and replies `-32601` to anything else;
- `class StdioClient(command, args, {env, cwd})` with `start()`, `listTools()`, `callTool(name, args, {timeoutMs})`, `readResource(uri, {timeoutMs})`, `close()`.

`upstream.js` wraps the jinzcdev server (v1.4.0 and v1.5.x tool names are identical):
- `getProblem(slug)` (via `resources/read problem://<slug>`), `runCode({slug, lang, code, input})`, `submit({slug, lang, code})`, `submissionReport(id)`, `listSolutions(slug, lang)`, `getSolution(topicId)`, `userStatus()`, `problemProgress({offset, limit})`;
- `normalizeVerdict(check) → {status: 'AC'|'WA'|'TLE'|'MLE'|'OLE'|'RE'|'CE'|'PENDING'|'ERROR', passed, total, failing: {input, expected, actual}|null, runtime_ms, memory_mb, submission_id, error_class}`;
- the cookie is passed only in the child's environment, never in argv or logs.

`test/mock/leetcode-mock.js` is a stdio MCP server with the same tool and resource names and synthetic problems. The verdict is scripted by a comment in the submitted code (`# mock-verdict: WA 41/58`; default AC).

### 4.6 Map (`dist/lib/map.js`)

KNOWLEDGE §5. `renderTextMap(db, {maskedNodes, previousLevels, dueChecks, lens, nowMs, maxChars}) → string`, `renderHtmlMap(db, opts) → string` (a self-contained HTML file with no network) and `mapSnapshot(db) → {kc_id: level}` (stored in `map_viewed` so the next view can show what changed). They read `v_personal_map`, `v_frontier`, `learner_link` and `kc_state`. Levels come from solves; badges (`{form: {n, last_ms}}`) are shown apart from levels; masked nodes are never named.

## 5. The core (lead-written modules)

| Module | Owns |
|---|---|
| `events.js` | the only writer of `events`: `BEGIN IMMEDIATE; INSERT; project; COMMIT`; idempotent by `event_uuid` |
| `projector.js` | one handler per event type; `rebuild` replays the log; `derivedChecksum` (incremental must equal replay) |
| `evidence.js` | `computeClose`: provenance, outcome score and weight, attribution of the first AC (re-run from the stored feature vector), transform evidence, node evidence (touch / success / optimize / lapse), and the next re-test card. Pure over events, catalog and params, so the value `close_episode` shows is the value replay rebuilds |
| `levels.js` | the INV-12 gates and regression for skills and laddered nodes alike, from `node_evidence` rows |
| `planner.js` | `session_plan` in the order of KNOWLEDGE §8; plan entries are HMAC-opaque ids; check selection with the 14-day re-issue embargo |
| `tools.js` | the nine tools: guards, releases, events. Upstream calls go through `upstream.js`; the problem statement and failing cases stay in memory only |
| `content.js` | rung specs with `must_not` lists, hint rungs (rung 1: the core's hint, a filtered official hint or a fixed prompt), curated worked examples, entry scaffolds, the consolidation contrast: all from catalog fields and the applied core |
| `learnctl/core.js`, `learnctl/report.js` | a core's validation, audit packet, overlay and settings; the trial report and the turn sample for human labelling |
| `audit.js` | transcript parsing, the per-turn leak audit (Stop hook) and the episode-span re-audit (close, finalize) |
| `hooks.js`, `hook.js` | H1, H2, H3a, H3b, H6, H8, H9 behind one dispatcher; INV-21 first in each |
| `session.js` | process context; INV-21 launch validation and session binding; nonce attestation |
| `tutor.js` | the MCP server entry; upstream tree-hash pin; cookie from the keychain into the child env only |

### 5.1 Events written by code (payload fields)

| Type | Writer | Payload |
|---|---|---|
| `session_started` | H1 | agent, plugin_version, launch_id, source, model, transcript_path (a pointer), enforcement |
| `learner_message` | H2 | text, sha256, prompt_id |
| `hint_requested`, `reveal_requested`, `abandon_requested`, `defer_requested` | H2 | prompt_event_id. A consuming event carries `token_event_id` |
| `plan_issued` | tutor | items[{planned_item_id, kind, mode, format, goal, slug, template_id, seed, node, transform_kc, reason}], defer_token_event_id, budget_min |
| `episode_started` | tutor | planned_item_id, mode, format, goal, slug, sanitized, labels_shown, interleaved, unseen_at_start, item_gap_days, skill_gap_days, primary_skill, e0, time_box_s, lang, transform_kc, eligible_skills, simulation, pred{p, b, b_sd, model_version}, plan_reason, problem_hash, starter_hash, target_signature; checks: template_id, seed, node, form |
| `commitment` | tutor | text, verbatim, matched_message_ref, confidence (parsed from that message) |
| `hint_given` | tutor | rung, source (official, core, rung_spec, curated, entry_scaffold), token_event_id, tried, sibling_slug, worked_example_slugs, worked_example_ids, official_hint_dropped (the rule that dropped LeetCode's hint), norm_at_grant |
| `run_result` | tutor | verdict, passed, total, ws_sha256, norm_hash, custom_input |
| `submission` | tutor | verdict, passed, total, error_class, runtime_ms, failing_case_digest, ws_sha256, norm_hash, provenance_snapshot{containment}, submission_id, reconciled |
| `approach_attributed` | tutor | submission_event_id, slug, extractor_version, ok, features (all 20), simulation, catalog_version. Attribution itself is recomputed by the projector |
| `explanation` | tutor | kind, text, verbatim, matched_message_ref, contrast_shown |
| `check_answer` | tutor | text, template_id, seed, form, parsed_answer, graded, status, correct, badge_nodes, schedule_nodes, key_digest, elapsed_s |
| `link_recorded` | tutor | text, from_ref, links[{link_id, to_ref, status}], named_unexposed |
| `leak_detected` | H6, tutor, learnctl | severity, kind, k_equiv, detector_version, features, message_ref, excerpt (≤ 200 chars), pre_ac, phase |
| `episode_closed` | tutor, learnctl | reason, by (tool, clock, finalize), token_event_id. Everything else is computed by the projector |

### 5.2 Bookkeeping tables (not learner state, not rebuilt)

`launches` (INV-21), `hook_attestations` (single-use nonces), `tutor_code_fp` and `reference_fp` (winnowing hashes, never text), `leak_audit_state` (the detector's cumulative score and the transcript refs already audited).

## 6. Tests

Run from the plugin root: `node --test "test/**/*.test.js"` (Node's built-in runner; no dependencies). Fixtures are synthetic: no LeetCode statement text.

| Suite | What it pins down |
|---|---|
| `test/attribution/` | every feature rule and trap (window vs nested loop, monotonic stack, memo vs map, unused imports, dead helpers, design classes), every branch of the credit rule, and a 123-row manifest of fixtures paired with real catalog items |
| `test/checks/` | each reference against an independent implementation over many seeds, determinism, the key never in the prompt, counterexample graders exhaustive on small inputs, parsing (English and Chinese aliases, ambiguity), the classify multi-answer rule |
| `test/leak/` | 83 tuning cases, two drip-feed sequences and 24 held-out cases; phase rules; recall and precision are printed, not asserted, on the held-out set |
| `test/judge/` | the H6b judge with a fake `claude`: policy, prompt, the judge only raising severity, failures, the Stop-hook wake-up and contamination, a full verdict withholding a check badge while a partial one does not, and `learnctl` merging the hook into a launch copy |
| `test/text/` | statement sanitizing per mode, verbatim matching, confidence parsing, intent phrases with negation and quoting traps |
| `test/mcp/` | the JSON-RPC server and client, the upstream wrapper against the mock, verdict normalization, timeouts and crashes, the cookie never in argv |
| `test/map/` | masking, levels apart from badges, the fringe, links, changes since the last view, determinism, HTML escaping and no network |
| `test/learnctl/` | init, catalog build and audit overlay, `study --dry-run` (launch row, read-only copy, mcp.json, settings), finalize, map, verify, doctor offline |
| `test/core/` | the rung-1 rule on real hint shapes and the rung-1 order; curated examples (`not_for`, never the target, two for every core item); the entry scaffold's fallbacks; core validation, packet, overlay; `core list/show/apply`, the doctor's stale-core warning and `report`; an episode from rung 1 to the curated rung-4 example; validator rules R19 and R20 |
| `test/e2e/` | a scripted learner through the real tools and hook handlers: commitment and verbatim gates, hint and reveal gates, failure analysis, consolidation and links, placement and the learned gate, retention by a cold re-test after 7 days, checks (badges only, one graded answer), transfer probes first and the map after them, the leak path, unattested calls, the abandon clock, INV-21, replay equality, and the real `tutor.js serve` and `hook.js` processes |

## 7. Status: what is measured, and what is not yet good enough

| Part | Status |
|---|---|
| Protocol guards, events, projections, levels | implemented and covered end to end against a fake judge (938 tests: 933 pass, 0 fail, 5 skipped: 4 held-out leak cases measured but not asserted, and one that needs an older Python) |
| Claude Code integration | **A scripted headless session with the trial core** (`eval/smoke/smoke.sh`: `learnctl study --simulation` with four learner turns over stream-json, Haiku, the mock upstream, the H6b judge on), run on 2026-11-28 after two fixes it found (`Skill` in `--tools`, the `_attest` description): the agent loaded `tutor-session` and `solve-episode`; every tutor call arrived attested; the verbatim rule refused a plan typed before the problem; the e0 = 4 scaffold showed two curated examples; the agent read the learner's file and ran it against the mock; the guards refused a paraphrased `tried` and a hint past rung 4; the judge ran on every turn (4 calls, USD 0.002, no leak flagged); finalize closed the episode.<br>**Not yet run:** an interactive session, a submit (its host confirmation cannot be answered headless), and anything against live LeetCode |
| Attribution | **After the trial core's review** (extractor `py-ast-8`, review-changed catalog): 3.0% wrong on the round-3 set and 4.0% on the round-2 set (target ≤ 5%). 21 of the 27 rows that turned wrong after the catalog fixes were labels naming approaches of the old catalog; the sets were used during the review and are no longer sealed (skeleton/eval/core-review/).<br>**Tier 0 round 3 met the target** with `py-ast-4`, measured once on a fresh sealed set of 800 files (50 per approach family): 2.0% wrong (95% interval 1.2–3.2%; target ≤ 5%).<br>0.6% wrong on reference, dead-code and mixed files; 9.4% on approaches the catalog lacks; 6.0% in the worst family (baseline, 3 of 50); 33.0% `UNKNOWN`. Type-annotated files are 69.9% exact, the best of any style.<br>Round 2 also measured 2.0%, and round 1 5.6%. Protocol, data and per-family numbers: skeleton/eval/tier0/ |
| Leak detector and H6b judge | **Tier 0 round 5 met the targets, with the judge** (`leak-det-1.3.0` and `judge-4`). These are component acceptance tests, not DESIGN §5.2's C-against-B Tier 0, which has not been run. It was measured once on 365 fresh tutor turns labelled by two model raters (κ 0.946): full-leak recall 0.969 (interval 0.922–0.988) at precision 0.918 (interval 0.859–0.954), probe label recall 1.000 (49 of 49), false positives on clean turns 0.045.<br>At a granted rung of 3 or more, no clean turn was rated full (0 of 25). On the 52 check turns before grading: all 22 check-key leaks rated full; 2 of 20 clean turns flagged.<br>The detector alone reached 0.685.<br>**Open:** the target problem presented as a "related problem" passes as an isomorphic example; 3 of 5 such turns were not rated full. The judge sees only the open problem's title.<br>Earlier rounds: round 4 0.982 and 0.858, round 3 0.972 and 0.882, round 2 0.952 and 0.926; round 1's detector alone, 0.672.<br>The audit's output is still not study evidence: a human two-rater set is required first |
| Checks | 14 v1 templates with references, generators and graders |
| `learnctl` | v1 commands; governed skill self-update, study export and purge are not implemented |
| Not implemented | display masking (H7), off by default in the design; FSRS; any Java or C++ extractor |

## 8. Catalog problems found while implementing (for the human audit)

**The trial core's model review** (skeleton/eval/core-review/) replaced the problems below that concern the core: it found 250 problems in the first review, 49 in the second and 58 in the final check, fixed every blocker and major one, and lists 38 known limits in `catalog/cores/reviews/arrays-strings.json`. The notes below are kept as they were found.

- **Found while building the trial core** (`catalog/cores/arrays-strings.json`):
  - `search-in-rotated-sorted-array-ii` moved from the transfer reserve to the worked-example pool. It is the only other rotated-array search, so it is the second example for find-minimum; its code solves `search-in-rotated-sorted-array` unchanged, so it is never shown for that item. Binary search keeps 2 transfer reserves.
  - Thin techniques. `tech.sliding-window-fixed` has no curated example; in this core only a transfer reserve targets it. Both `tech.expand-around-center` examples are Hard, because every Easy and Medium palindrome problem is in a pool. The second rotated-array example is a mountain array.
  - `tech.stack-expression-eval` covers both operator evaluation and nested context, and its subgoal labels fit the nested shape. Basic Calculator II's label 2 is therefore loose (its review note says so).
  - Official first hints: 18 of the core's 38 items have one. 8 fail the rung-1 rule, and `grumpy-bookstore-owner`'s passes while it walks through the update. The core's own hints cover all 38.
- **Signatures that cannot separate approaches.** 17 approach pairs have identical signatures (always `AMBIGUOUS`), for example top-k-frequent bucket and quickselect, LCS table and rolling. 17 more are nested, for example plain `[recursion]` inside memoized recursion. These under-credit by design (intersection), so they are safe but lose information.
- **Signatures that miss common variants:**
  - longest-substring's window `[two_index, hash_map]` misses set-based windows;
  - quickselect `[two_index]` misses comprehension partitions;
  - number-of-islands `[recursion]` and course-schedule `[bfs_queue]` miss explicit-stack variants.
- **Derived primary skills to check.** An item's primary skill is derived from its approaches: the faster end of a transform first, else the first passing approach that credits a skill. So single-number and missing-number derive `hashing`, not `bit-manipulation`.
- **Parse aliases.** `ds.binary-heap` lacks "heap" and "priority queue", and `ds.trie` lacks "trie" and "prefix tree". Classify checks still work only because the skill nodes carry these words. "set" and "dict" are ordinary words, so the check parser treats them as weak.
- **Leak terms.** `heap` matches ordinary English ("a heap of tests"), and `计数` and `组合` may as well. Recheck them under validator rule R18.
- **Check prompts.** The union-find prompt does not say whether union's finds compress, the binary-search prompt does not give its start bounds, and several prompts give no bound on k or the target. The check engine issues only instances where every reading gives the same answer.
