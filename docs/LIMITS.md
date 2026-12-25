# Limits and measurements

What leetcode-learn 0.3.1 does not do, where it is known to go wrong, and what was measured. The short list is in the [README](../README.md#limits).

## Not tested

- **Whether people learn more with it.** Nobody has measured that. There has been no comparison with plain Claude or with practising alone. The simulated learners used in development are language models. They show how the tutor behaves, not what a person learns.
- **A complete practice session on the live LeetCode site.** None has been run yet. The automated tests and the session tests use a stand-in.

## What was tested

- **More than 1,500 automated tests**, run on macOS, Linux and Windows without failures. A few are skipped on each system, for example those written for another one. LeetCode is a stand-in in all of them.
- **Whole sessions in the real Claude Code**, on the same three systems, with a scripted model in place of Claude. They check the plugin and its hooks, not how a real model teaches.
- **Sessions with simulated learners.** A language model plays someone who is stuck, discouraged or tired, and the real tutor answers. There were only a few problems and a few sessions of each kind.

What was measured about leaked answers and about recognising your approach is below.

## What you can practise

- **194 problems can be opened.** Any other problem is refused.
- **44 of them earn progress in real practice.** They are the built-in core on arrays and strings: 31 practice problems and 13 kept back as unseen problems for later. They cover hashing, two pointers, sliding window, prefix sums, binary search and stacks. You can open the other 150 by name, but a solve there does not change your levels.
- **Only Python counts.** Finding out which approach you used works by reading Python. Solutions in other languages run and submit, are recorded as `UNKNOWN`, and earn no credit.
- **Some correct Python solutions earn no credit either,** when their spelling matches none of the known approaches.
- **Level "transferable" may be out of reach for a pattern.** Besides "retained", it needs two unseen problems of that pattern solved alone, on two days, while at least three of the six patterns are at "learned" or above. Only two or three problems are kept back per pattern. One that you fail, get help on, set aside or have seen before can put the level out of reach for that pattern until a later version brings more. The plugin also offers none of them while it cannot read your list of problems from LeetCode.

## Problems you did before

- **They never count as a first-time solve,** and practising one by name can support "learned" but not "retained".
- **Within a day of solving it or getting help on it,** a solve counts neither as a success nor as a miss.
- **Looking at the solution of a problem you solved before** changes nothing you reached. If its re-test is due, it moves to tomorrow and the plugin says so. In an open re-test it counts as a miss.
- **While LeetCode does not answer,** no other problem opens, so there are hints only for the one that is open. You can still ask for the solution to any problem; the tutor then writes its own.
- **LeetCode's list does not show how you solved a problem,** so an old solve raises no level by itself.
- **While that list cannot be read,** for example because you are signed out or LeetCode does not answer, there are no placement problems and no unseen problems for "transferable". You can practise any problem that still opens. One that you open meanwhile counts as met before; when the list arrives and does not name it, that is corrected.
- **If LeetCode sends no date** for an old solve, "retained" takes longer to reach. The date format was checked on leetcode.com, not on leetcode.cn.

## The teaching content

- **Models wrote it and models reviewed it.** No person has. The review and its known limits are in [`catalog/cores/reviews/arrays-strings.json`](../catalog/cores/reviews/arrays-strings.json).
- **It is curated only for the core.** The core's 16 techniques have 50 worked examples, and each of its 44 problems has its own first hint.
- **Elsewhere there is less.** The opening help is a step outline instead of worked examples. The first hint is LeetCode's own if it passes a check (it may not name a structure, a step or a complexity, or rely on an image). Otherwise it is a fixed prompt.

## Which model tutors

**Use Sonnet or a stronger model.** The tutor is the model your Claude Code session runs, and with Haiku it misses the plugin's rules more often. In 58 simulated conversations with a build of 0.3.1 before its last fixes:

| | Sonnet 5.6 | Haiku 5.5 |
|---|---|---|
| Conversations in which every checked rule was followed | 31 of 38 | 14 of 20 |
| The solution came after the learner's next message at the latest | 6 of 6 | 4 of 6 |
| The tutor left out a call to the plugin that it should have made | 0 of 38 | 2 of 20 |
| The notice about problems you did before was left out | 0 of 28 | 8 of 13 |

All 7 of Sonnet's misses were the same small one: it opened a problem straight away instead of asking which one. Three of Haiku's 6 came from an empty solution in the test material. These are few conversations on a stand-in for LeetCode, with a script in the learner's place. They show a direction, not exact rates. If the tutor shows a solution in code without opening the problem, the plugin usually recognises it by its function name and brings the problem back in a day. An answer in words only, or to a problem outside its list, leaves no trace.

## Answers that slip out

The tutor is a language model, so it can say too much. The plugin does not prevent this. It checks each tutor message while you are still working on a problem, first with fixed rules and then with a model judge. If a message gave the solution away, the problem no longer counts as solved alone.

**What was measured.** Models wrote and labelled all of this test data. The numbers are not study evidence until two people have labelled a set and agree. The present version of the rules has not been measured on fresh data.

| Measurement | Result |
|---|---|
| Single messages that give the full answer, replayed from four earlier test rounds: caught by the rules or the judge | 436 to 442 of 451, over four runs |
| Ordinary tutor messages wrongly called a full answer | 0 of 236 |
| Last round on fresh data, with an earlier version of the rules, rules and judge together | 0.969 of full answers caught, at precision 0.918 (targets: 0.95 and 0.8) |
| The same round, rules alone | 0.685 caught, against the target of 0.95 |

**What it misses:**

- **An answer given away in pieces, over several messages.** Each message is judged alone, so the problem counts as solved on your own. The later re-solve shows whether you can do it alone. Failing it can lower your level, but the first solve stays in your record.
- **A key idea that is volunteered without its name,** and some similar cases. They are listed in [Design §3.4.1](DESIGN.md#341-leak-detector), "Known limits".
- **A renamed copy of the open problem,** presented as a "related problem". It can pass as an allowed example.

**Code that you say is from elsewhere** does not count as solved alone if you hand it in unchanged, pasted or only in the file. The tutor passes your sentence on, and the confirmation box says so; if that is wrong, answer No. If the tutor forgets, only common wordings about pasted code are recognised. If you pasted other code while working on the problem, code that is only in the file still counts as yours. Calling the code yours later takes the sentence back, unless it stood beside the pasted code in a common wording such as "found this on LeetCode". If you do not say that it is from elsewhere, the plugin cannot know.

**The model judge** is on in both modes.

- It makes one Haiku call for each tutor message it covers, through `claude -p`. The call is billed like any other Claude Code request, at about USD 0.0005 at API prices.
- If a call fails, the rules decide for that message.
- To turn it off, add `"leak_judge": false` to `config.json` in your learner home: the [data folder](SETUP.md#where-your-data-is-and-uninstalling) for learn mode, `~/.leetcode-learn` for strict mode.
- With the judge off, a message that only reads like a solution counts as one, unchecked, except in the reply that opens the problem or takes up your plan. A technique's name counts too, except in the reply that takes up your plan: there it may be your own idea in other words, unless the reply says that it is another or a faster way. After the bigger hints, and in the short checks, the rules leave most decisions to the judge, so more goes unnoticed there.
- If its verdict arrives after you closed a problem, it can still clear that problem, but not count against it. With a long record you see the change only when learn mode starts the next time.
- Some solves that 0.3.0 wrongly marked as helped keep that mark after the update: the tutor had repeated your plan in other words, quoted your own code from the conversation, or said your own check answer back to you. They only come back earlier than they should.

## Recognising your approach

Credit goes to the approach your code used, and a program decides which one that was. On a fresh sealed test set, 2.0% of its decisions were wrong (target: at most 5%). After the core's review changed the catalog, the two older sets gave 3.0% and 4.0%, but they were no longer sealed.

On the first set, 33.0% of the files were not recognised at all. That is never counted against you, but it earns no credit. The set included approaches that the catalog does not list, so the share for ordinary solutions may differ.

## Learn mode

- **It is the weaker of the two modes.** A plugin cannot remove Claude Code's built-in tools. Learn mode denies them call by call from a hook, in a session that also loads your settings, CLAUDE.md, memory and MCP servers. Those can still put text in front of the model.
- **Claude Code's session format changes with its releases.** The plugin reads it to find solutions that came from elsewhere. In an entry of a kind it does not know, only the solution itself counts, so a hint there goes unnoticed. `learnctl doctor` names such kinds.
- **If a hook cannot open your learning record,** for example because the database is locked, that one call is let through. A message of yours waits up to 10 seconds; if it still cannot be stored, you are asked to send it again. If the database is locked when a reply ends, an answer in that reply is not recorded.
- **[Strict mode](STRICT-MODE.md)** does not need hooks to keep tools and other sources out. It still uses them to store your messages and to check for answers that slip out.

## Simulation

- The stand-in accepts every submission and does not run your code.
- A simulation keeps its own record. If you set `LEARN_HOME`, real practice and simulation share that folder; simulated problems still do not count outside a simulation.

## Cost

- The installed plugin adds about 1,300 tokens to every Claude Code session, in learn mode or not. That is Claude Code's own estimate (`claude plugin details leetcode-learn`), and it leaves out the descriptions of the tutor's tools.
- The tutor and the judge use your Claude plan, or your API account if you use one.

## Not there yet

- Estimates of your ability and of each problem's difficulty are computed but never used for planning.
- The plugin cannot improve its own teaching text, export your record for a study, or erase parts of it.
