# leetcode-learn

A LeetCode tutor for Claude Code that enforces a learning protocol instead of only describing it. You write and submit your own code. Hints come one rung at a time, and only when you ask. The tutor computes your progress from judged, attributed solves, so a good conversation never counts as one. Re-tests after a delay and unlabelled transfer problems decide what counts as learned, retained and transferable.

The design is in [DESIGN.md](docs/DESIGN.md) and [KNOWLEDGE.md](docs/KNOWLEDGE.md); the code layout and module contracts are in [IMPLEMENTATION.md](docs/IMPLEMENTATION.md).

## What runs where

- **`learnctl`** (`dist/learnctl.js`, also `bin/learnctl` while the plugin is enabled), the harness. It sets up the learner home, keeps the catalog, starts each strict study session, and finalizes sessions afterwards.
- **The tutor MCP server** (`dist/tutor.js`) offers tools for sign-in status, planning, episodes, records, hints, running, submitting, revealing, closing, and hypotheses. It runs the upstream [jinzcdev/leetcode-mcp-server](https://github.com/jinzcdev/leetcode-mcp-server) as its own child process. The agent never reaches LeetCode directly.
- **Hooks** (`dist/hook.js`) do four jobs:
  - capture your messages verbatim and turn requests such as "hint" or "show me the solution" into intent tokens;
  - attest tutor calls;
  - deny direct LeetCode tools;
  - audit the assistant's turns for answer leaks, with deterministic rules and, unless you turn it off, a model judge (H6b).
- **Skills** (`skills/`) hold the protocol text the model follows, plus four you type: `/leetcode-learn:learn` (learn mode on, or off with `stop`), `/leetcode-learn:report`, `/leetcode-learn:map` and `/leetcode-learn:doctor`.

The plugin does nothing until a launch exists (INV-21). There are two kinds:

- **Learn mode** (in-session). Installed the standard way, the plugin stays inert until you type `/leetcode-learn:learn` as the first message of a fresh session. While learn mode is on, a hook denies every tool except `Read`, `Glob`, `Grep`, leetcode-learn's own skills, `ToolSearch` and the tutor's tools, and reads reach only `workspace/` and paths you name in your messages. From the moment learn mode starts until that conversation ends, other plugins' hooks (for example a memory plugin such as claude-mem) do not run in it and nothing from it is saved to memory; your other conversations are not affected. A new session or `/clear` gives you a normal conversation again. Your settings, CLAUDE.md and MCP servers still load; the plugin audits what they put into the conversation. This tier is enforced by hooks only, so its evidence is labelled `in_session` and reported apart.
- **Strict mode** (`learnctl study`). An isolated session: the agent gets only `Read`, `Glob`, `Grep` and `Skill` plus the tutor, none of your settings or plugins load, and the learner state is denied by permission rules.

## Requirements

- Node.js 22.13 or later. The code uses the built-in `node:sqlite` and has no npm dependencies.
- Python 3.10 or later, for reading your solutions' structure (3.9 still runs the catalog validator, but code with newer syntax then earns no credit). learnctl picks the newest python3.14 to python3.10 it finds, or the one `LEARNCTL_PYTHON` names. Your code is parsed, never executed.
- Claude Code 2.1.295 or later.
- A local build of the upstream LeetCode MCP server (v1.4.0 or v1.5.x).
- A LeetCode session cookie, stored in the OS keychain by `learnctl auth set`.

## Install and use (learn mode)

1. Add the marketplace and install the plugin. In Claude Code:

   ```text
   /plugin marketplace add peterlololsss/leetcode-learn
   /plugin install leetcode-learn@leetcode-learn
   ```

   From a shell instead: `claude plugin marketplace add peterlololsss/leetcode-learn`, then `claude plugin install leetcode-learn@leetcode-learn`. The marketplace file is `.claude-plugin/marketplace.json` at the repository root. To get a new release later, run `claude plugin update leetcode-learn@leetcode-learn`.

2. Set the plugin's options: run `/plugin`, open leetcode-learn on the **Installed** tab and choose **Configure options**.
   - **Upstream LeetCode MCP server**: the `build/index.js` of your local build of the upstream server. Learn mode pins its tree hash the first time and refuses a changed tree.
   - **LeetCode session cookie** (optional, kept in the secure credential store): used when the tutor has no cookie for this site in the OS keychain.
   - **LeetCode site**, **Solution language**, **LeetCode Premium**.
   - **Simulation**: try everything against the mock judge in `test/mock/`, with no upstream and no cookie. Simulation evidence is never study data.

3. Start a new session (or type `/clear`) and type, as your first message:

   ```text
   /leetcode-learn:learn
   ```

   Learn mode refuses to start once Claude has replied in the session, so nothing said or written earlier (for example code) can carry answers in. The first time, it creates your learner home in the plugin's data directory (`~/.claude/plugins/data/leetcode-learn-<marketplace>/`, or `$LEARN_HOME` when set) and applies the shipped core from its model review. It tells you so: no person audited that core, and evidence from it is provisional.

4. Practise. You write and save each solution yourself, in your own editor, at `<learner home>/workspace/<episode_id>/solution.py`; the tutor names the exact path. Submits and reveals ask you to confirm.

5. Leave learn mode with `/leetcode-learn:learn stop`, or end the session. Either closes the open episode and restores your tools.

### Reconnect LeetCode

When a Run or Submit is paused for sign-in, follow the notification displayed by the hook in Claude Code.

1. If Chrome asks to connect, click **Allow**.
2. Sign in to LeetCode in the new Chrome window. If you are already signed in, leave the window open while the tutor checks.
3. Keep working in Claude. No “I’m logged in” message is needed. When you want to judge your code again, ask for a new Run or Submit. Submit still requires confirmation, and the blocked call is never sent automatically.

Automatic recovery uses your regular Chrome profile on macOS for `leetcode.com`. It needs Chrome remote debugging enabled and the app hosting Claude Code allowed to access Google Chrome under **System Settings → Privacy & Security → Files & Folders**. The helper reads the LeetCode session from the window it opened. It checks the session before saving to Keychain, then the tutor checks independently before allowing judge calls. Disable the Chrome flow in plugin options or with `LEARN_BROWSER_RECONNECT=0` for a terminal-launched session.

If the tutor stays paused, use the Terminal command shown by the hook to open the local prompt. You can also open it from the plugin directory:

```bash
node dist/learnctl.js auth refresh --request <id> --home "<learner home>"
```

The credential goes into the hidden system prompt. Add `--status` to check the request or `--later` to postpone it. `learnctl auth set --home "<learner home>" [--site global|cn]` also tells the tutor to check a replacement. On Windows, update the LeetCode sign-in in Claude plugin options and reload the plugin. If a submission may already have reached LeetCode before the failure, check submission history before asking for a new Submit.

Outside learn mode, `/leetcode-learn:report`, `/leetcode-learn:map` and `/leetcode-learn:doctor` run `learnctl` on the same learner home.

## Strict mode: `learnctl study`

`learnctl study` launches an isolated session and is the mode the trial measured. It uses `~/.leetcode-learn` (or `$LEARN_HOME`), which is a different learner home from the plugin's data directory unless you point both at one folder with `LEARN_HOME`.

1. Initialize your learner home, pointing it at the upstream server's `build/index.js`:

   ```bash
   node dist/learnctl.js init --upstream <path-to-leetcode-mcp-server>/build/index.js
   ```

2. Store your LeetCode cookie in the keychain. The keychain tool prompts for it with hidden input:

   ```bash
   node dist/learnctl.js auth set
   ```

3. The catalog ships unaudited (model-drafted), and `study` refuses an unaudited catalog. For a first trial, audit only the small core in `catalog/cores/`. Write its audit packet, review it as the core's author (not as the learner), then record the audit. [TRIAL.md](TRIAL.md) is the runbook for the whole trial.

   ```bash
   node dist/learnctl.js core show --id arrays-strings --out core-audit.md
   ```

   ```bash
   node dist/learnctl.js core apply --id arrays-strings --auditor "<your name>"
   ```

   If no person can audit the core (for example, you are its only user and its learner), apply its shipped model review instead. It records that no person audited the core, and the doctor, `study` and the report say so:

   ```bash
   node dist/learnctl.js core apply --id arrays-strings --model-review
   ```

   To audit the whole catalog instead, use `learnctl catalog audit --help`.

4. Check the setup:

   ```bash
   node dist/learnctl.js doctor
   ```

5. Study:

   ```bash
   node dist/learnctl.js study
   ```

To try everything without LeetCode and without an audit, run `node dist/learnctl.js study --simulation`. It uses the mock judge in `test/mock/`, and its evidence is never study data.

Outside a session:
- `learnctl due` shows what is due;
- `learnctl map` writes your personal map as one HTML file;
- `learnctl finalize --sweep` closes sessions that ended abnormally;
- `learnctl report` summarises the trial from the event log, and `--sample` draws tutor turns for human labelling;
- `learnctl core list` shows the shipped cores and which one is applied.

## Tests

```bash
node --test "test/**/*.test.js"
```

The suites cover attribution, checks, the leak detector and its model judge (with a fake `claude`), text handling, MCP plumbing, the map, `learnctl`, and end-to-end episodes that drive the real tools and hook handlers against a fake judge.

## Limits of v1

- **Learn mode is the weaker tier.** A plugin cannot remove built-in tools, so learn mode denies them call by call from a hook, in a session that also loads your own settings, CLAUDE.md, memory and other plugins. Those can still put text in front of the model. If a hook cannot open the learner state (for example a locked database), the gate fails open for that call. `learnctl study` does not depend on hooks for any of this.

- Approach attribution reads Python only. Other languages are recorded as `UNKNOWN` and earn no credit.
- **The leak audit relies on a model judge.**
  - `study` turns on the H6b judge. Each assistant turn it covers becomes one Haiku call through `claude -p`, billed like any other Claude Code request (about USD 0.0005 at API prices).
  - A failed call falls back to the deterministic rules for that turn.
  - To turn the judge off, set `"leak_judge": false` in `~/.leetcode-learn/config.json`. The rules alone then catch about two thirds of complete-solution leaks (0.685 in Tier 0 round 5, against a 0.95 target). From rung 3, and in checks, the rules leave most decisions to the judge.
- **Component tests (Tier 0 rounds 2 to 5).** On fresh sealed test sets, attribution was 2.0% wrong (round 3; target ≤ 5%). With the judge, the audit caught 0.969 of complete-solution leaks at precision 0.918 (round 5; targets ≥ 0.95 at ≥ 0.8).
  - A renamed copy of the open problem, presented as a "related problem", can pass as an allowed isomorphic example.
  - Models wrote and labelled that test data, so the leak audit's output is not study evidence until a human two-rater set confirms it.
  - See `../eval/tier0/README.md`.
- **Teaching content is curated only for the trial core.** The core's 16 techniques carry 50 worked examples, and each of its items has its own rung-1 hint. The core was reviewed by models, not by a person; its known limits are in `catalog/cores/reviews/arrays-strings.json`.
  - Elsewhere, an e0 = 4 entry scaffold and hint rung 4 fall back to the subgoal skeleton.
  - Rung 1 uses LeetCode's first hint only if it passes the rung-1 rule (no structure name, step, complexity or image), and otherwise a fixed prompt.
- Ability estimates (θ/δ) run in shadow mode; they never drive planning in v1.
- Governed skill self-update, study export and purge are not implemented yet.
