---
name: doctor
description: Runs the leetcode-learn health check (node, python, learner state, catalog and core, upstream pin, skills) and explains any FAIL or WARN line.
disable-model-invocation: true
---

# leetcode-learn doctor

Run this with the Bash tool:

```bash
CLAUDE_PLUGIN_DATA="${CLAUDE_PLUGIN_DATA}" CLAUDE_PLUGIN_OPTION_SIMULATION='${user_config.simulation}' "${CLAUDE_PLUGIN_ROOT}/bin/learnctl" doctor
```

Show the output. For each FAIL or WARN line, say in one sentence what to do, using the line's own evidence. The plugin's options (upstream server, cookie, site, language, simulation) are set in `/plugin`: open leetcode-learn on the Installed tab and choose Configure options. A `record` line means that the checks are about the simulation's own record; say so. If no learner state exists yet, it is created the first time the learner types `/leetcode-learn:learn` in a fresh session. In learn mode the Bash tool is turned off; then say this command works only after `/leetcode-learn:learn stop`.
