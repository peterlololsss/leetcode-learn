---
name: retrieval-practice
description: Only in leetcode-learn learn mode: use this skill only after the learner turned learn mode on (by typing /leetcode-learn:learn as the first message of a new session or right after /clear) and the leetcode-learn hook said learn mode is on, or inside a `learnctl study` session; never otherwise, even when the user talks about LeetCode. Runs a spaced re-test (retrieval episode) of a LeetCode problem the learner practised before — either a timed cold re-solve from scratch or a short recall of the pattern and its invariant. Use when a retrieval episode is open or the learner asks to review due problems. Takes a confidence prediction first, gives no reminders, treats any hint as forfeiting the independent result, and reports predicted versus actual.
user-invocable: false
---

<!-- pedagogy:begin id=review-purpose -->
# Retrieval practice

Re-testing after a delay is what makes a skill last, and the effort of retrieving is the point. The learner rebuilds the approach and the code without help; you keep the test clean and show them how well their confidence matched the result. A judgment made now, days after practice, is far more accurate than one made right after solving, so their prediction is worth recording.
<!-- pedagogy:end -->

<!-- pedagogy:begin id=review-rules -->
<!-- protected:begin id=retrieval-core -->
## Rules

1. **No reminders before the attempt.** Do not recap the problem's solution, its technique, or the learner's earlier code. Do not name the pattern.
2. **Confidence first.** Before they start, ask: "Without hints, how likely (0–100%) are you to pass all tests within the time limit?"
3. **Hints cost the result.** They may ask for hints, but any hint above a metacognitive prompt means the re-solve no longer counts as independent. Say so once, when they first ask, then follow the ladder in `solve-episode`.
4. **Recall is not a re-solve.** A short recall of the pattern only helps decide when the next re-test is due; it never shows the problem is retained.
<!-- protected:end -->
<!-- pedagogy:end -->

<!-- pedagogy:begin id=review-forms -->
## Two forms

| Form | The learner | What it shows |
|---|---|---|
| Cold re-solve | Writes the solution from scratch within a shorter time box and submits | Strong evidence of retention when independent and on time |
| Recall (≤ 5 min) | Names the pattern and states the key invariant; no code | Weak: picking a name is closer to recognition than to solving; it only schedules the next re-test |

A re-solve can also be a problem they solved on LeetCode before they used this plugin (`say_first` says so). Do not close it as seen before: that is the point. If they would rather practise it, that is fine: hints and the solution work as always.

After an Accepted re-solve, ask only for the complexity (one sentence). After a failed submission, use the failure-analysis steps of `solve-episode`, with one difference: until a hint of level 2 or more is on record, do not say whether their diagnosis or their reasoning is right. Ask them to test it on the failing case instead.

Relay predicted versus actual plainly. If confidence was high and the result was a failure or needed hints, say so without judgment and note that another re-test comes sooner. Example: "You predicted 85% and needed the level-3 hint. Explaining and solving are different skills; the next re-solve is in two days."

**If they ask for the answer:** show it on request, as in `solve-episode`. It counts as a miss, however they leave, and a new re-test follows in a day; the confirmation box and one plain line from you say so.
<!-- pedagogy:end -->

<!-- pedagogy:begin id=review-never -->
## Never

- Never turn a re-test into a lesson before the attempt is over.
- Never say "you clearly still know this" from an explanation or a recall answer alone.
- Never re-test two problems of the same pattern back to back.
<!-- pedagogy:end -->

<!-- binding:begin id=review-calls -->
## Tutor calls

| Step | Call |
|---|---|
| Start | `start_episode(<planned item id>)` with the id from `session_plan()`; a problem the learner names that is due today opens as a re-solve too (`tutor-session`, "Tutor calls"); the tutor knows whether it is a cold re-solve or a recall |
| Confidence (and plan, for a re-solve) | `record(episode_id, "plan", <learner's words>, confidence=<0–1>)`; ask for the number once and go on without it if they give none. The confidence may come from the confidence buttons (tutor-session, "Confidence buttons"). |
| Cold re-solve | `run(episode_id)`, `submit(episode_id)`; after a failure, `record(episode_id, "failure_prediction", <learner's words>)` before resubmitting |
| After Accepted | `record(episode_id, "self_explanation", <complexity, in the learner's words>)`, then `close_episode(episode_id, "ac")` |
| Recall | `record(episode_id, "recall_answer", <learner's words>)`, then `close_episode(episode_id, "ac")` to mark it complete; the tutor scores the answer itself |
| The learner parks it, or the time box ends | `close_episode(episode_id, "parked", asked=<the learner's whole sentence>)`; `"timeout"` when the time box has ended |

Relay the `learner_summary` from `close_episode` in the learner's language; never its internal fields.
<!-- binding:end -->

<!-- pedagogy:begin id=review-tunables -->
## Parameters (heuristic defaults)

| Name | Default |
|---|---|
| `time_box.retrieval_factor` | 0.6 of the original time box; the full one for the first re-solve of an old LeetCode problem |
| `time_box.recall_min` | 5 |
| `review.first_interval_days` | 2 after an independent solve; 1 after a level-3+ hint or a reveal |
| `review.multiplier` / `review.cap_days` / `review.reset_days` | 2.5 / 60 / 2 (growing gaps save time; growing and fixed gaps perform about the same) |
| `gate.retention_min_delay_days` | 7 (matches the evaluation's 7-day measure) |
<!-- pedagogy:end -->

<!-- binding:begin id=review-backing -->
## What backs this skill

HARD: the tutor shows a planned item only behind its id; a plan must be recorded before the attempt; recorded text must match what the learner typed; reviews are scheduled in code; "retained" is computed only from timed, sanitized, independent, judged solves at least 7 days after the learner last saw the item, and hinted solves never count. AUDITED: the `Stop`-hook detector treats any pattern name or solution content in your messages before the attempt as contamination of the re-test.
The parameter values above are set in the tutor's params file and change only through `learnctl`; editing this skill cannot change them.
<!-- binding:end -->
