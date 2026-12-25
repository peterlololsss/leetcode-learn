# leetcode-learn

English | [简体中文](README.zh-CN.md)

![License: MIT](https://img.shields.io/badge/license-MIT-blue) ![Claude Code 2.1.295 or later](https://img.shields.io/badge/Claude%20Code-%E2%89%A5%202.1.295-d97757) ![Node.js 22.13 or later](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.13-339933)

**A LeetCode tutor for Claude Code. You write the code, it helps when you ask, and days later it checks that you can still solve the problem alone.**

With Claude beside you, a problem can turn Accepted without telling you whether you could solve it alone. leetcode-learn records how much help each solve took, and brings the problem back.

It is for people who practise in Python and want to solve problems without help. So far, 44 array and string problems count towards progress.

> **You:** Trimmed Block Totals. Just give me the answer.
>
> **Tutor:** What would you try first, even a slow way? One line is enough, then I'll show it. […]
>
> **You:** No idea. Just show me the solution.
>
> *[The tutor shows the solution, explains it and asks one question about it. The learner answers.]*
>
> **Tutor:** […] I've closed this one. Since you saw the solution, it doesn't count as solved on your own, and it comes back in about a day to redo from a blank file. […]

<sub>From a test session, cut where marked. The learner is simulated and the problem is one we wrote. The words are unedited.</sub>

## What it does

In *learn mode*, which you switch on for one conversation, Claude is a tutor:

- **You write the code** in your own editor. Claude sends the saved file to LeetCode to run or submit, and cannot edit it.
- **You get a hint when you ask for one**, in any words, with no waiting and no limit (except in the short checks). A new technique usually starts with a step outline or two solved examples of other problems; after that, you get one idea at a time.
- **You get the solution when you ask for it,** after one short question at most and a confirmation box.
- **Every solve is labelled** as done alone, with help, or after seeing the solution. Help is always allowed. A big hint or the solution brings the problem back sooner, and needing help again with a technique you had already learned can lower its level.
- **Problems you did before are welcome.** Name one of the 194 it has, by title, number or link, and you get it with hints as usual. If it is one of the 44 that count, solving it alone counts, but not as a first-time solve. Looking again at one you solved costs nothing; if its re-test is due, it moves to tomorrow. In an open re-test it counts as a miss.
- **A map** shows how far you are with each technique (type `/leetcode-learn:map` outside learn mode).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/map-dark.png">
  <img src="docs/images/map-light.png" alt="Part of the map: techniques such as hashing, two pointers and sliding window, coloured by the level reached" width="760">
</picture>

<sub>Part of the map, drawn by the plugin from made-up data.</sub>

Built for leetcode.com and leetcode.cn ([what is not tested yet](#what-has-been-tested-and-what-has-not)), in English or Chinese.

## Why not just ask Claude?

| | Claude on its own | In learn mode |
|---|---|---|
| Who writes the code | It can write your solution | It cannot edit files |
| Did you solve it alone? | Not recorded | Recorded, from LeetCode's verdicts and the help you took |
| Recognising the technique | You usually know the topic | Some problems come without a label |
| Your other plugins and memory | All active | Other plugins' command hooks are off, and Claude Code's own memory is not written |

If you only want a solution explained, plain Claude is better.

## Get started

### Look around first (no LeetCode account)

You need Claude Code 2.1.295 or later and Node.js 22.13 or later.

```bash
claude plugin install leetcode-learn --marketplace peterlololsss/leetcode-learn --config simulation=true
claude
```

Type `/leetcode-learn:learn` as the first message. Then name a problem, for example *Let's do Valid Parentheses*, because otherwise it opens with a placement problem, which you are meant to try alone.

This look-around has 8 sample problems and a stand-in judge that **does not run your code and accepts every submission**. Its record is separate from your real one.

### Real practice

1. Install Python 3.10 or later. The plugin uses it to recognise your approach.
2. Install the plugin, unless you did so above:

   ```bash
   claude plugin install leetcode-learn --marketplace peterlololsss/leetcode-learn
   ```

3. Install the LeetCode connection, [jinzcdev/leetcode-mcp-server](https://github.com/jinzcdev/leetcode-mcp-server). The plugin finds it in this folder:

   ```bash
   npm install --prefix ~/leetcode-mcp-server @jinzcdev/leetcode-mcp-server@1.5.1
   ```

4. In Claude Code, open `/plugin` → **Installed** → leetcode-learn → **Configure options**. Choose your **LeetCode site** (`cn` for leetcode.cn), and turn **Simulation** off if it was on.
5. Start a new session and type `/leetcode-learn:learn` as the first message. Write your code in the file it names, and leave with `/leetcode-learn:learn stop`.
6. When LeetCode needs you to sign in, the plugin pauses the call and helps you do it in Chrome, which [needs one setting](docs/SETUP.md#sign-in-to-leetcode). The cookie is never shown to the model.

Your first sessions begin with up to two placement problems each, to find out where you start. If you ask for a hint or the solution there, the problem goes on as normal practice. Problems you already did on LeetCode are not used for this, so placement starts only after you have signed in and the plugin has read your list there. Until then you practise as usual. Naming a problem skips placement.

[Setup](docs/SETUP.md) covers options, [updates](docs/SETUP.md#update), which keep your record, and uninstalling, which deletes it unless you add `--keep-data`.

## How it works

Say you start on a problem tonight:

1. You say your first idea, even a slow one.
2. You write the code, and ask for help or stop whenever you want.
3. Claude runs your file on LeetCode when you ask. It submits only after you confirm: a submission is a real one on your account.
4. If it fails, you first say what you think went wrong, and then you see the failing case.
5. After Accepted come a few short questions about your solution, which you can skip.
6. The problem returns in about two days, or in one after a big hint, the solution, or skipped questions. Each time it is due and you solve it alone, the gap grows, up to 60 days.

On your map, a technique can reach three levels, and only judged submissions raise them:

- **learned:** two different problems solved alone, at least one of about Medium difficulty and at least one as a placement problem or a re-solve;
- **retained:** solved alone again after at least 7 days, within the time limit (12, 21 or 30 minutes for Easy, Medium and Hard);
- **transferable:** retained, plus two other unseen, unlabelled problems solved alone and in time, on two different days, before or after that. Few problems are kept for this, so [not every technique may get there yet](docs/LIMITS.md#what-you-can-practise).

These rules are held by code, not only by a prompt. Hooks block Claude's editing tools and its direct access to LeetCode, and a small server on your computer sends your file there. Progress is computed from a log on your computer, so a good conversation never counts as a solve.

## What has been tested, and what has not

**Tested**

- More than 1,500 automated tests against a stand-in for LeetCode, with no failures on macOS, Linux and Windows.
- Sessions with simulated learners, which are language models, to see how the tutor behaves.
- The check that notices when the tutor gives an answer away. It caught at least 436 of 451 single-message leaks from our earlier test rounds, in four runs. Models wrote and labelled that data, and this version has not been tested on new data.

**Not tested**

- Whether people learn more with it than without. Nobody has measured that, and simulated learners cannot show it.
- A complete practice session on the live LeetCode site. None has been run yet.

## Limits

- It opens 194 problems, not all of LeetCode. In real practice only 44 of them earn progress: the reviewed set on arrays and strings, covering hashing, two pointers, sliding window, prefix sums, binary search and stacks.
- Only Python solutions count towards progress, and only when the plugin recognises the approach. Other languages run and submit, but do not count.
- Models wrote and checked the hints and examples, and no person has reviewed them.
- An answer given away in pieces, over several messages, is not noticed; the later re-solve is what checks it.
- Code from elsewhere counts as your own unless you say so, and in a few cases even then.
- Learn mode is held by hooks inside your normal session. [Strict mode](docs/STRICT-MODE.md) is isolated.
- It uses your Claude plan. Use Sonnet or a stronger model as the tutor; Haiku misses the rules more often. While you work on a problem, a small Haiku call checks each tutor reply (about USD 0.0005 at API prices; you can turn it off). The installed plugin adds about 1,300 tokens to every Claude Code session.

The rest, with measurements: [Limits](docs/LIMITS.md).

## Documentation

- [Setup and sign-in](docs/SETUP.md): options, updates, where your data is
- [Strict mode](docs/STRICT-MODE.md): isolated sessions and the `learnctl` commands
- [Limits and measurements](docs/LIMITS.md): what goes wrong, with numbers
- [Design](docs/DESIGN.md): the rules and their reasons
- [Knowledge base and map](docs/KNOWLEDGE.md): problems, techniques, and what counts as learned
- [Implementation](docs/IMPLEMENTATION.md): code layout and test status
- [Two-week trial](TRIAL.md): a runbook for one learner

## Contributing

Issues are welcome in English or Chinese, above all about hints that gave too much away, correct solutions without credit, and setup steps that failed. Tests: `node --test "test/**/*.test.js"`.

## License

[MIT](LICENSE)
