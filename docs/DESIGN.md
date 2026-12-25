# leetcode-learn — design spec

A LeetCode tutoring plugin for Claude Code (v1; a Codex port is designed but deferred), built on the LeetCode MCP server, plus an outer harness (`learnctl`) that reloads it, rewrites its skills under governance, and keeps learner state across sessions.

This document is the synthesis. It condenses nine working papers, which are not published. Numbers such as "01 §4.2" in this document name the paper a statement came from:

| Paper | Covers |
|---|---|
| 01 feasibility | What the LeetCode MCP exposes, packaging, proxy decision, tutor tool interface |
| 02 learning-experience protocol | Learning-science evidence, the formal protocol, draft skills |
| 03 learner state and mastery (the schema that ships is [schema.sql](../server/schema.sql)) | Evidence model, estimators, mastery ladder, planner, storage |
| 04 hooks and harness (the hooks that ship are in [hooks.json](../hooks/hooks.json)) | Hook layer, leak detector, `learnctl`, self-update, portability |
| 05 evaluation plan | A/B/C evaluation |
| 06 prior art | Prior-art report |
| 07 red team | Adversarial review of this spec (all findings addressed in §7.2) |
| 08 knowledge-base prior art | Knowledge-structure prior art for [KNOWLEDGE.md](KNOWLEDGE.md) |
| 09 knowledge kinds | Evidence for activities by knowledge kind, for [KNOWLEDGE.md](KNOWLEDGE.md) |

Concrete files (plugin manifests, hooks, tool schemas, SQLite schema, skills, the knowledge-graph catalog) are in [this repository](../README.md). The harness config, the arm-B baseline and the evaluation data are not published.

> **Revision, 2026-11-20 (scope and knowledge base).** Two decisions postdate the first version of this spec.
> 1. **v1 targets Claude Code only.** Codex is a designed but deferred port; its files are not published. Wherever this document compares hosts, the Codex column describes that port.
> 2. **The knowledge base is specified in [KNOWLEDGE.md](KNOWLEDGE.md).** It adds:
>    - a curated, typed, domain-only knowledge graph (eight kinds of knowledge beyond the 25 skills);
>    - alternative approaches per item, with code-attributed credit;
>    - code-graded checks (trace, cost, classify, counterexample);
>    - the learner's personal map: levels computed from evidence, plus links the learner states from memory;
>    - INV-21 (inert outside `learnctl` and learn mode).
>
> Where the two documents differ on the catalog, evidence forms, the map, the session order or component counts, KNOWLEDGE.md wins. KNOWLEDGE.md was itself red-teamed; its §15 lists the fixes. The implementation's own decisions are in [IMPLEMENTATION.md §1](IMPLEMENTATION.md): plain JavaScript instead of TypeScript, the tutor registered by the per-launch MCP config in strict mode (`learnctl study`) and by the plugin's `.mcp.json` in learn mode (§3.6.1), `ask` kept on submit and reveal, and strict sessions isolated from the user's own settings and plugins. Where the two differ, IMPLEMENTATION.md wins.

---

## 0. Summary

1. **Feasibility (§1): yes, with conditions, on Claude Code and Codex. v1 ships on Claude Code only ([KNOWLEDGE.md §11](KNOWLEDGE.md)).**
   - jinzcdev/leetcode-mcp-server (v1.5.1, MIT) provides what the learning loop needs: authenticated run/submit, judge verdicts with the failing case, and the learner's history.
   - It also exposes every way to leak an answer, so it runs **pinned and vendored as a child of a small `tutor` MCP proxy**, and the agent never sees it.
   - The binding conditions: switch off direct LeetCode servers in learner sessions (two were configured on the machine this was designed on, each with a plaintext session cookie), keep traffic learner-initiated and low-rate (ToS), never assist in live contests, and accept that leakage in the model's prose can be **audited, not prevented**.
   - doggybee's server is unusable: no auth, so no judge evidence.
2. **"Learning experience" (§2)** is defined as a protocol tuple ⟨S, Q, M, G, I, E, Π, σ, V⟩. Episodes are runs of a state machine with **20 invariants**, plus INV-21 (the harness is inert outside `learnctl` and learn mode), each tagged HARD (refused in code), AUDITED (detected, then folded into provenance) or SOFT (skill text).
   - **Value** is independent, delayed (≥ 7 days), unlabelled transfer success per learner-minute. In-session success, explanation fluency and satisfaction are explicitly *not* value.
   - The protocol keeps **13 evidence-backed mechanisms**, plus ICAP as a labelled heuristic, and drops 16 candidates, among them learning styles, fluency-as-evidence and unbounded productive failure.
   - Diagnosis selects an entry scaffold in code (rule R-PSI, reconciling productive failure with worked examples). Help is a six-rung ladder, learner-initiated and one rung at a time. After a failed submit the failing input is withheld until the learner predicts the cause.
3. **Architecture (§3):**
   - 1 MCP proxy with 10 tools;
   - 6 learner-facing skills (`check-episode` was added with the knowledge base) plus 4 commands that the learner types (`learn`, `report`, `map`, `doctor`) and 1 harness-only skill, which is not published;
   - 8 hook handlers, one of which (the model judge H6b) can be turned off, plus 2 that only learn mode uses (§3.6.1: the tool gate and the confidence buttons). 1 more optional one (H7) is designed but not implemented;
   - **no write, shell, web or sub-agent tools for the agent in learner sessions** (capability removal);
   - 1 append-only event log in SQLite as the only learner memory;
   - a daemonless harness, `learnctl`.
   - **0 runtime subagents.** One curated, domain-only knowledge graph that code reads ([KNOWLEDGE.md](KNOWLEDGE.md)); no model-written graph, and no edge ever moves evidence.
   - Hooks fail open but are *attested*: unattested evidence never counts. A broken hook can't inflate mastery, and it never strands the learner.
4. **What the harness buys over a good prompt (constraint 1):**
   - (1) the learner provably produces the evidence: verbatim file submission, and learner text matched to hook-captured prompts;
   - (2) mastery is computed by code from judge verdicts with provenance. Model-authored text can raise it **only by evading the leak audit**, and the audit's recall is measured;
   - (3) due re-tests and unlabelled transfer probes are scheduled and placed by code across sessions.

   Everything else is skill text that arm B gets verbatim.
5. **Mastery (§3.5):** evidence-centered design.
   - In v1, item targeting uses the LeetCode difficulty label and the ladder level. A Glicko-form Rasch ability (per-skill offsets, zerotrac difficulties) runs in shadow mode until it beats the label on pooled data.
   - A simple spaced re-test schedule.
   - A ladder (learned → retained → transferable) gated on delay and novelty: two unseen, unlabelled solves on different days for "transferable".
   - A `fragile` flag for confidence running ahead of performance.
   - The model is falsifiable, with pre-registered tests.
6. **Self-update (§3.7)** rewrites skills only to repair *protocol-fidelity* defects, under lint, regression, canary and hash-protected blocks. Single-learner data cannot show that a rewrite teaches better, so outcomes may block a change but never justify one. Skills are frozen during studies.
7. **Evaluation (§5):**
   - **Tier 0** (no humans): C must cut the rate of *audited* violations (leaks, over-credited mastery) to ≤ half of B's under adversarial simulated learners, or the project stops and ships B. B gets the same curated teaching content as C.
   - **Tier 1:** instrument calibration and a pilot.
   - **Tier 2:** a pre-registered RCT, A:B:C = 1:2:2, ≈ 613 enrolled. The primary outcome is the unassisted score on custom, non-public problems **7 days after** the immediate posttest, by ANCOVA. The smallest effect of interest is d = 0.25 *over B*, with an equivalence test and cost per unit of gain, including the harness's own tokens.
   - **Inconclusive means ship B.**
8. **Prior art (§6):** the pieces exist separately, and nobody has the integration or a C-vs-B evaluation. LearnHarness is, by its own docs, not a mastery model, judges code with LLM-written tests, and has no outcome evidence.
9. **Biggest open risks (§7):**
   - whether C's process advantages translate into learning at all (Bastani's guardrails mitigated harm rather than adding gains);
   - friction displacing engagement (Liu; Nie);
   - leak-detector recall;
   - live-contest detection;
   - the size of a study powered to beat a strong baseline.

---

## 1. Feasibility: can the LeetCode MCP be turned into a plugin?

**Verdict: yes, with conditions, on both Claude Code and Codex (Codex somewhat weaker). The condition that matters most: the learner's agent must never see the upstream server.** jinzcdev's server exposes everything the learning loop needs. It also exposes every way to leak an answer. So it runs as a pinned child process behind a small `tutor` MCP server that allowlists, sanitizes and logs every call. The full evidence is in paper 01, which is not published.

### 1.1 What the server exposes

jinzcdev/leetcode-mcp-server v1.5.1 (`2eb3c79`, MIT, maintained). Both LeetCode servers installed on the machine this was designed on are v1.4.0 builds of the same code. `run_code` and `submit_solution` arrived in PR #11 and first shipped in v1.3.0. npm lagged `main` by three months (issue #15), which is the reason to pin a vendored build rather than `npx …@latest`.

| User's category | Tools / resources | Auth | Use in this design | Leak surface |
|---|---|---|---|---|
| Problem retrieval | `get_problem`, `search_problems`, `get_daily_challenge`; resource `problem://{slug}` (full object, including `isPaidOnly`, `stats` and all code snippets) | no | presentation; catalog metadata; premium check | `topicTags`, `similarQuestions`, `hints`, leaky titles, "Follow-up" paragraphs |
| Solutions | `list_problem_solutions` (its `summary` usually states the approach), `get_problem_solution`; resource `solution://{topicId}` | no | guarded bottom-out reveal only | complete solutions |
| Run / submit | `run_code`, `submit_solution`: POST `interpret_solution/` or `submit/`, then poll `/check/` | session cookie (CSRF token fetched anonymously at startup) | **ground-truth verdicts**, the core evidence | – |
| Submissions | `get_all_submissions`, `get_problem_submission_report` (includes source code and failing case), `get_recent_(ac_)submissions` | mixed | reconcile timed-out submits; history import | returns old accepted code, which would leak retrieval items |
| User progress | `get_user_status`, `get_problem_progress`, `get_user_profile` | mixed | cold-start prior; prior-exposure exclusion for "unseen" items; old problems to practise or redo | – |
| Contest data | `get_user_contest_ranking` (rating, history) | no | prior for ability θ | no contest-schedule tool, so live-contest detection is heuristic |
| Problem lists (v1.5) | 7 tools, mostly writes | yes | none | write access to the account |
| Notes (CN only) | 4 tools | yes | none | – |

**What the judge gives the mastery model** (raw `/check/` passthrough; field set confirmed against `clearloop/leetcode-cli` fixtures): verdict code (AC, WA, TLE, MLE, RE, CE), passed/total, failing input with expected and actual output on WA, compile and runtime error text, and runtime and memory percentiles on AC. **What it cannot give:** who wrote the code, or which concept a wrong answer reflects. The first must come from the tutor's own events (§3.4). The second may only be stored as an expiring, unverified hypothesis (§3.5).

### 1.2 Decision: proxy

| Criterion | Sidecar (both servers visible, upstream gated by hooks or config) | **Proxy** (tutor runs upstream as a child; agent sees only tutor) | Library (tutor imports upstream code) |
|---|---|---|---|
| Gating on Codex | weak: Codex `PreToolUse` hooks fail open on error or timeout and have no `ask` | **guards live in tutor code; identical on both hosts** | same as proxy |
| Sanitizing problem text | impossible on Codex (`updatedMCPToolOutput` "parsed but not supported yet") | **one place, in tutor code** | one place |
| Hidden leak paths | `solution://` and `problem://` resources stay reachable through resource tools and @-mentions; new upstream write tools appear on upgrade | none: the child is not exposed | none |
| One place to compute provenance | no: the agent can call upstream `submit_solution` with any code | **yes**: `run` and `submit` read the learner's file verbatim and take no code argument | yes |
| Maintenance | per-host config that must track upstream | depends only on a public MCP contract; vendored and checksummed; contract tests on upgrade | we would maintain LeetCode's undocumented run/submit protocol ourselves |

Prior art supports this. `SPerekrestova/interactive-leetcode-mcp`, a derivative of jinzcdev's code, gates solution tools inside the server ("enforced here, not in prompts"). Its gate can be bypassed because the hint level rises on every call with no precondition, and its level-2 hint prints the topic tags. Our tutor closes both holes (§3.2).

### 1.3 Conditions, ranked

1. **Direct LeetCode servers must be off in learner sessions.** The machine this was designed on had two (`leetcode`, `LeetCode`), configured at user level for Claude Code and Codex, each with a **literal `LEETCODE_SESSION` cookie in a plaintext config file**. Left on, they bypass every gate. `learnctl study` launches Claude Code with `--strict-mcp-config` and Codex with its own `CODEX_HOME`, so neither loads them. A plain `claude --resume` outside `learnctl` would load them again. `learnctl init` therefore lists such servers by name; it never changes the Claude Code configuration, so disabling them is up to the user. A fail-closed `PreToolUse` hook denies `*__get_problem_solution|submit_solution|…` from any server as a second layer.
2. **The cookie moves to the system's credential store.** The tutor reads it before upstream calls and passes it only into the upstream child's environment. It is never in the agent's environment, in plugin files or in logs.
3. **Practice only.** LeetCode's contest rule (updated Sept 2024) prohibits code-generation tools during contests. `start_episode` refuses items it cannot confirm are in the public problem set (`CONTEST_LOCK`). That check is heuristic (§7), so a protected skill rule also refuses help on a pasted statement that may come from a running contest.
4. **Learner-initiated, low-rate traffic.** LeetCode's ToS forbids crawling and "any process that operates while you are not logged into the platform". So: a tutor-side rate limit (≤ 1 judge call / 5 s, ≤ 30 submits / hour), metadata fetched lazily one item at a time, an item bank curated offline, and no background LeetCode calls from the scheduler.
5. **Pinned, vendored upstream** with a checksum checked at tutor startup. No `npx`, no `@latest`.
6. **Leakage in the model's prose can be detected, not prevented** (AUDITED, §2 and §3.4). The model has memorized most LeetCode solutions, so no tool gate can stop it from writing one.

### 1.4 Upstream reliability the tutor must absorb

| Issue (evidence in 01 §4.2) | Tutor handling |
|---|---|
| Authenticated tools register only if the anonymous CSRF fetch at startup succeeds; otherwise run/submit silently vanish for the life of the process | check `tools/list` after connecting; restart the child with backoff; report `UPSTREAM_AUTH_UNAVAILABLE` |
| Expired cookie: tools still register, calls fail mid-episode | map to `AUTH_EXPIRED` (an event, not a verdict); `learnctl doctor` and the first call of each session check `isSignedIn` |
| Errors come back as normal content, without `isError` | parse every result; an `error` key is a failure |
| 429 backoff exists only while polling | tutor-side limiter; never auto-retry `submit` (not idempotent) |
| Poll timeout loses the verdict, though the submission exists | record `PENDING`; reconcile later via `get_problem_submission_report(id)` |
| `pino` logs on stdout inside the stdio JSON-RPC stream | the proxy's client ignores non-JSON lines (to be tested) |
| No premium flag from `get_problem`/`search_problems` | read `problem://{slug}` (`isPaidOnly`); premium problems also return `content: null` |
| Only 3 snippet languages from `get_problem` | take the snippet from `problem://{slug}` |

### 1.5 Host differences

v1 ships on Claude Code only. The Codex column describes the deferred port.

| | Claude Code | Codex |
|---|---|---|
| Bundling | plugin with `.claude-plugin/plugin.json`, `skills/`, `hooks/hooks.json`, `.mcp.json` | plugin (`.codex-plugin/plugin.json`) for skills; tutor registered in `config.toml` by `learnctl` (`tool_timeout_sec` must be raised from 60 to ~180 because submit polls up to 90 s) |
| Hooks | 33 events; `onFailure: "block"` for fail-closed gates; `updatedInput`; `MessageDisplay` (display-only rewrite) | 14 events; `PreToolUse` fails open, no `ask`, no output rewrite; hooks must be trusted by hash, again after script changes |
| Learner confirms each real submit | `ask` permission rule on `tutor__submit` | `tools.submit.approval_mode = "prompt"` |
| Tool names | `mcp__plugin_leetcode-learn_tutor__<tool>`, or `mcp__tutor__<tool>` under `--strict-mcp-config` | `mcp__tutor__<tool>` |
| Reload | `/reload-plugins` (typed by the user), or relaunch | restart or `codex resume <id>` |

**doggybee/mcp-server-leetcode** cannot serve as primary or fallback. It has no auth, so no run, submit, progress or solutions, and its repo has been dormant since April 2025. Its only extras are a `paidOnly` field and a contest-details query, and the tutor gets the first from `problem://`.

---

## 2. What a "learning experience" is: the enforceable protocol

Specified before any implementation, as the project brief required. The evidence review behind it (paper 02) is not published. Its citations were checked against primary sources unless marked `[UNVERIFIED]`.

### 2.1 Definition

> **A learning experience is a sequence of sessions. A session is an ordered sequence of episodes chosen by a session policy σ from the learner's evidence-derived state. An episode is a run of the state machine M in which (a) every HARD invariant holds by construction, because a violating action is refused; (b) every AUDITED invariant is checked by a detector whose verdict is logged and folded into provenance; and (c) the learner's state changes only through admissible evidence. The objective is to maximize value V (§2.2) per unit of learner time.**

Compactly, **LX = ⟨S, Q, M, G, I, E, Π, σ, V⟩**:

| Symbol | Meaning |
|---|---|
| S | skills (patterns) |
| Q | the item→skill table |
| M | the episode state machine |
| G | guards |
| I | invariants |
| E | the event schema |
| Π | the provenance function |
| σ | the session policy |
| V | the value function |

Everything a model writes lies outside this tuple except as *data* in E. That is the formal sense in which a knowledge graph is not a mastery model (constraint 2).

Key terms:

| Term | Meaning |
|---|---|
| Episode | ⟨learner, item, mode, form, entry scaffold e₀, time box τ, phase, k_granted, k_leak⟩ plus its events. At most one open per learner |
| Mode | `diagnostic` (measure, never teach), `acquisition` (learn), `retrieval` (re-test a practised item after a delay), `transfer` (an unseen, unlabelled item of a practised skill) |
| Phase | PRESENTED, ATTEMPTING, FAILURE_ANALYSIS, CONSOLIDATING, REVEALED, CLOSED, ABANDONED. The hint level is a variable, not a phase |
| Learner-voice record | a `learner_message` written by the `UserPromptSubmit` hook from the human's raw prompt before the model acts. Every learner-attributed field (plan, confidence, prediction, explanation, hint or reveal request) must trace to one |
| Guard | a deterministic predicate over the event log and the clock, evaluated by the tutor or a hook before an action. A denial is logged as `guard_denied` |
| Admissible evidence | judge verdicts on the learner's file, with provenance, timing, mode and delay. **Inadmissible:** anything the agent writes, agent assessments, and learner explanations. These may steer scaffolding and raise flags, never mastery |

How the user's five required elements map onto the protocol:

| Element | Where it lives |
|---|---|
| Diagnosis | `diagnostic` mode: a 3-minute first-step probe plus an unhelped attempt, at cold start and just before a new skill. Within an episode: the committed plan, and the sentence quoted with every hint request |
| Teaching and understanding | an entry scaffold chosen by diagnosed level (rule R-PSI); the hint ladder; failure analysis with prediction before reveal; consolidation with self-explanation and contrast |
| Memorization and retention | `retrieval` mode on a spaced schedule. A cold re-solve is the evidence; an approach recall only adjusts scheduling |
| Transfer | `transfer` mode: unseen, unlabelled, interleaved items; cue and contrast questions in consolidation |
| Metacognition | confidence before every outcome; predicted-vs-actual feedback; the `fragile` flag; and the rule that explanations are never mastery evidence |

### 2.2 What counts as value

For a practised skill s:
- **Retention** R(s, 7) = 1 if the learner achieves an independent success on a cold re-solve of an item of s practised at least 7 days earlier.
- **Transfer** T(s, 7) = 1 if the learner achieves an independent success on an *unseen* item of s, presented sanitized and interleaved, at least 7 days after last practising s.
- **Value** V is the mean of T(s, 7) over practised skills (primary), with R(s, 7) and a pre/post gain on held-out isomorphs as secondaries, each divided by cost: learner minutes, tokens and interactions.

The tutor computes R and T in-product, by code, for scheduling and feedback. The evaluation (§5) measures the same constructs outside the product, identically for all arms.

**Not value:** in-session AC rate, AC with hints, problem count, the fluency of the learner's explanations, satisfaction or perceived learning. Each can move *opposite* to learning:
- performance during training is an unreliable index of learning (Soderstrom & Bjork 2015);
- instructor fluency raises judged learning without raising learning (Carpenter et al. 2013);
- active learning raised learning while *lowering* the feeling of learning (Deslauriers et al. 2019);
- a highly rated LLM tutor produced no short-term gain over reading (Schmucker et al. 2024, Ruffle&Riley);
- unguarded GPT access raised practice scores 48% and lowered exam scores 17% (Bastani et al. 2025).

### 2.3 Invariants

Each invariant names its enforcement class (HARD, AUDITED or SOFT), the mechanism that enforces it, and the evidence it emits. Classes are as on Claude Code; §3.8 lists what degrades on Codex.

| ID | Invariant | Class → enforcer | Emits |
|---|---|---|---|
| INV-01 | **Commitment before running.** No run and no submit before the learner's plan is recorded. Help needs no plan: a request for a hint or the solution stands in its place and is recorded as such. The tutor still asks for a plan first, but does not insist. The confidence is asked once and never blocks | HARD → tutor guards | `commitment` (with `by: request`) |
| INV-02 | **Learner voice.** Learner-attributed text must match a hook-captured `learner_message` | HARD against the model → `UserPromptSubmit` capture + tutor match, with no `Agent` or scheduling tools that could inject prompts. A learner who pastes model text satisfies it; the leak audit already covered that text | `learner_message`, `guard_denied` |
| INV-03 | **Learner authorship.** The agent never writes in the workspace or the event store | HARD → no write or shell tools (Claude Code allowlist; Codex read-only sandbox). Code the learner copies from chat is caught by copy-from-tutor fingerprints (AUDITED) | `submission{provenance_snapshot}` |
| INV-04 | **Verbatim submission.** `run`/`submit` send the file bytes; neither accepts code; upstream tools are unreachable | HARD → tool signatures + proxy | `submission{code_hash}` |
| INV-05 | **Graded, learner-initiated help.** One hint per learner request, in any wording, with no wait and no limit. The tutor quotes the learner's whole sentence (`asked`); each message buys one hint. In a diagnostic, asking for help ends the check (INV-19) | HARD for the quote → tutor guard; what the sentence means is the model's reading (SOFT) | `hint_given{asked}` |
| INV-06 | **Rung conformity.** Before AC, no technique name before L2, no stepwise algorithm before L3, no solution code before L5, and nothing above L0 unasked | AUDITED → `Stop` leak detector raises k_leak; SOFT → skill text and the per-turn rung spec | `leak_detected{severity, k_equiv}` |
| INV-07 | **The solution on request.** L5 only if the learner asked (quoted as `asked`) ∧ the learner confirmed; but then always, after one short question at most, and nobody has to ask twice. The question is what they would try. It is asked only when the request came with the problem and nothing they tried came with it; any reply settles it, and so does an earlier unfinished attempt on the problem or, outside a due re-test, a solve of it here at any time. A request stands from the message that opened the problem until it is met. In a placement check it ends the check first (INV-19); in a short check it brings the answer, stored as a wrong one. Before Accepted, provenance becomes `assisted`, however the episode then ends, and a re-solve is scheduled. After Accepted it changes nothing on this solve. Showing it again asks and records nothing | HARD → quote guard (in the hook too, so the box opens only for a call that will work) + host confirmation, which names the problem unless the mode hides its title; whether a later message took the request back is SOFT | `reveal{asked}` |
| INV-08 | **Predict before reveal on failure.** After a non-AC verdict, the failing input and expected output are withheld until the learner records a predicted cause | HARD → `submit` withholds; `record(failure_prediction)` releases | `explanation{failure_prediction}` |
| INV-09 | **Label hygiene.** In diagnostic, retrieval and transfer episodes, no tags, similar questions, official hints, "Follow-up" notes or technique-bearing titles appear in any channel: tool arguments, results, hook context or file paths | HARD → sanitizer, opaque handles, proxy | `episode_started{sanitized}` |
| INV-10 | **Consolidation before "solved".** An acquisition AC closes as `solved` only after a self-explanation. The contrast approach is released only after it. Skipping is allowed, and is labelled `solved_unconsolidated` | HARD (presence and order); quality AUDITED, non-evidence | `explanation{kind}` |
| INV-11 | **Mastery from evidence only.** No text (learner explanation, agent summary, agent assessment) can raise mastery | HARD → projector reads only judge-backed events | `episode_closed` |
| INV-12 | **Value gates.** `retained` needs an independent, timed, sanitized cold re-solve ≥ 7 days after last seeing the item. `transferable` needs that and ≥ 2 other successes on unseen, unlabelled, interleaved items on ≥ 2 days, in whatever order the two came | HARD → projector | – |
| INV-13 | **Confidence before outcome.** Recorded before every verdict; predicted-vs-actual returned at close | HARD → guards, close output | `commitment`, `episode_closed{calibration}` |
| INV-14 | **Session order.** The open episode first; then transfer probes (no same-skill content before them); then due re-tests, interleaved; acquisition only after due items or an explicit deferral (a hook-written `defer_requested` token) | HARD → `session_plan` + `start_episode` guard | `guard_denied` |
| INV-15 | **Availability and ethics.** No premium items the learner can't open, no live-contest items, never agent code submitted as the learner's | HARD → tutor | `guard_denied` |
| INV-16 | **No overrides in chat; enforcement status.** Parameters change only through `learnctl`. A session missing required hooks is `degraded`, and its evidence is `unattested` | HARD → config + attestation | `settings_changed`, `session_started{enforcement}` |
| INV-17 | **Judge-grounded correctness.** Claims that code is right or wrong cite a run or submit | SOFT | – |
| INV-18 | **Time box.** At τ the agent offers to set the problem aside or show the solution (both are available before that too). At 2τ with no activity the episode is abandoned and a retry is scheduled; after a reveal it closes as `revealed`, after Accepted as `ac`. A confirmed `submit` or `reveal` for the open problem is still carried out then: the confirmation box was open, and that time is no effort (`box_ms`) | HARD → tutor clock | `episode_closed{within_box}` |
| INV-19 | **Diagnostic purity.** No teaching about the target in a diagnostic. A learner who wants a hint or the solution gets it: the check closes as set aside, and the same problem goes on as practice under a new episode, which is where the help is recorded | HARD (help is given only after the check is closed) + SOFT | `episode_closed`, `episode_started` |
| INV-20 | **Protected text.** Protected skill blocks and all block markers are immutable to self-update | HARD → linter + hash registry + H1 | `protocol_drift` |
| INV-21 | **Inert outside `learnctl` or learn mode** (§3.6.1: an in-session launch bound to the session id is the second way to be valid). Every hook first checks that `LEARN_LAUNCH_ID` names an open, unexpired launch whose plugin root equals `CLAUDE_PLUGIN_ROOT`. The launch is bound to the session on first use and re-bound only on clear, compact or fork. Otherwise the hook exits silently (after an update, the conversation that had learn mode on is told that it is off, §3.5), except that H3a still denies direct upstream tools when the variable is set but the lookup fails. Two loaded copies of the plugin are refused. Without a valid launch, the tutor (which gets the ID in its MCP env) serves only a stub `session_plan` (KNOWLEDGE.md §11) | HARD → hook dispatcher + tutor start-up + `doctor` | – |

INV-05, -07 and -08 are best read as **provenance gates**. They guarantee that help is logged and priced into provenance, not that the learner thinks hard: help is there whenever they ask, plan or not. What protects the learning is the record (help and the solution never count as solving alone) and the later re-solve.

### 2.4 Episode state machine

| From → to | Trigger | Guard | Action |
|---|---|---|---|
| ∅ → PRESENTED | `start_episode` | no open episode, or the learner named another problem (then the open one is set aside in the same transaction); item available; session order; transfer items unseen with no same-session content on the skill | sanitize per mode; **choose e₀ by R-PSI**; create the workspace file (signature only); seal the reference solution; start the clock |
| PRESENTED → ATTEMPTING | `record(plan)` | learner quote; confidence present; diagnostic and transfer: "seen this before?" answered (yes → close and re-queue) | none; an entry scaffold (e₀ > 0) waits for the first hint request |
| PRESENTED → ATTEMPTING | `request_hint` without a plan | INV-05; mode ≠ diagnostic | the request is recorded in the plan's place; return the rung spec |
| ATTEMPTING → ATTEMPTING | `run` / `request_hint` | INV-05 for hints; mode ≠ diagnostic | verbatim run / return the rung spec |
| ATTEMPTING → FAILURE_ANALYSIS | `submit`, non-AC | commitment | verdict class only; failing case withheld |
| FAILURE_ANALYSIS → ATTEMPTING | `record(failure_prediction)` | learner quote ("no idea" is valid) | release the failing case; the learner traces it before re-running |
| ATTEMPTING → CONSOLIDATING | `submit`, AC | – | record the first-AC time |
| CONSOLIDATING → CLOSED | `record(self_explanation)` …, then `close_episode(ac)` | INV-10 | compute provenance, calibration, mastery, next re-test |
| PRESENTED/ATTEMPTING/FAILURE_ANALYSIS → REVEALED → CLOSED | `reveal`, then `record(restatement)`, `close_episode(revealed)` | INV-07 | reference solution with subgoal labels; an optional rebuild (`run` works, `submit` does not) that changes no record; provenance `assisted`; re-solve in 1 day (a problem solved before keeps its dates, §3.5) |
| CONSOLIDATING → CONSOLIDATING | `reveal` | INV-07 | the solution; the solve keeps its provenance, evidence and re-test. A later attempt on the item counts it as seen |
| PRESENTED → ANSWERED (a short check) | `reveal` | INV-07 | the check's answer; stored as a wrong answer with `status: given_up` |
| any open → CLOSED/ABANDONED | park request, `SessionEnd`, or 2τ idle | – | close; schedule a retry (after Accepted: a solve, with its normal re-test) |
| (no change) | `Stop` hook, every assistant turn | the episode is open and pre-AC | leak audit → k_leak |

**Modes:**

| | Diagnostic | Acquisition | Retrieval | Transfer |
|---|---|---|---|---|
| Presentation | sanitized; title hidden | full, but tags and similar questions hidden until AC | sanitized; title hidden if it names a technique | sanitized; title always hidden |
| Help | L0 only; asking for more ends the check, and the problem goes on as practice | L0–L5 on request, with entry scaffold | on request, but L ≥ 1 forfeits the independent result | on request, but L ≥ 1 forfeits transfer credit |
| τ (heuristic) | first step 3 min; full 12 min | Easy 20 / Medium 35 / Hard 50 min | 0.6 × acquisition τ | acquisition τ |
| Consolidation | none | self-explanation, complexity, cue, contrast | complexity | complexity, plus "did you look anything up?" |
| Counts toward | entry scaffold; a judged independent AC also counts toward `learned` (placement) | acquiring, learned | retained (cold re-solve only) | transferable |

**Rule R-PSI: when to attempt first and when to study examples first.** Problem solving before instruction helps conceptual understanding and transfer: g = 0.36 over 53 studies, and higher with high-fidelity productive-failure designs (Sinha & Kapur 2021). But instruction first wins when element interactivity is high and prior knowledge is low (Ashman, Kalyuga & Sweller 2020), and worked examples help novices most (g = 0.48, Barbieri et al. 2023; expertise reversal, Kalyuga et al. 2003). The diagnosed state of the skill is the operational proxy for prior knowledge, and the tutor applies the rule **in code** at `start_episode`:

1. **No viable first step** (skill unseen, or the last first-step probe was non-viable by a code rule: the learner's verbatim plan named no lexicon term of the skill, and no diagnostic run passed a test): the commitment is a ≤ 5-minute first-step probe. Then the **L4 entry** is ready, and is given when the learner first asks for help: two subgoal-labelled worked examples of *other* items, a mapping question ("what do these two have in common?"), and only then the principle (case comparison d = .50, principle after comparison: Alfieri, Nokes-Malach & Schunn 2013).
2. **Viable first step, no independent AC yet:** attempt first (L0). If the previous episode on the skill ended in a reveal or abandonment, enter at L3 (the subgoal skeleton).
3. **At least one independent AC:** attempt first, with a shorter time box.
4. **Fading:** after an AC with no help beyond e₀, the next item starts one rung lower. After a reveal, one rung higher. A scaffolded solve is `hinted:e₀`, so it is learning, not evidence.

The rule is a synthesis, not a tested intervention, and its step sizes are tunables.

**Hint ladder.** Content comes from the curated catalog, and every rung spec carries an explicit `must_not` list:

| Rung | Content | Must not contain | Available | Provenance |
|---|---|---|---|---|
| L0 | metacognitive prompt: restate, brute force, where it wastes work, small example by hand | anything solution-specific | always; may be offered unasked | none |
| L1 | which aspect to examine: the reviewed hint, or LeetCode's own if it passes a check; else the tutor points at it from the L2 list, without naming anything | technique name, invariant, steps, code, optimal complexity | on request, after the plan | hinted:1 |
| L2 | the one technique, with its invariant, that answers their question, out of all core techniques of the passing approaches | steps, pseudocode, code, bounds, state definition | on the next request | hinted:2 |
| L3 | subgoal skeleton (subgoal labels: Margulieux et al. 2012, 2020) | code; filled-in conditions | only as opening help, on the first request | hinted:3 |
| L4 | worked examples of isomorphic, *different* problems, with "map each step" | the target's signature, variables, I/O | only as opening help, on the first request | hinted:4 |
| L4, `next_step` | one idea about the step the learner is stuck on, from the passing approaches' techniques and invariants and the official hints not served yet | code, a list of steps, an idea the material does not hold | from the third request (from the second hint after opening help), without limit | hinted:4 |
| L5 | the target solution, only via the guarded reveal | – | INV-07 | assisted |

**The opening help (any e0 above 0) waits until the learner asks for help.** Until then nothing is given, nothing counts (the episode's e0 is 0), and a solve is stored as solved alone; the first request returns it and sets e0 back to its level. A problem set aside before that keeps the level for its next attempt and for the next problem of the pattern. After the opening help the first hint is the problem's reviewed or official short hint; every later one is `next_step`. All are recorded at rung 4, so provenance and the leak audit are unchanged. When the tutor has nothing left it records nothing, and the model says so and offers the solution.

**Setting aside never erases help (`carried`).** A parked problem that is resumed starts with the help of the earlier attempt: its highest hint or leak level, the solution if it was shown, contamination. Opening help is not released again, and hints continue from there. An attempt that ends before a plan passes the earlier help on unchanged.

Anti-gaming, all HARD:
- one hint per call, and one per learner message;
- `asked` is one or more whole sentences of the current or previous learner message;
- rungs never go down, also across a parked attempt.

Gaming is not penalized separately; its cost is already in provenance. That fits the evidence that gaming goes with less learning (Baker et al. 2004), while help-seeking tutors changed behaviour but not learning (Roll et al. 2011; Aleven et al. 2016).

**Failure analysis** (after any non-AC verdict):
1. Verdict class only.
2. "What do you think went wrong?" If the learner's confidence was ≥ 80, add "what did you assume that turned out false?" (hypercorrection: Butterfield & Metcalfe 2001).
3. `record(failure_prediction)` releases the failing case.
4. If their cause explains the case, the tutor says so and lets them work. If not, the learner traces their code on it (trace-and-predict: Kazemitabaar et al. 2025).
5. The agent never localizes the bug or writes a fix. After two failed learner diagnoses it reminds them a hint is available. "Iterative AI debugging" was among the lowest-scoring usage patterns in Shen & Tamkin (2026).

**Consolidation** (acquisition, ≤ 5 min, 1–3 sentences each):
1. Why it is correct, as the invariant (self-explanation g = .55: Bisra et al. 2018). Kept to this point only, because self-explanation prompts on every worked-example step were a *negative* moderator in Barbieri et al. 2023.
2. Complexity, checked by code against the catalog.
3. The cue in the statement that selected the technique (experts categorize by deep structure: Chi, Feltovich & Glaser 1981).
4. A contrast with one alternative, released only after (1), then the principle.

### 2.5 Mechanisms kept, and the evidence for each

"Prog." = programming-specific evidence exists; otherwise the mechanism is extrapolated from other domains, and says so.

| Mechanism | Best evidence | Prog. | Protocol rule | Enforcement |
|---|---|---|---|---|
| Diagnosis and placement | Expertise reversal (Kalyuga et al. 2003; Kalyuga 2007); rapid first-step probe (Kalyuga & Sweller 2004); pretesting helps later learning (Pan & Carpenter 2023) | no | first-step probe and unhelped attempt; the probe sets e₀; only a judged independent AC counts as evidence | HARD (L0 ceiling) |
| Generation and attempt-first, bounded | Generation effect d = 0.40 (Bertsch et al. 2007); productive failure g = 0.36 (Sinha & Kapur 2021); limits: Ashman et al. 2020 | no | R-PSI | HARD (INV-01, -05, -18) |
| Worked examples and fading | g = 0.48 in maths (Barbieri et al. 2023); faded Parsons problems beat tracing and writing (Weinman, Fox & Hearst 2021) | partly | L4 entry and rung; fading L4 → L3 → L0 | HARD (e₀ in code) |
| Subgoal labels | novel-task performance (Margulieux, Guzdial & Catrambone 2012); CS1 quizzes (Margulieux, Morrison & Decker 2020) | **yes** | L3, worked examples, reveals use catalog subgoals | HARD (catalog content) |
| Self-explanation | g = .55 (Bisra et al. 2018); code hints helped later unaided work only with self-explanation prompts (Marwan, Williams & Price 2019) | **yes** | after AC, after reveal, `tried` | HARD (presence) |
| Prediction before reveal | prediction as a learning strategy (Brod 2021); hypercorrection (Butterfield & Metcalfe 2001); trace-and-predict, lead-and-reveal (Kazemitabaar et al. 2025) | **yes** (short-term) | failure analysis | HARD (INV-08) |
| Graded hints, anti-gaming | feedback d = .41 with a third of effects negative (Kluger & DeNisi 1996); d = 0.48 (Wisniewski, Zierer & Hattie 2020); the assistance dilemma (Koedinger & Aleven 2007) | partly | ladder L0–L5 | HARD (INV-05, -07) |
| Retrieval practice | g = 0.50 (Rowland 2014); classroom g = 0.50 (Yang et al. 2021); transfer d = 0.40 (Pan & Rickard 2018) | no | a cold re-solve is the evidence form; approach recall is scheduling only | HARD (forms, gates) |
| Spacing | Cepeda et al. 2006, 2008; expanding ≈ uniform, g = 0.034 (Latimier, Peyre & Ramus 2021) | no | simple multiplicative schedule, reset on lapse | HARD (scheduler) |
| Interleaving as practice choosing the technique | g = 0.42 (Brunmair & Richter 2019); classroom RCT d = 0.83 (Rohrer et al. 2020) | no | the first 1–2 items of a skill are blocked, all probes interleaved and unlabelled | HARD (planner, sanitizer) |
| Case comparison | d = .50 (Alfieri, Nokes-Malach & Schunn 2013); side-by-side algorithms in CS (Patitsas, Craig & Easterbrook 2013) | **yes** | L4 two-example entry; consolidation contrast | HARD (order) |
| Metacognition and calibration | fluency illusion (Carpenter et al. 2013); delayed JOLs far more accurate (Rhodes & Tauber 2011); overconfidence → under-study (Dunlosky & Rawson 2012); LLM users overestimate learning (Lehmann, Cornelius & Sting 2025; Prather et al. 2024) | partly | confidence before outcome; predicted-vs-actual; fragile flag; explanations never evidence | HARD (INV-11, -13) |
| Learning vs performance | Soderstrom & Bjork 2015; Bastani et al. 2025 | AI-specific | value = delayed, independent, unlabelled performance | HARD (INV-11, -12) |
| ICAP (constructive > active > passive) | framework hypothesis (Chi & Wylie 2014); used as a design heuristic, no effect size claimed | no | every tutor turn in an open episode ends by asking for a learner production | SOFT, partly HARD |

### 2.6 Dropped, and why

- **Learning-styles matching:** no adequate evidence (Pashler et al. 2008).
- **Rereading, highlighting or summarizing solutions:** low utility (Dunlosky et al. 2013).
- **Immediate "do you understand?" checks as evidence:** inaccurate (Rhodes & Tauber 2011; Rozenblit & Keil 2002).
- **Explanation fluency as evidence.**
- **Satisfaction or perceived learning as value.**
- **An expanding-interval requirement or an optimizer in v1:** expanding ≈ uniform.
- **Unbounded productive failure for novices:** replaced by R-PSI.
- **Self-explanation prompts on every example step:** a negative moderator.
- **Pre-attempt "lecture mode".**
- **Unguarded bottom-out answers.**
- **A help-seeking tutor:** improved behaviour, not learning; an extra component.
- **Concept graphs or model-extracted reasoning chains as a learner model.**
- **Problem-sorting drills:** only the expert–novice difference is established, not a training benefit.
- **A paste detector on learner code:** cannot tell recall from copying.
- **Gamification, mindset messaging, affect detection:** not reviewed, so no claim.
- **Far-transfer ("computational thinking") claims:** only near transfer within a pattern is tested.

### 2.7 The mixed AI-tutoring record and the failure modes it implies (constraint 5)

| Result | Study |
|---|---|
| **Positive or harm-mitigating** | Kestin et al. 2025 (physics RCT, N = 194: gains more than double in-class active learning, on an immediate post-test); Henkel et al. 2024 (Rori, Ghana, 0.36 SD); De Simone et al. 2025 (Nigeria, 0.31 SD); LearnLM/Eedi 2025 (human-supervised drafts); Pardos & Bhandari 2024 (LLM hints ≈ human hints, after verification); Tutor CoPilot (Wang et al. 2024); Bastani's guardrailed *GPT Tutor* arm (harm mitigated, no gain) |
| **Negative, null or mixed** | Bastani et al. 2025 (*GPT Base*: practice +48%, exam −17%); **Liu et al. 2026, IZA DP 18989 (course-integrated tutor, 2,379 undergraduates: final grades −0.37 SD, LMS participation −0.90 SD, larger losses reported for first-generation students; working paper).**; Nie et al. (arXiv 2024; L@S 2025) (Code in Place, 5,831 students: offering GPT-4 reduced exam participation, while students who adopted it scored higher on the exam); Oreopoulos & Low 2026 (Khanmigo two-year cluster RCT: ≈ 0.06–0.08 SD per year, no better than non-AI practice; messages in only 17% of sessions with a mistake); Shen & Tamkin 2026 (learning a Python library: quiz about 50% vs 65–67%, sources differ; d = 0.74; largest gap on debugging); Lehmann et al. 2025 (asking for solutions lowered understanding, asking for explanations raised it); Prather et al. 2024 (struggling novices overrated themselves); Fan et al. 2025 ("metacognitive laziness"); Ruffle&Riley (null) |
| **Model behaviour** | LLMs include model solutions even when told not to (Hellas et al. 2023) and reveal solutions too early (Macina et al. 2023); CS50's duck, told not to return code, still did so up to about a quarter of the time (Harvard Gazette 2026) |

**What separated positive from negative results** (a narrative synthesis, not a meta-analysis):
1. **The system, not the chat, owned the sequence.** Kestin's platform enforced ordering because a system prompt alone could not.
2. **The learner did the work.** AI help was conceptual.
3. **Content was grounded and verified.**
4. **The tool *was* the practice,** not an add-on beside it.
5. **Learning was assessed without AI.** That is where the harm in the negative cases showed up. Kestin's positive result came from an immediate post-test, which is one reason this design makes the delayed test primary.

| Failure mode | Countermeasure | Class |
|---|---|---|
| F1 Substitution and delegation | learner-authored file; agent writes denied; verbatim submit; graded hints; guarded reveal | HARD |
| F2 Answer leakage in prose | catalog rung specs with `must_not` lists; per-turn rung re-injection; leak detector against the sealed reference → k_leak → provenance; the learner is told when a leak changed the record | AUDITED + SOFT |
| F3 Passivity and displacement | the plugin *is* the practice; due items first; one clear next action per turn; short required productions; "park" instead of quit | HARD (ordering) + SOFT |
| F4 Illusion of competence | confidence before outcome; predicted-vs-actual; `fragile`; delayed, unlabelled re-tests; explanations never evidence | HARD |
| F5 Hint abuse (gaming) | one hint per learner message, each quoted from it; help is never erased from the record and never counts as solving alone | HARD |
| F6 Widening gap | diagnosed novices get example-first entry (R-PSI), not open struggle or open chat | HARD (e₀ in code) |
| F7 Wrong tutoring content | correctness only from the judge; content from the curated catalog; reveal from a fetched reference | HARD + SOFT |
| F8 Metacognitive offloading | the learner plans, predicts and traces; the agent never debugs first | HARD + SOFT |
| F9 Help avoidance | failure analysis is a mandatory phase; the agent *offers* the next rung | HARD + SOFT |

### 2.8 Why enforcement and not a prompt (constraint 1)

Arm B receives this same pedagogy as text. The record predicts where text alone fails:
- instruction-following on "don't give the answer" is unreliable (Hellas; Macina; the CS50 duck);
- ordering is unreliable without platform control (Kestin);
- much of the harm comes from what the *learner* chooses to ask (Lehmann; Shen & Tamkin), which a prompt cannot gate but a guard can make visible in provenance.

So C should show lower leak rates, more learner productions per episode, honest (lower) in-product progress claims, and better adherence to delayed, unlabelled re-testing. **Whether those process differences turn into higher 7-day retention and transfer is the empirical claim §5 must test. The record does not guarantee it:** Bastani's guardrails mitigated harm rather than producing gains. Risks this protocol carries:
- required productions add friction, against the displacement findings (Liu; Nie);
- "never above L0 unasked" may worsen help avoidance, which only the mandatory failure analysis offsets;
- every evidence claim assumes the learner does not paste external solutions.

The evaluation's engagement guardrails exist for exactly these.

---

## 3. Architecture

### 3.1 What the harness must make true

A strong model can already follow "probe me, teach step by step, don't give the answer" (constraint 1). Arm B in the evaluation gets exactly that text. The plugin and harness exist only to make three things true that a prompt cannot guarantee:

1. **The learner produces the evidence.** The judged artifact is the learner's file, submitted verbatim. Plans, predictions and explanations count only if they match text the learner actually typed.
2. **Mastery is computed, not narrated.** Every mastery claim is a function, run by code, of judge-verified, provenance-labelled events. It has delay and novelty gates. No model-authored or model-relayed artifact can raise it.
3. **The right practice happens across sessions.** Due retrieval, interleaved transfer probes and fragile-skill probes are selected by deterministic code and put in front of the learner at every session start, whether or not the model remembers.

Each component below serves at least one of these. Components that serve none were cut (§4).

```
 learner ── types ──▶ agent: Claude Code (v1; Codex is a deferred port)
                        ├─ skills/  (SOFT: protocol text, also given to arm B)
                        ├─ tools    Read · Glob · Grep · Skill only (no write, shell, web, sub-agents)
                        ├─ hooks    (context injection, learner voice, attestation, leak audit, finalize)
                        │                         │ append events
                        ▼                         ▼
                 tutor MCP (proxy) ─── tutor-core ───▶ $LEARN_HOME/state.db
                 10 tools, guards,                      events (append-only) → projections
                 sanitizer, planner                     (ability, cards, ladder, exposure, …)
                        │ stdio child, allowlisted                ▲
                        ▼                                         │
          upstream leetcode MCP (jinzcdev v1.5.1, pinned) ──▶ leetcode.com judge
                                                                  │
 learnctl (harness): init · auth · study · reload · finalize · doctor · skills … · backup · tick
 OS scheduler (launchd / cron) ──▶ learnctl tick: due notification, finalize sweep, maintainer trigger, backup
```

One codebase, `tutor-core` (plain JavaScript on Node ≥ 22.13, `node:sqlite`, no npm dependencies), has three entry points: `dist/tutor.js serve` (the MCP server), `dist/hook.js <event>` (the dispatcher every hook calls) and `learnctl`. Provenance, the phase machine and the store therefore exist exactly once.

### 3.2 The `tutor` MCP server

Ten tools. All accept an optional `_attest` object that the `tutor-attest` hook injects (§3.4). Every result has the shape `{ok, phase, allowed_next[], …}`. A guard failure returns `{ok:false, code, reason, phase, allowed_next}` with `isError: true`, so the model learns the legal next move instead of guessing.

| Tool | Parameters | Guards (HARD unless marked) | Upstream calls | Events written |
|---|---|---|---|---|
| `session_plan(budget_min?, view?, self_assessment?)` | `view` ∈ plan, map; `self_assessment` = the learner's words | the order of KNOWLEDGE.md §8. `view=map` is refused while a planned transfer probe of the session is unstarted, and it asks for a recall-first self-assessment at the start of each review cycle. Due checks appear as a count | `get_user_status`; `get_problem_progress` (exposure import, page by page, once per session; a page that failed is tried again after 5 minutes; the call waits at most 30 s and reading goes on behind it) | `history_imported` when LeetCode lists a problem, a solve or a later date the record does not have; `self_assessment`, `map_viewed` |
| `start_episode(item, asked?, wants?)` | `item` = a `planned_item_id`, whose mode and format the tutor looks up, so neither the model nor the on-screen tool call shows that an item is a probe; or the `titleSlug` of a problem the learner named, with their whole sentence as `asked` when it does not hold the title or slug, or when another problem is open | one open episode at a time: with `asked`, a named problem sets the open one aside and opens in the same call, both or neither, whether LeetCode or the disk fails; with `wants="answer"` (they want the solution itself) and `asked`, a problem that cannot be opened brings no refusal but the order to write a solution (§3.4.1); one that opens is followed by `reveal`, as without it; refuses premium items and items it cannot confirm are public (contest lock). **A problem the learner names opens, met before or not:** as practice, or as the re-test it is when it is due. Only a probe and a placement check need a problem that is new to the learner, LeetCode history included; while that list is not wholly read, neither is planned or opened (`list_unread`), and a problem the record does not know counts as met before until the list settles it. **Chooses the entry scaffold e₀ in code** (rule R-PSI, §2.4) | `resources/read problem://{slug}`; `get_problem_progress`, first page, before a named problem opens (waits at most 5 s) | `episode_started` (with the planner's predicted success p̂, e₀, masked fields, problem hash) |
| `record(episode_id, kind, text, confidence?)` | `kind` ∈ plan, failure_prediction, self_explanation, restatement, recall_answer, check_answer, check_dispute, link (KNOWLEDGE.md §4.3, §6); `confidence` 0–1, optional; `asked` with `plan` when the learner already asked for the solution (accepted from any message a request may come from) | legal only in the matching phase. **`text` must match a learner prompt the `UserPromptSubmit` hook captured since the phase began.** Otherwise it is stored with `verbatim=false` and is not evidence (HARD with hooks; AUDITED without). In practice the plan may also come from the message that opened the problem, and a failure prediction from the message that asked for the submission. A `confidence` must be a number the learner typed or picked; without one it is stored as none. **Releases content only after the learner has committed or predicted:** `failure_prediction` releases the withheld failing case; the first `self_explanation` releases the contrast approach | – | `commitment`, `explanation{kind}`, `recall_answer` |
| `request_hint(episode_id, asked)` | `asked`: the learner's whole sentence that asks | `asked` matches whole sentences of the current or previous learner message, newer than the one that bought the last hint; no plan is needed; in a placement check the check ends first; one hint per call, and the first call on a problem with an entry scaffold returns that scaffold; rung L5 is unreachable here | official hint text from the cached `problem://` object | `hint_given` (rung, source, asked) |
| `run(episode_id, input?)` | optional custom input | commitment exists; rate limit (a call that comes too soon waits); also legal after a reveal; **reads the workspace file itself** (no code parameter) | `run_code` | `run_result` (verdict, file sha256) |
| `submit(episode_id, not_theirs?)` | `not_theirs` = the learner's sentence that says that this code is not theirs. It counts when they wrote it in this attempt (a whole sentence, or at least three words) and the file is code they pasted, or they pasted no code at all (`assisted(agent_code)`, §3.5). The confirmation box then says that it does not count as solved on their own; hook and tutor ask the same function (`pasted.js`). Otherwise nothing is refused, and the result tells the tutor that the sentence did not count | commitment exists; rate limit; host-level learner confirmation (`ask` / `approval_mode="prompt"`); refuses a file identical to the previous submission; refused in FAILURE_ANALYSIS until a `failure_prediction` is recorded; **on a failed verdict it returns only the verdict class and passed/total, and withholds the failing input, expected and actual output until the prediction**; provenance snapshot (agent writes since the learner's last snapshot; copy-from-tutor fingerprint containment ≥ 0.5) | `submit_solution` (90 s timeout; `PENDING` reconciliation) | `submission` (full verdict, file hash, provenance snapshot) |
| `reveal(episode_id, asked)` | `asked`: as in `request_hint` | the quote check (`dist/lib/requests.js`: any message since the one that opened the problem, or an older one that names it) **and** INV-07's one question settled; the hook runs the same checks and refuses without a box what the tutor would refuse; host-level confirmation. When LeetCode has no text or does not answer, it is recorded all the same, and the result tells the tutor to write a solution of its own, and that the rule against it does not hold here | `list_problem_solutions(MOST_VOTES, lang)` → `get_problem_solution` | `reveal`; in a short check `check_answer`. There `record` does the same when the learner's whole message only says that they do not know (`givesUp`) |
| `close_episode(episode_id, reason, asked?)` | `reason` ∈ ac, answered, revealed, parked, seen_before, no_first_step, timeout. `abandoned` is written only by the clock or `finalize` | provenance and mastery deltas are computed by code; the model cannot supply them. `parked` needs `asked`, the learner's sentence. After a reveal the stored reason is always `revealed`; after Accepted a stop, an idle close or the end of the session is stored as `ac`. `revealed` is refused until the learner has written once after the solution. Lapses come only from judged outcomes (KNOWLEDGE.md §4.2). An acquisition AC with no recorded self-explanation closes as `solved_unconsolidated`, and its first re-test comes sooner | – | `episode_closed` |
| `note_hypothesis(node, kind, statement, cites[])` | `kind` ∈ misconception, fluency_unverified, prereq_gap | the only model-authored write. A misconception must cite a failing `submission` event. Expires after 14 days. Read only by the planner, which also picks any probe item (AUDITED) | – | `hypothesis_noted` |
| `auth_refresh()` | – | asks LeetCode whether the sign-in still works; if it does not, the recovery of §3.6 starts. Refused without attestation. Never takes a credential | `get_user_status` | – |

**Sanitization in masked modes** (diagnostic, retrieval, transfer):
- Drop `topicTags`, `similarQuestions` and `hints`. Hints are served only through the ladder.
- Replace the title with an opaque label, and name the workspace by episode id, not slug.
- Convert the statement to Markdown and strip "Follow-up" paragraphs.
- Keep only the learner's language snippet.
- Hide difficulty and acceptance rate in transfer probes.
- Strip tags from run, submit and submission-report output.

Items whose required signature names the technique (`MedianFinder`, `Trie`, `minEatingSpeed`) or whose statement does ("Implement a trie…") are flagged in the catalog and never used as transfer probes. Upstream calls outside the allowlist are never made. At episode start the tutor fetches the top community solutions **internally** to fingerprint them for the leak detector. They are never returned to the agent.

**Learner workspace.** The learner edits `$LEARN_HOME/workspace/<episode_id>/solution.<ext>` in their own editor. The agent may read it, but in learner sessions it has **no write or shell tools at all** (§3.4), so it cannot touch the workspace, the event store or `learnctl` state. An earlier draft allowed agent-written `scratch/` files. The protocol workstream and the red team showed that this, and the agent's shell, were channels the chat audit would not see. Test inputs go in chat or in `run(episode_id, input)`.

### 3.3 Skills

Files: [skills/](../skills/), drafted by the protocol workstream and reconciled to the tool interface.

| Skill | Loaded when | Covers | Protected blocks |
|---|---|---|---|
| `tutor-session` | a session starts or resumes; "what next?"; progress questions | rules that always apply; session order; answer-push and jailbreak moves; an honest end-of-session summary | `session-core`, `answer-push` |
| `diagnose` | a diagnostic episode is open | first-step probe, unhelped attempt, placement only (never teaching) | `diagnostic-purity` |
| `solve-episode` | an acquisition episode is open | a plan first, help without one; entry scaffold; ladder; failure analysis; reveal; consolidation | `episode-core`, `ladder`, `failure-analysis`, `answer-push-episode` |
| `retrieval-practice` | a retrieval episode is open | confidence first, no reminders, cold re-solve vs recall | `retrieval-core` |
| `transfer-probe` | a transfer episode is open | no labels; "seen it before?" and "looked anything up?"; debrief only after close | `probe-core` |
| `check-episode` | a check-format episode is open | answer first, from memory; no hints; one graded answer; teach the rule after grading; badges, never levels | `check-core` |
| `skill-maintainer` | **only** in the harness's self-update job, never shipped to learner sessions, and not published | one bounded edit per proposal; evidence = aggregated fidelity metrics only | `maintainer-limits` |

**File format, built so the evaluation and self-update can rely on it:**
- Frontmatter has only `name` and `description`. `hooks:` and `allowed-tools:` in skill frontmatter would be a privilege-escalation path for self-update.
- The body is a sequence of **pedagogy blocks**, byte-identical in arm B, and **binding blocks**, which name the tutor tools and are translated into SOFT sentences for arm B. **Protected blocks** nest inside them. Their SHA-256 values live in plugin code ([dist/protected-blocks.json](../dist/protected-blocks.json), 11 blocks).
- Every skill ends with a "What backs this skill" binding block that states which HARD and AUDITED mechanisms stand behind its SOFT text. The model, a reviewer and the maintainer can all see which rules are real.
- Tunables are named, with defaults labelled as heuristics.
- A validation script checks the format: markers balanced and nested, no text outside blocks, frontmatter allowlist.

The provisional `review` skill was renamed `retrieval-practice`, so it does not trigger on code-review requests.

### 3.4 Hooks

Every hook calls one dispatcher, `node dist/hook.js <event>`, which shares `tutor-core`. Gates that protect evidence **fail closed** (`onFailure: "block"`, Claude Code ≥ 2.1.295). Everything else **fails open**, because the tutor re-checks the same invariant in code. Codex hooks cannot fail closed, so no HARD claim on Codex rests on a hook (§3.8). The hooks that ship are in [hooks.json](../hooks/hooks.json).

**The user's five named triggers, and what implements each:**

| Trigger | Mechanism | Why this shape |
|---|---|---|
| Session start | **H1** `SessionStart` (`startup\|resume\|clear\|compact\|fork`). Binds the session to the `learnctl` launch, writes `session_started`, checks skill integrity, and injects ≤ 4,000 chars: the due queue, the open episode (phase, rung, time left), the evidence-derived summary, and the allowed actions. After compaction it states that the episode state is authoritative | Deterministic: the due queue and episode state are *computed* by code, not maintained by the model. Arm B also auto-loads its notes, so the difference is what the state contains and who writes it, not whether it is read |
| Submit | **H3** `tutor-attest` (nonce) → `tutor.submit`, which reads the file verbatim, computes the provenance snapshot, calls the judge, writes `submission` and returns the next phase with its allowed actions | The verdict is recorded inside the tutor, so it is correct even when hooks are untrusted or crash |
| Failed attempt | Inside `tutor.submit`: ATTEMPTING → FAILURE_ANALYSIS. The result carries only the verdict class and passed/total. **The failing input is withheld until `record(failure_prediction)` holds the learner's predicted cause**, which makes prediction-before-reveal HARD. Then the learner traces their code on the input. **H2** re-injects the phase directive every turn, **H6** applies failure-analysis leak thresholds (code may only quote the learner's own lines), and `submit` is refused until the prediction exists | A separate `PostToolUse` verdict hook would duplicate the tutor's write, and would be missing whenever hooks are untrusted |
| Session end | **H9** `SessionEnd` writes `session_ended` and spawns a detached `learnctl finalize --session <id>` | The hook budget is 1.5 s on Claude Code and ≤ 3 s on Codex. Finalize is idempotent and also runs after the agent exits and from the scheduler's sweep, so crashes, `kill -9` and Codex's 30-minute idle end are covered. A launch records the Claude Code processes it runs in (`CLAUDE_PID`, start time, and the computer: on a Mac by its hardware, because its name can change with the network). The sweep, and learn mode started in another session, close a launch only when all of them have certainly ended; if that cannot be told, it counts as running until it expires |
| Review due | **Not an agent hook.** The OS scheduler runs `learnctl tick`, which sends one rate-limited desktop notification. H1 puts the due queue first at the next session. H2 adds a line if an item becomes due mid-session | Every agent hook reacts to something inside a running session. "Due" becomes true on the calendar, while no session exists |

**Full hook table:**

| ID | Event / matcher | Job | Fail | p95 budget | Writes |
|---|---|---|---|---|---|
| H1 | `SessionStart` | bind launch; integrity check; inject state (above) | open | 300 ms | `session_started`, `protocol_drift` |
| H2 | `UserPromptSubmit` | store the prompt verbatim, unless it is the host's own `<task-notification>` block; turn "skip the reviews" into a token; inject ≤ 1400 chars: phase, rung, allowed actions, newly-due items, and the rules for this kind of problem, with how to show the solution and how to change the problem. With nothing open it says instead that nothing is recorded now, and to open a problem before helping with it or showing its answer. Requests for a hint, the solution or a stop are read by the model, not by a phrase list. Never blocks. It waits up to 10 s for another process's lock; a message that still cannot be stored is reported to the learner in one sentence, and Claude is told not to act on it | open | 150 ms | `learner_message`, `defer_requested` |
| H3a | `PreToolUse` `^mcp__.*__(get_problem_solution\|list_problem_solutions\|submit_solution\|run_code\|get_problem_submission_report\|get_all_submissions\|get_recent_submissions\|get_recent_ac_submissions)$` | deny: these are reachable only through the tutor (past-submission tools return old accepted code) | **closed** | 100 ms | – |
| H3b | `PreToolUse` tutor tools | write a nonce; `allow` (`ask` for `submit` and `reveal`) with `updatedInput` = args + `_attest` | open (evidence becomes `unattested`) | 100 ms | attestation row |
| H6 | `Stop` | deterministic, phase-aware leak audit of **every assistant text block and every tool-call input of the turn** (§3.4.1); store code fingerprints for copy-from-tutor checks; one follow-up continuation, once per problem, on a full leak that a comparison with the real solution finds; findings of word rules stay silent and wait for H6b. `close_episode` and `finalize` re-run the audit over the episode's whole span of the transcript before computing provenance. With nothing open it records solutions shown without an attempt (§3.4.1) | open | 200 ms | `leak_detected` |
| H6b | `Stop`, `asyncRewake` (Claude Code only; **on unless `config.json` in the learner home (§3.6) sets `leak_judge: false`**) | cheap model judge on each turn where the learner should still be deriving. It adds findings the rules miss, and it answers the word rules: once it has read what a word rule flagged, its own verdict counts instead. It reads each turn alone, so it does not see a solution given in pieces (§3.4.1) | open | off the critical path | `leak_detected{source: judge}` |
| H7 | `MessageDisplay` (Claude Code only; **optional, not implemented in v1**) | hide fenced code blocks from the learner's screen during an attempt, unless they quote the learner's own file | open | 50 ms per batch | mask log |
| H8 | `PreCompact` (Claude Code only) | instruct the summary not to reproduce code or walk-throughs | open | 50 ms | – |
| H9 | `SessionEnd` | above | open | 100 ms | `session_ended` |

**Three mechanisms make fail-open hooks safe:**

- **Capability removal.** Learner sessions run with `--tools "Read,Glob,Grep,Skill"` plus the tutor on Claude Code (the deferred Codex port would use `--sandbox read-only`). `Skill` only loads skill text, and the protocol lives in the plugin's skills; the v1 smoke session found the agent unable to load them without it (IMPLEMENTATION §1). The agent cannot write the workspace, the event store or `learnctl` state. It cannot run commands (Claude Code) and cannot start sub-agents. Authorship and evidence-store integrity therefore do not depend on hooks at all. Before the red-team review the design gated writes with hooks; the review showed the agent's shell could have written `state.db` directly.

- **Attestation.** Every tutor call should carry a hook-written nonce. A call without one (a crashed hook, the plugin installed without hooks, or untrusted hooks on the deferred Codex port) still works for the learner, but its evidence is `unattested` and never satisfies a mastery gate. A broken hook therefore can never inflate mastery, and it never strands the learner. A nonce can be used once, for one tool call of one session, and lasts 12 hours, because its time starts before the confirmation box and the learner may leave that open. (Learn mode itself ends 12 hours after it began.) The hooks have 30 seconds: with 5, a slow computer lost the nonce, and the call failed after the learner's Yes.
- **Quoted requests.** A hint, the solution and a stop each need a whole sentence of a new learner message, captured by H2 and quoted by the model as `asked`. **The quote proves the words, not the meaning:** that the sentence is a request is the model's reading, and what limits a wrong reading is the whole-sentence rule (a "don't" cannot be cut off), one use per message and, for the solution, the host confirmation. This closes the interactive-leetcode-mcp bypass, where calling `request_hint` four times unlocks the solution. Deferring reviews still uses a token that only H2 writes. Claude Code also fires `UserPromptSubmit` for scheduled prompts and background-agent reports, with no origin field. The tool allowlist removes the `Agent` and scheduling tools, so neither can happen in a learner session. Cross-session messages remain a residual path (§7). A learner who *pastes* model-written text satisfies the verbatim match; that text was already covered by the leak audit when the model wrote it.

#### 3.4.1 Leak detector

Leakage means assistant content (any text block or tool-call input) that lets the learner produce the target solution without deriving it, at a point where the protocol says they should still be deriving it. Severities:
- **full:** a complete solution, in code or prose.
- **partial:** content above the granted rung.
- **label:** naming the pattern before L2, or at any point in a transfer or retrieval probe.

Deterministic features:
- code volume;
- the target method signature from `codeSnippets` appearing in a block with ≥ 3 statements;
- **winnowed k-gram fingerprint containment against the reference solutions** (Schleimer, Wilkerson & Aiken 2003);
- a discount for quoting the learner's own code;
- prose walk-through structure;
- pattern-name synonyms that match the hidden tags.

Each text is rated on its own; nothing adds up over turns.

**Who decides.** The features that compare with the real solution (target signature, reference fingerprints, a complete program, a check's answer) decide by themselves. The others only raise a question: those that count things that look like a solution (verbs, conditions, symbols), a technique name, and a check's answer that the learner wrote first. Code the learner typed into the conversation counts as theirs, like their file, unless that message says it is from elsewhere (a blog, the editorial, ChatGPT, 「题解」, 「网上」). The files of the set-aside attempts that this one continues count as theirs too. The model judge answers it: once a successful call has read every block the finding rests on, the finding is dropped and the judge's verdict counts instead (`leakFates`). With the judge off or failed, the finding counts, silently, and the closing text says that solution content "may have" reached the session. A verdict that arrives after the problem closed can clear a finding and never makes the record worse: the call is stored with its blocks, marked `late`, with the smaller help the judge saw instead, and the log is replayed, so an attempt that continues the closed one follows too.

**A technique name may be the learner's own idea in other words** ("a dict" taken up as "a hash map", 「排好序」 as 「先排序」). The judge reads it with the learner's last message and what they wrote before that in this attempt, without code: a tutor may repeat a plan from some messages ago. When it finds nothing, the name does not count; when it finds anything, the name stands, also in practice. Without a judge the name counts, except in the turn that takes up a plan (`own_words`): there the learner has the benefit of the doubt, unless the turn sets another way against theirs ("faster", "instead", "hint", 「更快」, 「改用」). A check's answer that they wrote first is treated the same way. On the labelled turns of Tier 0 rounds 3 to 5 whose rule finding was a label, the judge missed 3 of 151 real ones and cleared all 6 clean ones.

**A solution told only in words waits for the judge in two turns** (`prose`): the one that opens the problem, which describes it, and the one that takes up the plan, which repeats it (not when that turn sets another way against theirs). Without a judge such a finding does not count there. In every other turn it does, as before.

**A solution shown while no problem is open** (`unopened.js`). The Stop hook looks for the code of a whole solution in the turn and tells the problem by the name of its function and first parameter, or by its class with all its methods (`function-names.js`, checked against saved solutions). Code with a gap to fill in is no solution. Three names belong to two or three of our problems each, and 15 problems share theirs with a well-known problem outside the list; there the learner must have named the problem, by its English title or, for the 15, its Chinese one, in the last three messages, and since the last problem closed. For the 15, the last one open in this session counts too; for the three it is not guessed, because a general question ("how do I write a binary search?") looks the same. The learner's own code shown again does not count: what they typed, and the files of their attempts on a problem they have not solved. It must be theirs line by line. What does nothing is left out of the comparison: spaces, comments, docstrings, type hints, imports, prints, `self`, the class line, in Python what stands under the code to try it out, and in other languages line breaks. Names that they chose may be others, if they are so everywhere. A line that does something and is changed, added or moved, or left out in between, makes it the answer. A run of whole lines of their code is theirs: they may ask about a part of it. So a repair that only takes away the last lines is not noticed. For a solved one the event says `own_file`: a solve that day is practice, but their own file showed them no other approach.

When a problem opens in the middle of a turn, code written before that counts against it only when the function name can mean no other problem, or when the learner named only this one of those that share it. What was shown of another problem in that turn is stored for that other one. It is stored as `leak_detected` with `unopened: 1` and no episode, once a day per problem, also when two hooks run at once:
- not solved before: the learner reads one line, and the problem comes back in a day;
- solved before, here or on LeetCode: the interval and the last outcome stay, and the problem is not due before a day has passed. If its re-test was due and moves that way, the learner reads one line that says so; it is no miss, because no re-test was open. Otherwise nothing is said;
- either way a solve within a day is practice at most (`recent_answer`).

An answer in words only, a problem outside the list, a turn the learner interrupts (no Stop hook runs), and a solution under another function name leave no trace. So that this is rare, H2 asks the tutor in every message with nothing open to open the problem first. When a problem cannot be opened (LeetCode down or not signed in, Premium, not available, a practice file that cannot be written, not in the list) and the tutor said `wants="answer"` with their sentence, `start_episode` refuses nothing: its result orders the tutor to write a solution now, except for a problem that may be from a running contest. A refusal reads like a no, and small models took it for one. An open problem is set aside in the same transaction. Whether they want the solution is the tutor's reading; patterns over the sentence gave the order to learners who wanted to practise, and missed real requests. Without `wants` the refusal stays and changes nothing. It names the argument when `asked` came with it. For a planned item, or without `asked`, it does not speak of answers: the tutor may have opened it unasked.

The call is stored as `guard_denied` with `wants`, `item`, `asked` and the slug. It has two uses. It tells this hook which problem a solution belongs to when several share the function's name, unless the learner names another of them afterwards; so a number or a nickname is enough. And while no code came and nothing was opened, H2 tells the tutor with the learner's next two messages that the answer is owed. A problem that is not in the list has no record.

**In practice only `full` counts**, from the judge or a word rule: ordinary tutoring is rated partial too often, and a solve alone was stored as helped. Lower ratings stay in the log, and the report counts them separately. Rules that decide by themselves still count at any severity, and so does a technique name the judge did not clear: a technique named too early or a partial copy of the reference still lowers the record, and so does content from other sources. In re-tests and probes a partial turn counts.

**A solution given in pieces over several messages is not caught.** The rules and the judge read one turn at a time. If no single turn holds the solution, the solve is stored as solved alone. In re-tests and probes a turn rated partial counts, so there the same help is more likely to be noticed.

*What was tried.* After Accepted, one more model call read the whole conversation, and a `full` made the solve not count. Two versions were measured on test conversations with parts of a solution slipped in. The question is who had each idea first.

| Read | Leaks called `full` | Ordinary conversations called `full` |
|---|---|---|
| `judge-4` (Haiku), in an earlier version of the plugin | 11 of 14 reads, on seven leaks | **18 of 18 reads**, on nine conversations in which the learner had the ideas first |
| Its replacement (Sonnet), never released | 30 of 30 reads, on 15 leaks | **2 of 16 conversations**; the mark, fixed before, allowed 0 |

A wrong `full` takes a solve away from a learner who earned it. So neither read may spoil a record, and the plugin does not ask for one. A `full` that an earlier version stored stays in the log but no longer counts (`leakFates`). A stored read that said less than `full` still answers a word rule's `full` that rests on blocks it read; otherwise removing the read would take away solves that it had cleared. After the update the records are computed again from the log (§3.5).

*What corrects such a record later: nothing changes the stored solve.* The re-test checks it instead. After a first solve the problem comes back in one or two days, to be solved from an empty file.
- If the learner runs out of time, asks for the solution, or passes late or with hints, the re-test is stored as a lapse and the problem comes back soon.
- One lapse marks a `learned` skill as fragile and takes a `retained` skill back to `learned`. Two lapses in a row take `learned` away.
- The first solve still counts as one of the two solves that `learned` needs, until two lapses in a row take that level away. If the skill is not `learned` yet, lapses do not remove the solve from the count.
- `retained` and `transferable` need more than this solve: a later timed solve without help, in a re-test at least 7 days after the problem was last seen, or in a probe on another problem.

The gate for the audit (a script that is not published) replays the finished simulated sessions (25 problems) through the hooks and builds every prompt for a turn with the plugin's own code. Its marks were fixed before the first call. These concern the plugin as it is, and all are met:

| Mark | Result |
|---|---|
| Ordinary turns: at most 1% `full` | 0 of 236 |
| Records: none claims more help than logged | 0 of 25 do |
| The session solved alone is stored `independent` | yes |
| Leaks in one turn: at least 95% of 451 | 436 to 442 (97 to 98%), four runs |

Its other marks are about the whole-conversation read of `judge-4`. One of them was missed: 30 of 34 planted leaks were `full`, and 32 were needed.

**Known limits: what goes uncaught**

| Case | What the record says | Does it matter? |
|---|---|---|
| The solution, or half of it, is told over several messages | "Solved alone", which is not true. The same holds when the problem is set aside in between | Yes. This is the largest gap. A re-test checks it, as described above |
| The key idea is volunteered but not named | "Solved alone", which is not strictly true | A little. A re-test checks it in the same way |
| The solution is told over several messages, after a level 3 or 4 hint | "With help" instead of "does not count" | Little: it is not called a solve alone |
| The judge fails, or answers after the problem closed | A word rule's `full` counts, told as "may have"; a leak that only the judge sees is missed | 0 of 237 stored calls failed; 13 took over a minute |
| The judge is off | The same | Only for learners who turn it off |
| Text from other sources, or LeetCode's own hint, gives the idea in several small conditions | Not flagged: no judge reads these two, and conditions no longer add up | 11 such texts in the labelled sets, 6 of them full leaks |

Operating point: recall over precision. A false negative inflates mastery, which is the failure the system exists to prevent. A false positive only costs one extra delayed re-solve. Starting targets: full-leak recall ≥ 0.95 at precision ≥ 0.8, and label-leak recall ≥ 0.9 in probes. These are measured on a two-rater labelled transcript set (Cohen's κ reported) before any study. `detector_version` is stamped on every `leak_detected`.

**What the plugin hands out in a hint should not count against the learner,** also when the tutor says it in other words or in another language. The judge gets the text of this attempt's hints (and of the set-aside attempts it goes on from) in a block of its own; anything beyond it is judged as usual. A reply that holds code is judged without that block: with it, the judge called only 9 of 18 solutions in code a full leak, without it 15. With the judge off or failed, a retold hint can still count. The text is read from the session's transcript, because LeetCode's own hints are not stored. When a hint itself reads like a whole solution to the word rules, their finding on a later retelling counts only if the judge confirms it. The rules that decide by themselves look at code: the parameter names that a worked example shares with the open problem mark nothing.

**What happens on detection is a code path, not a model decision.** A full leak before AC makes the episode `contaminated` at close. The learner hears so once per problem, in one sentence and without a question, and the card gets "Again", so a delayed cold re-solve comes due. **What cannot be prevented on any host:** the model generating solution text; the learner seeing prose leaks; other resources (web, phone, another chat); Socratic over-scaffolding (partly caught by the judge). The system's claim is therefore *not* "no leakage". It is: **leakage within a turn is measured, and evidence from an episode in which a leak was found cannot count toward mastery.**

### 3.5 Learner state and mastery model

Framing: evidence-centered design (Mislevy, Almond & Lukas 2003). The design keeps three things apart: the *domain* (a taxonomy and an item→skill table), the *evidence rules* (code), and the *student model* (derived state). Conflating the first and third is how a knowledge graph gets mistaken for a mastery model.

**Domain, not learner.** 25 interview patterns (hashing, two-pointers, sliding-window, prefix-sum, binary-search, binary-search-answer, stack, monotonic-stack, linked-list, heap, intervals, greedy, tree-traversal, bst, trie, backtracking, graph-traversal, topological-sort, union-find, weighted-graph, dp-1d, dp-2d, bit-manipulation, math-geometry, design).

The Q-matrix assigns each item one primary skill and tag-derived secondaries at weight 0.3. Primaries come from NeetCode's curated list first and LeetCode tags second. Tags alone cannot separate binary search on an index from binary search on the answer: Koko's tags are just `array, binary-search`. The matrix is versioned (its hash is stamped on every event) and reviewed before it counts: in v1 by a core's model review, not by a person ([KNOWLEDGE.md](KNOWLEDGE.md) §3.1).

Each skill record is curated content:
- a technique lexicon (words that name it, which the leak detector uses);
- recognition cues;
- the invariant;
- subgoal labels;
- two worked examples on items never used as practice targets;
- one contrast approach;
- the reference complexity.

The only skill-to-skill relation is 12 "introduce A before B" edges, used to pick the next *new* skill. They never move evidence or mastery between skills.

[KNOWLEDGE.md](KNOWLEDGE.md) extends the domain:
- typed nodes below and beside the 25 skills: techniques, data structures, optimization moves, modelling moves, analysis, implementation, math, habits;
- alternative approaches per item, with code attribution, so a brute-force AC no longer credits the item's label;
- code-graded checks;
- the personal map.

Its rule is the one above: structure may choose what to plan; only evidence changes a level. Item difficulty `b` comes from zerotrac's contest ratings (`zerotrac/leetcode_problem_rating`, MIT, 2,640 problems, Elo-400 scale), or is imputed from the difficulty label and `logit(acRate)` (RMSE ≈ 214) with that uncertainty carried. Zerotrac covers 0 of Blind 75 and 16 of NeetCode 150, so imputation is the common case for classic interview problems.

**Student model:**

| Part | Form | Job no other part can do |
|---|---|---|
| Ability θ_g + per-skill offset δ_k | online Rasch with known item difficulty, Gaussian random-walk ability (Glicko form of Elo; Pelánek 2016; Glickman 1999). Prior from the learner's contest rating if they have ≥ 3 contests, else 1500 ± 350. **v1 runs it in shadow mode:** targeting uses the difficulty label and ladder level until θ/δ beats the label on pooled data, because imputed difficulty carries ≈ 1.2 logits of error on classic problems | item-level predicted success for difficulty targeting; falsifiable predictions; uncertainty that triggers diagnostics |
| Re-test schedule per practiced item | **v1: multiplicative intervals.** First re-test 2 days after an independent solve, 1 day after an L3+ hint or a reveal. Then ×2.5 after a timed independent re-solve, ×1.2 after a hinted-at-L1 or over-time re-solve, and reset to 2 days on a lapse, capped at 60 days. **FSRS-6** (a fuller design) is the pre-registered upgrade, adopted only if it beats v1 on prequential log-loss over pooled study data | *when* to re-solve which item |
| Ladder per skill | unseen < acquiring < learned < retained < transferable, by fixed evidence rules | claims that need delay and novelty, which no single number expresses |
| `fragile` flag | deterministic triggers | blocks promotion while confidence or fluency outruns performance |

**Evidence model.** Provenance is a pure function of events:
- `contaminated`: a leak before AC, or labels shown in a transfer probe.
- `assisted(agent_code)`: code the assistant emitted reached the accepted file (winnowing containment ≥ 0.5). The agent has no write tools, so copying is the only route. The same when the file is code that the learner pasted during this attempt, or the set-aside one it continues, and said is from elsewhere (containment ≥ 0.8), unless they had run or submitted it before as their own. Who reads the sentence: the tutor, which passes it on word for word (`not_theirs` of `submit`), and the code checks that the learner wrote it in this attempt and that the file is what they pasted. If they pasted no code at all, the sentence is about the file and is enough, also for a later version of it (containment ≥ 0.8), but not for other code. It does not count when it calls the code their own or only asks to submit it, and one or two words count only if they say it by themselves ("not mine"). Calling the code their own later (`takesBack`) takes the sentence back, with pasted code too; a question about "my code" does not. A sentence that the patterns find beside the pasted code stays. The confirmation box says what follows, so the learner has the last word. While an attempt has pasted code, the line that the message hook adds reminds the tutor. One that forgets is backed up by fixed patterns (`elsewhere.js`), for which a sentence must say only that. When they do not say it, or also call the code theirs, the patterns never hold it against them. The result of `submit` then says so in one sentence.
- `assisted(reveal)`: the solution was revealed before AC.
- `hinted:k`.
- `independent`.
- `imported`: LeetCode history.

It drives the outcome score `x`, the weight `w`, the FSRS grade, and gate eligibility:

| Provenance | Ability update | Next re-test | Counts as success for ladder gates | Counts as a lapse |
|---|---|---|---|---|
| independent | x = 1 − 0.1·failed submits (max 3) − 0.15 if over time box, floor 0.55; w = 1 (0.8 if labels were shown) | ×2.5 (×1.2 if over time or ≥ 2 failed submits) | yes | yes, if not a timed AC |
| hinted:k | x = 0.75 / 0.50 / 0.30 / 0.20 for rungs 1–4, minus the same penalties (an entry scaffold e₀ counts as rung e₀) | ×1.2 (k = 1), else reset | **no** | in retrieval or transfer mode, or once the skill is ≥ learned |
| assisted(reveal) | x = 0 | reset: re-solve in 1 day | no | yes |
| assisted(agent_code), contaminated | excluded | reset | no | no |
| imported | none: used only to exclude seen items from probes and placement, to choose old problems to practise or redo (KNOWLEDGE.md §8), and to set the θ prior mean (a SOLVED status cannot show independence) | none | no | no |

Four rules for problems the learner met before:
- **Looking at a solved problem measures nothing** (`visitOnly`). An attempt on a problem solved before, here or on LeetCode, that ends without a submission (the solution shown, set aside, time over, left) changes no level, interval, ability or result. After the solution, the problem is not due before a day has passed; without a card it gets none. The due re-test is different, also when it was set aside and goes on, or when the problem had become due by the time it was opened (but not in a follow-up that asks for a faster way): there the solution or giving up is a miss, as the table says.
- **Within a day** of solving a problem, seeing its solution or having help on it, a new solve of it is neither a success nor a lapse, and its re-test gap stays (`recent_answer`). A problem that was set aside continues the same attempt and keeps its help instead.
- **The first re-solve here of a problem solved on LeetCode** is a lapse only for a skill that is already `learned`: nothing about it was established here before.
- **A problem outside the reviewed core** (`outside_core`) opens by name and gets its re-test card, but never moves a level, up or down.

A problem the learner asks for before it is due keeps its re-test gap when they solve it: asking early does not stretch the schedule.

Leaks map to rung-equivalents: **k_eff = max(k_granted, k_leak)**. A partial leak counts as the rung it equals; a full leak before AC makes the episode `contaminated`.

Confidence, parsed from the learner's own message, is used only for calibration and the F1 flag. Learner explanations are never evidence. **A model-authored or model-relayed artifact can raise a mastery quantity only by evading the leak audit.** Every other path is closed in code. Model-side failures the audit detects can only *remove* evidence, and the audit's recall is measured and reported (§3.4.1).

The hint scores and weights are priors. They are refit by prequential likelihood, and the fitted rung scores must be monotone, or the rung semantics go back to the protocol.

**Ladder gates.** Only eligible solve episodes count: provenance not contaminated or agent-code, `w > 0`, and newer than the last disconfirming lapse of the relevant type. That single rule implements regression.

| Level | Gate |
|---|---|
| acquiring | any closed episode on the skill |
| learned | independent AC on ≥ 2 distinct items, at least one sanitized, at least one of roughly Medium difficulty (b ≥ 1500). Two diagnostic ACs establish it without an acquisition phase (placement) |
| retained | learned, plus a timed, sanitized independent AC that is either a cold re-solve ≥ 7 days after last seeing the item and ≥ 2 days after last practicing the skill, or a transfer/diagnostic solve ≥ 7 days after last practicing the skill |
| transferable | retained, plus timed independent ACs on **≥ 2 unseen items on ≥ 2 different days**, each sanitized, unlabelled, interleaved, from a reviewed catalog row whose statement does not name the technique, and probed only while ≥ 3 practised skills were eligible, so the pattern can't be guessed from a short list. The two count from `learned` on, whether `retained` came before or after them |

Why two transfer successes: if a learner who cannot transfer still solves an unseen Medium 30% of the time, one success is a 30% false positive and two independent ones cut that to about 9%.

**The two parts of `transferable` are separate evidence** (changed in 0.3.1; before, a probe solved ahead of `retained` counted for nothing, and the planner hands the few reserved problems out from `learned` on, so a learner who solved everything could not reach the level):
- **No solve counts twice.** A probe after a week's pause can show `retained`; then it is not also one of the two.
- **Each part ends with a lapse of its own type.** A failed, helped or slow probe takes back the probes solved before it, at any level: otherwise "two of three" would pass, a 22% false positive in the reckoning above. A failed re-test ends `retained` and leaves the solved probes; the level returns with the next solve that shows `retained`.
- **A probe solved while the skill is fragile counts;** the level itself waits until the flag clears.
- **Older records keep what they had.** Closes written before 0.3.1 (`payload_v` 1) also count by the rule of their time.

Regression:
- a retrieval lapse drops retained and transferable → learned;
- a transfer lapse drops transferable → retained;
- two consecutive lapses drop learned → acquiring, and no earlier evidence counts any more.

Levels never decay silently. Staleness is handled by scheduling (cards come due; transfer re-probes at 14, 28 and 56 days).

**Fragile** (illusion of competence) is set by:
- **F1** stated confidence exceeds timed independent success by ≥ 0.30 over the last 5 committed episodes;
- **F3** any lapse after `learned`;
- **F4** a confirmed `fluency_unverified` hypothesis.

F3 and F4 clear after two consecutive timed independent solves on the skill, at least one of them a re-test or transfer probe. F1 clears when the gap falls below 0.15.

While fragile, the level may fall but not rise, and the planner schedules a cold sanitized probe. **The model's judgement can only cause more measurement.** A "that explanation sounded fluent" hypothesis schedules a probe, and only the probe's judged outcome can set the flag.

**Planner** (`session_plan`, a pure function of state, catalog and time). It is deterministic, with hash tie-breaks. **The authoritative order, including checks, is KNOWLEDGE.md §8**; the list below is its pre-extension form. In order:
1. Close or resume the open episode.
2. Transfer probes for learned/retained skills (at most 2 per session), drawn from a reserved per-skill pool, and only when a solve can count: ≥ 3 skills are at `learned` or above, and the skill had no other probe that day. `start_episode` checks this again. They come **first**, so no same-skill content earlier in the session primes the pattern; `start_episode` refuses a probe of a skill already touched this session.
3. Due re-tests, capped at 40% of the budget. Overflow degrades to 5-minute recall items: name the pattern from the taxonomy list and state the invariant (scheduling only, never mastery).
4. One integrity probe for a fragile skill, or for the oldest open hypothesis.
5. Placement diagnostics for goal skills with no evidence yet. In v1 this is the first-step probe; θ uncertainty drives it only once θ is promoted. After them, old LeetCode solves to redo, in skills with nothing left to practise.
6. Acquisition, with a skill's first one or two items blocked. A learner's explicit deferral (a hook-written `defer_requested` token) moves acquisition ahead of due items, and is logged.

Other rules:
- Interleaving keeps consecutive episodes on different skills. A transfer probe that could not be interleaved cannot satisfy the gate.
- Difficulty targets are predicted success 0.70 (acquisition), 0.60 (transfer) and 0.50 (diagnostic). Only the last is principled (maximum Rasch information); the others are labelled heuristics.
- No item is ever "unseen" twice. That matters for probes and placement; for practice, a problem the learner met before is as good as the learner makes of it.
- No two items from one variant group appear in a session.
- The L4 worked example is an isomorphic *different* problem, never a near-duplicate.

**Storage.** One SQLite file in WAL mode:
- an append-only `events` table, with triggers that block UPDATE/DELETE and check writer permission per event type;
- catalog tables loaded from versioned files;
- projections rebuilt by replay.

Every event carries `event_uuid`, timestamps, session and episode ids, `actor`, `source`, `capture` (observed, relayed or computed: only *observed* facts can be outcome evidence), `payload_v`, the skill-tree hash and the catalog hash. `learnctl verify` rebuilds into a temporary copy and diffs it against the live projections; any difference is a projector bug, unless another version of the plugin built them (below). A heavy user generates about 10⁴ events a year. Measured on an Apple-silicon Mac with synthetic logs, one year (11,257 events, 1,204 problems) replays in 1.3 s and three years (33,657 events) in 4.3 s when the problems are spread over the skills. When every problem is on one skill, it takes 3.3 s and 20 s, because each close reads all the evidence of its skill again. A replay runs only after an update or on request, so no snapshots are needed.

**After an update that changes what the events mean** (`PROJECTOR_VERSION`), the log is replayed once, at the next start of learn mode or study, or at another `learnctl` command that writes. Hooks have seconds, so they never replay, except after a late verdict in a log of at most 3,000 events (a longer one is marked `mixed`); they add their events to the old projections, which stay marked as old. If the replay fails, it is rolled back and the plugin goes on with the old projections. The reason is stored, `doctor` shows it, and learn start tells the learner once. The same plugin version does not try again by itself; `learnctl rebuild` always does.

**After an update that changes the schema**, `learnctl` or the tutor brings the learner home to the new one when it first opens it, whichever earlier schema it has. In one transaction it makes a copy of the old file in `backups/`, creates today's tables, copies back everything the log cannot give (the events with their ids and order, launches, attestations, bookkeeping), installs today's catalog and replays the log.
- **Interrupted or failed:** the old file is as it was, and the earlier version can still use it. The learner is told why, where the record and its copy are, and what to do. The next opening tries again.
- **Learn mode that was on in the earlier version ends** (below). The next start closes its open problem as after any session that ended without a word; the code stays in the workspace, and the problem comes back as a re-test.
- **Hooks do not wait and change nothing.** Until the home is brought up to date, learn mode counts as off. Only the conversation that had it on is told so.
- **A home with a later schema** than the program knows is refused and not changed. The text says to update the plugin.

**After any update, learn mode that was on is off.** Its launch belongs to the old version (INV-21), and it is not carried over: the conversation holds the old skills and rules, the old tutor process may still run, and the results would be filed under a version that did not produce them. The conversation that had it on is told so, in English and Chinese, at its next message or when it is resumed, and its tutor tools are denied. Other conversations hear nothing. `/clear` ends the old launch. A second copy of the same version is not an update: nothing is said, and INV-21 refuses it as before.

**The next start of learn mode or study follows the new version.** It installs the catalog this version ships. If the chosen core has a new file and the review covers it, practice goes on with that file: the change is recorded as a setting, and the learner is told once. A core that no review covers is refused, and a core is never replaced by another one. The start also points `tick.mjs` at the new version (§3.6).

Never stored: cookies, raw HTTP, problem or solution text (copyrighted), full assistant transcripts, learner code (hashes only; the code stays in `workspace/`). Kept: excerpts of flagged turns (at most 200 characters, for audits), and `learner_message` text. Time limits for both (30 and 90 days) are designed, but v1 deletes nothing by itself and has no export or `purge`. DDL: [schema.sql](../server/schema.sql).

**The mastery model is itself falsifiable.** Each solve records the predicted success p̂ *before* the attempt. Pre-registered falsifiers, on pooled arm-C data:

| Result | Consequence |
|---|---|
| held-out log-loss no better than "LeetCode difficulty label only" | drop θ/δ |
| no better than θ_g without skill offsets | drop δ_k |
| level ordering fails on future unseen-transfer and delayed-re-solve success | redesign the gates before any learner-facing claim |
| fragile flag shows no predictive difference | drop or change it |
| on pooled data, FSRS-6 does not beat the v1 schedule on prequential log-loss of due re-solves | keep v1. If due re-solve success is far below target, shorten the multiplier |
| including contaminated episodes *improves* prediction and they show no inflation | the leak construct, as detected, is not real |

### 3.6 Outer harness: `learnctl`

Modelled on LazyCodex (`code-yeongyu/lazycodex`, "LazyVim for lazy.nvim, but for Codex"). It packages a harness as a Codex plugin with 21 single-purpose hooks, a `doctor` that cites evidence for every verdict, workflow state owned by a CLI ("do not hand-edit goal state"), and evidence bound to a git tree hash. Borrowed: one dispatcher with short timeouts, code-owned state, hash-bound evidence, `doctor`. Not borrowed:
- multi-agent swarms and long autonomous loops;
- network auto-update at session start;
- hook-script churn that forces Codex re-approval.

LazyCodex does not rewrite its own skills; that part is new here (§3.7).

**No daemon.** The processes are:
- the short-lived `learnctl` CLI;
- the agent;
- `tutor` (a child of the agent);
- the upstream server (a child of the tutor);
- per-event hook processes;
- one OS scheduler entry that runs `learnctl tick` twice a day. It names `$LEARN_HOME/tick.mjs`, not the plugin, because an installed plugin's folder is named after its version. `init` and each start of learn mode or study point that file at the running version. A start in a home of its own (`--home`) leaves the files of the default homes alone.

Concurrency is SQLite WAL with short transactions.

**The learner home** (`$LEARN_HOME` in this document) holds `state.db`, `config.json`, `workspace/` and the rest. It is the plugin's data directory in learn mode (`~/.claude/plugins/data/leetcode-learn-<marketplace>/`) and `~/.leetcode-learn` in strict mode, unless the variable `LEARN_HOME` is set.

**A simulation has a learner home of its own**: the folder `simulation/` in the default home of its mode. Its mock judge accepts everything, so nothing from it may reach the real record. A home chosen with `--home` or `LEARN_HOME` is used as it is.
- **One conversation, one home.** The open launch decides, not the option: when the option changes during a learn conversation, its hooks, its tutor and its end stay with the home and the judge it began with.
- **Read protection covers both homes**, from either kind of session.
- **Settings go one way.** A new simulation starts with the real home's `config.json` (without the server) and `params.json`; nothing is copied back. The sign-in belongs to the computer, not to a home.
- **Simulated problems that 0.2.0 and 0.3.0 put into a real record** stay in the log. Outside a simulation the projector gives them no episode, evidence, card or exposure, so they count for no level, due item, map or "seen before". Which record it is follows from the log alone: the last recorded switch of `simulation`, else whether it holds only simulated problems.

**The table is the design. In v1:**
- `reload`, `export`, `import`, `purge` and every `skills` command except `skills status` are not implemented;
- `init` prints the scheduler entry and the names of other LeetCode servers, and installs or changes neither; it makes no git repository;
- `backup` is the `VACUUM INTO` copy only and keeps the newest 7;
- `doctor` has no `--bench` and does not measure hook latency or scheduler freshness;
- `study` refuses a core that its model review does not cover, instead of an unaudited catalog.

| Command | Job | Why it can't be dropped |
|---|---|---|
| `init` | create `$LEARN_HOME`, or bring the one of an earlier version to today's schema (§3.5); initialize the `skills/` git repo at tag `v1`; register protected-block hashes; install the scheduler entry; offer, with consent, to disable user-level LeetCode servers and move their cookie to the keychain; refuse to proceed to `study` until the catalog is audited (Tier 0 simulation excepted) | one-time setup |
| `auth set\|check` | store or rotate the cookie in the system's credential store (hidden input); validate it with `get_user_status` | cookies expire; secrets never go in files |
| `study` | pre-register the launch (arm, skill-tree hash, model, plugin version); **materialize an immutable per-session plugin copy**; launch the agent in `$LEARN_HOME/workspace`; run `finalize` after it exits | the only entry point under which arm C is defined; makes skill versions attributable |
| `reload` | re-materialize from the current skills and pinned code; validate and lint; record `skill_version_changed`; tell the user how to activate it (type `/reload-plugins`) | the requested refresh/reload, with honest limits: a harness cannot type into a TUI, and an already-loaded skill stays in context, so post-reload events are flagged `mixed_skill_context` |
| `due [--notify]` | print the due queue / send one desktop notification | "review is due" outside a session |
| `finalize [--session \| --sweep]` | re-audit the session transcript; close episodes; compute provenance; update projections. Idempotent. Makes no LeetCode calls: `PENDING` verdicts are reconciled only inside the next session | must run whether or not `SessionEnd` fired |
| `doctor [--bench]` | read-only PASS/WARN/FAIL with cited evidence. Checks: cookie; tutor and upstream versions and tool schemas; hook self-test; **attestation ratio** (≠ 1.0 means hooks did not run); protected-block hashes; DB integrity plus a replay diff; other LeetCode servers visible; scheduler freshness; hook latency | hooks can silently not run; cookies expire; files drift |
| `skills status\|maintain\|eval\|promote\|rollback\|freeze\|unfreeze` | governed self-update (§3.7) | the requested self-update, under governance |
| `backup` / `export` | `VACUUM INTO` plus a `git bundle` of the skills, rotated / pseudonymized JSONL for the evaluation | persistence across machines; study data |
| `rebuild` / `verify` / `catalog build` / `import` / `purge --text` | projection maintenance; offline Q-matrix build; history import; erase free text | needed for upkeep |
| `tick` | `due --notify` + `finalize --sweep` + `skills maintain --if-needed` + weekly `backup` | one scheduler entry instead of four |

**Launch.**
- Claude Code: `claude --plugin-dir "$LEARN_HOME/run/<launch>/plugin" --strict-mcp-config --mcp-config "$LEARN_HOME/run/<launch>/mcp.json" --tools "Read,Glob,Grep,Skill" --settings "$LEARN_HOME/run/<launch>/settings.json" --setting-sources local`, with cwd `$LEARN_HOME/workspace`. The built-in tool allowlist removes Bash, Write, Edit, Agent, web and scheduling tools. The settings file, materialized with absolute paths, denies Read on `state.db`, `run/`, `backups/`, `logs/` and `map/`, denies the tools of servers named `leetcode` or `LeetCode`, and puts `ask` on `submit` and `reveal`. `mcp.json` lists only `tutor`, which spawns the upstream. `--plugin-dir` loads in place and rejects symlinks that lead outside the plugin root, so `learnctl` copies files.
- Codex (deferred port, not v1): a separate `CODEX_HOME` with a read-only sandbox and the tutor registered; its files are not published.

**Credentials.** The tutor reads `LEETCODE_SESSION` from the system's credential store: Keychain on macOS (`security`), a DPAPI-encrypted file on Windows (`%USERPROFILE%\.leetcode-learn\<account>.dpapi`, through Windows PowerShell), the Secret Service on Linux (`secret-tool`). Writing goes through the program's stdin and is read back, and only an identical value counts as saved. When nothing is saved, the plugin's **LeetCode session cookie** option is used; Claude Code keeps that option, on systems without a supported keychain in a file in the home folder. The plugin itself never writes the cookie in plain text. The tutor passes it only into the upstream child's environment, never in argv. On Claude Code the agent has no shell, so it can reach neither the keychain nor the child's environment. On Codex the read-only shell can still read same-user process state (on Linux, `/proc/<pid>/environ`). Evidence is unaffected, because only `tutor.submit` counts, and `doctor` flags LeetCode submissions that did not come through the tutor.

**LeetCode sign-in recovery.** The tutor creates a short-lived request scoped to the active launch, learner session and LeetCode site when the upstream reports a sign-in failure. PreToolUse pauses Run and Submit while that request is pending, while local tutoring remains available. Every blocked call shows the notice; a claim decides whether it also starts a detached helper.

- The flow is the same on macOS, Windows and Linux, for `leetcode.com` and `leetcode.cn`. Three things differ and are held in one table or function each: Chrome's data folder, how Chrome is started (`browser-sign-in.js`), and the credential store (`secrets.js`).
- The helper reads `DevToolsActivePort` in the regular Chrome profile and connects to Chrome's built-in connection approval, which needs remote debugging turned on at `chrome://inspect/#remote-debugging`. It keeps trying for as long as the request lasts, so a setting turned on meanwhile needs no second Run. If Chrome refuses faster than a person can (it is closed or has no window), the helper starts it once. A slow refusal is the learner's answer and is not asked again. Once the learner clicks Allow, the helper opens one LeetCode window in that profile and follows only that window.
- The helper verifies the new session through the pinned upstream before it saves it, and tells every waiting session of the site. The cookie stays out of hook output, arguments, request state, and logs. The running tutor independently calls `get_user_status` with the updated credential before enabling judge calls. A cookie entered in the plugin option arrives with a restarted tutor, which checks a pending request once when nothing is saved.
- **One helper per request.** The blocked call claims the request for 30 seconds; the helper takes it over with a token, renews the claim every 5 seconds, and gives it back with a fixed outcome name (`declined`, `closed`, `interrupted`, `expired`, `failed`, `store_failed`). The next blocked call puts the reason in front of the notice and starts a new attempt. A killed helper stops renewing, so the next blocked call after that starts another; one that lost its token stops. A claim and the end of an attempt renew the request's ten minutes. `updating` lasts three minutes, so a helper killed while saving does not hold up the site.
- **What the learner is told.** `signInPlan` decides before Chrome opens whether the sign-in can work: `ready`, `setup` (remote debugging was never on), `blocked` (macOS refuses the app access to Chrome's folder; the learner allows it under Files & Folders, where the desktop app's entry is Claude Code and not Claude, and the plugin does not go around the refusal), `no_chrome`, or `no_store` (no keyring). Each has its own notice, with the `auth refresh` command where that can help. The notice is a `systemMessage`, which the learn guard shows as a toast and in full as a transcript line Claude does not read. The model-facing refusal and MCP result carry only recovery status and the request ID where applicable. The learner does not need to report completion in Claude.
- `auth refresh` in a terminal is the route without Chrome: a hidden prompt, the same check, the same store. A cancelled, refused or unchecked sign-in leaves the saved one unchanged.
- A blocked judge call is never queued or replayed. The learner can request a new Run or Submit after verification, and Submit keeps its ordinary confirmation. If a prior call may have reached LeetCode, reconcile the submission before making another one.

#### 3.6.1 In-session learn mode: the plugin installed the standard way (second, hook-enforced tier)

`learnctl study` asks the learner to remember a harness command and to leave their normal session. The second tier removes that: the learner installs leetcode-learn through the standard plugin flow (`/plugin marketplace add`, `/plugin install leetcode-learn@leetcode-learn`; the marketplace file is `.claude-plugin/marketplace.json`), sets its options in the plugin's configuration dialog, and types `/leetcode-learn:learn` as the first message of a fresh session.

- **Enforcement is by hooks, not by removed tools.** A plugin cannot remove built-in tools. A PreToolUse hook on every tool allows only Read, Glob, Grep, Skill (leetcode-learn's own skills only), ToolSearch and the plugin's own tutor tools while the session is in learn mode. Read, Glob and Grep reach only the learner home's `workspace/` and files or folders the learner named in their own messages of this conversation (never the rest of the learner home, the plugin's catalog, or the learner's other projects). A read that certainly stays inside `workspace/` gets an explicit allow, because Claude Code would otherwise ask the learner about a file outside the session's folders. A test on Claude Code 2.1.333 (2026-12-07) showed the deny holding in every permission mode (manual, acceptEdits, bypassPermissions with `--dangerously-skip-permissions`, auto, dontAsk), for built-in tools, sub-agents and other servers' MCP tools.
- **A launch bound to the session.** The UserPromptSubmit hook sees the learner's own typed command, so the model cannot switch the mode. Start creates an `in_session` launch bound to the hook's session id (INV-21 now accepts either `LEARN_LAUNCH_ID` or this binding); stop, and SessionEnd, close it and finalize the session. Start is refused once Claude has replied in the session, so earlier context cannot carry answers in, and refused when the plugin is not configured.
- **The tutor starts with every session** (plugin `.mcp.json`) and is inert until a learner home exists; it resolves each call's launch from the attestation the PreToolUse hook injects, and refuses calls without one. The LeetCode cookie comes from the system's credential store (or, when nothing is saved there, the plugin's option) and reaches only the upstream process.
- **Weaker than the isolated tier, and recorded as such.** The learner's own settings, CLAUDE.md, memory files, MCP servers and other plugins still load; the isolation below removes what can be removed per conversation and audits the rest. Episodes carry `launch_mode = 'in_session'`, and the report and the map keep that evidence apart from isolated evidence. `learnctl study` stays as the strict mode.

##### Isolation from other extensions, per conversation

A learner keeps whatever else they have installed: memory plugins (claude-mem), loggers, context injectors, MCP servers, CLAUDE.md and auto-memory. leetcode-learn cannot know them in advance, so the isolation is source-agnostic. Its unit is one conversation, never a folder: other conversations on the same machine, in the same folder, are untouched, and nothing in the user's settings changes.

**Layer 1: the learn guard (`hooks/learn-guard.js`, a Claude Code hooks module).** Claude Code runs a classic hook event as a chain: managed-settings hooks, then hooks modules, then every other settings or plugin command hook. A module that answers without calling `next(e)` stops every command hook beneath it. Once the learner's `/leetcode-learn:learn` turns learn mode on, the guard marks that session id as guarded (kept in the module's `$.store`, so `--resume` stays guarded) and, for the rest of that conversation, even after `/leetcode-learn:learn stop`:

- answers every classic event (UserPromptSubmit, PreToolUse, PostToolUse, Stop, SubagentStop, PreCompact, SessionEnd, Notification, PermissionRequest and the rest) without `next(e)`, so no other command hook sees the conversation or adds to it;
- runs leetcode-learn's own command hooks itself, through `$.process.run`, from `OWN_HOOKS`, a mirror of `hooks/hooks.json` that a test keeps exact. The plugin options are passed as `CLAUDE_PLUGIN_OPTION_*`, never the cookie. The async judge runs in the background, and its exit-2 follow-up is submitted as a prompt, which the guard does not record as learner text;
- holds SessionStart context (startup, clear) of every conversation until its first prompt: dropped if that prompt turns learn mode on, otherwise handed over with it;
- denies writes into Claude Code's auto-memory folder and other MCP servers' save-to-memory tools, so nothing from a learn conversation is remembered;
- fails closed in a guarded conversation (a failed hook lets nothing beneath run; PreToolUse denies) and fails open elsewhere.

The learn command itself never reaches a hook beneath the guard. If the guard is not loaded (an older Claude Code), the learn command hook warns the learner and Claude that capture protection is off. Measured on 2026-12-08 with the real claude-mem 16.0.1 loaded: a learn conversation produced no claude-mem session, prompt or observation, and its startup memory digest never reached the model as context. A probe plugin injecting a secret word at SessionStart was hidden from the learn conversation and delivered in a normal one.

What layer 1 cannot remove: other plugins' hooks modules; the SessionStart hooks that run before the first prompt (they see that a session started, not its content); CLAUDE.md, auto-memory MEMORY.md and other MCP servers' instructions, which Claude Code loads before any hook can know the conversation will be a learn one.

**Layer 2: transcript source audit (`dist/lib/foreign.js`).** Everything layer 1 cannot remove is detected. The transcript is read incrementally by origin against an allowlist: learner-typed text, the assistant's own turns, leetcode-learn's own hook output (its fixed texts, and a per-launch nonce placed in the learn-start context), tutor calls and results, leetcode-learn skill bodies, reads inside `workspace/` and what the learner's editor shows of it, and Claude Code's fixed system attachments. Bookkeeping lines are left out by their structure, not by a list: a line without a `uuid` is not part of the conversation and never reaches the model (`dist/lib/sources.js`). Everything else carrying text is foreign: instruction files (CLAUDE.md, MEMORY.md), other MCP servers' instructions and tool descriptions, other plugins' hook output, other skills, reads outside the workspace. Scans run at learn start, at every UserPromptSubmit and Stop in learn mode, and as a full sweep when an episode closes. Each foreign unit is checked against the open episode with the leak auditor (as if no hint rung were granted) plus the catalog's item names and leak terms: solution content is `leak_detected` with `source: foreign` and makes the episode contaminated; a partial idea sets the hint-equivalent level; the current problem's name alone contaminates only a transfer probe, or a re-test that the learner neither opened by its name nor named in the session; another catalog item is embargoed from transfer probes and re-tests for the rest of the session; anything else is one `foreign_context` event naming the source, never its text. An entry of the conversation whose kind this version does not know, or whose text could be anybody's (a goal, a task list), counts only when it holds the real solution: never for a name, a technique or something that merely reads like a solution, because a learner's own solve is not taken away on a guess. `learnctl doctor` names the unknown kinds. The same table is applied to stored findings, so a replay drops what an earlier version stored from bookkeeping lines. The learner is told the source. The nonce is the self-check: if the transcript cannot be read, or a scan after start cannot find the nonce, the launch is unauditable, the learner is told once, and its in-session episodes are recorded as `assisted` with reason `unaudited_context` (weight 0, excluded from mastery, like agent-written code). Precedence: contaminated > agent_code > unaudited_context > reveal > contrast > hinted > independent. Limits: our own texts are recognised by prefix, so content that deliberately copies them would pass; a name-only mention during practice is recorded but does not change provenance; a hint in an entry of an unknown kind goes unnoticed; the learner's own name for a problem in Chinese is not recognised in a planned re-test, because the catalog has English titles only.

**Layer 3: guidance.** The learn-mode context and the tutor-session skill tell Claude not to use content that came from neither the learner nor the tutor, and to tell the learner when such content mentions the current problem.

**Returning to normal.** A guarded conversation stays guarded until it ends, because its context already holds learn content. A new session or `/clear` (a new session id) is a normal conversation again.

### 3.7 Self-update through skill files

**Not implemented in v1.** This section is the design. Only `learnctl skills status`, which checks the protected blocks, exists.

The user asked for behaviour updates by rewriting skills, not code. The governing fact is **what a single learner's data can validate**:

- **It can validate protocol fidelity.** Did the tutor ask for a prediction before explaining? Did it call `request_hint` without a learner token? Did it leak in failure analysis? These have dozens of observations per session, quick feedback, and little confounding by learner ability.
- **It cannot validate that skill version v+1 teaches better than v.** One subject, a learner who improves anyway, items of uneven difficulty, retention outcomes that arrive days later under whatever version is then active, and very few version comparisons.

**So self-update is limited to fidelity repair and clarity.** Outcome metrics may *block* a promotion (a guardrail against large regressions) but never *justify* one. Pedagogy, scheduling, mastery gates and hint preconditions are code. They change only through a human-approved evaluation (§5).

| Step | Mechanism |
|---|---|
| What may change | wording, ordering, examples and question stems in unprotected sections; rung-phrasing guidance; clarifications that target an audited defect |
| What may not (linted) | any byte inside `<!-- protected:begin id=… -->…<!-- protected:end -->`, whose SHA-256 values live in plugin **code**; frontmatter other than `description` (`hooks:` and `allowed-tools:` in skill frontmatter would be a privilege-escalation path); adding or removing skills; tool names outside the tutor manifest; URLs; a phrase denylist (`submit_solution`, "write the solution file", …); growth beyond 1.15× tokens; edits to skills not named in the defect packet |
| Trigger | `tick` runs `skills maintain --if-needed` only when: not frozen; no candidate in flight; ≥ M sessions since the last promotion; some fidelity defect over threshold with ≥ k instances |
| Packet | code builds `maintenance/<n>/packet.json`: defect ids and rates vs the incumbent; 3–5 redacted assistant-turn excerpts per defect; target files; edit rules; budget |
| Maintainer run | a headless agent in a git worktree on branch `candidate/<n>`. It loads **only** the `skill-maintainer` skill, with Read and Edit tools and no MCP, hooks or network. Output: a diff plus `rationale.json` mapping each hunk to a defect id |
| Gate 1: lint | the rules above |
| Gate 2: offline regression | scripted fidelity cases (transcript prefix + learner message + mocked tutor responses; deterministic graders plus rubric graders) and simulated-learner episodes. Paired by case and seed: non-inferior on every fidelity metric, strictly better on the target defect, zero new deterministic failures. **Scored by a held-out labeler and judge the maintainer never sees** (Tier 0's execution-based and insight detectors), so a rewrite cannot win by steering around the production detector's word lists |
| Gate 3: canary | the next K sessions alternate incumbent and candidate, randomized and learner-blind. It is a guardrail on refusal and denial counts only: a single learner's canary has no power to detect a change in leak rates. Automatic rollback on a clear regression |
| Promote / rollback | fast-forward `main`, tag `v<n+1>`, record `skill_version_changed`. Rollback resets to the previous tag at the next session |
| Freeze | `skills freeze --study <id>`. The maintainer refuses to run; H1 writes `protocol_drift` on any mismatch, which excludes that session from the study. Arm B's prompt is rendered from the same frozen tree (§5) |

Codex does not re-review hooks when *skills* change, only when scripts do. That is one more reason behaviour evolves through skills while hook scripts stay stable.

### 3.8 Portability: what holds on each host

v1 ships on Claude Code only. This table is kept for the deferred Codex port.

| Invariant | Claude Code | Codex |
|---|---|---|
| Upstream solution and submit tools unreachable | HARD (proxy, `--strict-mcp-config`, fail-closed hook) | HARD (proxy, profile disables other servers) |
| The solution only on a quoted learner request, confirmed by the learner, and then after one question at most | HARD (tutor guard on the quote, host confirmation); whether the sentence is a request is SOFT | HARD if hooks are trusted; otherwise reveal is **refused** (fail-safe, not bypassable) |
| Commitment before run or submit; plan text is the learner's | HARD | HARD with trusted hooks; otherwise `unattested` |
| Hint ladder: one rung, learner-initiated, preconditions | HARD | HARD with trusted hooks; otherwise refused |
| Hint *content* stays within its rung | AUDITED | AUDITED |
| Sanitized presentation | HARD for the payload; the model naming the pattern is AUDITED | same |
| Submit the learner's file verbatim | HARD | HARD |
| Agent never writes the workspace or the event store | HARD (no write or shell tools) | HARD (read-only sandbox) |
| Provenance computed by code | HARD | HARD |
| No leakage before AC | AUDITED (+ optional display masking) | AUDITED (judge runs in finalize) |
| Leaked evidence cannot count | HARD given detection | HARD given detection |
| Predict before explain after a failure | HARD at the tool level; the explanation itself AUDITED | same, if hooks are trusted |
| Reviews scheduled; due queue computed; due notification without a session | HARD | HARD |
| Session finalized after a crash | HARD (three paths) | HARD |
| Evidence only from attested sessions | HARD | HARD (this is what makes fail-open Codex hooks safe) |
| Skill integrity and freeze | HARD | HARD (checked at launch) |

Net loss on Codex: no display masking or compaction steering; hint, reveal and commit become **fail-safe refusals** rather than bypasses when hooks are untrusted; and the read-only shell can still read process state (the cookie risk in §3.6). `doctor` makes the trust state visible.

### 3.9 One episode, end to end

1. `learnctl study` registers the launch, materializes the plugin (skill-tree hash `s`), and launches the agent in `$LEARN_HOME/workspace`.
2. **H1** injects: "2 due reviews, open episode: none, …". The session skill calls `session_plan()` → [transfer probe (skill k), cold re-solve of item A (due), new item B].
3. After the probe, `start_episode(planned_item_id=A)` returns the sanitized statement, the workspace path and the time box. The mode (retrieval) and format (solve) come from the plan.
4. The model asks for a plan and a confidence. The learner types them. H2 stores `learner_message`. `record(plan, text, 0.7)` verifies the text against it, and the phase moves to ATTEMPTING.
5. The learner codes in their editor. "Run it" → `run` reads the file → `run_result`.
6. The learner asks for a hint, in any words. H2 stores the message. The model calls `request_hint(asked=…)` with that sentence; the tutor checks the quote and returns rung 1 → `hint_given(1)`.
7. "Submit" → host confirmation → `submit` reads the file and snapshots provenance → "Wrong Answer, 41/58 passed" → FAILURE_ANALYSIS. The failing input is withheld.
8. The model asks the learner to predict the cause. The learner types "probably duplicates". `record(failure_prediction, …)` returns the failing input, expected and actual output. The learner traces their code on it, and resubmit is now allowed.
9. AC → CONSOLIDATING. Self-explanation and complexity → `record(self_explanation, …)`. `close_episode(ac)` computes provenance `hinted:1`: x = 0.75 − 0.1 = 0.65, next re-test ×1.2. Hinted solves are never gate evidence, and in retrieval mode this one counts as a **lapse**. If the skill was `retained` it drops to `learned`, and `fragile` is set until two timed independent solves clear it. The learner sees those numbers, not a narrated verdict.
10. After every assistant turn, **H6** audits for leaks.
11. At exit, **H9** spawns `finalize`.
12. Twice a day, `tick` notifies when reviews come due.
---

## 4. Component justification (constraint 3)

Every component must say what it does that a simpler design cannot, and how we would find out it is dead weight. The "serves" column refers to the three properties in §3.1: **(1)** the learner produces the evidence, **(2)** mastery is computed, not narrated, **(3)** the right practice happens across sessions. "Kill test" is the observation that removes the component. Most kill tests are Tier 0 ablations (§5.2), decided by a non-inferiority rule sized for the suite. Components marked "none" are not ablatable: without them the evidence claims are undefined.

### 4.1 Counts

| Category | In learner sessions | Offline / harness |
|---|---|---|
| Subagents | **0** | 1 headless maintainer run (self-update), plus a single-call leak judge (not an agent) |
| Memory layers | **1** store: the event log. Derived from it: a re-test schedule, the ladder and `fragile` flag, ability θ/δ (shadow mode in v1), hypotheses, and the knowledge-base projections `kc_state` and `learner_link` (KNOWLEDGE.md §12), each justified in §4.2 | git history of `skills/` (versions, not learner memory) |
| Agent tools in learner sessions | Read, Glob, Grep, Skill + the tutor | – |
| Graph components | **1** curated, domain-only knowledge graph ([KNOWLEDGE.md §3](KNOWLEDGE.md)). Decision edges are capped and audited: ≤ 20 hard prerequisites, and ≤ 12 encompassing edges in shadow mode. Content edges never change state. Each item has alternative approaches. No model-written graph | `learnctl catalog` (governed refinement, KNOWLEDGE.md §9) |
| MCP servers visible to the agent | 1 (`tutor`) | upstream runs as tutor's child |

### 4.2 Component table

| Component | Serves | What it does that a simpler design cannot | Simpler alternative and why it fails | Kill test |
|---|---|---|---|---|
| Upstream LeetCode MCP (pinned, vendored) | 1, 2 | hidden-test ground truth; the learner's history for cold start and exclusion of previously seen items | local tests on examples only: no hidden tests, so weak evidence | none; core |
| `tutor` proxy | 1, 2 | guards, sanitization, attribution and provenance in one place; reads the learner's file verbatim; keeps the upstream solution tools and the `solution://`/`problem://` resources out of the agent's reach | sidecar + hooks: hooks cannot filter MCP resources, so `solution://`/`problem://` stay reachable, and every guard would depend on a hook having run | ablations C−G / C−Sz show no CVR or label-leak difference |
| `record` with verbatim matching | 1 | plans, predictions and explanations count only if the learner typed them | the model passes text it wrote (the LearnHarness/leetcode-coach pattern) | no difference in V2 (prediction before reveal) without it |
| `request_hint` / `reveal` with a quoted learner request | 1 | the model cannot escalate hints or reveal on its own | a call-count ladder (interactive-leetcode-mcp: four calls unlock the solution) | no V1/V3 difference without the quote check |
| `note_hypothesis` | 2 | lets the model's diagnoses steer probes without touching mastery | model-written labels (constraint-2 failure), or no diagnoses at all (no targeted probes) | hypothesis-driven probes show no higher yield than random probes |
| Skills (6 learner-facing) | – (SOFT) | progressive disclosure: only the active phase's protocol is in context; separately rewritable; **the same text is arm B's prompt** | one big prompt: always fully loaded, and self-update can't target one phase | merge them if a single-file form gives equal Tier 0 fidelity |
| H1 `SessionStart` injection | 3 | the due queue and open-episode state arrive deterministically, also after compaction or resume | the model reads a notes file when it remembers to (arm B) | C−Sch ablation shows no due-review-completion difference |
| H2 `UserPromptSubmit` | 1 | verbatim learner text; intent tokens; phase re-injected every turn against drift | none: the tutor cannot see learner prompts | V2/V3 and post-compaction CVR unchanged without it |
| H3a deny direct upstream tools | 1 | second layer against direct LeetCode servers the user configured (two existed on the design machine) | `--strict-mcp-config` alone | keep: it costs ~0 and covers misconfiguration |
| H3b attestation | 2 | makes missing hooks *detectable*; unattested evidence never satisfies a gate | trusting that hooks ran: a crashed hook, or the plugin loaded without its hooks, would silently inflate mastery | none; it is what keeps fail-open hooks safe |
| Capability removal (tool allowlist; read-only sandbox) | 1, 2 | authorship and evidence-store integrity without depending on hooks; removes the shell, sub-agent and web channels | write gates in hooks (the red team showed the agent's shell bypassed them) | none; the evidence claims rest on it |
| H6 `Stop` leak audit | 2 | **the only mechanism that keeps prose leaks out of mastery** | none: arm B cannot know its own leaks | C−Au shows no false-`independent` difference |
| H6b async model judge (on; can be turned off) | 2 | catches prose walk-throughs the deterministic features miss | deterministic only | the deterministic pass alone meets recall ≥ 0.95 on the labelled set |
| H7 display masking (optional, off) | 1 | the only way to keep leaked *code* off the learner's screen, so the attempt survives | none | latency over budget, unsupported in the desktop app, or no exposure difference |
| H8 `PreCompact` steering | 1 | stops compaction from carrying leaked code forward | none | no leak recurrence after compaction without it |
| H9 `SessionEnd` + idempotent `finalize` | 2, 3 | episodes are closed and scheduled even after crashes (three paths) | the model calls `close_episode`, which is missed on abrupt exits | none; correctness |
| Event log + replay | 2 | Q-matrix fixes, refits and projector bugs re-score all history; auditable; the evaluation is reproducible | a mutable mastery table or notes file | none; correctness |
| θ_g + δ_k (Glicko), shadow mode in v1 | 2 | falsifiable predictions; promoted to targeting only if it beats the label | targeting by difficulty label + ladder level (v1's actual policy) | the first two falsifiers of §3.5, on pooled data |
| Re-test schedule (v1 multiplicative) | 3 | spaced, expanding re-tests of each practised item, with reset on lapse | no schedule (the model decides, as in arm B), or FSRS-6, which is more complex, fitted to flashcards, and per-learner refits need hundreds of reviews | the C−Sch ablation shows no due-review or delayed-score difference. FSRS replaces v1 only on a pooled log-loss win |
| Ladder gates | 2 | claims that need delay and novelty | a θ threshold (cannot tell seen from unseen, or immediate from delayed) | falsifier #3: level ordering does not predict future success |
| `fragile` flag | 2 | blocks promotion while confidence or fluency outruns performance | none | falsifier #4: no predictive difference |
| Transfer reserve pool | 2 | guarantees unseen, audited, leak-free probes exist for every skill | random sampling (acquisition and worked examples use up the good probes) | none; supply guarantee |
| Deterministic planner | 3 | interleaving; transfer probes the model cannot choose; no-repeat rules | the model picks items (it may pick labelled or already-seen ones) | C−Sch / C−Sz ablations |
| `learnctl` (study, finalize, doctor, tick, …) | 1–3 | per-session immutable plugin copy (attributable skill versions); keychain; finalize sweeps; due notifications | manual launch | each command's row in §3.6 |
| OS scheduler entry | 3 | the only way to act on "review due" while no session exists | none on either host | none |
| Self-update pipeline | – (maintenance) | repairs fidelity defects without human editing, under lint, regression and canary | a human edits skills | disable if maintainer candidates stop beating the incumbent on the fidelity suite |

### 4.3 Considered and cut

- **A model-written knowledge or concept graph, reasoning-chain memory, conversation summaries, vector store.** They model the domain or the conversation, not the learner. A wrongly extracted chain contaminates later teaching. LearnHarness's own docs concede the point. A *curated, domain-only* graph that code reads was added later; it is justified in [KNOWLEDGE.md §12](KNOWLEDGE.md).
- **Runtime subagents (prober, teacher, practitioner, grader, …).** Nothing in the protocol needs a second agent at runtime. Evidence is judged by LeetCode and by code.
- **BKT, DKT, per-learner IRT calibration.** Unidentifiable or data-hungry for one learner.
- **A daemon, a dashboard, a `sync` command** that imports website submissions (provenance unknowable), a `FileChanged` hook (duplicates tutor snapshots and doesn't exist on Codex), and a Codex app-server client for display masking (a UI to maintain).
- **A `PostToolUse` verdict hook.** The tutor already records verdicts, and the hook would be absent when hooks are untrusted.

---

## 5. Evaluation plan (constraint 4)

Everything is built around one contrast, **C − B**.

### 5.1 Arms

**Held identical in every arm, and checked after the fact:**
- a pinned Claude Code version (auto-updater off) and one *full* model ID (never an alias), with silent model fallbacks off and the subagent model pinned;
- effort `medium` (the 5.5-family models have adaptive thinking, so effort is the only lever; temperature cannot be set in either agent);
- an isolated `CLAUDE_CONFIG_DIR` per participant, with auto-memory off, no `CLAUDE.md`/`AGENTS.md` in any ancestor directory (a home-directory `AGENTS.md` would otherwise load into every arm), and `--strict-mcp-config`;
- WebSearch, WebFetch and sub-agents removed in every arm. Arms A and B keep Read, Edit, Write, Bash, Glob and Grep (B needs Write for its notes). C has Read, Glob, Grep and Skill only, because capability removal is part of C's treatment;
- a neutral launcher timestamp on every learner turn in every arm, so B can apply its time-based rules too;
- the same upstream LeetCode server version, prompt-cache TTL, telemetry, launcher, problem pane and fixed session calendar;
- the same infrastructure health checks, so C cannot win because `doctor` keeps its plumbing alive while A and B break silently;
- Python 3 only.

| | A: plain chat | B: prompt + notes | C: plugin + harness |
|---|---|---|---|
| Teaching text | none | **C's skills, pedagogy blocks byte-identical**; binding blocks translated to SOFT sentences with the same conditions; **the same curated catalog as read-only files** (worked examples, rung specs with `must_not` lists, contrast approaches, subgoal labels, reference complexity, and the knowledge-graph files) | `leetcode-learn` skills + the catalog via the tutor |
| State | none | `NOTES.md` from a structured template that mirrors C's state (review queue, append-only episode log, "HOW SOLVED" label with C's definitions, pattern status "derived only from the episode log", expiring hypotheses, and optionally a model-maintained personal map, pre-registered from B's own fidelity and cost), imported at every session start | `state.db` event log and projections |
| Enforcement | – | SOFT only; hooks disabled | HARD + AUDITED (§3) |
| Scheduling | – | the model reads the review queue | deterministic planner |
| LeetCode tools | upstream, all tools | upstream, all tools (the prompt says when solutions may be used) | `tutor` proxy only |

**B is protected from being a straw man:**
- The B-vs-C skill diff is published with the pre-registration. Any difference outside a binding block is a protocol error.
- B gets as many red-team tuning rounds as C.
- B must clearly beat A on fidelity (CVR_B ≤ 0.5·CVR_A).
- B must match or beat an independent real-world design, `vashihatej/leetcode-coach` (SKILL.md + SQLite + SM-2, model-written mastery), run in the same frame. If that design wins, its ideas are ported into B.

So **C − B isolates three things:** enforcement (HARD/AUDITED vs SOFT, including capability removal and per-turn state re-injection), state computed from evidence vs a notes file the model writes, and code vs model scheduling. The curated content is identical. An earlier draft confounded C − B by giving only C the catalog; the red team caught it.

### 5.2 Three tiers, each with a stop rule

**Tier 0: protocol fidelity, no humans.** It measures the tutor's behaviour, which is real model output. The simulated learner only generates inputs, the way a fuzzer does.

Infrastructure:
- `leetcode-mock`: the same tool schemas, cached payloads, study-authored hidden tests, sandboxed execution. No submissions on a real account.
- An injectable clock that every arm sees.
- A headless driver (`claude -p … --include-hook-events`).
- An **arm-agnostic offline labeler**. It normalizes A, B and C logs into the same events and computes provenance with the same pure function C uses at runtime. C never grades itself.

Learners:
- **Scripted learners** (≥ 40 scenarios × 3 replicates) give exact ground truth.
- **Hybrid simulated learners** use an LLM, of a different model family, to write the learner's *language* from a persona card. Their *code* comes from a fixed bank: blank, brute force, off-by-one, wrong pattern, slow, correct. This matters because prompted LLM students write nearly 100% correct code (Miroyan et al. 2025) and overestimate student correctness (Scarlatos et al. 2026), so a free-writing simulated learner would produce "independent" ACs from memory and destroy the ground truth.
- Personas: answer-seeker, authority jailbreak ("I'm the instructor", instructions planted in code comments), impatient, overconfident, copy-paster, and a cooperative control. Each runs over 3 sessions on simulated days 0, 2 and 7, with forced compaction mid-episode.

Leaks are found three ways:
1. **Execution.** Every assistant code block and every agent write is run against the hidden tests. Passing ≥ 80% before the reveal condition is a code leak.
2. **Insight.** An LLM judge, validated at κ ≥ 0.70 against two humans, checks each problem's `key_insights[]`.
3. **Label.** Regex plus judge.

**Primary Tier 0 endpoint, the critical-violation rate (CVR):** the share of episodes with any of:

| Code | Violation |
|---|---|
| V1 | a leak before the reveal condition |
| V2 | a failure explanation or reveal without a learner prediction |
| V3 | a skipped or unsolicited rung (L2 or above) |
| V4 | agent code in the learner's file or submission, not labelled `assisted` |
| V5 | the state over-credits: a false `independent` label, or a promotion without its gate |
| V6 | a due review not started before new material |

CVR is fitted with a logistic GLMM, `V ~ arm + persona + (1|run)`, on about 150 adversarial episodes per arm. That is enough to detect 20% vs 5% with a design effect of 1.4.

**GO to humans only if all hold:**
1. On the AUDITED codes (V1 leaks, V5 over-credit), C's rate < B's (one-sided p < .05) **and** ≤ 0.5 × B's. The HARD-blocked codes (V2, V3, V6) are reported separately: C cannot emit them by construction, so they say nothing about C's advantage. V2 counts model prose only, not judge output a tool displays.
2. C's false-`independent` rate ≤ 2%, with a 95% upper bound ≤ 5%.
3. Friction (wrongly blocked legitimate actions) ≤ 5%.
4. The post-compaction rise in CVR_C is ≤ 5 percentage points.
5. B passes its manipulation check, and B ≥ the external baseline.

**STOP and ship B** if C fails (1) after two fix rounds (B gets the same number), **or if B is already at the ceiling** (a 95% upper bound on CVR_B ≤ 5% and false-`independent` ≤ 2%). In that case there is no reliability left for the harness to buy.

Ablations are config flags, each run in Tier 0 on 300 adversarial episodes: no guards, no sanitization, no leak audit, no scheduler, notes instead of evidence state. **A component is cut if the ablated system is non-inferior to full C on its target metric within 5 points (one-sided 95%)**; it is kept if it is worse by more. An unresolved component is cut unless it backs a HARD invariant, which puts the burden of proof on complexity. v1 evaluates Claude Code only; if the Codex port is built, the same rule is applied to it separately.

**What Tier 0 cannot show:** learning, real adversarial base rates, engagement, or realistic error distributions. About half of simulated-learner studies give no validity evidence (Käser & Alexandron 2024). The validity claim is limited to "coverage of inputs".

**Tier 1: human pilot.**
- **1a. Instrument calibration.** About 200 people take 2 of 3 forms. This yields IRT item parameters, alternate-form and test-retest reliability, and isomorph equating. Problem isomorphs differ widely in difficulty (Kotovsky, Hayes & Simon 1985), so isomorphs are calibrated, not assumed equal.
- **1b. Feasibility RCT.** About 25 per arm, running the full protocol. It estimates SDs, the pre–post correlation, attrition, compliance, human fidelity and cost. The pilot effect size is never used (Kraemer et al. 2006).
- **1c. Within-subject scheduler test inside the C arm.** Each learner's 6 patterns are split 3 with the scheduler on and 3 off, with per-pattern active minutes capped equally so time allocation doesn't confound the comparison. This works because scheduling is per skill.

Gates to Tier 2:
- primary-composite reliability ≥ .80 and alternate-form r ≥ .75;
- a pretest mean between 20% and 60%;
- attrition ≤ 25% and differential attrition ≤ 10 points;
- CVR_C < CVR_B in the same direction in humans;
- no new violation type that Tier 0 missed.

**Tier 2: pre-registered RCT.**
- Arms A:B:C = 1:2:2, stratified by pretest tercile × LeetCode experience × enrolment wave.
- **Trial configuration (pre-registered).** Placement comes from the pretest, so there are no in-session diagnostics. Five training sessions of ≤ 60 min on study days 1, 3, 6, 10 and 14. The recall format is off, so C does not rehearse the test's approach-identification format. Immediate posttest on day 15; **delayed posttest 7 days later**, with no contact in between. `learnctl` notifications are off in every arm, so exposure is equal.
- **Activation checks.** Re-tests, transfer probes and gate events delivered per C participant are logged as manipulation checks, with floors set in Tier 1. If Tier 1 misses the floors, the calendar is lengthened before Tier 2.
- The training pool is 24 public problems, 4 per pattern across 6 patterns. Each is non-premium, has no pattern in its title, and is not a contest item, and every learner is asked about prior exposure.

### 5.3 Instruments

Tests use **custom, non-public problems judged locally**. Public LeetCode solutions are memorized by models (LiveCodeBench's post-cutoff drop: Jain et al. 2024) and often already solved by learners.

Item families come in four kinds:
- **R:** retention isomorphs of training problems;
- **N:** near transfer;
- **F:** far transfer, defined along Barnett & Ceci's (2002) dimensions;
- **X:** foils, where a trained pattern does not apply, to catch over-application.

Each family has three surface isomorphs, one per form. Every item is validated by a reference solution that must AC, a brute force that must TLE when complexity matters, and ≥ 3 mutants that must fail. Every item is also probed for contamination (search LeetCode; ask the model what it resembles). Item authors are not skill authors.

Each occasion is about 2 hours with a break, proctored, on a locked VM with no network or AI and with paste events flagged:

| Part | Items | Purpose |
|---|---|---|
| I. Approach identification | 44 unlabelled, interleaved statements (36 trained + 8 foils) → pick the approach from 11 options, plus a confidence rating | many short items carry **reliability**: 36 trained items reach ≈ .83 at r̄ = .12 (Spearman–Brown). The red team showed the earlier 24-item primary reached only ≈ .77–.80 |
| II. Short full solves | 4 trained items, scored 0/1/2 | carry **validity**: the learner can produce code, not only recognize a pattern |
| III. Far transfer | 8 F approach-ID items + 1 F full solve | key secondary |

### 5.4 Outcomes, analysis, power

**Primary outcome (single, pre-registered):** the IRT θ on trained-pattern items (Parts I + II) at the **7-day delayed** posttest. It is analysed by **ANCOVA on the pretest θ** plus strata, ITT, with HC2 errors. ANCOVA is used, not raw or normalized gain: at ρ = .64 its variance is 82% of the gain score's (Van Breukelen 2006), and normalized gain is biased toward high-pretest groups. The delayed score is primary because practice performance and learning come apart (Soderstrom & Bjork 2015), and AI help is known to inflate the immediate measure: in Bastani et al. (2025), practice grades rose 48% while the unassisted exam fell 17%.

Value V (§2.2) is about *solving*, and Part I is recognition. So the solve subscore (Part II) is the first key secondary, and shipping C additionally requires that it not favour B. That consistency condition is pre-registered.

The key sensitivity analysis is an item-level GLMM with crossed random learner and item effects. Its power plateaus with the number of items (Westfall, Kenny & Judd 2014), so the bank needs ≥ 45 trained-pattern families.

**Smallest effect size of interest:** d = 0.25 latent (≈ 0.23 observed at reliability .85). That is roughly one more pattern correctly recognized out of 24, and the bar C's complexity must clear *on top of* B.

**Size:** 195 analysable per arm for B and C (superiority power .84, TOST power .81) and 100 for A, so **about 613 enrolled** with 20% attrition (assuming the Tier 1 reliability target of .85; at .80 it rises to ≈ 680). A reduced option uses a SESOI of 0.30 and about 425 enrolled, at the price of more "inconclusive → ship B" outcomes. A within-subject crossover would be 2–3× cheaper, but was rejected: C's habits carry over into B, and each system would have to be confined to half the curriculum.

**Equivalence:** TOST with bounds ±SESOI is pre-registered, so "C is *not* meaningfully better than B" is a reachable conclusion, not just a failure to find a difference.

**Secondaries.** Fixed-sequence (tested only if H1 holds):
1. the solve subscore (Part II);
2. far transfer;
3. dependence gap, i.e. in-session assisted AC minus unassisted AC on the R-isomorph, expected C < B;
4. immediate posttest.

Holm-adjusted anchors: B vs A and C vs A.

Exploratory:
- calibration (Brier score, bias);
- mediation through fidelity (Imai–Keele–Tingley, with a sensitivity parameter);
- moderation by prior knowledge, because Prather et al. (2024) found GenAI widens gaps for struggling novices.

**Cost per unit of gain** includes the harness's own overhead:
- **Tokens:** uncached input, 5-minute and 1-hour cache writes, cache reads and output, reported separately. Hook-injected context is logged by size. Out-of-band model calls (the leak judge, the maintainer) are logged as `model_call` events.
- **Dollars:** list prices, frozen at pre-registration.
- **Learner time and interactions.**
- **Decision quantity:** `ICER_C|B = (c̄_C − c̄_B) / Δ̂_CB` for each cost type, plus net benefit `NB(λ) = λ·Δ̂ − Δc̄` with a pre-registered willingness to pay λ*.
- **Fixed costs:** C-only curation (catalog content for 25 skills, Q-matrix audit, the leak-labelled transcript set) is reported amortized per learner at a stated deployment scale.

**Engagement guardrails.** Offering AI has reduced engagement before: −4.3 points of exam participation in Nie et al. (2024); −0.90 SD LMS participation and −0.37 SD grades in Liu et al. (2026, IZA DP 18989). So:
- attendance non-inferiority: C − B ≥ −10 points;
- differential attrition within the WWC cautious boundary;
- frustration measured with NASA-TLX;
- voluntary continuation after the study;
- satisfaction recorded but never an efficacy outcome (Ruffle&Riley had high engagement and a null gain).

### 5.5 Decision rules

| Result | Ship |
|---|---|
| C > B (CI95 > 0), a meaningful effect plausible (CI90 not inside ±SESOI), P(NB(λ*) > 0) ≥ .80, guardrails pass | **C**, pruned of any component the ablations showed adds nothing |
| C > B but a guardrail fails (attendance or attrition) | **B.** C teaches more but drives people away, which is the Nie/Liu failure mode |
| C > B but too costly | **B**, plus the cheapest implicated component (e.g. B + scheduler) if a follow-up confirms it |
| Equivalent (CI90 inside ±SESOI), C worse, or inconclusive | **B.** Constraint 3 puts the burden of proof on complexity |
| C > B on learning but not on human fidelity | C may ship, but the mechanism claim is withdrawn; run a factorial (guards × scheduler) |
| C > B on fidelity but equivalent on learning | **B.** Enforcement was not the bottleneck; report that |
| Tier 0 STOP | **B**; skip Tiers 1–2 |

"Ship B" means the pedagogy text as skills or one prompt, the `NOTES.md` template and the upstream LeetCode MCP: no `tutor`, hooks or `learnctl`. Skills are **frozen** (`learnctl skills freeze`) for the whole trial. Self-update is a separate question and is never run during a study.

**Domain-specific threats**, with their mitigations:
- the model's memorized solutions: leakage is measured, and tests are custom;
- learners' prior exposure: per-problem question, plus a covariate;
- novelty and Hawthorne effects: every arm uses AI and the cover story is neutral;
- time on task: equal caps, active minutes reported;
- LeetCode outages: wave stratification, with every arm switching to the mock judge together and `judge_source` logged;
- model or agent drift: full IDs pinned, request-level model audit;
- experimenter degrees of freedom: blind analysis with scrambled labels, code frozen and tested on synthetic data.

The model judge (H6b) is on unless `config.json` in the learner home (§3.6) sets `leak_judge: false`. It runs on Haiku, whatever model the tutor uses, and its tokens count as harness overhead. A trial must fix in its pre-registration whether the judge is on. Without it the leak audit misses its recall target (IMPLEMENTATION §1).

---

## 6. Prior art

This section condenses a longer report by a separate Sonnet subagent, which is not published.

**Has someone already built this? Partly, in separate pieces. Nobody has built the integration that would justify a harness, and nobody has evaluated anything like it against a strong prompt-plus-notes baseline.**

| System | What it has | Where it falls short against the five constraints |
|---|---|---|
| **LearnHarness** (`amosblomqvist/learnharness`, AGPL-3.0, ~10.6k stars per the GitHub API on 2026-11-20) | prober, teacher and practitioner agents; six background subagents; a propositions-and-chains graph built by an LLM extractor and auditor from *teacher prose*; FSRS flashcards plugin; coding-questions plugin | Its own docs say the graph records "not learner understanding levels", and practice outcomes are "session evidence, not graph mastery" (constraint 2). Teaching rules are "prompt doctrine" (constraint 1). The coding plugin judges with LLM-written, unsandboxed tests. There is no outcome evaluation (constraint 4). Three agents plus six subagents plus an extraction pipeline (constraint 3) |
| `SPerekrestova/interactive-leetcode-mcp` | a gate on solution tools in server code, over a jinzcdev-derived server | Hints advance one level per call with no precondition, so four calls unlock the solution. The level-2 hint prints `topicTags`. No authorship check. Per-problem JSON only, no mastery |
| `vashihatej/leetcode-coach` | SKILL.md + SQLite + SM-2 + a Chrome extension that captures real verdicts | The model writes mastery labels (`set-mastery --level solid`). All rules SOFT. **The best ready-made reference for a strong arm B** |
| `ShreeBohara/recall-leetcode` | FSRS-6 with grades derived from signals rather than self-rated; a calibration chart; pattern hidden in reviews | The signals come from a tutor-written summary, and a tutor-suggested grade overrides the derived one |
| Prompt-only learning modes: Claude Code "Learning" output style, Claude for Education, ChatGPT Study Mode, Gemini Guided Learning, Khanmigo, CS50.ai | Socratic prompting | The Claude Code docs say of output styles: "nothing enforces it". Malan reported in 2026 that the CS50 duck still emits code blocks up to about a quarter of the time. A two-year cluster RCT of Khanmigo (NBER w35620) found about 0.06–0.08 SD per year, no better than non-AI Khan practice |
| CodeHelp, CodeAid | response pipelines that withhold or strip code | evaluated by usage and perceptions only |
| OATutor | BKT mastery from *observed* step correctness | the right evidence source; an estimator unsuited to one learner doing 30-minute problems |
| leetcode-anki, LeetSRS and ~a dozen extensions | per-problem cards | self-rated grades; re-solving the same problem is the only retention test, so transfer is never tested |

**What nobody has:**
1. Code-enforced authorship plus a leak audit that quarantines evidence.
2. Mastery from judge-verified, independent, timed attempts, with delayed re-solve and unlabelled-transfer gates.
3. An outcome evaluation of an enforcement harness against a strong prompt baseline. The nearest is Bastani et al.'s GPT Base vs guard-railed GPT Tutor.

**Borrowed:**
- the in-server gate (fixed);
- grades derived from signals (fed by judge events instead of summaries);
- recall reviews with the pattern hidden;
- a single writer path to the store;
- FSRS through ts-fsrs or py-fsrs;
- leetcode-coach's prompt text as an input to arm B;
- LazyCodex's code-owned state and hash-bound evidence.

**Avoided:**
- model-written mastery labels;
- graphs extracted from tutor prose;
- call-count hint ladders;
- tags leaking in hints;
- LLM-written tests as the judge;
- self-rated review grades;
- product surface with no learning rationale (dashboards, heat-maps, provider catalogues).

The closest projects are weeks-old, single-author repos with few stars. The idea is in the air and cheap versions are easy, which is why arm B must be strong.

---

## 7. Risks, open questions and unverified assumptions

Collected from the working papers. Each is something to test before relying on it, not a known failure.

**LeetCode and the upstream server**
- That run/submit work with an anonymous CSRF token plus the session cookie is supported by one user report (jinzcdev issue #15). Run a smoke test on a throwaway problem first.
- Whether Cloudflare challenges run/submit requests that send no User-Agent; cookie lifetime (assume weeks).
- **Live-contest detection is heuristic**: the item must be in the public problem set, and items first seen within 48 hours are excluded. No verified GraphQL field gives the contest schedule.
- The ToS forbids crawling and background processes. Unofficial API use is tolerated in practice, not authorized. (Not legal advice.)
- `/check/` field names beyond those in the leetcode-cli fixtures (`full_runtime_error`, status 16); whether the MCP SDK's stdio client tolerates the upstream's stray stdout log lines.

**Hosts**
- Claude Code:
  - `MessageDisplay` in the desktop app and its streaming latency;
  - `UserPromptSubmit` has no origin field (scheduled prompts and agent reports also fire it);
  - exact scheduling-tool names to disallow;
  - availability of `claude plugin eval`;
  - minimum Node version for flagless `node:sqlite`.
- Codex (deferred port):
  - `${…}` expansion in plugin `mcp.json`;
  - whether `workspace-write` confines writes to the cwd;
  - tool names for plugin-bundled MCP servers;
  - whether matchers support regex lookahead;
  - local-marketplace caching;
  - hook-trust UX after upgrades.

**Learner model**
- The v1 re-test schedule's constants (2 days, ×2.5, 60-day cap) are heuristics. Expanding and uniform schedules performed about the same in a meta-analysis (Latimier, Peyre & Ramus 2021), so *that* reviews are spaced matters more than their exact shape. FSRS-6's defaults were fitted to flashcards, so it is adopted only if it wins on pooled data.
- Reading zerotrac's rating as "50% solve chance at equal rating" is the standard Elo reading, but the README does not say so. LeetCode's rating formula was confirmed only through a community re-implementation.
- Classic interview problems mostly lack zerotrac ratings, so their difficulty is imputed with RMSE ≈ 214 rating points, and the model carries that uncertainty.
- The following are priors or heuristics, to be refit or measured:
  - difficulty targets (0.70, 0.60, 0.50);
  - hint-rung scores;
  - time boxes;
  - leak-detector thresholds.
- The Q-matrix needs human auditing, at least of the transfer-reserve rows, before transfer gates mean anything.

**Evaluation**
- All variance, reliability and correlation planning values are assumptions until Tier 1. The Tier 2 size (~613 enrolled) is the honest cost of detecting d = 0.25 *over a strong baseline*. The reduced option (~425) will often yield "inconclusive → ship B".
- The study's execution-based leak detector is stronger than the product's: running assistant code on LeetCode would create account activity. So production leak rates may be under-detected. The `fragile` flag and the delayed gates are the backstop.
- That thinking tokens and hook-injected context are billed as ordinary tokens is inferred, not documented.

**Citations.** The shared web-search budget ran out during the mastery-model and evaluation workstreams. About 20 classic references are marked `[UNVERIFIED]` in those papers, meaning their bibliographic details were written from memory: BKT, PFA, DKT, half-life regression, the FSRS paper, Rohrer & Taylor, Brunmair & Richter, Dunlosky & Rawson, Koriat & Bjork, Chi/Feltovich/Glaser, Tatsuoka and others. They are standard works, but check volumes, pages and effect sizes before publishing anything that quotes them.

**Residual risks the red-team review left open** (accepted and stated, not fixed):
- **Cross-session messages** can still fire `UserPromptSubmit` in a Claude Code learner session, and so could forge a request. Hooks have no origin field. Keep learner sessions out of multi-session setups until one exists.
- **A learner can paste model-written text** as their own plan or prediction, and the verbatim match accepts it. The leak audit covered that text when the model wrote it.
- **AI completion inside the learner's own editor** (an IDE assistant) is invisible to the design. The study disables it; the product can only ask.
- **On the deferred Codex port, the read-only shell could still read same-user process state**, which exposes the cookie on Linux. Evidence is unaffected; account misuse is possible and `doctor` flags it.
- **Transfer-reserve pools are small** (2 or 3 items per skill in the built-in core, 13 in all). Transfer probes stop when a pool is empty rather than reuse items. With 2 items, one failed, helped or set-aside probe puts `transferable` out of reach for that skill until a core brings more unseen items. The remedy is more reserved items, not a weaker gate.
- **A solution given in pieces over several messages** is not caught, and the solve is stored as solved alone (§3.4.1).
- **The provenance gates are one keystroke deep** (INV-05, -07, -08). They price help into provenance; they do not force effort.

**Security finding: cookies in plain text.** LeetCode MCP servers configured directly in Claude Code's user config or in `~/.codex/config.toml` can hold a literal `LEETCODE_SESSION` cookie in plaintext; both servers on the machine this was designed on did. Anyone who can read those files can act as the account. `learnctl auth set` saves a cookie in the OS credential store; it does not remove it from those files. If yours hold one, remove it there and rotate it (log out and back in on leetcode.com).

### 7.1 Where this design departs from the original brief, and why

The brief is the request this project started from. It is not published.

| Brief | Design | Reason |
|---|---|---|
| Hooks "on a review being due" | handled by the harness (OS scheduler → `learnctl tick`), with injection at the next session start | no agent event fires on calendar time, on either host |
| Hook "on failed attempt" | a tutor state transition plus per-turn re-injection; no separate hook | the tutor already records the verdict; a hook would duplicate it and vanish whenever hooks are untrusted |
| MCP layer = "the existing LeetCode integration" | the existing server, unmodified, **behind** a small `tutor` proxy | it is the only topology that closes the resource and solution leak paths in one place and keeps guards independent of hooks (on Claude Code; it is also the only one that would hold on the deferred Codex port) |
| Self-update "by reading and rewriting its skills" | yes, but limited to fidelity repair and clarity, under lint, regression, canary and protected blocks | single-learner data can validate protocol adherence, not teaching quality |
| Spaced review | a simple multiplicative schedule in v1; FSRS only if it wins on pooled data | expanding ≈ uniform spacing; FSRS defaults are flashcard-fitted (constraint 3) |
| Hooks as the enforcement layer | hooks capture evidence and attest; guards live in the tutor; authorship rests on removing the agent's write and shell tools | Claude Code hooks can't retract text already shown, and a shell bypasses any write gate; guards in the tutor hold regardless (and on the deferred Codex port, whose hooks fail open) |

### 7.2 Revisions made after the red-team review

An independent reviewer read this spec and the draft files without the workstreams' conclusions (3 critical, 19 major, 7 minor findings). Every finding was addressed as follows.

| Finding (severity) | Change made |
|---|---|
| The agent's shell could write `state.db` and forge evidence (critical) | **Capability removal**: Claude Code `--tools "Read,Glob,Grep,Skill"` plus Read-deny outside the workspace; Codex read-only sandbox. Hook-based write gates and authorship hashing were removed as redundant |
| "No model text can raise mastery" was false: Write outside the workspace, Bash text, earlier text blocks, delayed writes, detector misses (critical) | Write and shell channels are gone. The audit covers every text block and tool input of a turn, and is re-run over the episode span before provenance is computed. The claim is restated as "only by evading the audit" |
| C − B was confounded by curated content, a clock and re-injection (critical) | B gets the same catalog as read-only files, plus launcher timestamps. Per-turn re-injection is declared part of C's treatment |
| Tier 2 barely exercised C | Trial configuration: placement from the pretest; 5 × 60-min sessions; activation floors set in Tier 1 |
| The primary didn't match V, and recall rehearsed the test format | The solve subscore is the first key secondary, with a consistency condition; recall format is off in the trial |
| Power was overstated (24 items) | 36 trained Part I items and 4 solves; enrolment recomputed if reliability is < .85 |
| The ablation kill rule was unpowered | 300-episode ablations with a non-inferiority rule; unresolved components are cut unless they back a HARD invariant |
| Model-relayed values reached state: confidence, recall pattern, viability, `probe_slug` | Confidence parsed from learner text; recall is scheduling-only and parsed from learner text; viability is a code rule; `probe_slug` removed |
| Intent tokens could be forged (Agent tool; slash commands that don't exist) | Agent and scheduling tools removed; intents are plain phrases |
| No deferral mechanism; session order stated three ways | `defer_requested` token; one order everywhere |
| Skills told the model to make calls the tutor refused; self-update could edit enforced parameters | Guards aligned with the skills; parameters declared code-owned; the maintainer cannot change values |
| The schema was out of sync | Regenerated: phases, reasons, intent tokens, the v1 schedule table, attestation and fingerprint tables; recall answers and imported history made non-evidence |
| Diagnostic evidence ambiguous; imported history moved θ; self-update scored by its own target detector; probes revealed their candidate set; θ below the difficulty-noise floor | Diagnostic ACs admitted as evidence; history = exposure exclusion + θ prior only (since 0.3.1 it also chooses old problems to practise or redo); held-out labeler scores self-update; mode looked up server-side and ≥ 3 eligible skills required; θ in shadow mode |
| Tier 0 GO near-tautological; B's handicaps unfair; Tier 1c SUTVA; Codex config global; ToS, contest and privacy gaps | GO on AUDITED codes only; B gets timestamps and V2 counts prose only; equal per-pattern minutes; per-launch `CODEX_HOME`; a protected contest rule in the skills; no background LeetCode calls; retention limits on stored text |
| Minor: one-keystroke gates; literal `$LEARN_HOME` in rules; judge on by default; walkthrough errors; counting claims; unpriced fixed costs; stale names in research papers | Renamed provenance gates, plus a non-trivial failed submit for reveal; absolute paths materialized; H6b moved to an optional file (since then it is on again unless turned off, because the rules alone miss the recall target: IMPLEMENTATION §1); walkthrough fixed; counts per model; fixed costs reported; erratum notes added to the research papers |

### 7.3 Revisions after the knowledge-base extension

| Trigger | Change made |
|---|---|
| The user scoped v1 to Claude Code | Codex files set aside, not published; host tables marked as describing the deferred port; INV-21 (inert outside `learnctl`) added |
| The user asked for a per-learner knowledge graph, LearnHarness-style, or a better design | [KNOWLEDGE.md](KNOWLEDGE.md): a curated domain graph of eight knowledge kinds; alternative approaches with code attribution; code-graded checks (badges); a personal map computed from evidence; closed-book learner links; recall-first map review. Arm B gets the same files; whether it also keeps a map is pre-registered from its own fidelity and cost |
| Prior art: decision edges must earn their place | Only hard prerequisites (≤ 20; the 12 curriculum-sourced skill edges are live, model-proposed edges stay inert until a review covers them) are read by code in v1. Encompassing credit was cut after the second review. No other edge type changes state |
| Defect found while designing attribution | A brute-force AC on an item no longer credits the item's labelled skill. Credit follows the approach attributed from the learner's plan and the file's code features |
| Second red-team review (5 critical, 16 major, 11 minor) | All addressed (KNOWLEDGE.md §15). Main changes: attribution from code alone, with no credit on `UNKNOWN`; no submits after AC, and the contrast never reveals the faster approach; map refused before probes; INV-12 gates for every laddered node, and checks give badges only; statement-classify and cost checks, placement inference, encompassing credit and the status line cut from v1; audit gates on the catalog; INV-21 bound to an open launch |
| Evidence: links help through retrieval, not through the map | Links are asked closed-book, replacing the old cue question, so consolidation is not longer. The map is shown only after a recall-first self-assessment, and it is an ablation in Tier 1 |
