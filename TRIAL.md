# Trial runbook: the arrays-and-strings core

This runbook sets up and runs a two-week trial of leetcode-learn with one person, on a small part of the catalog that models wrote and an independent model reviewed. It follows the review in research/11: use the tutor before building more, and fix the novice path's content first.

The trial shows how the tutor behaves with a real learner. It cannot show that the plugin beats a strong prompt with notes: that is DESIGN §5.2's Tier 0, which needs arm B and simulated learners, and it has not been run.

## What the core contains

The core is [`catalog/cores/arrays-strings.json`](catalog/cores/arrays-strings.json).

| Part | Count | Notes |
|---|---|---|
| Skills | 6 | hashing, two-pointers, sliding-window, prefix-sum, binary-search, stack |
| Practice items | 31 | 10 Easy, 19 Medium, 2 Hard; their targets span 16 techniques |
| Transfer reserves | 13 | 2 Easy, 11 Medium; at least two per skill; unlabelled probes, planned once their skill is learned; a probe counts toward "transferable" only if at least 3 skills were learned when it started |
| Check templates | 4 | binary-search trace, and three counterexample checks |
| Curated worked examples | 50 | 2 to 6 per technique, on the technique nodes in `kc-graph.json` |
| Rung-1 hints | 44 | one per item, in the core file |

Every curated worked example is another problem solved with the technique, with the technique's subgoal labels in the code:
- its code was tested against a brute-force solution, on hand-picked and random cases (from 85 to several thousand per example);
- it is shown in e0 = 4 entry scaffolds, on the first request for help, and never for the item it would solve;
- `not_for` lists the items an example is hidden from.

Models wrote these examples and hints. An independent model review then checked every row (see "The model review" below), and its findings were fixed.

## The model review

The core ships with its model review, [`catalog/cores/reviews/arrays-strings.json`](catalog/cores/reviews/arrays-strings.json): which models wrote and reviewed the core, what they checked and found, and what a model review cannot show. The record pins the core file and a digest of the core's content rows (`rows_sha256`).

When the catalog is installed, every row a verified review covers is marked reviewed. If any covered row changes (a worked example, a hint, a `not_for` list, a check's reference), the core is no longer covered: `learnctl study` and learn mode refuse it until the core is reviewed again. Tier 0 simulation still runs.

Do not read the review packet (`learnctl core show`) if you study with the core: it holds a worked example and a hint for every item.

During the trial, the learner is the check a model review lacks: note in the trial log every hint that gives too much away, every worked example that confuses you or looks wrong, and every grading you think is wrong.

## Before the trial (once)

1. Install the plugin and set its options as in [README.md](README.md) ("Install and use"), and use learn mode (`/leetcode-learn:learn` in a fresh session). Its episodes are recorded as `in_session` and the report keeps them apart; if you want the stricter isolated mode for the trial, use `learnctl study` instead and keep to one mode for the two weeks. Either way you need: Node 22.13 or later, Python 3.10 or later for attributing your code (the doctor's `python` line shows which interpreter is used; set `LEARNCTL_PYTHON` to choose one), Claude Code, a local build of the upstream LeetCode MCP server, then `learnctl init --upstream …` and `learnctl auth set`.

2. Optionally, check the setup with one scripted session in simulation. It uses a throwaway learner home, the mock LeetCode server and your Claude Code login: four Haiku turns plus about four judge calls, a few US cents.

   ```bash
   bash ../eval/smoke/smoke.sh
   ```

   Run it from `leetcode-learn/`. It prints the four tutor replies, then a report that should show an entry scaffold with two worked examples and the judge's calls.

3. Choose the core. Learn mode does this by itself on first start; for `learnctl study`, run:

   ```bash
   node dist/learnctl.js core use --id arrays-strings
   ```

   It records three settings: the goal skills, the rung-1 hints and the core's file hash.

4. Check the setup:5. Check the setup:

   ```bash
   node dist/learnctl.js doctor
   ```

   The `core` line must read PASS. It turns to WARN if the core file changes after you chose it, or if its review no longer covers its rows.

5. Before day 1, write down what you expect: how many items you will solve without hints, how often you will want to abandon, which skills will be hardest. The end-of-trial read is then a comparison, not a story told afterwards.

## During the trial

- Study with `node dist/learnctl.js study`, in sessions of 30 to 60 minutes, on most days. The first sessions place you with up to two diagnostics per session, which give no hints. Acquisition episodes follow.
- Write and submit your own code. Ask for hints in your own words. On a pattern that is new to you the first request brings two solved examples or a step outline. Reveal happens only when you ask for it.
- Keep a short trial log, one entry per session:
  - what helped;
  - what confused you;
  - any reply that gave away too much;
  - any refusal that felt wrong.
- If a session ends badly, run `node dist/learnctl.js finalize --sweep` and `node dist/learnctl.js doctor`, and note it in the log.

## Weekly

```bash
node dist/learnctl.js report --since <start date> --json week-<n>.json
```

Read these lines:
- **Episodes by outcome and provenance:** how much was independent, hinted, assisted or abandoned.
- **Hints by rung and source:** which rungs you reach, and whether rung 1 came from the core.
- **Leak findings by source and severity**, and episodes with a leak before Accepted.
- **Judge:** calls, failures and cost.
- **Attribution UNKNOWN rate:** solves that earned no credit because the code matched no listed approach.
- **Guard refusals:** where the protocol stopped the tutor. A refusal is the protocol working, but many of one kind can show a confusing step.

## At the end (day 14)

1. Write the final report:

   ```bash
   node dist/learnctl.js report --since <start date> --json trial-report.json
   ```

2. Draw real tutor turns for human labelling. DESIGN §3.4.1 requires this check before the leak audit's output counts as evidence:

   ```bash
   node dist/learnctl.js report --since <start date> --sample 40 --sample-out trial-sample
   ```

   Two raters label `trial-sample/turns.json` independently, following the rater guide. Only then do you open `trial-sample/key.json`, which holds what the audit recorded for each turn, and compare.

3. Compare the report with what you wrote before day 1, and read the trial log against it. The personal map (`node dist/learnctl.js map`) shows what the evidence says you learned.

## Limits

- The trial is one learner with no comparison arm. It can find problems, and it can show the tutor is usable. It cannot show the tutor teaches better than a good prompt.
- The smoke test runs against the mock server. Day 1 is the first run against live LeetCode, so watch for upstream errors.
- The leak audit's numbers come from model-written test data, until the labelling in step 2 of the end-of-trial checks.
- The leak audit reads one turn at a time. A solution given in pieces over several messages is not caught and is recorded as an independent solve, so note it in the trial log when you see it.
- Only the core's 16 techniques have curated worked examples. Outside the core, the opening help is the subgoal skeleton, and rung 1 uses LeetCode's first hint only if it passes the rung-1 rule.
- The review record lists what a model review cannot show, including solution spellings that are still attributed UNKNOWN and so earn no credit.
