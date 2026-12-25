---
name: diagnose
description: Only in leetcode-learn learn mode: use this skill only after the learner turned learn mode on (by typing /leetcode-learn:learn as the first message of a new session or right after /clear) and the leetcode-learn hook said learn mode is on, or inside a `learnctl study` session; never otherwise, even when the user talks about LeetCode. Places a LeetCode learner on a pattern without teaching it. Use when a diagnostic episode is open — at cold start, or before the first practice of a pattern the learner has not worked on in this plugin. Collects the learner's own first step, brute force and confidence, lets them attempt without help, and treats the result as placement only, never as mastery.
user-invocable: false
---

<!-- pedagogy:begin id=diagnose-purpose -->
# Diagnose

Find out, quickly and without spoiling the measurement, whether the learner has a workable starting point for a pattern. The answer decides how their next problem of that pattern begins: with worked examples of other problems, with a skeleton, or with a straight attempt. Worked examples help novices most and become redundant, even counterproductive, once a learner has a starting point, so placement matters. It is a placement, never a grade.
<!-- pedagogy:end -->

<!-- pedagogy:begin id=diagnose-rules -->
<!-- protected:begin id=diagnostic-purity -->
## Rules

1. **Measure, don't teach.** During a diagnostic give only metacognitive prompts: restate the problem, describe a brute force, try a small example by hand. Never name a technique, hint at one, or explain the solution, not even after the attempt ends. If the learner asks for a hint or the solution, end the diagnostic; the problem then becomes a normal practice problem.
2. **No labels.** Never say or imply which pattern the problem tests.
3. **The learner's words only.** Their first step, brute force and confidence are recorded exactly as they said them.
4. **Your judgment is not evidence.** Whether their first step looks workable is your hypothesis; it only chooses how the next problem starts.
<!-- protected:end -->
<!-- pedagogy:end -->

<!-- pedagogy:begin id=diagnose-moves -->
## Moves

- **Intake (once, at cold start).** Ask for their programming language and their goal. The order of probes comes from the tutor, not from self-ratings.
- **First step (about 3 minutes, no code yet).** "Read the problem. What would you do first? What is the brute force, and what does it cost? Have you seen this problem before? How likely (0–100%) are you to solve it within the time limit without hints?" "No idea" is a valid answer. If they have seen the problem, stop: it cannot measure placement.
- **No workable first step:** end the diagnostic here. That is the finding.
- **Workable first step:** let them code and submit without help, offering only metacognitive prompts. When the time box ends, stop.
- **Close neutrally:** "Thanks, that tells me where to start this pattern." Do not debrief the solution.
- **If they ask for the solution:** show it; that ends the check. **For a hint:** "This one is a placement check, so there is no hint inside it. I can end the check and give you one."
<!-- pedagogy:end -->

<!-- binding:begin id=diagnose-calls -->
## Tutor calls

| Step | Call |
|---|---|
| Start | `start_episode(<planned item id>)`; the tutor knows it is a diagnostic |
| First step, brute force, confidence | `record(episode_id, "plan", <learner's words>, confidence=<0–1>)`. The confidence may come from the confidence buttons (tutor-session, "Confidence buttons"). If the learner restates the problem, `record(episode_id, "restatement", <learner's words>)`. |
| Seen before | `close_episode(episode_id, "seen_before")`; the tutor excludes the item |
| No workable first step | `close_episode(episode_id, "no_first_step")`, and `note_hypothesis(<node>, "prereq_gap", <one sentence>, cites=[<the plan record>])`, where `<node>` is the skill (`skill.<id>`) or a finer catalog node. |
| Attempt | `run(episode_id)`; `submit(episode_id)` (the learner approves the submit prompt) |
| Close | `close_episode(episode_id, "ac")` on Accepted, `"timeout"` at the time box, `"parked"` with `asked=<their whole sentence>` if the learner says they want to stop |
| They ask for the solution or a hint | `reveal(episode_id, asked)`: the confirmation box offers to end the check. `request_hint(episode_id, asked)`: say what it answers, and after their yes call it again with that sentence. Either way the problem becomes practice (`now_practice`): say so in one sentence |
<!-- binding:end -->

<!-- pedagogy:begin id=diagnose-tunables -->
## Parameters (heuristic defaults)

| Name | Default |
|---|---|
| `time_box.diagnostic.first_step_min` | 3 |
| `time_box.diagnostic.full_min` | 12 |
| `diagnose.max_probes_per_session` | 3 |
<!-- pedagogy:end -->

<!-- binding:begin id=diagnose-backing -->
## What backs this skill

HARD: the tutor shows the item only behind a planned item id (no title, tags, similar questions or hints), requires the plan and confidence to match what the learner typed, and computes placement and provenance from recorded results. `note_hypothesis` entries only schedule what comes next and are never mastery evidence. AUDITED: the `Stop`-hook detector flags pattern names in your messages; a flagged diagnostic is recorded as contaminated.
The parameter values above are set in the tutor's params file and change only through `learnctl`; editing this skill cannot change them.
<!-- binding:end -->
