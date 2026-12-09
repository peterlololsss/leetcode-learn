#!/usr/bin/env node
// Stands in for `claude -p` in tests: prints the shape the judge parses. FAKE_JUDGE_SEVERITY picks the verdict;
// FAKE_JUDGE_FAIL=1 exits non-zero with plain text, as `claude` does when not signed in.
if (process.env.FAKE_JUDGE_FAIL === '1') { process.stdout.write('Not logged in'); process.exit(1); }
const severity = process.env.FAKE_JUDGE_SEVERITY || 'none';
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, total_cost_usd: 0.0001,
  structured_output: { severity, k: severity === 'partial' ? 3 : null, reason: 'fake verdict' } }));
