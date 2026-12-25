-- =============================================================================
-- leetcode-learn  ::  $LEARN_HOME/state.db  ::  schema
-- =============================================================================
-- Design rules (DESIGN §3.5):
--   1. `events` is the ONLY source of truth for learner state. Append-only.
--   2. Catalog tables (skills, items, item_skills; skill_intro_order is a view over kc_edge) are
--      reference data loaded from versioned files shipped with the plugin
--      (data/catalog/*.csv). They are not learner state and not derived from events.
--   3. Every other table is a PROJECTION: deterministically rebuilt by replaying
--      `events` in event_id order through the projector (pure function of
--      events + catalog + params). `learnctl rebuild` drops and recomputes them.
--   4. All writers (tutor MCP server, hook scripts, learnctl) go through ONE
--      shared library (`tutor-core`, dist/lib) at ONE version. Each append is:
--         BEGIN IMMEDIATE; INSERT event; apply projector to that event; COMMIT;
--      so hooks always read a phase that is consistent with the log.
--      SQLite's single-writer lock serializes concurrent processes.
--   5. Never stored: LeetCode cookies / CSRF tokens / auth headers, raw HTTP
--      responses, problem statement HTML, community-solution text, assistant
--      transcripts, other users' data. Learner code is stored as a hash only
--      (the code itself lives in $LEARN_HOME/workspace/<episode_id>/ — keyed by
--      episode, not slug, so the directory name never leaks a pattern-naming title).
--
-- Connection settings applied by `tutor-core` on every open (not persisted by
-- CREATE statements, listed here for completeness):
--   PRAGMA journal_mode = WAL;        -- readers (hooks) never block the writer
--   PRAGMA synchronous  = FULL;       -- the log is small; durability > speed
--   PRAGMA foreign_keys = ON;
--   PRAGMA busy_timeout = 2000;       -- ms; must fit the hook time budget
--   PRAGMA trusted_schema = OFF;
-- Schema version lives in PRAGMA user_version (and mirrored in meta).
-- Requires SQLite >= 3.38 (JSON functions built in; VACUUM INTO for backups).
-- =============================================================================

PRAGMA user_version = 5;   -- v5: review coverage replaces the audit overlay (reviewed columns, catalog_versions.reviewed_cores); v4: learner_choice (confidence buttons); v2: launches.mode, hook_attestations.launch_id, episodes.launch_mode (in-session learn mode); v3: foreign_context, foreign_scan, assisted_reason 'unaudited_context' (transcript source audit). dist/lib/upgrade.js brings files from v1-v4 to this schema (section 6, UPGRADE)

-- -----------------------------------------------------------------------------
-- 0. Meta
-- -----------------------------------------------------------------------------
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
-- Expected keys:
--   schema_version      the number in PRAGMA user_version, as text
--   learner_uuid        random UUIDv4 (pseudonymous id; never the LeetCode username)
--   created_at_ms       integer as text
--   rebuild_failed      JSON {version, reason, at_ms, told}: the last automatic REBUILD (section 6) that failed; gone after
--                       one succeeds. `version` is the plugin version, which does not try again
--   upgraded            JSON {from, backup, at_ms}: an UPGRADE (section 6) that learn start has not told the learner of yet
--   catalog_version     sha256 of the loaded catalog files

-- -----------------------------------------------------------------------------
-- 1. Event types and writer permissions (defense in depth). What actually protects
--    this file is capability removal: learner sessions give the agent no shell and no
--    write tools (Claude Code: --tools "Read,Glob,Grep" + Read-deny on $LEARN_HOME
--    outside workspace/; the Codex port is deferred). Only the tutor process, hook
--    processes and learnctl (all outside the agent's sandbox) can open it for writing.
-- -----------------------------------------------------------------------------
CREATE TABLE event_types (
  type             TEXT PRIMARY KEY,
  allowed_sources  TEXT NOT NULL CHECK (json_valid(allowed_sources)), -- JSON array of source prefixes
  evidence_class   TEXT NOT NULL CHECK (evidence_class IN
                     ('outcome','process','self_report','control','admin','model_note')),
  enters_mastery   INTEGER NOT NULL CHECK (enters_mastery IN (0,1)),   -- may change ability/ladder (after provenance gating)
  description      TEXT NOT NULL
) STRICT;

INSERT INTO event_types (type, allowed_sources, evidence_class, enters_mastery, description) VALUES
 ('session_started',        '["hook:SessionStart","learnctl"]',                  'control',     0, 'agent session began; payload: agent (claude-code in v1; codex is reserved for the deferred port), plugin_version'),
 ('session_ended',          '["hook:SessionEnd","learnctl"]',                    'control',     0, 'session ended or crash-swept by learnctl; payload: reason'),
 ('episode_started',        '["tutor"]',                                          'control',     0, 'payload: mode, format(solve|recall|check), template_id+seed (check only), sanitized, labels_shown, time_box_s, workspace_path, lang, pred{p,theta_eff,var,b,b_sd,model_version}, interleaved, plan_reason, history_unread (1: the list of problems done on LeetCode was not wholly read; unseen_at_start is 0 until a history_imported with complete settles it)'),
 ('commitment',             '["tutor"]',                                          'self_report', 0, 'learner plan (verbatim) + confidence_p in [0,1] (probability of independent AC); calibration only. by: request = no plan was given, the request for help stands in its place'),
 ('confidence',             '["tutor"]',                                          'self_report', 0, 'additional confidence report (e.g. post-AC); calibration only'),
 ('run_result',             '["tutor"]',                                          'process',     0, 'judge interpret result; payload: ws_hash, status, custom_input(bool)'),
 ('submission',             '["tutor"]',                                          'outcome',     1, 'judge verdict for the learner workspace file submitted verbatim; payload: ws_hash, verdict, failing_case_digest, runtime_ms, submission_id'),
 ('learner_message',        '["hook:UserPromptSubmit"]',                          'self_report', 0, 'every learner prompt, verbatim, captured by the hook (observed); payload: text, sha256, prompt_id|turn_id. record() and request_hint() verify learner text against these rows'),
 ('hint_requested',         '["hook:UserPromptSubmit"]',                          'process',     0, 'OLD LOGS ONLY, no longer written (request_hint quotes the learner message itself: asked, ask_event_id). LEARNER INTENT TOKEN written by the hook; payload: prompt_ref, consumed_by'),
 ('abandon_requested',      '["hook:UserPromptSubmit"]',                          'process',     0, 'OLD LOGS ONLY, no longer written. LEARNER INTENT TOKEN to park/abandon the open problem ("park this", "I want to stop")'),
 ('defer_requested',        '["hook:UserPromptSubmit"]',                          'process',     0, 'LEARNER INTENT TOKEN to skip due items for new material this session ("skip the reviews"); session_plan honors and logs it'),
 ('reveal_requested',       '["hook:UserPromptSubmit"]',                          'process',     0, 'OLD LOGS ONLY, no longer written. LEARNER INTENT TOKEN for bottom-out ("show me the solution", "I give up")'),
 ('hint_given',             '["tutor"]',                                          'process',     1, 'payload: rung (0..4), source(official|rung_spec), sibling_slug (rung 4)'),
 ('reveal',                 '["tutor"]',                                          'process',     1, 'bottom-out (rung 5); payload: topic_id only (no solution text), learner_confirmed, asked, ask_event_id, after_ac (1: seen after this solve had passed, which it does not change)'),
 ('explanation',            '["tutor"]',                                          'self_report', 0, 'learner own words, verbatim-matched against learner_message; payload: kind(failure_prediction|self_explanation|restatement), text, verbatim(bool), matched_message_ref'),
 ('recall_answer',          '["tutor"]',                                          'process',     0, 'approach-recall format, SCHEDULING ONLY (never ability or ladder); payload: pattern_id parsed by code from the learner verbatim text via skill lexicons, matched_message_ref, elapsed_s'),
 ('leak_detected',          '["hook:Stop","hook:UserPromptSubmit","tutor","learnctl"]', 'process', 1, 'answer leakage by the agent, or by content from another source (in-session transcript audit); payload: severity(label|partial|full), kind(code|insight|label|item_name), source(deterministic|judge|foreign), detector_version, displayed(bool), features, message_ref, needs_judge and refs (hashes of the blocks: a question the judge settles), own_words (it may only repeat the learner), late (stored after the attempt closed, with a verdict that cleared it), own_help (level of the plugin''s own text given out in that turn), granted (hint level when a technique was named), excerpt(<=200 chars; foreign: a descriptor, never the content), origin (foreign only: kind, path|server|command|plugin|type). learnctl writes judge results found by finalize'),
 ('learner_choice',         '["hook:PostToolUse"]',                              'self_report', 0, 'in-session learn mode: the learner''s pick on the confidence buttons (AskUserQuestion with the fixed confidence question), captured by the PostToolUse hook (observed); payload: kind=confidence, label (the button) or text (typed under Other), value (0-1, or null for not sure), typed, tool_use_id. record(kind=plan) accepts value as the confidence when it is the latest pick since the step began'),
 ('foreign_context',        '["hook:UserPromptSubmit","hook:Stop","tutor","learnctl"]', 'process', 0, 'in-session learn mode transcript audit (DESIGN §3.6.1 layer 2). kind=source: content that reached the model from neither the learner nor leetcode-learn (instruction files, other MCP servers, other hooks, reads outside the workspace, or, when it holds the real solution, an entry of a kind this version does not know); payload: origin, unit_hash, entry_ref, relevance(unrelated|other_items|name|technique|partial|full), mentioned_slugs, embargo_slugs (no transfer probe or cold re-solve of them for the rest of the session). Never the content itself. kind=unknown_kind: once per home and name, a kind of transcript entry this version does not know; payload: where(line|attachment|system), name, conversation(bool). kind=unauditable: the transcript could not be read or the start marker was never found; payload: reason, launch_id. Episodes of the session closed after it are assisted(unaudited_context), weight 0'),
 ('review_flag',            '["hook:Stop","learnctl"]',                           'process',     0, 'low-confidence judge suspicion; counted in fidelity audits only; never changes provenance'),
 ('guard_denied',           '["tutor","hook:PreToolUse"]',                        'process',     0, 'a guard refused an action; payload: guard, reason, tool. Fidelity-audit input (e.g. request_hint without a learner token = attempted self-escalation)'),
 ('hypothesis_noted',       '["tutor"]',                                          'model_note',  0, 'unverified, expiring; payload: hyp_id, node_id (skill.<id> or any KC), kind, statement, probe_slug (chosen by the planner, never the model), expires_ms, cites_event_ids'),
 ('hypothesis_resolved',    '["tutor","learnctl"]',                               'model_note',  0, 'payload: hyp_id, status(confirmed|discarded), cites_event_ids'),
 ('episode_closed',         '["tutor","hook:SessionEnd","learnctl"]',               'control',     1, 'payload: reason(ac|answered|revealed|parked|seen_before|no_first_step|timeout|abandoned|session_lost), outcome(solved|solved_unconsolidated|answered|revealed|parked|timeout|abandoned), provenance (computed), k_eff. parked quotes the learner''s request (asked, ask_event_id); once the solution was shown the stored reason is revealed, and a stop after Accepted is stored as ac; abandoned is written only by the clock or finalize (INV-18). Lapses come only from judged outcomes (a failed timed attempt, a timeout, a reveal) in retrieval or transfer mode, or on nodes already learned'),
 ('history_imported',       '["learnctl","tutor"]',                               'process',     0, 'EXPOSURE, THE CHOICE OF OLD PROBLEMS AND THE THETA PRIOR MEAN ONLY (no ability updates, never ladder): import read BY CODE from LeetCode (never relayed by the model); payload: contest{rating,attended}, items[{slug,status,num_submitted,last_submitted_s,only_here(1: LeetCode counts no more submissions than were made here)}], complete(1: the whole list has been read)'),
 ('settings_changed',       '["learnctl"]',                               'admin',       0, 'payload: key, value (goal skills, language, desired_retention, session budget, ...)'),
 ('skill_version_changed',  '["learnctl"]',                                       'admin',       0, 'payload: old_hash, new_hash, changed_files'),
 ('catalog_version_changed','["learnctl"]',                                       'admin',       0, 'payload: old_hash, new_hash, diff_summary; triggers full rebuild'),
 ('protocol_drift',         '["hook:SessionStart","learnctl"]',                   'admin',       0, 'materialized skill tree != launch/frozen ref, or protected-block hash mismatch; the session is excluded from study analyses'),
 ('compaction',             '["hook:PreCompact","hook:SessionStart"]',            'control',     0, 'context compaction happened (trigger manual|auto); used for post-compaction fidelity metrics'),
 ('approach_attributed',    '["tutor"]',                                            'outcome',     1, 'computed for EVERY judged submission (AC or not) from the submitted file alone; the learner plan plays no part. payload: submission_ref, slug, extractor_version, features (the full vector over the signature vocabulary, so a catalog change can re-attribute from stored features), approach_id or UNKNOWN, credited_nodes (laddered core nodes; intersection when several approaches match; none on UNKNOWN), credited_skill (at most one), catalog_version'),
 ('check_answer',           '["tutor"]',                                            'outcome',     1, 'learner answer to a code-graded check (trace|classify|counterexample), verbatim-matched against learner_message; payload: template_id, seed, parsed_answer, graded(bool: only the first parseable answer per instance is graded), status (given_up: the learner asked for the answer), correct(bool), grader_version, matched_message_ref, elapsed_s. Checks give badges only: they never change a level'),
 ('link_recorded',          '["tutor"]',                                            'self_report', 0, 'learner-authored link given from memory in CONSOLIDATING; payload: link_id, from_ref, to_refs[] parsed by code from the learner verbatim text through node aliases and item titles, status per link (supported|unsupported, computed from the catalog at record time), matched_message_ref. Never evidence. A named unseen item gets an item_exposure row (seen_via named_in_link)'),
 ('check_dispute',          '["tutor"]',                                            'self_report', 0, 'the learner disputes a check grade (verbatim-matched); audited outside the session; never changes the grade'),
 ('self_assessment',        '["tutor"]',                                          'self_report', 0, 'map review: the learner marks the nodes they believe are solid BEFORE the evidence map is shown; verbatim-matched; calibration only, never mastery'),
 ('map_viewed',             '["tutor","learnctl"]',                                 'control',     0, 'the learner opened the personal map; payload: view(text|html), after_self_assessment(bool), nodes_shown_hash. Refused while a planned transfer probe of the session is unstarted'),
 ('model_call',             '["hook:Stop","tutor","learnctl"]',                   'admin',       0, 'out-of-band LLM call made by the harness (leak judge, maintainer job); payload: purpose, model, tokens{in,cache_write,cache_read,out}; leak judge: severity, refs (hashes of the blocks it read), late (it came after the attempt closed and cleared a finding); counted as harness overhead in cost-per-gain'),
 ('plan_issued',            '["tutor"]',                                          'control',     0, 'session_plan issued opaque planned_item_ids; payload: items[{planned_item_id, kind, mode, format, goal, slug|null, template_id|null, seed|null, reason}], defer_token_event_id|null, budget_min. Projected into plan_items; the agent sees only the ids');
-- Removed vs contract §4.4: `review_scheduled` (the schedule is the derived `cards`
-- table; storing it as an event would create a second source of truth).

-- -----------------------------------------------------------------------------
-- 2. EVENTS — append-only source of truth
-- -----------------------------------------------------------------------------
CREATE TABLE events (
  event_id        INTEGER PRIMARY KEY AUTOINCREMENT,      -- total order used for replay
  event_uuid      TEXT    NOT NULL UNIQUE,                -- idempotency key (hooks may fire twice)
  ts_ms           INTEGER NOT NULL,                       -- wall clock, UTC epoch ms (intervals only; order = event_id)
  type            TEXT    NOT NULL REFERENCES event_types(type),
  actor           TEXT    NOT NULL CHECK (actor IN ('learner','agent','judge','hook','harness')),
  source          TEXT    NOT NULL,                       -- e.g. 'tutor/0.3.1', 'hook:Stop/0.3.1', 'learnctl/0.3.1'
  capture         TEXT    NOT NULL CHECK (capture IN ('observed','relayed','computed')),
                     -- observed: code saw it directly (judge verdict, file hash, raw prompt in a hook payload)
                     -- relayed : the agent passed it through a tool call (learner text, confidence)
                     -- computed: derived by code (e.g. pred in episode_started)
  session_id      TEXT,
  episode_id      TEXT,
  item_slug       TEXT,
  skill_version   TEXT,                                   -- hash of the active skills/ tree
  catalog_version TEXT,                                   -- hash of the active catalog
  attested        INTEGER NOT NULL DEFAULT 0 CHECK (attested IN (0,1)),
                     -- tutor events: 1 iff the call carried a valid hook nonce (_attest).
                     -- hook/harness events: 1 by construction. Unattested evidence never
                     -- satisfies a mastery gate (fail-open hooks, fail-closed evidence).
  payload_v       INTEGER NOT NULL DEFAULT 1,             -- per-type payload schema version (upcasters in projector)
  payload         TEXT    NOT NULL CHECK (json_valid(payload) AND length(payload) <= 65536)
) STRICT;

CREATE INDEX ix_events_episode ON events(episode_id, event_id);
CREATE INDEX ix_events_session ON events(session_id, event_id);
CREATE INDEX ix_events_type_ts ON events(type, ts_ms);
CREATE INDEX ix_events_item    ON events(item_slug, event_id);

-- Append-only enforcement.
CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;

-- Writer-permission check (source prefix must be allowed for the type).
CREATE TRIGGER events_source_allowed BEFORE INSERT ON events
WHEN NOT EXISTS (
  SELECT 1 FROM event_types et, json_each(et.allowed_sources) j
  WHERE et.type = NEW.type AND NEW.source LIKE (j.value || '%')
)
BEGIN SELECT RAISE(ABORT, 'source not allowed to write this event type'); END;

-- Monotone clock guard (tolerates 2 s of skew between processes).
CREATE TRIGGER events_ts_monotone BEFORE INSERT ON events
WHEN NEW.ts_ms < (SELECT COALESCE(MAX(ts_ms), 0) FROM events) - 2000
BEGIN SELECT RAISE(ABORT, 'ts_ms went backwards'); END;

-- -----------------------------------------------------------------------------
-- 3. CATALOG (reference data; reloaded from versioned files; NOT learner state)
-- -----------------------------------------------------------------------------
CREATE TABLE catalog_versions (
  catalog_version TEXT PRIMARY KEY,                       -- sha256 over the catalog files
  loaded_at_ms    INTEGER NOT NULL,
  files           TEXT NOT NULL CHECK (json_valid(files)),-- {path: sha256}
  zerotrac_commit TEXT,                                   -- e.g. 'c48a674'
  neetcode_commit TEXT,                                   -- e.g. '5a3c1b2'
  imputation_fit  TEXT CHECK (imputation_fit IS NULL OR json_valid(imputation_fit)), -- coefs, CV RMSE, n
  reviewed_cores  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(reviewed_cores))  -- ids of shipped cores whose model review covers their rows; study needs the chosen core here (except Tier 0 simulation)
) STRICT;

CREATE TABLE skills (
  skill_id     TEXT PRIMARY KEY,                          -- e.g. 'sliding-window'
  name         TEXT NOT NULL,
  family       TEXT NOT NULL,                             -- arrays|search|linear-ds|trees|graphs|dp|misc
  description  TEXT NOT NULL,                             -- one-line invariant/recognition cue (shown only after attempts)
  in_scope     INTEGER NOT NULL DEFAULT 1 CHECK (in_scope IN (0,1)),
  intro_rank   INTEGER NOT NULL                           -- default teaching order (tie-breaker only)
) STRICT;

CREATE TABLE items (
  slug                  TEXT PRIMARY KEY,
  question_id           INTEGER,
  title                 TEXT NOT NULL,
  lc_difficulty         TEXT NOT NULL CHECK (lc_difficulty IN ('Easy','Medium','Hard')),
  ac_rate               REAL,                             -- from search_problems (percent)
  b_rating              REAL NOT NULL,                    -- difficulty on the Elo-400 scale
  b_sd                  REAL NOT NULL CHECK (b_sd >= 0),  -- uncertainty of b_rating
  b_source              TEXT NOT NULL CHECK (b_source IN ('zerotrac','imputed','label_only')),
  zerotrac_contest      TEXT,                             -- e.g. 'weekly-contest-475'
  premium               INTEGER NOT NULL DEFAULT 0 CHECK (premium IN (0,1)),   -- get_problem.content IS NULL observed
  access_checked_ms     INTEGER,
  title_leaks_pattern   INTEGER NOT NULL DEFAULT 0 CHECK (title_leaks_pattern IN (0,1)),
  content_leaks_pattern INTEGER NOT NULL DEFAULT 0 CHECK (content_leaks_pattern IN (0,1)),
  leak_flag_source      TEXT CHECK (leak_flag_source IN ('regex','human')),
  lc_topic_tags         TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(lc_topic_tags)),
  similar_slugs         TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(similar_slugs)),
  variant_group         TEXT,                             -- e.g. 'subsets' for Subsets / Subsets II (near-duplicates)
  surface               TEXT,                             -- story/domain of the statement; transfer items prefer a different surface
  reviewed              INTEGER NOT NULL DEFAULT 0 CHECK (reviewed IN (0,1)),             -- a shipped model review covers this item's rows (catalog install computes it)
  has_official_hints    INTEGER NOT NULL DEFAULT 0 CHECK (has_official_hints IN (0,1)),
  langs                 TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(langs)),
  pool                  TEXT NOT NULL DEFAULT 'general'
                          CHECK (pool IN ('general','transfer_reserve','worked_example')),
  excluded              INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0,1)),
  exclude_reason        TEXT,                             -- 'eval_holdout' | 'premium' | 'design_only' | ...
  first_seen_ms         INTEGER,                          -- when the catalog first saw it (live-contest guard)
  catalog_version       TEXT NOT NULL REFERENCES catalog_versions(catalog_version)
) STRICT;

CREATE INDEX ix_items_pool ON items(pool, excluded, premium);
CREATE INDEX ix_items_variant ON items(variant_group);

-- Q-matrix: item -> skill weights.
CREATE TABLE item_skills (
  slug        TEXT NOT NULL REFERENCES items(slug),
  skill_id    TEXT NOT NULL REFERENCES skills(skill_id),
  role        TEXT NOT NULL CHECK (role IN ('primary','secondary')),
  weight      REAL NOT NULL CHECK (weight > 0 AND weight <= 1),   -- primary 1.0, secondary 0.3 (default)
  q_source    TEXT NOT NULL CHECK (q_source IN ('curated_list','lc_tags_auto','human','llm_proposed','approach_derived')),  -- approach_derived: generated from item_approach at catalog build
  reviewed    INTEGER NOT NULL DEFAULT 0 CHECK (reviewed IN (0,1)),
  PRIMARY KEY (slug, skill_id)
  -- An LLM-proposed row is inert until a review covers it: v_q below filters it out.
) STRICT;
CREATE UNIQUE INDEX ux_item_one_primary ON item_skills(slug) WHERE role = 'primary';
CREATE INDEX ix_item_skills_skill ON item_skills(skill_id, role);

-- Usable Q rows (what the projector and planner read).
CREATE VIEW v_q AS
  SELECT slug, skill_id, role, weight, q_source, reviewed
  FROM item_skills
  WHERE NOT (q_source = 'llm_proposed' AND reviewed = 0);

-- -----------------------------------------------------------------------------
-- 3b. KNOWLEDGE GRAPH (catalog/kc-graph.json, items.json, check-templates.json).
--     The DOMAIN only: what exists, how it relates, which approaches each item
--     admits. No learner state lives here. See KNOWLEDGE.md.
-- -----------------------------------------------------------------------------
CREATE TABLE kc (
  kc_id           TEXT PRIMARY KEY,                       -- 'skill.heap', 'tech.sliding-window-variable', 'ds.binary-heap', 'xf.memo-to-tabulation', ...
  kind            TEXT NOT NULL CHECK (kind IN ('area','skill','technique','ds','transform',
                    'modeling','analysis','impl','math','process')),
  parent_id       TEXT REFERENCES kc(kc_id),              -- an area or a skill; NULL for areas
  skill_id        TEXT REFERENCES skills(skill_id),       -- kind='skill': its legacy id; kind='technique': the parent skill's id; NULL for every other kind
  name            TEXT NOT NULL,
  aliases         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(aliases)),          -- {"en":[...],"zh":[...]}: parsing learner answers and links only
  leak_terms      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(leak_terms)),       -- technique-revealing phrases for the Stop-hook detector only (validator R18)
  evidence_forms  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence_forms)),
  content         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(content)),          -- invariant, subgoals, cues, fails_when, operations, trigger, gain, misconceptions, ...
  in_scope        INTEGER NOT NULL DEFAULT 1 CHECK (in_scope IN (0,1)),
  catalog_version TEXT NOT NULL REFERENCES catalog_versions(catalog_version)
) STRICT;
CREATE INDEX ix_kc_parent ON kc(parent_id);

-- Typed edges. DECISION edges (requires with strength='hard'; encompasses) change what code
-- does, so they are capped, reviewed and shadow-tested. CONTENT edges (requires soft, uses,
-- contrasts, cue_for, variant_of) only choose teaching content, contrast checks and the map
-- layout. No edge ever moves evidence or a ladder level.
CREATE TABLE kc_edge (
  type            TEXT NOT NULL CHECK (type IN ('requires','uses','encompasses','contrasts','cue_for','variant_of')),
  from_kc         TEXT NOT NULL REFERENCES kc(kc_id),
  to_kc           TEXT NOT NULL REFERENCES kc(kc_id),
  strength        TEXT CHECK (strength IS NULL OR strength IN ('hard','soft')),   -- requires only
  weight          REAL CHECK (weight IS NULL OR (weight > 0 AND weight <= 1)),    -- encompasses only
  discriminator   TEXT,                                                           -- contrasts only
  source          TEXT NOT NULL,                          -- 'curriculum:<name>' | 'expert' | 'data' | 'llm_proposed'
  reviewed        INTEGER NOT NULL DEFAULT 0 CHECK (reviewed IN (0,1)),     -- a shipped review covers it (none ships yet)
  PRIMARY KEY (type, from_kc, to_kc),
  CHECK (from_kc <> to_kc),
  CHECK ((type = 'requires') = (strength IS NOT NULL)),
  CHECK ((type = 'encompasses') = (weight IS NOT NULL))
) STRICT;

-- Usable edges: an LLM-proposed edge is inert until a shipped review covers it (same rule as v_q). Edges with a
-- published source (curriculum:<name>, expert, data) are live as shipped.
CREATE VIEW v_kc_edge AS
  SELECT * FROM kc_edge WHERE NOT (source = 'llm_proposed' AND reviewed = 0);

-- "Introduce A before B" between skills: derived from the hard requires edges between skill nodes,
-- so the planner and the fringe can never disagree. Never propagates evidence or mastery.
CREATE VIEW skill_intro_order AS
  SELECT substr(from_kc, 7) AS skill_id, substr(to_kc, 7) AS after_skill_id, source AS rationale
  FROM v_kc_edge
  WHERE type = 'requires' AND strength = 'hard' AND from_kc LIKE 'skill.%' AND to_kc LIKE 'skill.%';

-- Alternative approaches per item (a CbKST skill function). Credit goes to the approach the
-- learner actually used (event approach_attributed), never to a single item label.
CREATE TABLE item_approach (
  slug            TEXT NOT NULL REFERENCES items(slug),
  approach_id     TEXT NOT NULL,
  label           TEXT NOT NULL,
  time_bound      TEXT,
  space_bound     TEXT,
  passes          TEXT NOT NULL CHECK (passes IN ('true','false','unknown')),
  signature       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(signature)),       -- code-checked features; an empty signature never matches
  skill_id        TEXT REFERENCES skills(skill_id),       -- the ONE skill this approach credits (the skill of one of its core techniques), or NULL
  PRIMARY KEY (slug, approach_id)
) STRICT;

-- What attribution may use outside Tier 0 simulation: approaches of reviewed items only.
CREATE VIEW v_item_approach_live AS
  SELECT a.* FROM item_approach a JOIN items i ON i.slug = a.slug WHERE i.reviewed = 1;

CREATE TABLE approach_kc (
  slug            TEXT NOT NULL,
  approach_id     TEXT NOT NULL,
  kc_id           TEXT NOT NULL REFERENCES kc(kc_id),
  role            TEXT NOT NULL CHECK (role IN ('core','support')),
  PRIMARY KEY (slug, approach_id, kc_id),
  FOREIGN KEY (slug, approach_id) REFERENCES item_approach(slug, approach_id)
) STRICT;
CREATE INDEX ix_approach_kc_kc ON approach_kc(kc_id, role);

-- Optimization moves an item affords: from a slower approach to a faster one.
CREATE TABLE item_transform (
  slug            TEXT NOT NULL,
  kc_id           TEXT NOT NULL REFERENCES kc(kc_id),     -- an xf.* node
  from_approach   TEXT NOT NULL,
  to_approach     TEXT NOT NULL,
  PRIMARY KEY (slug, kc_id),
  FOREIGN KEY (slug, from_approach) REFERENCES item_approach(slug, approach_id),
  FOREIGN KEY (slug, to_approach)   REFERENCES item_approach(slug, approach_id)
) STRICT;

-- Code-graded checks (trace | cost | classify | counterexample). An instance is a pure function
-- of (template, seed); the answer key never leaves the tutor before the learner's answer is graded.
CREATE TABLE check_template (
  template_id     TEXT PRIMARY KEY,
  form            TEXT NOT NULL CHECK (form IN ('trace','cost','classify','counterexample')),
  kc_ids          TEXT NOT NULL CHECK (json_valid(kc_ids)),
  spec            TEXT NOT NULL CHECK (json_valid(spec)),  -- prompt, generator, grader{kind, reference}, answer_parse, time_box_s
  catalog_version TEXT NOT NULL REFERENCES catalog_versions(catalog_version)
) STRICT;

-- =============================================================================
-- 4. PROJECTIONS (derived; rebuilt by replay; never edited by hand)
-- =============================================================================
CREATE TABLE projection_state (
  id                INTEGER PRIMARY KEY CHECK (id = 1),
  last_event_id     INTEGER NOT NULL,
  projector_version TEXT    NOT NULL,                      -- semver of the projector code that built the projections; 'mixed' once another version applied an event to them
  params_hash       TEXT    NOT NULL,
  catalog_version   TEXT    NOT NULL,
  rebuilt_at_ms     INTEGER,
  derived_checksum  TEXT                                   -- sha256 over derived rows; incremental == rebuild test
) STRICT;

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK (json_valid(value))
) STRICT;  -- projection of settings_changed (goal skills, lang, desired_retention, budget_min, ...)

CREATE TABLE sessions (
  session_id  TEXT PRIMARY KEY,
  agent       TEXT,                                         -- 'claude-code' (v1); 'codex' reserved for the deferred port
  started_ms  INTEGER NOT NULL,
  ended_ms    INTEGER,
  end_reason  TEXT
) STRICT;

CREATE TABLE episodes (
  episode_id            TEXT PRIMARY KEY,
  session_id            TEXT NOT NULL,
  slug                  TEXT,                             -- NULL exactly for format='check'
  primary_skill         TEXT,                             -- the item's planned skill (from v_q); credit uses credited_skill
  credited_skill        TEXT,                             -- from approach_attributed at first AC: at most one skill per episode
  mode                  TEXT NOT NULL CHECK (mode IN ('diagnostic','acquisition','retrieval','transfer')),
  format                TEXT NOT NULL CHECK (format IN ('solve','recall','check')),
  sanitized             INTEGER NOT NULL CHECK (sanitized IN (0,1)),
  labels_shown          INTEGER NOT NULL CHECK (labels_shown IN (0,1)),
  interleaved           INTEGER NOT NULL DEFAULT 0,       -- previous episode in session had a different primary skill
  unseen_at_start       INTEGER NOT NULL,                 -- no prior exposure of any kind (incl. history, worked example)
  item_gap_days         REAL,                             -- days since last exposure to this item (NULL if unseen)
  skill_gap_days        REAL,                             -- days since last episode on primary_skill (NULL if none)
  phase                 TEXT NOT NULL CHECK (phase IN ('PRESENTED','ATTEMPTING','FAILURE_ANALYSIS',
                          'CONSOLIDATING','REVEALED','ANSWERED','CLOSED','ABANDONED')),   -- ANSWERED: a check after grading; hint level is a variable, not a phase
  e0                    INTEGER NOT NULL DEFAULT 0,        -- entry scaffold rung chosen by rule R-PSI (counts toward k_granted)
  k_leak                INTEGER NOT NULL DEFAULT -1,       -- highest rung-equivalent found by the leak audit; k_eff = max(k_granted, k_leak)
  started_ms            INTEGER NOT NULL,
  closed_ms             INTEGER,
  time_box_s            INTEGER NOT NULL,
  active_s              INTEGER NOT NULL DEFAULT 0,       -- sum of inter-event gaps, each capped at 600 s
  ac_active_s           INTEGER,                          -- active time at first AC
  first_ac_ms           INTEGER,
  max_hint_rung         INTEGER NOT NULL DEFAULT -1,      -- -1 none; 0..4; reveal tracked separately
  ac_hint_rung          INTEGER,                          -- max rung received before first AC
  runs                  INTEGER NOT NULL DEFAULT 0,
  custom_runs           INTEGER NOT NULL DEFAULT 0,
  failed_submits        INTEGER NOT NULL DEFAULT 0,       -- before first AC
  tutor_code_containment REAL,                            -- max winnowing containment of the AC file in code the assistant emitted this episode
  ac_by_agent_code      INTEGER NOT NULL DEFAULT 0,       -- 1 iff tutor_code_containment >= 0.5 at first AC (copy-from-tutor)
  leak_before_ac        INTEGER NOT NULL DEFAULT 0,
  revealed_ms           INTEGER,
  recall_correct        INTEGER,                          -- format=recall only
  template_id           TEXT,                             -- format=check only
  check_correct         INTEGER,                          -- format=check only, graded by code
  approach_id           TEXT,                             -- attributed approach at first AC ('unknown' if plan and signature disagree)
  credited_nodes        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(credited_nodes)),   -- KC ids this episode's outcome bears on
  confidence_p          REAL CHECK (confidence_p IS NULL OR (confidence_p >= 0 AND confidence_p <= 1)),
  pred_p                REAL,                             -- copied from episode_started payload
  pred_model            TEXT,
  provenance            TEXT CHECK (provenance IN ('independent','hinted','assisted','contaminated')),
  hint_level            INTEGER,                          -- k for hinted:k
  assisted_reason       TEXT CHECK (assisted_reason IN ('reveal','agent_code','contrast','unaudited_context')),   -- contrast: goal=optimize after the faster approach was shown on the item; unaudited_context: in-session launch whose transcript could not be audited (weight 0)
  outcome_x             REAL CHECK (outcome_x IS NULL OR (outcome_x >= 0 AND outcome_x <= 1)),
  evidence_w            REAL NOT NULL DEFAULT 0 CHECK (evidence_w >= 0 AND evidence_w <= 1),
  timed_indep_ac        INTEGER,                          -- the binary target for validation
  next_interval_days    REAL,                             -- v1 multiplicative schedule decision for this item
  is_lapse              INTEGER NOT NULL DEFAULT 0,
  close_reason          TEXT,
  outcome               TEXT CHECK (outcome IS NULL OR outcome IN ('solved','solved_unconsolidated','answered','revealed','parked','timeout','abandoned','seen_before','no_first_step')),
  timed                 INTEGER,                          -- first AC within the time box (active time)
  eligible_skills       INTEGER,                          -- skills at >= learned when the episode started (transfer gate: >= 3)
  simulation            INTEGER NOT NULL DEFAULT 0,       -- Tier 0 simulation launch: unaudited catalog rows count, never study data
  goal                  TEXT NOT NULL DEFAULT 'solve' CHECK (goal IN ('solve','optimize')),
  check_seed            INTEGER,                          -- format=check only: instance = (template_id, check_seed)
  planned_item_id       TEXT,                             -- the plan entry this episode started from (NULL for a learner-chosen slug)
  lang                  TEXT,
  phase_event_id        INTEGER NOT NULL DEFAULT 0,       -- event that entered the current phase (verbatim matching looks only at later learner messages)
  attested_all          INTEGER NOT NULL DEFAULT 1,       -- 0 once any tutor call of the episode lacked a valid hook nonce
  launch_mode           TEXT NOT NULL DEFAULT 'isolated' CHECK (launch_mode IN ('isolated','in_session')),  -- the launch the episode ran under (episode_started payload)
  CHECK ((format = 'check') = (slug IS NULL))
) STRICT;
CREATE INDEX ix_episodes_skill  ON episodes(primary_skill, closed_ms);
CREATE INDEX ix_episodes_slug   ON episodes(slug, started_ms);
CREATE INDEX ix_episodes_open   ON episodes(phase) WHERE phase NOT IN ('CLOSED','ABANDONED');
CREATE INDEX ix_episodes_session ON episodes(session_id, started_ms);

-- Ability: one row for 'global' and one per skill offset. Gaussian (mu, var) on the Elo-400 scale.
CREATE TABLE ability (
  component        TEXT PRIMARY KEY,                       -- 'global' | skill_id
  mu               REAL NOT NULL,
  var              REAL NOT NULL CHECK (var > 0),
  n_eff            REAL NOT NULL DEFAULT 0,                -- sum of w * a over updates
  last_update_ms   INTEGER
) STRICT;

CREATE TABLE skill_state (
  skill_id              TEXT PRIMARY KEY REFERENCES skills(skill_id),
  level                 TEXT NOT NULL CHECK (level IN ('unseen','acquiring','learned','retained','transferable')),
  learned_at_ms         INTEGER,
  retained_at_ms        INTEGER,
  transferable_at_ms    INTEGER,
  last_confirmed_ms     INTEGER,                           -- most recent evidence satisfying the current level's gate
  fragile               INTEGER NOT NULL DEFAULT 0 CHECK (fragile IN (0,1)),
  fragile_reasons       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(fragile_reasons)),  -- ["F1_overconfidence", ...]
  level_evidence        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(level_evidence)),   -- episode_ids satisfying each gate
  n_indep_ac            INTEGER NOT NULL DEFAULT 0,
  n_lapses              INTEGER NOT NULL DEFAULT 0,
  consecutive_lapses    INTEGER NOT NULL DEFAULT 0,
  recog_correct         INTEGER NOT NULL DEFAULT 0,        -- recall-format pattern identification
  recog_total           INTEGER NOT NULL DEFAULT 0,
  calib_gap             REAL,                              -- mean(confidence_p) - mean(timed_indep_ac), last <= 5
  next_transfer_probe_ms INTEGER,
  history_ac            INTEGER NOT NULL DEFAULT 0,        -- imported, unverified; display only
  updated_event_id      INTEGER NOT NULL
) STRICT;

-- Re-test schedule per practised item. v1 = multiplicative (first 2 d, or 1 d after an
-- L3+ hint or reveal; x2.5 after a timed independent re-solve; x1.2 after hinted:1 or
-- over-time; reset to 2 d on a lapse; cap 60 d). FSRS-6 columns stay NULL unless the
-- pre-registered pooled comparison promotes FSRS (scheduler='fsrs6').
CREATE TABLE cards (
  slug            TEXT PRIMARY KEY,
  scheduler       TEXT NOT NULL DEFAULT 'mult_v1' CHECK (scheduler IN ('mult_v1','fsrs6')),
  interval_days   REAL NOT NULL CHECK (interval_days > 0),
  last_review_ms  INTEGER NOT NULL,
  due_ms          INTEGER NOT NULL,
  reps            INTEGER NOT NULL DEFAULT 0,
  lapses          INTEGER NOT NULL DEFAULT 0,
  last_outcome    TEXT NOT NULL CHECK (last_outcome IN ('timed_indep','slow_or_hinted1','lapse','reveal')),
  fsrs_stability  REAL,                                   -- fsrs6 only
  fsrs_difficulty REAL                                    -- fsrs6 only
) STRICT;
CREATE INDEX ix_cards_due ON cards(due_ms);

-- Learner-specific exposure (no-repeat rules, transfer eligibility).
CREATE TABLE item_exposure (
  slug             TEXT PRIMARY KEY,
  first_seen_ms    INTEGER NOT NULL,
  last_seen_ms     INTEGER NOT NULL,
  seen_via         TEXT NOT NULL CHECK (json_valid(seen_via)),   -- subset of ["episode","worked_example","reveal","history_solved","history_attempted","named_in_link"]
  n_episodes       INTEGER NOT NULL DEFAULT 0,
  history_status   TEXT CHECK (history_status IN ('SOLVED','ATTEMPTED')),
  history_last_ms  INTEGER
) STRICT;

-- Unverified, expiring model notes. Read ONLY by the planner. Never by ability/skill_state.
CREATE TABLE hypotheses (
  hyp_id            TEXT PRIMARY KEY,
  node_id           TEXT NOT NULL REFERENCES kc(kc_id),   -- 'skill.<id>' or any KC
  kind              TEXT NOT NULL CHECK (kind IN ('misconception','fluency_unverified','prereq_gap')),
  statement         TEXT NOT NULL CHECK (length(statement) <= 280),
  probe_slug        TEXT,
  created_ms        INTEGER NOT NULL,
  expires_ms        INTEGER NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('open','confirmed','discarded','expired')),
  source_event_id   INTEGER NOT NULL,
  resolved_event_id INTEGER
) STRICT;
CREATE INDEX ix_hyp_open ON hypotheses(status, expires_ms);

-- The learner's personal map: one row per KC, derived ONLY from events (approach_attributed,
-- check_answer, submission, episode_closed) by the projector. Skill nodes keep their ladder in
-- skill_state; v_node_level unifies the two for the map and the frontier.
CREATE TABLE kc_state (
  kc_id               TEXT PRIMARY KEY REFERENCES kc(kc_id),
  level               TEXT NOT NULL CHECK (level IN ('unseen','acquiring','learned','retained','transferable')),   -- laddered kinds only (technique, ds, transform); from solves
  fragile             INTEGER NOT NULL DEFAULT 0 CHECK (fragile IN (0,1)),
  first_touched_ms    INTEGER,
  last_evidence_ms    INTEGER,
  n_success           INTEGER NOT NULL DEFAULT 0,          -- eligible independent solves crediting this node (INV-12 gates apply verbatim)
  n_fail              INTEGER NOT NULL DEFAULT 0,
  badges              TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(badges)),  -- graded check successes per form, e.g. {"trace":2}: shown on the map, NEVER a level
  due_ms              INTEGER,                             -- next check on this node (v1 multiplicative schedule)
  interval_days       REAL,
  level_evidence      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(level_evidence)),   -- event ids satisfying each gate
  updated_event_id    INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_kc_state_due ON kc_state(due_ms);

-- Opaque plan entries issued by session_plan (projection of plan_issued; started_episode_id from
-- episode_started). start_episode resolves a planned_item_id here, so the mode and format of an
-- item never pass through the agent.
CREATE TABLE plan_items (
  planned_item_id     TEXT PRIMARY KEY,
  session_id          TEXT,
  issued_event_id     INTEGER NOT NULL,
  position            INTEGER NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('transfer','retest','check','integrity','diagnostic','acquisition','optimize')),
  mode                TEXT NOT NULL CHECK (mode IN ('diagnostic','acquisition','retrieval','transfer')),
  format              TEXT NOT NULL CHECK (format IN ('solve','recall','check')),
  goal                TEXT NOT NULL DEFAULT 'solve' CHECK (goal IN ('solve','optimize')),
  slug                TEXT,
  template_id         TEXT,
  seed                INTEGER,
  reason              TEXT NOT NULL,
  node                TEXT,                                -- check / integrity target node
  transform_kc        TEXT,                                -- goal=optimize: the xf.* node the follow-up targets
  started_episode_id  TEXT,
  superseded          INTEGER NOT NULL DEFAULT 0 CHECK (superseded IN (0,1))   -- a later plan_issued in the same session replaced it
) STRICT;
CREATE INDEX ix_plan_items_session ON plan_items(session_id, superseded, position);

-- Which closed episodes bear on which node ('skill.<id>' or a laddered kc), and how. levels.js recomputes a
-- node's level from these rows plus the episodes table, so a level is always a pure function of the log.
CREATE TABLE node_evidence (
  kc_id        TEXT NOT NULL,
  episode_id   TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('touch','success','optimize','lapse')),
  closed_ms    INTEGER NOT NULL,
  event_id     INTEGER NOT NULL,
  PRIMARY KEY (kc_id, episode_id, kind)
) STRICT;
CREATE INDEX ix_node_evidence_node ON node_evidence(kc_id, event_id);

-- The learner's own links ("this is like X because ..."), parsed by code from their verbatim words
-- after a solve. Shown on their map; NEVER evidence, and in v1 never a trigger for anything.
CREATE TABLE learner_link (
  link_id             TEXT PRIMARY KEY,
  from_ref            TEXT NOT NULL,                       -- 'item:<slug>' or 'kc:<kc_id>' (the episode's item or a credited core node)
  to_ref              TEXT NOT NULL,                       -- 'item:<slug>' or 'kc:<kc_id>' named in the learner's words
  text_event_id       INTEGER NOT NULL,                    -- the link_recorded event that holds the learner's words
  status              TEXT NOT NULL CHECK (status IN ('supported','unsupported')),   -- computed from the catalog at record time
  created_ms          INTEGER NOT NULL,
  resolved_event_id   INTEGER
) STRICT;

-- =============================================================================
-- 5. Convenience views (read by hooks, session_plan, learner_summary)
-- =============================================================================
CREATE VIEW v_open_episode AS
  SELECT * FROM episodes
  WHERE phase NOT IN ('CLOSED','ABANDONED')
  ORDER BY started_ms DESC LIMIT 1;

CREATE VIEW v_due_cards AS
  SELECT c.*, i.title, q.skill_id AS primary_skill
  FROM cards c
  JOIN items i ON i.slug = c.slug AND i.excluded = 0 AND i.premium = 0
  LEFT JOIN v_q q ON q.slug = c.slug AND q.role = 'primary'
  WHERE c.due_ms <= CAST(strftime('%s','now') AS INTEGER) * 1000
  ORDER BY c.due_ms;

-- Evidence-derived learner summary (no conversation-derived content).
CREATE VIEW v_learner_summary AS
  SELECT s.skill_id, s.name, ss.level, ss.fragile, ss.fragile_reasons,
         ss.last_confirmed_ms, ss.n_indep_ac, ss.n_lapses,
         a.mu AS skill_offset, a.var AS skill_offset_var,
         ss.recog_correct, ss.recog_total, ss.history_ac
  FROM skills s
  LEFT JOIN skill_state ss ON ss.skill_id = s.skill_id
  LEFT JOIN ability a      ON a.component = s.skill_id
  WHERE s.in_scope = 1
  ORDER BY s.intro_rank;

-- One level per node: skills from the legacy ladder (skill_state), everything else from kc_state.
CREATE VIEW v_node_level AS
  SELECT 'skill.' || ss.skill_id AS kc_id, ss.level, ss.fragile
  FROM skill_state ss
  UNION ALL
  SELECT ks.kc_id, ks.level, ks.fragile
  FROM kc_state ks JOIN kc k ON k.kc_id = ks.kc_id AND k.kind <> 'skill';

-- Outer fringe: techniques that have a general-pool item where they are core, are not yet learned,
-- and whose own and parent skill's HARD prerequisites are learned or better. No placement inference.
CREATE VIEW v_frontier AS
  WITH unmet(node) AS (
    SELECT e.from_kc
    FROM v_kc_edge e
    LEFT JOIN v_node_level p ON p.kc_id = e.to_kc
    WHERE e.type = 'requires' AND e.strength = 'hard'
      AND COALESCE(p.level, 'unseen') NOT IN ('learned','retained','transferable')
  )
  SELECT k.kc_id, k.parent_id, COALESCE(n.level, 'unseen') AS level
  FROM kc k
  LEFT JOIN v_node_level n ON n.kc_id = k.kc_id
  WHERE k.kind = 'technique' AND k.in_scope = 1
    AND COALESCE(n.level, 'unseen') IN ('unseen','acquiring')
    AND EXISTS (SELECT 1 FROM approach_kc ak JOIN items i ON i.slug = ak.slug
                WHERE ak.kc_id = k.kc_id AND ak.role = 'core' AND i.pool = 'general' AND i.excluded = 0)
    AND k.kc_id NOT IN (SELECT node FROM unmet)
    AND k.parent_id NOT IN (SELECT node FROM unmet);

-- What the map shows. The tutor and learnctl render it and apply the masking rules
-- (KNOWLEDGE.md §5.3): refused while a planned transfer probe of the session is unstarted.
CREATE VIEW v_personal_map AS
  SELECT k.kc_id, k.kind, k.parent_id, k.name,
         COALESCE(n.level, 'unseen') AS level, COALESCE(n.fragile, 0) AS fragile,
         ks.badges, ks.last_evidence_ms, ks.due_ms,
         (SELECT COUNT(*) FROM learner_link l
           WHERE l.from_ref = 'kc:' || k.kc_id OR l.to_ref = 'kc:' || k.kc_id) AS n_learner_links
  FROM kc k
  LEFT JOIN v_node_level n ON n.kc_id = k.kc_id
  LEFT JOIN kc_state ks    ON ks.kc_id = k.kc_id
  WHERE k.in_scope = 1;

-- Validation extract: one row per eligible attempt, prediction made BEFORE the outcome.
CREATE VIEW v_prequential AS
  SELECT e.episode_id, e.session_id, e.slug, e.primary_skill, e.mode, e.started_ms,
         e.pred_p, e.pred_model, e.timed_indep_ac AS y, e.provenance, e.confidence_p
  FROM episodes e
  WHERE e.format = 'solve'
    AND e.closed_ms IS NOT NULL
    AND e.provenance IS NOT NULL
    AND e.provenance <> 'contaminated'
    AND NOT (e.provenance = 'assisted' AND e.assisted_reason = 'agent_code')
    AND e.pred_p IS NOT NULL;

-- =============================================================================
-- 6. Operations (implemented in tutor-core / learnctl; documented here)
-- =============================================================================
-- REBUILD (learnctl rebuild):
--   BEGIN IMMEDIATE;
--   DELETE FROM settings; DELETE FROM sessions; DELETE FROM episodes; DELETE FROM ability;
--   DELETE FROM skill_state; DELETE FROM cards; DELETE FROM item_exposure; DELETE FROM hypotheses;
--   DELETE FROM kc_state; DELETE FROM learner_link; DELETE FROM plan_items; DELETE FROM node_evidence;
--   seed ability/skill_state priors from params; replay SELECT * FROM events ORDER BY event_id;
--   UPDATE projection_state SET last_event_id=..., projector_version=..., derived_checksum=...;
--   COMMIT;
--   Also run by learnctl init and catalog build (when the log cannot be replayed, the new catalog
--   is installed and the old projections stay, as below), and automatically when learnctl or the tutor
--   opens the file for writing and projector_version is not the version of the running code.
--   Hooks and read-only opens leave the old projections as they are. If the automatic rebuild
--   fails, it is rolled back, the reason goes to meta.rebuild_failed, and the same plugin version
--   does not try again (learnctl rebuild always does). Determinism requirements: the projector reads time
--   only from event ts_ms, never calls network or an LLM, and breaks ties with
--   sha256(learner_uuid || slug).
--
-- VERIFY (learnctl verify): rebuild into a temp DB (VACUUM INTO + rebuild) and compare
--   derived_checksum with the live DB. A mismatch is a projector bug (incremental != replay),
--   unless another version built the projections: then the next automatic REBUILD removes it.
--
-- UPGRADE (dist/lib/upgrade.js; learnctl or the tutor opens a file with a lower user_version):
--   BEGIN IMMEDIATE; copy the file to backups/state-before-update-<UTC>.db; put every table that is
--   not a catalog table aside; drop everything; run this file; put the rows back in the columns that
--   still exist; install today's catalog; REBUILD; close the launches that were open; COMMIT.
--   So a schema change needs no step of its own while columns are only added or dropped, a new
--   column has a default, and no CHECK refuses an old row. A change beyond that needs code in upgrade.js.
--   Hooks do not upgrade. A file with a higher user_version is refused and not changed.
--
-- BACKUP: learnctl backup -> VACUUM INTO '$LEARN_HOME/backups/state-<UTC>.db' (consistent
--   under WAL), plus `events.jsonl` export; keep 7 daily + 4 weekly. Restore = copy file,
--   then learnctl rebuild.
--
-- PRIVACY: local only; no telemetry. `learnctl export --study` writes pseudonymized
--   events (learner_uuid only; explanation/plan text dropped unless the learner opts in).
--   `learnctl purge [--text|--all]` is the single sanctioned exception to append-only:
--   it rewrites the DB without the selected payload fields/events, records the purge in
--   meta, and rebuilds. Neither command exists in v1: the log keeps the learner's text until the
--   learner deletes the learner home.

-- -----------------------------------------------------------------------------
-- 9. HARNESS BOOKKEEPING (operational; NOT learner state, NOT evidence, not rebuilt
--    from events). Written by learnctl / hooks / tutor through tutor-core.
-- -----------------------------------------------------------------------------
CREATE TABLE launches (
  launch_id       TEXT PRIMARY KEY,
  created_ms      INTEGER NOT NULL,
  agent           TEXT NOT NULL CHECK (agent IN ('claude-code','codex')),   -- v1 launches claude-code only
  model_id        TEXT NOT NULL,
  plugin_version  TEXT NOT NULL,
  skill_tree_hash TEXT NOT NULL,                          -- hash of the immutable run/<launch>/plugin/skills copy
  study_arm       TEXT,                                   -- NULL outside studies
  config_flags    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_flags)),  -- ablation switches
  session_id      TEXT,                                   -- bound by the SessionStart hook (INV-21)
  plugin_root     TEXT NOT NULL,                          -- isolated: the materialized run/<launch>/plugin copy; in_session: the loaded plugin root. Must equal CLAUDE_PLUGIN_ROOT
  expires_ms      INTEGER NOT NULL,                       -- a launch is usable until then (INV-21)
  closed_ms       INTEGER,                                -- set by learnctl after the agent exits
  simulation      INTEGER NOT NULL DEFAULT 0 CHECK (simulation IN (0,1)),  -- Tier 0 simulation: unaudited catalog allowed, evidence never study data
  mode            TEXT NOT NULL DEFAULT 'isolated' CHECK (mode IN ('isolated','in_session'))
                     -- isolated: `learnctl study` (LEARN_LAUNCH_ID, capability removal); in_session: started by the learner's
                     -- /leetcode-learn:learn in a normal session, bound to its session_id at once, enforced by hooks only
) STRICT;

CREATE TABLE launch_processes (                          -- the Claude Code processes a launch ran in (host-process.js); a home from before it gets it on first use
  launch_id       TEXT NOT NULL,
  place           TEXT,                                   -- the computer, and on Linux the container, whose process ids these are
  pid             INTEGER,                                -- NULL: could not be identified; the launch then counts as running until it expires
  started         TEXT,                                   -- start time as the system gives it: a process id is used again
  program         TEXT                                    -- its program file, for the leak judge
) STRICT;

CREATE TABLE leak_audit_state (                          -- how far the leak audit has read the episode's transcript
  episode_id      TEXT PRIMARY KEY,
  audited_until_ms INTEGER NOT NULL DEFAULT 0,
  audited_refs    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(audited_refs))
) STRICT;

CREATE TABLE foreign_scan (                              -- in-session transcript source audit: per-session progress (not a projection)
  session_id      TEXT PRIMARY KEY,
  launch_id       TEXT,
  transcript_path TEXT,
  nonce           TEXT,                                    -- random marker put in the learn-start context; the next scan must find it
  started_ms      INTEGER NOT NULL,
  byte_offset     INTEGER NOT NULL DEFAULT 0,              -- how far the transcript was read (whole lines only)
  scans           INTEGER NOT NULL DEFAULT 0,              -- scans after the start scan
  nonce_seen      INTEGER NOT NULL DEFAULT 0 CHECK (nonce_seen IN (0,1)),
  unauditable     INTEGER NOT NULL DEFAULT 0 CHECK (unauditable IN (0,1)),
  swept_episode   TEXT,                                    -- the open episode the whole transcript was last evaluated against
  tool_uses       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tool_uses)),   -- tool_use id -> {name, skill, path}, for results read in a later scan
  pending         TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pending)),     -- learner notices not yet delivered
  updated_ms      INTEGER
) STRICT;

CREATE TABLE reference_fp (                               -- winnowed hashes of reference solutions (never their text), for the leak audit
  episode_id      TEXT NOT NULL,
  source          TEXT NOT NULL,                          -- e.g. 'community:<topicId>'
  fp_hashes       TEXT NOT NULL CHECK (json_valid(fp_hashes)),
  created_ms      INTEGER NOT NULL,
  PRIMARY KEY (episode_id, source)
) STRICT;

CREATE TABLE hook_attestations (                          -- nonce written by the tutor-attest PreToolUse hook
  nonce           TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL,
  tool_use_id     TEXT NOT NULL,
  created_ms      INTEGER NOT NULL,
  consumed_ms     INTEGER,                                 -- set by the tutor when it verifies the call
  launch_id       TEXT                                     -- the launch the hook resolved (in-session mode resolves the tutor's launch from it)
) STRICT;

CREATE TABLE tutor_code_fp (                              -- fingerprints (never text) of code the assistant emitted
  episode_id      TEXT NOT NULL,
  turn_ref        TEXT NOT NULL,
  fp_hashes       TEXT NOT NULL CHECK (json_valid(fp_hashes)),   -- winnowed k-gram hashes, identifier-normalized
  emitted_ms      INTEGER NOT NULL,
  PRIMARY KEY (episode_id, turn_ref)
) STRICT;
