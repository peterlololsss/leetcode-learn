# Strict mode: `learnctl study`

Learn mode runs inside your normal Claude Code session and holds its rules with hooks. Strict mode starts a separate, isolated session instead. Use it if you want your settings, plugins and memory out of the way completely.

| | Learn mode | Strict mode |
|---|---|---|
| How it starts | `/leetcode-learn:learn` in a fresh session | `learnctl study` in a terminal |
| Tools Claude has | All of them exist; a hook denies most | Only `Read`, `Glob`, `Grep`, `Skill` and the tutor |
| Your settings, plugins, CLAUDE.md | They load, and what they add is checked | None of them load |
| Your learning record | A hook blocks reading it | Permission rules block reading it |
| Where the record is | The plugin's data folder | `~/.leetcode-learn` |
| Label on the results | `in_session` | `isolated` |

`LEARN_HOME` sets the folder for both. They keep **separate records** unless you point both at the same folder with it. Without `LEARN_HOME`, a simulation has a record of its own in either mode.

## Set up

`learnctl` is `dist/learnctl.js` in this repository. Run the commands from a clone:

```bash
git clone https://github.com/peterlololsss/leetcode-learn
cd leetcode-learn
```

The requirements are the same as for [learn mode](SETUP.md#requirements), including the [LeetCode server](SETUP.md#install).

1. Create your learner home. For leetcode.cn, add `--site cn`.

   ```bash
   node dist/learnctl.js init
   ```

   It finds the server that `npm install` put in `~/leetcode-mcp-server`. For a server in another folder, add `--upstream <path>/build/index.js`.

2. Save your LeetCode cookie in this computer's credential store. The command asks for it and does not show it. [Setup](SETUP.md#without-chromes-help) says where to find the cookie. For leetcode.cn, add `--site cn` here too.

   ```bash
   node dist/learnctl.js auth set
   ```

3. Choose the core: a small part of the catalog that models wrote and an independent model reviewed (`catalog/cores/`). `study` refuses to start until a core is chosen and its review covers its current rows. Learn mode chooses the built-in core by itself; here you do it once.

   ```bash
   node dist/learnctl.js core use --id arrays-strings
   ```

   The rest of the catalog is not reviewed yet, so its problems earn no progress outside Simulation.

4. Check the setup:

   ```bash
   node dist/learnctl.js doctor
   ```

5. Study:

   ```bash
   node dist/learnctl.js study
   ```

[TRIAL.md](../TRIAL.md) is a runbook for a two-week trial with one learner, in either mode.

## Without LeetCode

```bash
node dist/learnctl.js study --simulation
```

This needs no account, no LeetCode server and no reviewed core. It uses the stand-in in `test/mock/`, which does not run your code and accepts every submission. It sets itself up in `~/.leetcode-learn/simulation` and keeps its own record there. To look at that record, add `--home "$HOME/.leetcode-learn/simulation"` to the commands below (in Windows `cmd`, `--home "%USERPROFILE%\.leetcode-learn\simulation"`).

## Other commands

| Command | What it does |
|---|---|
| `learnctl due` | Shows what is due |
| `learnctl status` | Prints your levels and what is due |
| `learnctl map` | Writes your personal map as one HTML file |
| `learnctl report` | Summarises your practice from the event log. `--sample` draws tutor turns for human labelling |
| `learnctl finalize --sweep` | Closes sessions that ended abnormally |
| `learnctl core list` | Shows the shipped cores and which one is applied |
| `learnctl auth check` | Says whether the saved sign-in works |
| `learnctl backup` | Copies your record to `backups/` and keeps the newest 7 copies |
| `learnctl verify` | Rebuilds a copy of your record from its log and compares the two |

`learnctl <command> --help` explains most of them, and `--home DIR` chooses the learner home. `init` also prints an entry for your system's scheduler. If you add it, it runs twice a day and notifies you when something is due.
