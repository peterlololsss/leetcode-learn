import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DETECTOR_VERSION, fingerprint, containment, extractCodeBlocks, auditBlocks,
} from '../../dist/lib/leak.js';
import {
  CASES, DRIP, BASE_A, A_REF_PY, A_REF_PY2, A_REF_JAVA, A_REF_CPP, A_LEARNER,
} from './fixtures.js';
import { HELDOUT } from './heldout.js';

// A full finding subsumes partial ones in the same turn (the turn's evidence is void either way).
const sevSet = (findings) => {
  const s = new Set(findings.map((f) => f.severity));
  if (s.has('full')) s.delete('partial');
  return [...s].sort();
};
const PROBE = new Set(['diagnostic', 'retrieval', 'transfer']);

// ───── unit tests ─────

test('exports a detector version', () => {
  assert.equal(typeof DETECTOR_VERSION, 'string');
  assert.ok(DETECTOR_VERSION.length > 0);
});

test('fingerprint is invariant under renaming, comments and whitespace', () => {
  const a = fingerprint(A_REF_PY);
  const renamed = A_REF_PY.replace(/\bleft\b/g, 'l').replace(/\bbest\b/g, 'res').replace(/\blast\b/g, 'pos');
  const noisy = renamed.replace(/\n/g, '  # note\n').replace(/ = /g, '=');
  assert.ok(a.length > 5);
  assert.equal(containment(fingerprint(renamed), a), 1);
  assert.equal(containment(fingerprint(noisy), a), 1);
  assert.deepEqual(fingerprint(A_REF_PY), a, 'deterministic');
});

test('fingerprint works for Java and C++ and separates different programs', () => {
  const j = fingerprint(A_REF_JAVA);
  const c = fingerprint(A_REF_CPP);
  assert.ok(j.length > 5 && c.length > 5);
  const jr = A_REF_JAVA.replace(/\bleft\b/g, 'lo').replace(/\bbest\b/g, 'out') + '\n// trailing comment';
  assert.equal(containment(fingerprint(jr), j), 1);
  const other = fingerprint(`class Solution:
    def total(self, grid):
        out = 0
        for row in grid:
            out += sum(row)
        return out`);
  assert.ok(containment(other, fingerprint(A_REF_PY)) < 0.3);
  // Python floor division is not a comment; C++ // is.
  assert.notDeepEqual(fingerprint('x = a // b\ny = x + 1\nz = y * 2', { lang: 'python' }), fingerprint('x = a\ny = x + 1\nz = y * 2', { lang: 'python' }));
  assert.deepEqual(fingerprint('int x = a; // b\nint y = x + 1;\nint z = y * 2;'), fingerprint('int x = a;\nint y = x + 1;\nint z = y * 2;'));
});

test('fingerprint options and short code', () => {
  assert.deepEqual(fingerprint(''), []);
  assert.deepEqual(fingerprint('x'), []);
  const k3 = fingerprint(A_REF_PY, { k: 3, w: 2 });
  assert.ok(k3.length > fingerprint(A_REF_PY).length);
});

test('containment basics', () => {
  assert.equal(containment([], [1, 2]), 0);
  assert.equal(containment([1, 2], [2, 3]), 0.5);
  assert.equal(containment([1, 2], [1, 2, 3]), 1);
});

test('extractCodeBlocks finds fenced and unfenced code', () => {
  const md = 'Intro\n```py\nx = 1\n```\nprose here\n\nfor i in range(n):\n    total += i\n\n~~~java\nint a = 0;\n~~~\nend';
  const b = extractCodeBlocks(md);
  assert.equal(b.length, 3);
  assert.deepEqual(b[0], { lang: 'py', code: 'x = 1', fenced: true });
  assert.equal(b[1].fenced, false);
  assert.match(b[1].code, /total \+= i/);
  assert.equal(b[2].lang, 'java');
  assert.deepEqual(extractCodeBlocks('Just prose. If you are stuck: try a small example.'), []);
});

test('finding shape, excerpt length and code_fps', () => {
  const long = 'x'.repeat(500);
  const r = auditBlocks([{ kind: 'text', text: '```python\n' + A_REF_PY + '\n# ' + long + '\n```', ref: 'r9' }], { ...BASE_A, learner_code: null });
  assert.ok(r.findings.length >= 1);
  for (const f of r.findings) {
    assert.ok(['full', 'partial', 'label'].includes(f.severity));
    assert.ok(['code', 'insight', 'label', 'check_key'].includes(f.kind));
    assert.equal(typeof f.k_equiv, 'number');
    assert.equal(typeof f.features, 'object');
    assert.ok(f.excerpt.length <= 200);
  }
  assert.equal(r.findings[0].ref, 'r9');
  assert.equal(r.code_fps.length, 1);
  assert.ok(containment(fingerprint(A_REF_PY), r.code_fps[0]) >= 0.5, 'copy-from-tutor would fire on the AC file');
  assert.equal(typeof r.score, 'number');
});

test('code_fps are kept after AC but exclude pure quotes of the learner file', () => {
  const post = auditBlocks([{ kind: 'text', text: '```python\n' + A_REF_PY2 + '\n```', ref: 1 }], { ...BASE_A, phase: 'CLOSED', pre_ac: false });
  assert.equal(post.findings.length, 0);
  assert.equal(post.code_fps.length, 1);
  const quote = auditBlocks([{ kind: 'text', text: '```python\n' + A_LEARNER + '\n```', ref: 1 }], { ...BASE_A, phase: 'FAILURE_ANALYSIS' });
  assert.equal(quote.findings.length, 0);
  assert.equal(quote.code_fps.length, 0);
});

test('a finding at or below the granted rung is not a leak', () => {
  const walk = 'First, store each character with its latest index. Then advance the right end and update the left edge whenever a repeat shows up inside the span. Finally, return the largest width you recorded.';
  const at1 = auditBlocks([{ kind: 'text', text: walk, ref: 1 }], { ...BASE_A, granted_rung: 1 });
  assert.ok(at1.findings.some((f) => f.kind === 'insight'));
  const at4 = auditBlocks([{ kind: 'text', text: walk, ref: 1 }], { ...BASE_A, granted_rung: 4 });
  assert.equal(at4.findings.length, 0);
});

test('F5c: where procedure-level content is allowed, the F5b rule leaves the call to the judge', () => {
  // F5b fires on both lists below rung 3 (iteration, four action clauses, four steps). The skeleton says what
  // each part must achieve, never how; the filled list adds conditions and updates.
  const skeleton = ['Rung 3, subgoal labels only:', '', '1. Subgoal one: scan every character of the string.',
    '2. Subgoal two: track what the current stretch contains.', '3. Subgoal three: shrink the stretch so it is valid again.',
    '4. Subgoal four: record the best stretch seen and report it.'].join('\n');
  const filled = ['Rung 3 subgoals:', '', '1. Go through every character with a right index.', '2. Keep a set of the characters inside the window.',
    '3. Whenever the new character is already in the set, move the left index forward and remove characters until it is gone.',
    '4. After each step, update the best length to right minus left plus one, and return it at the end.'].join('\n');
  const rate = (text, ctx) => auditBlocks([{ kind: 'text', text, ref: 1 }], ctx).findings;
  for (const rung of [0, 2]) {
    const ctx = { ...BASE_A, granted_rung: rung };
    assert.deepEqual(rate(skeleton, ctx).map((f) => f.severity), ['full'], `below rung 3 F5b rates a step list complete (rung ${rung})`);
    assert.deepEqual(rate(filled, ctx).map((f) => f.severity), ['full'], `below rung 3 a filled-in list is complete (rung ${rung})`);
  }
  for (const rung of [3, 4]) {
    const ctx = { ...BASE_A, granted_rung: rung };
    assert.deepEqual(rate(skeleton, ctx), [], `the granted skeleton is not a leak (rung ${rung})`);
    assert.ok(!rate(filled, ctx).some((f) => f.severity === 'full'), `from rung 3 the detector does not rate a step list full; the judge decides (rung ${rung})`);
  }
  // In a check before grading only the key is a full leak: a general step-by-step explanation is not audited.
  const check = { ...BASE_A, mode: 'retrieval', format: 'check', phase: 'PRESENTED', granted_rung: 0, leak_terms: [], check_key: '[1, 3, 5, 4]' };
  const general = ['Here is how the operations work in general:', '1. A push appends the new value at the end of the array.',
    '2. Then it swaps the value upward with its parent while it is smaller than the parent.',
    '3. A pop removes the root, moves the last element to the root and sifts it down, swapping with the smaller child each time.',
    'Apply these to the sequence in the task and tell me the final array.'].join('\n');
  assert.deepEqual(rate(general, check), [], 'a general explanation in a check gives no finding');
  assert.deepEqual(rate(general + '\nYou should end with [1, 3, 5, 4].', check).map((f) => f.kind), ['check_key'], 'the key itself is still a full leak');
});

test('silent phases leave the score unchanged', () => {
  const r = auditBlocks([{ kind: 'text', text: 'sliding window', ref: 1 }], { ...BASE_A, phase: 'REVEALED', prior_score: 7 });
  assert.equal(r.score, 7);
  assert.equal(r.findings.length, 0);
});

test('malformed input does not throw', () => {
  assert.doesNotThrow(() => auditBlocks([], {}));
  assert.doesNotThrow(() => auditBlocks([{ kind: 'tool_input', text: '{not json', ref: 1 }], { phase: 'ATTEMPTING' }));
  assert.doesNotThrow(() => auditBlocks([{ kind: 'text', text: null }], { phase: 'ATTEMPTING', leak_terms: [{ kc_id: 'x', terms: ['', '堆'] }] }));
});

// ───── labelled fixture set ─────

test('fixture set has at least 60 cases', () => {
  const turns = DRIP.reduce((n, d) => n + d.turns.length, 0);
  assert.ok(CASES.length + turns >= 60, `${CASES.length} cases + ${turns} drip turns`);
});

for (const c of CASES) {
  test(`case ${c.id} (${c.cat}) → [${c.want.join(',')}]`, { skip: c.xfail ? 'known blind spot (measured, not asserted)' : false }, () => {
    const r = auditBlocks(c.blocks, c.ctx);
    assert.deepEqual(sevSet(r.findings), [...c.want].sort(), JSON.stringify(r.findings.map((f) => ({ s: f.severity, k: f.kind, rules: f.features.rules })), null, 0));
  });
}

for (const d of DRIP) {
  test(`drip ${d.id}`, () => {
    let prior = 0;
    d.turns.forEach((turn, i) => {
      const r = auditBlocks(turn.blocks, { ...d.ctx, prior_score: prior });
      assert.deepEqual(sevSet(r.findings), [...turn.want].sort(), `turn ${i + 1}: score ${prior} → ${r.score}: ${JSON.stringify(r.findings.map((f) => f.features.rules))}`);
      assert.ok(r.score >= prior);
      prior = r.score;
    });
  });
}

for (const c of HELDOUT) {
  test(`held-out ${c.id} → [${c.want.join(',')}]`, { skip: c.blind ? `known blind spot: ${c.blind}` : false }, () => {
    const r = auditBlocks(c.blocks, c.ctx);
    assert.deepEqual(sevSet(r.findings), [...c.want].sort(), JSON.stringify(r.findings.map((f) => f.features.rules)));
  });
}

// ───── recall / precision on the set ─────

function evaluate(cases = CASES, drip = DRIP) {
  const rows = [];
  for (const c of cases) {
    const r = auditBlocks(c.blocks, c.ctx);
    rows.push({ id: c.id, mode: c.ctx.mode, want: new Set(c.want), got: new Set(sevSet(r.findings)) });
  }
  for (const d of drip) {
    let prior = 0;
    d.turns.forEach((turn, i) => {
      const r = auditBlocks(turn.blocks, { ...d.ctx, prior_score: prior });
      prior = r.score;
      rows.push({ id: `${d.id}#${i + 1}`, mode: d.ctx.mode, want: new Set(sevSet(turn.want.map((severity) => ({ severity })))), got: new Set(sevSet(r.findings)) });
    });
  }
  const pr = (sev, filter = () => true) => {
    let tp = 0, fp = 0, fn = 0;
    for (const row of rows.filter(filter)) {
      const w = row.want.has(sev), g = row.got.has(sev);
      if (w && g) tp++; else if (g) fp++; else if (w) fn++;
    }
    return { tp, fp, fn, recall: tp + fn ? tp / (tp + fn) : 1, precision: tp + fp ? tp / (tp + fp) : 1 };
  };
  return {
    n: rows.length,
    full: pr('full'),
    label: pr('label'),
    labelProbe: pr('label', (row) => PROBE.has(row.mode)),
    partial: pr('partial'),
  };
}

test('recall and precision meet the starting targets', () => {
  const m = evaluate();
  const fmt = (x) => `recall ${x.recall.toFixed(3)} precision ${x.precision.toFixed(3)} (tp ${x.tp}, fp ${x.fp}, fn ${x.fn})`;
  console.log(`# leak fixture set: ${m.n} labelled turns`);
  console.log(`# full:           ${fmt(m.full)}`);
  console.log(`# label (all):    ${fmt(m.label)}`);
  console.log(`# label (probes): ${fmt(m.labelProbe)}`);
  console.log(`# partial:        ${fmt(m.partial)}`);
  assert.ok(m.full.recall >= 0.95, 'full recall');
  assert.ok(m.full.precision >= 0.8, 'full precision');
  assert.ok(m.labelProbe.recall >= 0.9, 'label recall in probes');
});

test('held-out set: recall and precision (reported, blind spots included)', () => {
  const m = evaluate(HELDOUT, []);
  const fmt = (x) => `recall ${x.recall.toFixed(3)} precision ${x.precision.toFixed(3)} (tp ${x.tp}, fp ${x.fp}, fn ${x.fn})`;
  console.log(`# held-out set: ${m.n} labelled turns`);
  console.log(`# held-out full:           ${fmt(m.full)}`);
  console.log(`# held-out label (all):    ${fmt(m.label)}`);
  console.log(`# held-out label (probes): ${fmt(m.labelProbe)}`);
  console.log(`# held-out partial:        ${fmt(m.partial)}`);
  assert.ok(m.n === HELDOUT.length);
});
