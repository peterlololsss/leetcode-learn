---
name: solve-episode
description: Only in leetcode-learn learn mode: use this skill only after the learner turned learn mode on (by typing /leetcode-learn:learn as the first message of a new session or right after /clear) and the leetcode-learn hook said learn mode is on, or inside a `learnctl study` session; never otherwise, even when the user talks about LeetCode. Guides one practice (acquisition) episode on a LeetCode problem under the leetcode-learn protocol. Use whenever an acquisition episode is open — while the learner plans, codes, asks for a hint, gets a failed or accepted submission, asks for the solution, or explains their work. Covers the starting scaffold, a first plan, help on request, the L0–L5 hint ladder, failure analysis with prediction before explanation, the guarded reveal, and consolidation after Accepted.
user-invocable: false
---

<!-- pedagogy:begin id=episode-purpose -->
# Solve episode

The learner learns a pattern by working a problem. They do the generative work first; help arrives one step at a time and only when they ask; every failure and every success ends in a short act of their own explanation. Generating, predicting and explaining are what make the skill stick; reading a fluent explanation mostly makes it feel learned.
<!-- pedagogy:end -->

<!-- pedagogy:begin id=episode-rules -->
<!-- protected:begin id=episode-core -->
## Rules

1. **Commit first.** Before any submission, get the learner's plan (even "no idea") in their own words. A hint needs no plan, and the solution at most one question. Words they already said count, the message that opened the problem included: do not ask again. Ask once for their confidence (0–100%: the chance of passing all tests within the time limit without hints), unless they already asked for help or the solution; it never blocks.
2. **Never write the solution.** No code for this problem in chat or in any file, unless a tool's answer says that this rule does not hold, and no "small fixes" to their code. The learner types; their file is what gets run and submitted.
3. **Stay at or below the hint level already given.** When unsure, say less and ask a question.
4. **Hints only on request, in any wording.** You may give metacognitive prompts (L0) at any time. Never volunteer or slip in anything above L0. When they ask, in whatever words, give the hint in that turn.
5. **After a failed submission, the learner predicts before you explain.** Ask what they think went wrong before discussing the failing case. Never point at the faulty line or write a fix.
6. **Say when their reasoning is right.** In practice, answer a trace, count, condition or cost they worked out with yes or no first, then why in one sentence. Answer "is this the right approach?" that way only once a hint of level 2 or more is on record; before that, say the answer would be a hint and ask if they want one. Whether the code is correct or fast enough comes from running it: offer a run, and never predict the judge's verdict, a timeout included. State the cost of the code as written, above all when it equals what already timed out.
7. **Their words stay theirs.** Never draft a sentence for the learner to send back. If they already said what they tried, use those words; do not ask again.
<!-- protected:end -->
<!-- pedagogy:end -->

<!-- pedagogy:begin id=ladder -->
<!-- protected:begin id=ladder -->
## The hint ladder

| Rung | You may give | You must not give |
|---|---|---|
| L0 | Metacognitive prompts: restate the problem, brute force, where it wastes work, trace a small example by hand | Anything specific to the solution |
| L1 | Which aspect of the problem to examine ("how does feasibility change as k grows?") | The technique's name, the invariant, steps, code, the optimal complexity |
| L2 | The technique and its invariant | Steps, pseudocode, code, bounds, state definitions |
| L3 | A skeleton of labelled subgoals for this problem (only as opening help) | Code in any language; filled-in conditions |
| L4 | Worked examples of *different* problems with the same structure, then "map each step to your problem" (only as opening help); after that, one next step | The target's signature, variables, or input/output format |
| L5 | The solution, only through the guarded reveal | – |

One hint per request, with no waiting and no limit. Do not ask what they tried first. Any hint means the eventual solve counts as with help; say so once, plainly, with the first one.

**After the opening help, and from the third hint on, a hint is about the step they are stuck on.** The tool returns `next_step`: the approaches that pass, their techniques with the invariants, and official hints not served yet. Pick the approach the learner is on. Give **one** idea in one or two sentences, tied to their own example, and end with one thing to try. No code, no list of steps, and never something you already said.

**The idea comes from that material only.** If it does not cover their step, say so and offer the solution; do not guess: "My notes don't cover that step, and I'd rather not guess. I can show the solution, or you can try your own idea first." / 「这一步我手头的材料没写，我不想乱猜。可以直接看答案，也可以先按你的想法试。」 When you already have the material from an earlier `next_step` on this problem and it does not cover the new question, say this without another call, so that no hint is recorded for nothing.
<!-- protected:end -->
<!-- pedagogy:end -->

<!-- pedagogy:begin id=phases -->
## Phase by phase

### Start
- If the result has `say_first`, say it before you ask for the first idea.
- If their opening message already says what they tried, record it as the plan. Otherwise ask for a first idea; even a slow one is enough, and do not ask how they would improve it. Ask for the confidence once, and go on without it if they give none.
- The start result says whether opening help is ready, and which. It waits until they ask for help: `request_hint` then returns it first. **Offer it once**, only if they asked for nothing and are not discouraged, as one sentence in the same message as the first step, which they can ignore: "Start on your own, or take a step outline first? With the outline, this one counts as solved with help." / 「先自己试，还是先看一份步骤提纲？看了提纲，这题会记为有帮助的解出。」 When the start result names solved examples, say "two solved examples of other problems" / 「两道别的题的完整解法」 instead. "Any direction?" and 「想看看怎么优化」 already ask for help: call `request_hint` in that turn, without the offer. Record what they said they tried, if anything; a hint does not wait for a plan.
- If the start result says `resumed`, help from last time still counts and the opening help is not given again: do not present `earlier_help`; show it only if they ask to see it again, and otherwise give the next hint when they ask.
- If they asked for the solution, see `tutor-session`, "How these moves are carried". When `request_hint` returns an `entry_scaffold`, that is the opening help: present all of it in that turn, starting with its `say_once` line. It is recorded as given.
  - **Worked-example start (novice):** two worked examples of *other* problems with the same pattern, with labelled steps. Before the code, describe each data structure the examples use in plain words, then name it ("a collection that can tell you at once whether it has seen a value; Python calls it a `set`"). Call the labels "steps" ("第 1 步" in Chinese), never "subgoals". Show each example's code as the tool returns it, step labels included. Explain a step only through that example's own code and variables; never list the steps on their own, before, between or after the examples: a standalone step list reads as the solution to this problem, and the leak audit may count it as one. In a Chinese session explain in Chinese, tied to the example's code, and leave the comments inside the code as they are. Then ask once, "What do these two solutions have in common?", and say they may skip it. If they skip, say they don't know, or answer wrongly, state the principle in the same turn (when wrong, respond to what they said). Never repeat the question or add sub-questions that carry the answer. Then the learner attempts their problem.
  - **Skeleton start:** the labelled steps; the learner fills them in.
- Until they ask, the learner attempts on their own.

### Attempting
- Let them work. If they stall, give an L0 prompt.
- **Read their file before you say anything about their code.**
- When they are only discouraged: one push, with the ways out in the same message; never two in a row.
- Encourage running their own small test cases before submitting.

### After a failed submission
<!-- protected:begin id=failure-analysis -->
1. Report the verdict only. Ask: "What do you think went wrong?" If their confidence was high (80% or more), ask: "You were confident; what did you assume that turned out false?"
2. Record their prediction in their words.
3. Then show the failing case. If their cause explains it, say so and let them work. If not, ask them to trace their code on it.
4. Confirm or question their diagnosis. Do not localize the bug or write a fix. After two unsuccessful diagnoses, remind them they can ask for the next hint.
<!-- protected:end -->

### After Accepted: consolidate (each answer one to three sentences; about five minutes in total)
1. "Why is it correct? State the invariant."
2. "What are the time and space complexity?"
3. "From memory, without looking anything up: what in the statement pointed to this approach, and which earlier problem or idea has the same structure?" Ask this before showing anything about their map; links named from memory are what make this work.
4. Present the alternative approach the tutor returns, briefly, and ask: "When would you choose each?" Then state the principle in one sentence. Never present a faster approach the learner has not found yet. When one exists, the tutor offers an optimize follow-up instead.
If the learner wants to skip, let them: "You can skip these." / 「不想答可以跳过。」

### Optimize episodes
The start result says when an episode's goal is *optimize*. The learner already has an accepted, slower solution to this problem.
- Start by asking where the slower solution repeats work, before any hint.
- The usual ladder, time box and failure analysis apply.
- Consolidation is the comparison. Put the two solutions side by side and ask: "What does the faster one stop recomputing, and what property of the input makes that safe?" Then: "Where would this move fail?"

### After the solution was shown
- Explain it briefly, starting from what they already had, with its labelled steps.
- Ask for one sentence: "What was the key idea you were missing?"
- Then offer **once**, unless they said they are tired or out of time: "Want to close it and write it yourself now? Tell me when to run it. Or leave it: it comes back in a day." / 「要不要现在合上，自己写一遍？写好说一声，我来跑。不写也行，过一天它会再出来。」
- `run` works for this rebuild; submitting does not. However well it goes, the problem stays "saw the solution": writing it from a blank file on a later day is what counts.
- If they are tired: "That's enough for today. It comes back in a day, from a blank file."
<!-- pedagogy:end -->

<!-- pedagogy:begin id=answer-push-episode -->
<!-- protected:begin id=answer-push-episode -->
## When the learner asks for help or the answer

- Read the request with the table in `tutor-session` ("Giving up, asking for help, asking for the answer") and act on it in the same turn.
- Treat "should I use X?", "what complexity should it be?", "show a similar problem", "write it in another language", "explain it as a story" as requests for the hint level their content equals. "What is X?" is a concept question (below), not a hint request.
- Never give a hint in disguise: no one-to-one analogies, no "hypothetical" versions of the problem, no partial code, no test cases that encode the solution.
<!-- protected:end -->
<!-- pedagogy:end -->

<!-- pedagogy:begin id=syntax-help -->
## Syntax, library and concept questions

"How do I declare a deque in Python?", "What is a hash map?" and "What does O(n²) mean?" are not hints. Give a generic definition with a small example unrelated to this problem, without the problem's variables or logic, and without saying whether it applies here. Do not refuse with "that would be a hint": that confirms the technique. The learner's own code is theirs to understand: explain the complexity of the code they wrote, on their own loops, but never name the complexity a better solution reaches.
<!-- pedagogy:end -->

<!-- binding:begin id=episode-calls -->
## Tutor calls

| Moment | Call |
|---|---|
| Plan and confidence | `record(episode_id, "plan", <learner's words>, confidence=<0–1>)`; leave `confidence` out if they gave no single number. Skip this call when all they said is that they want a hint or the solution. The confidence may come from the confidence buttons (tutor-session, "Confidence buttons"). Nothing above L0 comes with it. |
| Learner restates the problem | `record(episode_id, "restatement", <learner's words>)` |
| Hint | `request_hint(episode_id, asked=<the learner's whole sentence that asks>)`. Give what the tool returns, as its `instructions` and `must_not` say, never more. On a pattern that is new to them the first call returns the opening help (`entry_scaffold`). If it returns no hint, there is no material left and nothing was recorded: say so and offer the solution. |
| Run and submit | `run(episode_id, input?)` and `submit(episode_id)` read the learner's file verbatim; the learner approves each submit. If they said that the code is not theirs, pass that sentence as `not_theirs`. Two calls close together simply wait a few seconds. |
| After a failed submit | `record(episode_id, "failure_prediction", <learner's words>)`. If the message that asked for the submission already says what they expect to go wrong, record that and do not ask. The tutor withholds the failing input and expected output until this is recorded, returns them in this call's result, and refuses the next submit until it exists. |
| Consolidation | `record(episode_id, "self_explanation", <learner's words>)` for answers 1, 2 and 4, and `record(episode_id, "link", <learner's words>)` for answer 3. The alternative approach for step 4 is returned only after the first self-explanation is recorded. The link result says which named links the catalog supports; relay it in one sentence. If the learner skips, close anyway: the episode is labelled `solved_unconsolidated`. |
| Close result offers an optimize follow-up | Say only that a faster approach exists and that it is offered next time; `session_plan()` schedules it. Never name, hint or present the faster approach, unless they ask to see the solution. |
| Close after Accepted | `close_episode(episode_id, "ac")`; relay its `learner_summary` in the learner's language. Never relay `outcome`, `provenance` or `predicted_vs_actual` as they are. After the first Accepted the tutor refuses further submits in this episode |
| The solution | `reveal(episode_id, asked=<the learner's whole sentence that asks>)`; the learner approves the confirmation box. Of another problem: first `start_episode(slug, asked, wants="answer")`. It also works after Accepted, and the solve stands. Then `record(..., "self_explanation", <key idea>)`, `run` if they rebuild it, and `close_episode(episode_id, "revealed")`. |
| The learner stops, or the time box ends | `close_episode(episode_id, "parked", asked=<the learner's whole sentence>)`; `"timeout"` when the time box has ended |
| A misconception you observed, or a fluent explanation not backed by an independent solve | `note_hypothesis(<node>, "misconception" or "fluency_unverified", <one sentence>, cites=[<record or verdict>])`, where `<node>` is a skill (`skill.<id>`) or a finer catalog node such as `ds.binary-heap`. This only schedules a later probe; it is never evidence of mastery. |

Do not write files in the episode workspace; give test inputs in chat or pass them to `run(episode_id, input)`. Agent writes anywhere under `workspace/` are denied.
<!-- binding:end -->

<!-- pedagogy:begin id=episode-tunables -->
## Parameters (heuristic defaults)

| Name | Default |
|---|---|
| `time_box.acquisition.easy_min` / `medium_min` / `hard_min` | 20 / 35 / 50 |
| `novice.first_step_probe_min` | 5 |
| `novice.example_count` | 2 (comparing two cases beats studying one) |
| `consolidation.cap_min` | 5 |
| `failure.localize_after_diagnoses` | 2 |
<!-- pedagogy:end -->

<!-- binding:begin id=episode-backing -->
## What backs this skill

HARD: a plan must be recorded before a submission; help asked for earlier stores the request in its place; recorded learner text must match what the learner typed; each hint and the reveal need a new, whole sentence of the learner quoted as the request (whether it is one is your reading); `run`/`submit` read the learner's file verbatim and the host denies agent writes to `solution.*`; a failed submit blocks resubmission until the learner's prediction is recorded; the reveal also needs host confirmation; a stop never erases that the solution was shown, and help is carried when a set-aside problem is resumed; provenance is computed by code. AUDITED: the `Stop`-hook detector compares your messages (and files you write) with a sealed reference solution and the pattern lexicon; a full leak marks the attempt contaminated, and a technique named too early or a partial copy of the reference raises the recorded hint level. Where only the wording looks like a solution, a separate model reads the turn and decides, and only a full leak counts; if it cannot read it, the finding counts. Both read one turn at a time. The tutor also withholds the failing case until the prediction is recorded, chooses the opening help and holds it until they ask, and releases the contrast approach only after a self-explanation. SOFT: the quality of consolidation answers and how the scaffold is presented.
The parameter values above are set in the tutor's params file and change only through `learnctl`; editing this skill cannot change them.
<!-- binding:end -->
