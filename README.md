# leetcode-learn

A LeetCode tutor for Claude Code that enforces a learning protocol instead of only describing it. You write and submit your own code. Hints come one rung at a time, and only when you ask. The tutor computes your progress from judged, attributed solves, so a good conversation never counts as one. Re-tests after a delay and unlabelled transfer problems decide what counts as learned, retained and transferable.

The design is in [DESIGN.md](docs/DESIGN.md) and [KNOWLEDGE.md](docs/KNOWLEDGE.md); the code layout and module contracts are in [IMPLEMENTATION.md](docs/IMPLEMENTATION.md).

## What runs where

- **`learnctl`** (`dist/learnctl.js`, also `bin/learnctl` while the plugin is enabled), the harness. It sets up the learner home, keeps the catalog, starts each strict study session, and finalizes sessions afterwards.
- **The tutor MCP server** (`dist/tutor.js`) offers nine tools: plan, episodes, records, hints, run, submit, reveal, close, and hypotheses. It runs the upstream [jinzcdev/leetcode-mcp-server](https://github.com/jinzcdev/leetcode-mcp-server) as its own child process. The agent never reaches LeetCode directly.
- **Hooks** (`dist/hook.js`) do four jobs:
  - capture your messages verbatim, so that every hint, solution and stop can be checked against a sentence you typed (ask in any words);
  - attest tutor calls;
  - deny direct LeetCode tools;
  - audit the assistant's turns for answer leaks, with deterministic rules and, unless you turn it off, a model judge (H6b).
- **Skills** (`skills/`) hold the protocol text the model follows, plus four you type: `/leetcode-learn:learn` (learn mode on, or off with `stop`), `/leetcode-learn:report`, `/leetcode-learn:map` and `/leetcode-learn:doctor`.

The plugin does nothing until a launch exists (INV-21). There are two kinds:

- **Learn mode** (in-session). Installed the standard way, the plugin stays inert until you type `/leetcode-learn:learn` as the first message of a fresh session. While learn mode is on, a hook denies every tool except `Read`, `Glob`, `Grep`, leetcode-learn's own skills, `ToolSearch` and the tutor's tools, and reads reach only `workspace/` and paths you name in your messages. From the moment learn mode starts until that conversation ends, other plugins' hooks (for example a memory plugin such as claude-mem) do not run in it and nothing from it is saved to memory; your other conversations are not affected. A new session or `/clear` gives you a normal conversation again. Your settings, CLAUDE.md and MCP servers still load; the plugin audits what they put into the conversation. This tier is enforced by hooks only, so its evidence is labelled `in_session` and reported apart.
- **Strict mode** (`learnctl study`). An isolated session: the agent gets only `Read`, `Glob`, `Grep` and `Skill` plus the tutor, none of your settings or plugins load, and the learner state is denied by permission rules.

## Submitting and seeing the solution ask you first

Every submission and every solution shows a confirmation box from Claude Code. Use a permission mode that can ask. In `dontAsk` mode, and in runs where nobody can answer, Claude Code refuses both. The box also appears in `bypassPermissions` mode.

## Requirements

- Node.js 22.13 or later. The code uses the built-in `node:sqlite` and has no npm dependencies.
- Python 3.10 or later, for reading your solutions' structure (3.9 still runs the catalog validator, but code with newer syntax then earns no credit). learnctl picks the newest python3.14 to python3.10 it finds, or the one `LEARNCTL_PYTHON` names. Your code is parsed, never executed.
- Claude Code 2.1.295 or later.
- A local build of the upstream LeetCode MCP server (v1.4.0 or v1.5.x).
- A LeetCode sign-in, saved by the Chrome sign-in below or by `learnctl auth set`.

## Install and use (learn mode)

1. Add the marketplace and install the plugin. In Claude Code:

   ```text
   /plugin marketplace add peterlololsss/leetcode-learn
   /plugin install leetcode-learn@leetcode-learn
   ```

   From a shell instead: `claude plugin marketplace add peterlololsss/leetcode-learn`, then `claude plugin install leetcode-learn@leetcode-learn`. The marketplace file is `.claude-plugin/marketplace.json` at the repository root. To get a new release later, run `claude plugin update leetcode-learn@leetcode-learn`.

2. Set the plugin's options: run `/plugin`, open leetcode-learn on the **Installed** tab and choose **Configure options**.
   - **Upstream LeetCode MCP server**: the `build/index.js` of your local build of the upstream server. Learn mode pins its tree hash the first time and refuses a changed tree.
   - **LeetCode session cookie** (optional): used only when no sign-in is saved on this computer, for example without a keyring.
   - **LeetCode site**, **Solution language**, **LeetCode Premium**.
   - **Simulation**: try everything against the mock judge in `test/mock/`, with no upstream and no cookie. Simulation evidence is never study data.

3. Start a new session (or type `/clear`) and type, as your first message:

   ```text
   /leetcode-learn:learn
   ```

   Learn mode refuses to start once Claude has replied in the session, so nothing said or written earlier (for example code) can carry answers in. The first time, it creates your learner home in the plugin's data directory (`~/.claude/plugins/data/leetcode-learn-<marketplace>/`, or `$LEARN_HOME` when set) and applies the built-in core from its model review (the problem set and its approaches, checked by models and automated tests). It tells you where it put things; the full notes go to `setup-log.md` in that folder.

4. Practise. You write and save each solution yourself, in your own editor, at `<learner home>/workspace/<episode_id>/solution.py`; the tutor names the exact path. Submits and reveals ask you to confirm.

5. Leave learn mode with `/leetcode-learn:learn stop`, or end the session. Either closes the open episode and restores your tools.

**After an update** your learning record is kept. If the new version stores it differently, the next start converts it, tells you so, and keeps a copy of the old one in `backups/` in your learner home. If learn mode was on during the update, that conversation tells you it is off now: type `/clear` and start it again. If you set up the twice-a-day reminder with version 0.2.0 or earlier, replace that entry with the one `learnctl init` now prints. The new entry keeps working after updates, once you have started learn mode in the new version.

### Sign in again with Chrome

LeetCode sign-ins expire. When yours does, a hook that runs before every Run and Submit (a `PreToolUse` hook) pauses the call and helps you sign in again in Chrome. You do not start it yourself, and you can keep working with the tutor in the meantime. It works for leetcode.com and leetcode.cn.

**Set up Chrome once.** You need Chrome 144 or later. In Chrome, open `chrome://inspect/#remote-debugging` and turn on remote debugging. Other programs on your computer can then ask to connect to Chrome too, so click **Allow** only when you expect it.

**When a Run or Submit is paused:**

1. When Chrome asks to connect, click **Allow**.
2. Sign in to LeetCode in the window that opens. If you are already signed in, leave the window open for a moment.
3. Go back to Claude and ask for the Run or Submit again. The paused call is never sent for you, and Submit still asks you to confirm.

The new sign-in is checked before it is saved, and you do not need to restart anything. The cookie is never shown to the model or written to a log.

**If something goes wrong,** ask for the Run or Submit again. Every paused call shows a notice with the next step. If the last attempt failed, the notice says why, and a new attempt starts.

- **A Run fails because your sign-in expired:** ask for it again. The hook pauses that one.
- **The notice says macOS is blocking access to Chrome:** in **System Settings → Privacy & Security → Files & Folders**, turn on **Google Chrome** under **Claude Code** if you use the desktop app (it is a separate entry from **Claude**), or under your terminal.
- **The notice says there is no keyring:** install `secret-tool` (package `libsecret-tools` on Debian and Ubuntu) and unlock your keyring. Or put the cookie in the plugin's **LeetCode session cookie** option and reload the plugin. Claude Code then keeps it in a file in your home folder.
- **A Submit failed halfway:** check your submission history on LeetCode before you submit again.

**Without Chrome's help.** Sign in to LeetCode in any browser and copy the value of the `LEETCODE_SESSION` cookie (in Chrome: **Developer Tools → Application → Cookies**). Copy the command from the notice, run it in a terminal, and paste the value there. The command looks like this:

```bash
node dist/learnctl.js auth refresh --request <id> --home "<learner home>"
```

What you paste is not displayed, and it is checked before it is saved. Treat the cookie like a password and never paste it into the chat. Add `--status` to see where the request is, or `--later` to put it off. A request ends about ten minutes after the last paused call; after that, ask for a Run to get a new one.

**To stop Chrome from opening by itself,** turn off **Open Chrome when LeetCode sign-in expires** in the plugin's options, or set `LEARN_BROWSER_RECONNECT=0` before you start Claude Code. The notice then shows the command instead.

Outside learn mode, `/leetcode-learn:report`, `/leetcode-learn:map` and `/leetcode-learn:doctor` run `learnctl` on the same learner home.

## Strict mode: `learnctl study`

`learnctl study` launches an isolated session and is the mode the trial measured. It uses `~/.leetcode-learn` (or `$LEARN_HOME`), which is a different learner home from the plugin's data directory unless you point both at one folder with `LEARN_HOME`.

1. Initialize your learner home, pointing it at the upstream server's `build/index.js`:

   ```bash
   node dist/learnctl.js init --upstream <path-to-leetcode-mcp-server>/build/index.js
   ```

2. Save your LeetCode cookie in this computer's credential store. The command asks for it and does not show it:

   ```bash
   node dist/learnctl.js auth set
   ```

3. Choose the core: a small part of the catalog that models wrote and an independent model reviewed (`catalog/cores/`). `study` refuses to start until a core is chosen and its review covers its current rows; learn mode chooses the built-in core by itself the first time. [TRIAL.md](TRIAL.md) is the runbook for the whole trial.

   ```bash
   node dist/learnctl.js core use --id arrays-strings
   ```

   The rest of the catalog is not reviewed yet; only Tier 0 simulation (`study --simulation`) uses it.

4. Check the setup:

   ```bash
   node dist/learnctl.js doctor
   ```

5. Study:

   ```bash
   node dist/learnctl.js study
   ```

To try everything without LeetCode and without a reviewed core, run `node dist/learnctl.js study --simulation`. It uses the mock judge in `test/mock/`, and its evidence is never study data.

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

The suites cover attribution, checks, the leak detector and its model judge (with a fake `claude`), text handling, MCP plumbing, the map, `learnctl`, the Chrome sign-in, and end-to-end episodes that drive the real tools and hook handlers against a fake judge.

They never touch your saved sign-in or your Chrome. Two tests in `test/auth/real.test.js` use the real credential store and a real headless Chrome, with fake values and a throwaway profile. They run only with `LEARN_REAL_STORE=1` and `LEARN_REAL_CHROME=1`.

## Limits of v1

- **Learn mode is the weaker tier.** A plugin cannot remove built-in tools, so learn mode denies them call by call from a hook, in a session that also loads your own settings, CLAUDE.md, memory and other plugins. Those can still put text in front of the model. If a hook cannot open the learner state (for example a locked database), the gate fails open for that call. `learnctl study` does not depend on hooks for any of this.

- Approach attribution reads Python only. Other languages are recorded as `UNKNOWN` and earn no credit.
- **The leak audit relies on a model judge.**
  - Learn mode and `study` use the H6b judge unless you turn it off. Each assistant turn it covers becomes one Haiku call through `claude -p`, billed like any other Claude Code request (about USD 0.0005 at API prices).
  - A failed call falls back to the deterministic rules for that turn.
  - To turn the judge off, set `"leak_judge": false` in `~/.leetcode-learn/config.json`. A turn that only reads like a solution then counts as one, unchecked. The rules alone catch about two thirds of complete-solution leaks (0.685 in Tier 0 round 5, against a 0.95 target). From rung 3, and in checks, the rules leave most decisions to the judge.
  - A solution that the tutor gives away in pieces, over several messages, is not caught: the problem then counts as solved on your own. A later re-test shows whether you can solve it alone; failing it can lower your level, but the first solve stays in your record.
  - Some other help goes unrecorded too, for example a key idea volunteered without its name. The cases are listed in DESIGN §3.4.1, "Known limits".
- **Component tests (Tier 0 rounds 2 to 5).** On fresh sealed test sets, attribution was 2.0% wrong (round 3; target ≤ 5%). With the judge, the audit caught 0.969 of complete-solution leaks at precision 0.918 (round 5; targets ≥ 0.95 at ≥ 0.8).
  - A renamed copy of the open problem, presented as a "related problem", can pass as an allowed isomorphic example.
  - Models wrote and labelled that test data, so the leak audit's output is not study evidence until a human two-rater set confirms it.
  - See `../eval/tier0/README.md`.
- **Teaching content is curated only for the trial core.** The core's 16 techniques carry 50 worked examples, and each of its items has its own rung-1 hint. The core was reviewed by models, not by a person; its known limits are in `catalog/cores/reviews/arrays-strings.json`.
  - Elsewhere, an e0 = 4 entry scaffold falls back to the subgoal skeleton.
  - Rung 1 uses LeetCode's first hint only if it passes the rung-1 rule (no structure name, step, complexity or image), and otherwise a fixed prompt.
- Ability estimates (θ/δ) run in shadow mode; they never drive planning in v1.
- Governed skill self-update, study export and purge are not implemented yet.
