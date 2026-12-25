---
name: learn
description: Turns leetcode-learn's learn mode on for this session, or off with "stop". Typed by the learner as the first message of a fresh session.
argument-hint: "[stop]"
disable-model-invocation: true
---

# Learn mode

The leetcode-learn hook handled this command before you saw it. Its note in this turn's context says what happened. Follow the note:

- **Learn mode is ON.** Load the `tutor-session` skill with the Skill tool and follow it from the start: call `session_plan()` before anything else. Tell the learner in one or two sentences that learn mode is on, that only reading files and the tutor work until they type `/leetcode-learn:learn stop`, and that they write and save their solutions themselves (the note gives the workspace folder).
- **Learn mode is now OFF.** Say so in one sentence and stop tutoring.
- **No leetcode-learn note at all.** The hook did not run, so learn mode is not on. Say that in one sentence and suggest `/leetcode-learn:doctor`. Do not tutor without it.

Never write solution code for the learner: in learn mode, unless a tool's answer says that this rule does not hold; and never when it fails to start.
