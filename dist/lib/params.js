// Protocol parameters. Defaults are the heuristic values named in DESIGN.md and KNOWLEDGE.md.
// They change only through `learnctl` (params.json in $LEARN_HOME); a skill file cannot change them.
import { existsSync, readFileSync } from 'node:fs';
import { sha256, stableStringify } from './util.js';

export const DEFAULT_PARAMS = Object.freeze({
  // Time boxes τ in seconds (DESIGN §2.4 modes table).
  time_box_s: { Easy: 1200, Medium: 2100, Hard: 3000 },
  diagnostic_first_step_s: 180,
  diagnostic_full_s: 720,
  retrieval_time_factor: 0.6,
  transfer_time_factor: 1.0,
  abandon_idle_factor: 2.0, // INV-18: 2τ with no activity → closed (abandoned, unless solved or revealed)
  active_gap_cap_s: 600,

  // Judge rate limits.
  judge_min_interval_s: 5,
  submits_per_hour: 30,

  // Provenance → outcome score x and weight w (DESIGN §3.5).
  x_independent: 1.0,
  x_failed_submit_penalty: 0.1,
  x_failed_submit_max: 3,
  x_over_time_penalty: 0.15,
  x_independent_floor: 0.55,
  x_hinted: { 1: 0.75, 2: 0.5, 3: 0.3, 4: 0.2 },
  w_labels_shown: 0.8,

  // Re-test cards (v1 multiplicative schedule).
  card_first_days: 2,
  card_first_days_after_l3_or_reveal: 1,
  card_unconsolidated_days: 1,
  card_mult_timed_indep: 2.5,
  card_mult_slow_or_hinted1: 1.2,
  card_lapse_days: 2,
  card_cap_days: 60,

  // Checks (KNOWLEDGE §4.3, §8).
  check_first_due_days: 3,
  check_mult_correct: 2.5,
  check_wrong_days: 2,
  check_cap_days: 60,
  check_reissue_embargo_days: 14,
  check_max_per_session: 4,
  check_budget_share: 0.15,
  check_minutes: 4,

  // Session order (KNOWLEDGE §8; tutor-session tunables).
  budget_min_default: 50,
  max_transfer: 2,
  retest_budget_share: 0.4,
  new_skill_blocked_items: 2,
  fringe_choices_max: 4,

  // Ladder gates (INV-12, DESIGN §3.5).
  medium_b: 1500,
  retained_item_gap_days: 7,
  retained_skill_gap_days: 2,
  retained_transfer_skill_gap_days: 7,
  transferable_successes: 2,
  transferable_days: 2,
  transferable_min_eligible_skills: 3,
  transfer_reprobe_days: [14, 28, 56],

  // Fragile flags.
  f1_gap_set: 0.3,
  f1_gap_clear: 0.15,
  f1_window: 5,

  // Ability θ/δ: shadow mode only in v1.
  ability_prior_mu: 1500,
  ability_prior_sd: 350,
  skill_offset_prior_sd: 150,
  ability_drift_sd_per_day: 15,
  b_by_label: { Easy: 1200, Medium: 1600, Hard: 2000 },
  b_sd_label_only: 350,

  // Text and audit thresholds.
  verbatim_threshold: 0.8,
  agent_code_containment: 0.5,
  hypothesis_ttl_days: 14,
  map_review_cycle_days: 7,
  launch_ttl_hours: 12,
  attest_max_age_s: 12 * 3600, // counts from before the confirmation box, which the learner may leave open; learn mode itself also ends, launch_ttl_hours after it began
  token_max_turns_back: 1,
  tz_offset_min: 0,

  // H6b judge (optional; learnctl enables it unless config leak_judge is false).
  judge_model: 'haiku',
});

/** Deep-merge overrides from $LEARN_HOME/params.json over the defaults. */
export function loadParams(file) {
  let over = {};
  if (file && existsSync(file)) over = JSON.parse(readFileSync(file, 'utf8'));
  return merge(DEFAULT_PARAMS, over);
}

function merge(a, b) {
  if (b === undefined) return structuredClone(a);
  if (a === null || typeof a !== 'object' || Array.isArray(a)) return structuredClone(b);
  const out = structuredClone(a);
  for (const [k, v] of Object.entries(b)) out[k] = k in a ? merge(a[k], v) : structuredClone(v);
  return out;
}

export const paramsHash = (p) => sha256(stableStringify(p));

/** Time box for a mode and difficulty label, in whole seconds. */
export function timeBox(params, mode, difficulty) {
  const base = params.time_box_s[difficulty] ?? params.time_box_s.Medium;
  if (mode === 'diagnostic') return Math.round(params.diagnostic_full_s);
  if (mode === 'retrieval') return Math.round(base * params.retrieval_time_factor);
  if (mode === 'transfer') return Math.round(base * params.transfer_time_factor);
  return Math.round(base);
}
