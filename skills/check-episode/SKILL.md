---
name: check-episode
description: Only in leetcode-learn learn mode: use this skill only after the learner turned learn mode on (by typing /leetcode-learn:learn as the first message of a new session or right after /clear) and the leetcode-learn hook said learn mode is on, or inside a `learnctl study` session; never otherwise, even when the user talks about LeetCode. Runs a short code-graded check under the leetcode-learn protocol. Use when the open episode's format is "check". The learner may be asked to trace a data structure's state after some operations, name the structure for an operation profile, or give an input that breaks a flawed procedure.
user-invocable: false
---

<!-- pedagogy:begin id=check-purpose -->
# Check episode

A check is a two- to five-minute task that makes one piece of understanding visible:
- how a structure changes;
- which structure a set of operations calls for;
- where a procedure breaks.

A correct answer earns a badge on the learner's map. Checks never change a level; only solved problems do.

The learner answers from memory, code grades the answer, and the feedback names the rule. Retrieving and predicting make understanding stick; reading an explanation mostly makes it feel learned.
<!-- pedagogy:end -->

<!-- pedagogy:begin id=check-rules -->
<!-- protected:begin id=check-core -->
## Rules

1. **The learner answers first, from memory.** Present the task exactly as the tutor returned it. Before the answer is recorded, do not work any part of it, do not restate it in a way that hints, and do not offer an example.
2. **No hints in a check, and one answer.** If the learner asks for a hint, say a check is a quick measure and "I don't know" is a useful answer too. The first answer is the graded one. If the tutor asks for a single answer, ask the learner for exactly one.
3. **Never state or compute the answer before it is graded.** That includes partial states ("after the first two pushes the heap is …"), candidate techniques and bounds.
4. **Grading comes from code.** Relay the tutor's verdict. Never re-grade it, argue with it, or give credit it did not give. If the learner disputes a grade, record the dispute in their words and move on; disputed grades are audited outside the session.
5. **After grading, teach the rule, not just the answer.** Give the one-line rule the tutor returned. Then ask the learner to say in one sentence why their answer did or did not follow it.
<!-- protected:end -->
<!-- pedagogy:end -->

<!-- pedagogy:begin id=check-forms -->
## The four forms

| Form | The learner | After grading |
|---|---|---|
| Trace | predicts a structure's state or an algorithm's output after the listed operations | walk the operations in order with them; ask at which step their prediction went wrong |
| Classify | names the structure (or combination) for an operation profile, with the operation that decided it | if wrong, contrast the two candidates using the discriminator the tutor returned |
| Counterexample | gives an input on which a flawed procedure fails | ask what property of their input breaks the procedure's assumption |
<!-- pedagogy:end -->

<!-- binding:begin id=check-calls -->
## Tutor calls

| Moment | Call |
|---|---|
| Start | `start_episode(<planned item id>)` from `session_plan()`; the result holds the generated task |
| The learner answers | `record(episode_id, "check_answer", <learner's words>)`. The tutor parses and grades the answer, and returns the verdict, the expected answer and the rule |
| Their one-sentence reason | `record(episode_id, "self_explanation", <learner's words>)` |
| The learner disputes the grade | `record(episode_id, "check_dispute", <learner's words>)` |
| Close | `close_episode(episode_id, "answered")` |
| They do not know, or ask for the answer | `reveal(episode_id, asked)`: counts as not known, and returns the expected answer and the rule |
| A wrong answer that points to a misconception | `note_hypothesis(<node>, "misconception", <one sentence>, cites=[<the check_answer>])`. It only schedules a later check or problem |

Do not write the answer, partial states or candidate answers anywhere before the grade comes back.
<!-- binding:end -->

<!-- pedagogy:begin id=check-tunables -->
## Parameters (heuristic defaults)

| Name | Default |
|---|---|
| `check.time_box_s` | set per template (120–300) |
| `session.max_checks` | 4 |
<!-- pedagogy:end -->

<!-- binding:begin id=check-backing -->
## What backs this skill

- **HARD:**
  - Code generates the task from a catalog template and a seed, and the answer key stays in the tutor.
  - Only an answer that matches the learner's own message is graded, and code grades it.
  - Classify checks are masked like probes: no node names appear in tool results while the check is open.
  - Only the first parseable answer is graded, with no partial credit; a correct answer earns a badge, never a level.
- **AUDITED:** the `Stop`-hook detector compares your messages with the check's answer key and the technique lexicon. An answer stated before grading voids the check.
- **SOFT:** how you present the task and the feedback.

The parameter values above are set in the tutor's params file and change only through `learnctl`; editing this skill cannot change them.
<!-- binding:end -->
