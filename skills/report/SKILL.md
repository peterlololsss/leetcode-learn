---
name: report
description: Shows the leetcode-learn trial report (sessions, episodes by mode and provenance, hints, leak findings) from the learner's event log.
disable-model-invocation: true
---

# leetcode-learn report

Run this with the Bash tool and show the learner its output as it is, without adding interpretation of their skill:

```bash
CLAUDE_PLUGIN_DATA="${CLAUDE_PLUGIN_DATA}" CLAUDE_PLUGIN_OPTION_SIMULATION='${user_config.simulation}' "${CLAUDE_PLUGIN_ROOT}/bin/learnctl" report
```

If its first line says that this is the simulation's record, tell the learner so: nothing in it counts in their real record, which is shown once the Simulation option is off (`/plugin`, Configure options).

If it says there is no learner state or no simulation yet, tell the learner to start learn mode first with `/leetcode-learn:learn` in a fresh session. In learn mode the Bash tool is turned off; then say this command works only after `/leetcode-learn:learn stop`.
