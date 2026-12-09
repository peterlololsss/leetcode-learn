// Unit tests for the pure attribution rule (KNOWLEDGE §4.1) with synthetic approaches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attribute, coreLaddered, SIGNATURE_VOCAB, LADDERED_KINDS, GENERIC_FEATURES, isWeakSignature, parseSignature } from '../../dist/lib/attribution.js';

const feats = (...names) => Object.fromEntries(SIGNATURE_VOCAB.map((f) => [f, names.includes(f) ? 1 : 0]));

const APS = [
  { approach_id: 'brute', signature: ['nested_loop'], passes: 'false', skill_id: null, core_laddered: ['ds.array'] },
  { approach_id: 'window', signature: ['two_index', 'hash_map'], passes: 'true', skill_id: 'sliding-window',
    core_laddered: ['ds.hash-map', 'tech.sliding-window-variable'] },
  { approach_id: 'window2', signature: ['two_index'], passes: 'true', skill_id: 'sliding-window',
    core_laddered: ['tech.sliding-window-variable'] },
  { approach_id: 'empty', signature: [], passes: 'true', skill_id: 'hashing', core_laddered: ['tech.sliding-window-variable', 'ds.hash-map'] },
];
const NOT_AUDITED = { audited: false, approaches_complete: false };
const COMPLETE = { audited: true, approaches_complete: true };

test('vocabulary is the 29 catalog features', () => {
  assert.equal(SIGNATURE_VOCAB.length, 29);
  for (const f of ['backtrack_undo', 'node_recursion', 'linked_nodes']) assert.ok(SIGNATURE_VOCAB.includes(f));
  assert.deepEqual([...GENERIC_FEATURES].sort(), ['hash_map', 'linear_scan', 'nested_loop', 'recursion', 'sort_call', 'sum_call']);
  assert.deepEqual([...SIGNATURE_VOCAB].sort(), [...SIGNATURE_VOCAB]);
  assert.deepEqual([...LADDERED_KINDS], ['technique', 'ds', 'transform']);
});

test('single match credits its laddered core nodes and its skill', () => {
  const r = attribute({ features: feats('two_index', 'sort_call'), approaches: APS, item: NOT_AUDITED });
  assert.deepEqual(r, { approach_id: 'window2', matched: ['window2'], credited_nodes: ['tech.sliding-window-variable'], credited_skill: 'sliding-window', rule: 'single' });
});

test('a weak signature (one generic feature) names the approach but credits nothing', () => {
  const r = attribute({ features: feats('nested_loop', 'sort_call'), approaches: APS, item: NOT_AUDITED });
  assert.deepEqual(r, { approach_id: 'brute', matched: ['brute'], credited_nodes: [], credited_skill: null, rule: 'weak' });
  for (const g of GENERIC_FEATURES) assert.equal(isWeakSignature([g]), true);
  assert.equal(isWeakSignature(['recursion', 'memo']), false);
  assert.equal(isWeakSignature(['recursion', '!stack_list']), false, 'an exclusion strengthens it');
  assert.equal(isWeakSignature(['heap']), false, 'only generic features are weak');
});

test('several weak matches: AMBIGUOUS, still no credit', () => {
  const aps = [
    { approach_id: 'a', signature: ['recursion'], passes: 'true', skill_id: 'x', core_laddered: ['tech.a'] },
    { approach_id: 'b', signature: ['recursion'], passes: 'true', skill_id: 'x', core_laddered: ['tech.a'] },
  ];
  const r = attribute({ features: feats('recursion'), approaches: aps, item: NOT_AUDITED });
  assert.deepEqual(r, { approach_id: 'AMBIGUOUS', matched: ['a', 'b'], credited_nodes: [], credited_skill: null, rule: 'weak' });
});

test('a weak match is set aside when a stronger signature also matches', () => {
  const aps = [
    { approach_id: 'plain', signature: ['recursion'], passes: 'false', skill_id: null, core_laddered: ['ds.array'] },
    { approach_id: 'memo', signature: ['recursion', 'memo'], passes: 'true', skill_id: 'dp-1d', core_laddered: ['tech.dp-top-down-memo'] },
  ];
  const r = attribute({ features: feats('recursion', 'memo'), approaches: aps, item: NOT_AUDITED });
  assert.equal(r.rule, 'single');
  assert.equal(r.approach_id, 'memo');
  assert.deepEqual(r.credited_nodes, ['tech.dp-top-down-memo']);
});

test('a weak match on an audited, complete item credits only the complete-list fallback', () => {
  const aps = [
    { approach_id: 'plain', signature: ['recursion'], passes: 'true', skill_id: 'x', core_laddered: ['tech.a', 'tech.b'] },
    { approach_id: 'iter', signature: ['stack_list'], passes: 'true', skill_id: 'x', core_laddered: ['tech.a'] },
  ];
  const r = attribute({ features: feats('recursion'), approaches: aps, item: COMPLETE });
  assert.deepEqual(r, { approach_id: 'plain', matched: ['plain'], credited_nodes: ['tech.a'], credited_skill: 'x', rule: 'weak' });
});

test('"!feature" requires the feature to be absent', () => {
  assert.deepEqual(parseSignature(['sort_call', '!counter']), { req: ['sort_call'], excl: ['counter'] });
  const aps = [
    { approach_id: 'sort', signature: ['sort_call', '!counter'], passes: 'true', skill_id: null, core_laddered: ['mod.x'] },
    { approach_id: 'count', signature: ['counter'], passes: 'true', skill_id: 'hashing', core_laddered: ['tech.frequency-count'] },
  ];
  assert.equal(attribute({ features: feats('sort_call'), approaches: aps, item: NOT_AUDITED }).approach_id, 'sort');
  const both = attribute({ features: feats('sort_call', 'counter'), approaches: aps, item: NOT_AUDITED });
  assert.equal(both.approach_id, 'count', 'the exclusion keeps sort from matching counting code');
  assert.equal(both.rule, 'single');
  const onlyExcl = [{ approach_id: 'x', signature: ['!heap'], passes: 'true', skill_id: null, core_laddered: [] }];
  assert.equal(attribute({ features: feats(), approaches: onlyExcl, item: NOT_AUDITED }).rule, 'unknown', 'no required feature: never matches');
});

test('several matches: intersection of core nodes, the shared skill', () => {
  const r = attribute({ features: feats('two_index', 'hash_map'), approaches: APS, item: NOT_AUDITED });
  assert.equal(r.approach_id, 'AMBIGUOUS');
  assert.equal(r.rule, 'intersection');
  assert.deepEqual(r.matched, ['window', 'window2']);
  assert.deepEqual(r.credited_nodes, ['tech.sliding-window-variable']);
  assert.equal(r.credited_skill, 'sliding-window');
});

test('several matches with different skills credit no skill', () => {
  const aps = [
    { approach_id: 'a', signature: ['heap'], passes: 'true', skill_id: 'heap', core_laddered: ['tech.x', 'ds.binary-heap'] },
    { approach_id: 'b', signature: ['dp_array'], passes: 'true', skill_id: null, core_laddered: ['tech.x'] },
  ];
  const r = attribute({ features: feats('heap', 'dp_array'), approaches: aps, item: COMPLETE });
  assert.equal(r.rule, 'intersection');
  assert.deepEqual(r.credited_nodes, ['tech.x']);
  assert.equal(r.credited_skill, null);
});

test('several matches with disjoint cores credit nothing', () => {
  const aps = [
    { approach_id: 'a', signature: ['heap'], passes: 'true', skill_id: 'heap', core_laddered: ['tech.a'] },
    { approach_id: 'b', signature: ['heap'], passes: 'true', skill_id: 'heap', core_laddered: ['tech.b'] },
  ];
  const r = attribute({ features: feats('heap'), approaches: aps, item: NOT_AUDITED });
  assert.deepEqual(r.credited_nodes, []);
  assert.equal(r.credited_skill, 'heap');
});

test('an empty signature never matches', () => {
  const r = attribute({ features: feats(), approaches: APS, item: NOT_AUDITED });
  assert.deepEqual(r, { approach_id: 'UNKNOWN', matched: [], credited_nodes: [], credited_skill: null, rule: 'unknown' });
  const all = attribute({ features: feats(...SIGNATURE_VOCAB), approaches: [APS[3]], item: NOT_AUDITED });
  assert.equal(all.approach_id, 'UNKNOWN');
});

test('no match on an unaudited or incomplete item credits nothing', () => {
  for (const item of [NOT_AUDITED, { audited: true, approaches_complete: false }, { audited: false, approaches_complete: true }]) {
    const r = attribute({ features: feats('heap'), approaches: APS, item });
    assert.equal(r.rule, 'unknown');
    assert.deepEqual(r.credited_nodes, []);
    assert.equal(r.credited_skill, null);
  }
});

test('no match on an audited, complete item: intersection over approaches that do not fail', () => {
  const r = attribute({ features: feats('heap'), approaches: APS, item: COMPLETE });
  assert.equal(r.approach_id, 'UNKNOWN');
  assert.equal(r.rule, 'complete_intersection');
  assert.deepEqual(r.matched, []);
  // brute (passes false) is left out; window, window2 and empty share the window technique
  assert.deepEqual(r.credited_nodes, ['tech.sliding-window-variable']);
  assert.equal(r.credited_skill, null);
});

test('complete intersection keeps passes "unknown" and boolean passes values', () => {
  const aps = [
    { approach_id: 'a', signature: ['heap'], passes: true, skill_id: null, core_laddered: ['tech.a', 'ds.z'] },
    { approach_id: 'b', signature: ['dp_array'], passes: 'unknown', skill_id: null, core_laddered: ['ds.z'] },
    { approach_id: 'c', signature: ['memo'], passes: false, skill_id: null, core_laddered: ['tech.c'] },
  ];
  const r = attribute({ features: feats('sort_call'), approaches: aps, item: COMPLETE });
  assert.deepEqual(r.credited_nodes, ['ds.z']);
});

test('complete intersection with no passing approach credits nothing', () => {
  const aps = [{ approach_id: 'c', signature: ['memo'], passes: 'false', skill_id: null, core_laddered: ['tech.c'] }];
  const r = attribute({ features: feats(), approaches: aps, item: COMPLETE });
  assert.equal(r.rule, 'complete_intersection');
  assert.deepEqual(r.credited_nodes, []);
});

test('features may be given as an array or a Set of names', () => {
  const a = attribute({ features: ['nested_loop'], approaches: APS, item: NOT_AUDITED });
  const b = attribute({ features: new Set(['nested_loop']), approaches: APS, item: NOT_AUDITED });
  assert.equal(a.approach_id, 'brute');
  assert.equal(b.approach_id, 'brute');
});

test('no approaches: UNKNOWN', () => {
  assert.equal(attribute({ features: feats('heap'), approaches: [], item: COMPLETE }).approach_id, 'UNKNOWN');
  assert.equal(attribute({ features: feats('heap'), approaches: undefined, item: undefined }).rule, 'unknown');
});

test('attribute does not mutate its input', () => {
  const aps = structuredClone(APS);
  attribute({ features: feats('two_index', 'hash_map'), approaches: aps, item: COMPLETE });
  assert.deepEqual(aps, APS);
});

test('coreLaddered keeps core nodes of laddered kinds', () => {
  const nodes = [
    { id: 'tech.sliding-window-variable', role: 'core' },
    { id: 'ds.hash-map', role: 'support' },
    { id: 'mod.complement-lookup', role: 'core' },
    { id: 'ds.array', role: 'core' },
    { id: 'xf.nested-scan-to-window', role: 'core' },
  ];
  const kinds = { 'tech.sliding-window-variable': 'technique', 'ds.hash-map': 'ds', 'mod.complement-lookup': 'modeling', 'ds.array': 'ds', 'xf.nested-scan-to-window': 'transform' };
  const want = ['ds.array', 'tech.sliding-window-variable', 'xf.nested-scan-to-window'];
  assert.deepEqual(coreLaddered(nodes, kinds), want);
  assert.deepEqual(coreLaddered(nodes, new Map(Object.entries(kinds))), want);
  assert.deepEqual(coreLaddered(nodes, (id) => kinds[id]), want);
  assert.deepEqual(coreLaddered([], kinds), []);
});

test('complete intersection credits a skill only when every non-failing approach shares it', () => {
  const aps = [
    { approach_id: 'a', signature: ['heap'], passes: 'true', skill_id: 'heap', core_laddered: ['tech.heap-top-k', 'ds.binary-heap'] },
    { approach_id: 'b', signature: ['sort_call'], passes: 'true', skill_id: 'heap', core_laddered: ['tech.heap-top-k'] },
    { approach_id: 'c', signature: ['memo'], passes: 'false', skill_id: 'dp-1d', core_laddered: ['tech.c'] },
  ];
  const r = attribute({ features: feats('bit_ops'), approaches: aps, item: COMPLETE });
  assert.equal(r.rule, 'complete_intersection');
  assert.deepEqual(r.credited_nodes, ['tech.heap-top-k']);
  assert.equal(r.credited_skill, 'heap');
});
