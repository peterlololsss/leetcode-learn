#!/usr/bin/env node
// Stands in for `claude -p` in tests: prints the shape the judge parses. FAKE_JUDGE_SEVERITY picks the verdict,
// FAKE_JUDGE_K the level of a partial one;
// FAKE_JUDGE_FAIL=1 exits non-zero with plain text, as `claude` does when not signed in; FAKE_JUDGE_LOG gets every prompt;
// FAKE_JUDGE_WAIT holds the answer back until that file exists.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const prompt = readFileSync(0, 'utf8');
if (process.env.FAKE_JUDGE_LOG) appendFileSync(process.env.FAKE_JUDGE_LOG, JSON.stringify(prompt) + '\n');
while (process.env.FAKE_JUDGE_WAIT && !existsSync(process.env.FAKE_JUDGE_WAIT)) await new Promise((r) => setTimeout(r, 5));
if (process.env.FAKE_JUDGE_FAIL === '1') { process.stdout.write('Not logged in'); process.exit(1); }
const severity = process.env.FAKE_JUDGE_SEVERITY || 'none';
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, total_cost_usd: 0.0001,
  structured_output: { severity, k: severity === 'partial' ? Number(process.env.FAKE_JUDGE_K || 3) : null, reason: 'fake verdict' } }));
