---
name: map
description: Writes the learner's personal leetcode-learn map as one HTML file and gives its path.
disable-model-invocation: true
---

# leetcode-learn map

Run this with the Bash tool:

```bash
CLAUDE_PLUGIN_DATA="${CLAUDE_PLUGIN_DATA}" CLAUDE_PLUGIN_OPTION_SIMULATION='${user_config.simulation}' "${CLAUDE_PLUGIN_ROOT}/bin/learnctl" map
```

It prints the path of the HTML file. Give the learner that path to open in a browser. If it also says that this is the simulation's record, tell them so. Do not describe their levels yourself. If it refuses because a transfer probe is planned, relay the refusal. In learn mode the Bash tool is turned off; then say this command works only after `/leetcode-learn:learn stop`.
