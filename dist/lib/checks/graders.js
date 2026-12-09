// Graders, one per `grader.kind`. A grader takes the parser's value and the
// instance key and returns {status: 'graded'|'ambiguous', correct, detail}.
// No partial credit: correct is true or false.
import { matchesSlots, runCounterexample } from './refs.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** exact_list: the parsed list equals the key list (or {pairs, final} structure). */
function exactList(value, key) {
  return { status: 'graded', correct: same(value, key), detail: null };
}

/** exact_list_or_token: the key is either a list or the token string. */
function exactListOrToken(value, key) {
  return { status: 'graded', correct: same(value, key), detail: null };
}

/** exact_int */
function exactInt(value, key) {
  return { status: 'graded', correct: value === key, detail: null };
}

/**
 * alias_set_match: the set of named nodes must match the key's slots exactly
 * (refs.matchesSlots). A mention whose alias names several nodes is a group of
 * alternatives: every way of choosing one node per group is tried; if the
 * choices disagree on the verdict, the answer is ambiguous.
 * @param {{nodes: string[], groups: string[][]}} value
 * @param {{slots: string[][]}} key
 */
function aliasSetMatch(value, key) {
  let combos = [[]];
  for (const g of value.groups) {
    const next = [];
    for (const c of combos) for (const id of g) next.push([...c, id]);
    combos = next.slice(0, 256);
  }
  const verdicts = new Set(combos.map((c) => matchesSlots([...new Set(c)], key.slots)));
  if (verdicts.size > 1) return { status: 'ambiguous', correct: null, detail: { reason: 'an alias names several nodes and the choice changes the verdict' } };
  return { status: 'graded', correct: verdicts.has(true), detail: null };
}

/**
 * run_flawed_vs_reference: validate against the constraints, then run both
 * procedures; correct iff the input is valid and they differ.
 * @param {object} value the parsed input
 * @param {{ref: string}} key
 */
function runFlawedVsReference(value, key) {
  const r = runCounterexample(key.ref, value);
  if (!r.valid) return { status: 'graded', correct: false, detail: { violations: r.violations } };
  return { status: 'graded', correct: r.separates, detail: { flawed: r.flawed, reference: r.reference } };
}

/** grader.kind -> grader(value, key) */
export const GRADERS = Object.freeze({
  exact_list: exactList,
  exact_list_or_token: exactListOrToken,
  exact_int: exactInt,
  alias_set_match: aliasSetMatch,
  run_flawed_vs_reference: runFlawedVsReference,
});
