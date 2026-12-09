---
name: report
description: Shows the leetcode-learn trial report (sessions, episodes by mode and provenance, hints, leak findings) from the learner's event log.
disable-model-invocation: true
---

# leetcode-learn report

Run this with the Bash tool and show the learner its output as it is, without adding interpretation of their skill:

```bash
CLAUDE_PLUGIN_DATA="${CLAUDE_PLUGIN_DATA}" "${CLAUDE_PLUGIN_ROOT}/bin/learnctl" report
```

If it says there is no learner state, tell the learner to start learn mode first with `/leetcode-learn:learn` in a fresh session. In learn mode the Bash tool is turned off; then say this command works only after `/leetcode-learn:learn stop`.
