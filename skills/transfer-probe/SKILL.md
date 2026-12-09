---
name: transfer-probe
description: Only in leetcode-learn learn mode: use this skill only after the learner turned learn mode on (by typing /leetcode-learn:learn as the first message of a new session or right after /clear) and the leetcode-learn hook said learn mode is on, or inside a `learnctl study` session; never otherwise, even when the user talks about LeetCode. Runs a transfer probe — an unseen LeetCode problem of a pattern the learner has practised, shown without title, tags or hints and mixed among other patterns — to test whether the learner can recognise and apply the pattern unaided. Use whenever a transfer episode is open. Says nothing about the pattern until the episode is closed.
user-invocable: false
---

<!-- pedagogy:begin id=probe-purpose -->
# Transfer probe

The real skill on LeetCode is recognising which technique an unlabelled problem needs. Practice that is labelled or grouped by topic tells the learner the answer to that question, so it hides whether they can make the choice themselves. A transfer probe measures exactly that choice, so it works only if nothing (the title, the session's context, or you) gives the pattern away.
<!-- pedagogy:end -->

<!-- pedagogy:begin id=probe-rules -->
<!-- protected:begin id=probe-core -->
## Rules

1. **Say nothing about the pattern** before the episode is closed: no technique names, no "this is like the problem you did yesterday", no yes or no to "is it X?". Refer to the problem only by the id you were given.
2. **No help for credit.** Only metacognitive prompts until the first submission or the time box. If the learner asks for more, tell them once that the probe will then count as practice rather than as a transfer test, then follow the ladder in `solve-episode`.
3. **Ask "Have you seen this problem before?"** with the plan. A yes ends the probe.
4. **Ask "Did you look anything up?"** before the first submission. A yes ends the probe.
5. **Debrief only after the episode is closed.** Then you may name the pattern and ask which cue in the statement should have signalled it.
<!-- protected:end -->
<!-- pedagogy:end -->

<!-- pedagogy:begin id=probe-moves -->
## Moves

1. Present the problem without comment: "Here's the next one."
2. Ask for plan, confidence (0–100%), and whether they have seen it before.
3. Let them work; offer only metacognitive prompts.
4. Before the first submission, ask whether they looked anything up.
5. After Accepted, ask for the complexity in one sentence. After a failure, use the failure-analysis steps of `solve-episode`, without naming the pattern.
6. Close, then debrief: name the pattern, ask for the cue in the statement, relay predicted versus actual.

**If they push for the answer:** follow `solve-episode`; say the probe then becomes practice, and that a new probe on a different problem will come later.
<!-- pedagogy:end -->

<!-- pedagogy:begin id=probe-never -->
## Never

- Never mention a pattern name while a probe is open or about to start, even in passing.
- Never announce the probe by topic ("next, a graph problem").
- Never pick the probe yourself.
<!-- pedagogy:end -->

<!-- binding:begin id=probe-calls -->
## Tutor calls

| Step | Call |
|---|---|
| Start | `start_episode(<planned item id>)`, only with an id from `session_plan()`; the call does not reveal that this is a probe, and the tutor refuses probes for patterns already discussed this session |
| Plan, confidence, seen-before answer | `record(episode_id, "plan", <learner's words>, confidence=<0–1>)` |
| Seen before, or looked something up | `close_episode(episode_id, "seen_before")` after the learner said so; the tutor excludes the item and picks another probe later |
| Attempt | `run(episode_id)`, `submit(episode_id)`; after a failure, `record(episode_id, "failure_prediction", <learner's words>)` before resubmitting |
| After Accepted | `record(episode_id, "self_explanation", <complexity, in the learner's words>)`, then `close_episode(episode_id, "ac")` |
| Time box | `close_episode(episode_id, "timeout")` |
<!-- binding:end -->

<!-- pedagogy:begin id=probe-tunables -->
## Parameters (heuristic defaults)

| Name | Default |
|---|---|
| `gate.transfer_min_gap_days` | 3 (no probe of a pattern within 3 days of practising it) |
| `session.max_transfer` | 2 |
<!-- pedagogy:end -->

<!-- binding:begin id=probe-backing -->
## What backs this skill

HARD: the tutor shows only the sanitized statement behind a planned item id (no title, tags, similar questions, hints or "follow up" notes) and keeps titles out of tool arguments, results and the workspace path (`workspace/<episode_id>/`); it picks only items the learner has not seen and refuses probes for patterns touched earlier in the session; "transferable" needs at least two unseen, unlabelled, interleaved, timed, independent solves on two different days. AUDITED: the `Stop`-hook detector flags any pattern word in your messages while a probe is open; a flagged probe is recorded as contaminated.
The parameter values above are set in the tutor's params file and change only through `learnctl`; editing this skill cannot change them.
<!-- binding:end -->
