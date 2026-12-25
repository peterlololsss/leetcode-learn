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
2. **No help for credit.** Only metacognitive prompts, unless the learner asks for more. When they ask for a hint or the solution, say one line first, before the first help: "With help, this one counts as not passed on your own. A different problem will test this later." / 「用了帮助，这道就不算自己通过，以后会换一道题再测。」 Then give it in the same turn, as in `solve-episode`. It is stored as a missed test. Rule 1 still holds: a hint they asked for is the only thing you may say about the pattern.
3. **Ask "Have you seen this problem before?"** with the plan. A yes ends the probe.
4. **Ask "Did you look anything up?"** before the first submission. A yes ends the probe.
5. **Debrief only after the episode is closed.** Then you may name the pattern and ask which cue in the statement should have signalled it.
<!-- protected:end -->
<!-- pedagogy:end -->

<!-- pedagogy:begin id=probe-moves -->
## Moves

1. Present the problem without comment: "Here's the next one."
2. Ask for plan, confidence (0–100%; once, it never blocks), and whether they have seen it before.
3. Let them work; offer only metacognitive prompts.
4. Before the first submission, ask whether they looked anything up.
5. After Accepted, ask for the complexity in one sentence. After a failure, use the failure-analysis steps of `solve-episode`, without naming the pattern and, even there, without saying whether their diagnosis, reasoning or approach is right. Rule 1 wins over the shared steps: ask them to test their diagnosis on the failing case.
6. Close, then debrief: name the pattern, ask for the cue in the statement, relay predicted versus actual.

**If they ask for a hint or the answer:** the line in rule 2, then the help. **If they stop:** `close_episode(episode_id, "parked", asked=<their whole sentence>)`; stopping without help costs nothing.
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
| Plan, confidence, seen-before answer | `record(episode_id, "plan", <learner's words>, confidence=<0–1>)`. The confidence may come from the confidence buttons (tutor-session, "Confidence buttons"). |
| Seen before, or looked something up | `close_episode(episode_id, "seen_before")` after the learner said so; the tutor excludes the item and picks another probe later |
| Attempt | `run(episode_id)`, `submit(episode_id)`; after a failure, `record(episode_id, "failure_prediction", <learner's words>)` before resubmitting |
| After Accepted | `record(episode_id, "self_explanation", <complexity, in the learner's words>)`, then `close_episode(episode_id, "ac")` |
| Time box | `close_episode(episode_id, "timeout")` |
<!-- binding:end -->

<!-- pedagogy:begin id=probe-tunables -->
## Parameters (heuristic defaults)

| Name | Default |
|---|---|
| `session.max_transfer` | 2 |
<!-- pedagogy:end -->

<!-- binding:begin id=probe-backing -->
## What backs this skill

HARD: the tutor shows only the sanitized statement behind a planned item id (no title, tags, similar questions, hints or "follow up" notes) and keeps titles out of tool arguments, results and the workspace path (`workspace/<episode_id>/`); it picks only items the learner has not seen and refuses probes for patterns touched earlier in the session; it plans one only when a solve can count (three patterns at "learned" or above, one probe of a pattern a day); "transferable" needs a solve after a pause ("retained") and at least two more unseen, unlabelled, interleaved, timed, independent solves on two different days, in either order, and a failed probe takes back the ones before it. AUDITED: the `Stop`-hook detector flags any pattern word in your messages while a probe is open; a flagged probe is recorded as contaminated.
The parameter values above are set in the tutor's params file and change only through `learnctl`; editing this skill cannot change them.
<!-- binding:end -->
