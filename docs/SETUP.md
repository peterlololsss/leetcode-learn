# Setup and sign-in

How to install leetcode-learn, connect it to LeetCode, sign in, and update it. The short version is in the [README](../README.md#get-started). The isolated mode has [its own page](STRICT-MODE.md).

- [Requirements](#requirements)
- [Look around without LeetCode](#look-around-without-leetcode)
- [Install](#install)
- [Options](#options)
- [Practise in learn mode](#practise-in-learn-mode)
- [What learn mode allows](#what-learn-mode-allows)
- [Submitting and seeing the solution ask you first](#submitting-and-seeing-the-solution-ask-you-first)
- [Sign in to LeetCode](#sign-in-to-leetcode)
- [Update](#update)
- [Where your data is, and uninstalling](#where-your-data-is-and-uninstalling)
- [Environment variables](#environment-variables)

## Requirements

- **Claude Code 2.1.295 or later.**
- **Node.js 22.13 or later.** The code uses the built-in `node:sqlite` and has no npm dependencies.
- **Python 3.10 or later**, for reading the structure of your solutions. Your code is parsed, never executed by the plugin. On macOS and Linux the plugin picks the newest `python3.14` to `python3.10` it finds; on Windows, the first Python on your `PATH`, but not the one from the Microsoft Store. To use that one, or to choose another yourself, set `LEARNCTL_PYTHON` to its path. Python 3.9 still runs the catalog validator, but code with newer syntax then earns no credit.
- **For real practice, [jinzcdev/leetcode-mcp-server](https://github.com/jinzcdev/leetcode-mcp-server)**, version 1.4.0 or 1.5.x, installed with [one command](#install).
- **For real practice, a LeetCode sign-in**, saved with [Chrome's help](#sign-in-to-leetcode) or by `learnctl auth set` ([Strict mode](STRICT-MODE.md#set-up)).

`/leetcode-learn:doctor` checks these and says what to do about each problem. Type it outside learn mode.

## Look around without LeetCode

The **Simulation** option replaces LeetCode with a stand-in that ships with the plugin. You need no LeetCode server and no account.

```bash
claude plugin install leetcode-learn --marketplace peterlololsss/leetcode-learn --config simulation=true
claude
```

Type `/leetcode-learn:learn` as the first message, then name one of the 8 sample problems, for example *Valid Parentheses*. If you name none, the session opens with a placement problem. Ask for a hint or the solution there and the placement ends: the same problem goes on as practice.

The stand-in does not run your code and accepts every submission, so it shows how a session feels and nothing about your code. The tutor is the real one and uses your Claude plan.

A simulation keeps its own record, in the folder `simulation/` of your learner home, and nothing from it counts in your real one. When you are done, turn **Simulation** off in the [options](#options) and start a new session.

If you tried Simulation with 0.3.0 or earlier, those problems are in your real record. They stop counting the next time you start real practice or open your map or report, and you are told how many there were.

## Install

From a shell, one command adds the marketplace and installs the plugin:

```bash
claude plugin install leetcode-learn --marketplace peterlololsss/leetcode-learn
```

The same in two steps, from a shell:

```bash
claude plugin marketplace add peterlololsss/leetcode-learn
claude plugin install leetcode-learn@leetcode-learn
```

Or inside Claude Code:

```text
/plugin marketplace add peterlololsss/leetcode-learn
/plugin install leetcode-learn@leetcode-learn
```

The marketplace file is `.claude-plugin/marketplace.json` at the root of the repository.

Then install the LeetCode server that the plugin talks to:

```bash
npm install --prefix ~/leetcode-mcp-server @jinzcdev/leetcode-mcp-server@1.5.1
```

The plugin looks in exactly that folder, and accepts versions 1.4.0 and 1.5.x there. You do not have to add the server to Claude Code yourself: the plugin starts it. The command is the same on macOS, Linux and Windows.

### Build the server yourself

If you would rather build it from source:

```bash
git clone --branch v1.5.1 https://github.com/jinzcdev/leetcode-mcp-server.git
cd leetcode-mcp-server
npm install && npm run build
```

Then enter the full path of the `build/index.js` in that folder as **Upstream LeetCode MCP server** in the options.

## Options

Run `/plugin`, open leetcode-learn on the **Installed** tab, and choose **Configure options**.

| Option | What it does |
|---|---|
| **Upstream LeetCode MCP server** | Leave it empty if you used the `npm install` command above. Otherwise, the full path of the `build/index.js` of a server in another folder; that path then wins. Learn mode remembers a hash of the server the first time and refuses to start if its files change later. To use another version, put it in a new folder and enter its path here |
| **LeetCode session cookie** | Optional. Used only when no sign-in is saved on this computer, for example without a keyring |
| **LeetCode site** | `global` for leetcode.com (the default) or `cn` for leetcode.cn |
| **Open Chrome when LeetCode sign-in expires** | On by default. See [Sign in to LeetCode](#sign-in-to-leetcode) |
| **Solution language** | The LeetCode name of your language, `python3` by default. Other languages run and submit, but only Python counts towards progress |
| **LeetCode Premium** | Turn it on if your account has Premium. Without it, problems that need Premium are refused |
| **Simulation (mock judge)** | Practise against the stand-in instead of LeetCode, with a record of its own. See [above](#look-around-without-leetcode) |

If you change an option while learn mode is on, restart Claude Code or run `/reload-plugins`, then start learn mode again.

## Practise in learn mode

1. **Start.** Open a new session, or type `/clear`, and type this as your first message:

   ```text
   /leetcode-learn:learn
   ```

   Learn mode refuses to start once Claude has replied in the session. That way nothing said or written earlier, such as code, can carry answers in.

   The first start creates your learner home, the folder that holds your record and your code. It also loads the built-in problem set, whose problems and approaches were checked by models and automated tests. It tells you where it put things; the full notes are in `setup-log.md` in that folder.

2. **Write.** The tutor names the exact file: `<learner home>/workspace/<episode_id>/solution.py`. Write and save it in your own editor. The tutor runs and submits what is saved there.

3. **Expect placement problems first.** A session starts with up to two of them, until every pattern has been placed. They are for working alone. If you ask for a hint or the solution, the placement ends and the problem goes on as normal practice. Problems you already did on LeetCode are not used for this. So placement waits until the plugin has read the list of problems you did there, and in real practice you must be signed in for that; until then you practise as usual. If you would rather begin with a problem you choose, name it.

   Between problems you may also get short checks: small questions of about four minutes, which never raise a level. If you do not know, just say so: you get the answer, and it counts as not known yet.

4. **Ask in your own words** for a hint, the solution, another problem, or a stop. No special phrase is needed, and you need no plan first. If you ask for the solution before you wrote anything about the problem, the tutor asks one short question, what you would try, and shows it after any reply. If you name another problem, the open one is set aside for another day. Once your code was accepted, looking at the solution does not change your result.

5. **Practise problems you did before.** Name one of the 194 in any wording: its title in your language, its number, a link, or "that one again". It opens as normal practice, with hints and the solution, or as the re-solve it is if it is due today. Asking for it before it is due does not lengthen its gap. The record says that you had met it before. Solved alone, a problem of the built-in set counts towards the first level, unless you solved it or had help on it within the last day. By itself, the plugin prefers problems you have not solved, and brings back solved ones for a redo when a topic has nothing else left.

6. **Leave** with `/leetcode-learn:learn stop`, or end the session. Either one closes the open problem and gives Claude its tools back.

Outside learn mode you can also type:

- `/leetcode-learn:map`: writes your personal map as one HTML file and gives you its path;
- `/leetcode-learn:report`: a summary of your sessions, solves and hints;
- `/leetcode-learn:doctor`: checks the setup and explains each problem it finds.

These use the same learner home.

## What learn mode allows

Installed the standard way, the plugin tutors nobody until you type the command. While learn mode is on, a hook denies every tool except:

- `Read`, `Glob` and `Grep`, and these reach only `workspace/` and the paths you name in your messages;
- leetcode-learn's own skills, `ToolSearch`, and the tutor's tools;
- one fixed question with buttons, which asks how confident you are.

The denial holds in every permission mode.

**Your other plugins.** From the moment learn mode starts until that conversation ends, other plugins' command hooks do not run in it. A memory plugin such as claude-mem therefore does not record it, and nothing from it is saved to Claude Code's own memory. This stays so after `/leetcode-learn:learn stop`, because the conversation still holds what was said. Your other conversations are not affected. A new session or `/clear` gives you a normal conversation again.

**What still loads.** Your settings, CLAUDE.md and MCP servers load before any plugin can know that this will be a learn conversation. Other plugins' start-up hooks also run before your first message, and other plugins' hooks *modules* cannot be switched off. The plugin checks what such sources put into the conversation. If something mentions the open problem, it tells you, and the solve may not count.

This mode rests on hooks alone, so its results are labelled `in_session` and reported apart from those of [strict mode](STRICT-MODE.md).

## Submitting and seeing the solution ask you first

Every submission and every solution shows a confirmation box from Claude Code (seeing the same solution again does not), so use a permission mode that can ask. The box also appears in `bypassPermissions` mode. In `dontAsk` mode, and in runs where nobody can answer, Claude Code refuses both.

## Sign in to LeetCode

LeetCode sign-ins expire. When yours is missing or has expired, a hook that runs before every Run and Submit pauses the call and helps you sign in with Chrome. You do not start it yourself, and you can keep working with the tutor in the meantime. It works for leetcode.com and leetcode.cn.

**Set up Chrome once.** You need Chrome 144 or later. In Chrome, open `chrome://inspect/#remote-debugging` and turn on remote debugging. Other programs on your computer can then ask to connect to Chrome too, so click **Allow** only when you expect it.

**When a Run or Submit is paused:**

1. When Chrome asks to connect, click **Allow**.
2. Sign in to LeetCode in the window that opens. If you are already signed in, leave the window open for a moment.
3. Go back to Claude and ask for the Run or Submit again. The paused call is never sent for you, and Submit still asks you to confirm.

**Who gets the cookie, and what is read.** The LeetCode server you installed receives the cookie, because it makes the calls. The plugin also reads the list of problems you have solved or tried on LeetCode, so that it knows which ones you have met. That list chooses problems; it never raises a level.

The new sign-in is checked before it is saved, and you do not need to restart anything. The cookie is never shown to the model or written to a log. It is kept in the Keychain on macOS, in a file only your Windows user can decrypt, or in the keyring on Linux.

### If something goes wrong

Ask for the Run or Submit again. Every paused call shows a notice with the next step. If the last attempt failed, the notice says why, and a new attempt starts.

- **A Run fails because your sign-in expired:** ask for it again. The hook pauses that one.
- **The notice says macOS is blocking access to Chrome:** in **System Settings → Privacy & Security → Files & Folders**, turn on **Google Chrome** under **Claude Code** if you use the desktop app (it is a separate entry from **Claude**), or under your terminal.
- **The notice says there is no keyring:** install `secret-tool` (package `libsecret-tools` on Debian and Ubuntu) and unlock your keyring. Or put the cookie in the plugin's **LeetCode session cookie** option and reload the plugin. Claude Code then keeps it in a file in your home folder.
- **A Submit failed halfway:** check your submission history on LeetCode before you submit again.

### Without Chrome's help

Sign in to LeetCode in any browser and copy the value of the `LEETCODE_SESSION` cookie (in Chrome: **Developer Tools → Application → Cookies**). Copy the command from the notice, run it in a terminal, and paste the value there. The command looks like this:

```bash
node dist/learnctl.js auth refresh --request <id> --home "<learner home>"
```

What you paste is not displayed, and it is checked before it is saved. Treat the cookie like a password and never paste it into the chat. Add `--status` to see where the request is, or `--later` to put it off. A request ends about ten minutes after the last paused call; after that, ask for a Run to get a new one.

**To stop Chrome from opening by itself,** turn off **Open Chrome when LeetCode sign-in expires** in the options, or set `LEARN_BROWSER_RECONNECT=0` before you start Claude Code. The notice then shows the command instead.

## Update

```bash
claude plugin marketplace update leetcode-learn
claude plugin update leetcode-learn@leetcode-learn
```

Run them in this order. The first refreshes the marketplace's listing; without it, the second can wrongly answer that you are up to date. For automatic updates, which are off by default for third-party marketplaces, open `/plugin` → **Marketplaces**. An open session loads the new version with `/reload-plugins`.

- **Your learning record is kept.** If the new version stores it differently, the next start converts it, tells you so, and keeps a copy of the old one in `backups/` in your learner home.
- **If learn mode was on during the update,** that conversation tells you it is off now. Type `/clear` and start it again.
- **If you set up the twice-a-day reminder with version 0.2.0 or earlier,** replace that entry with the one `learnctl init` now prints. The new entry keeps working after updates, once you have started learn mode in the new version.

## Where your data is, and uninstalling

Learn mode keeps your learner home in the plugin's data folder, `~/.claude/plugins/data/leetcode-learn-leetcode-learn/`, or in `$LEARN_HOME` when that is set. (The second half of the name is the marketplace's.) It holds:

- `state.db`: the event log and everything computed from it;
- `workspace/`: the code you wrote;
- `config.json`, `setup-log.md`, `map/` and `backups/`;
- `simulation/`: the separate record of Simulation, if you used it.

`claude plugin uninstall leetcode-learn@leetcode-learn` **deletes that data folder, your record included.** To keep it, add `--keep-data`.

## Environment variables

Set them before you start Claude Code.

| Variable | What it does |
|---|---|
| `LEARN_HOME` | The learner home to use instead of the default one. Simulation then uses this same folder, so leave it unset, or choose another folder, when you only want to look around |
| `LEARNCTL_PYTHON` | The Python that reads your solutions |
| `LEARN_BROWSER_RECONNECT` | `0` stops Chrome from opening by itself |
