// learnctl command table and argument parser. No I/O: parse() returns a value or a UsageError.

/** A usage problem: the CLI prints the message and the command's help, and exits 2. */
export class UsageError extends Error {
  constructor(message, command = null) {
    super(message);
    this.command = command;
  }
}

/** Flags every command accepts. */
const GLOBAL_FLAGS = { home: 's', help: 'b' };

const NOT_IN_V1 = 'Not in v1: this part of the governed self-update/export path is designed (DESIGN.md §3.6, §3.7) but not implemented yet.';

/**
 * Command specs: flag name → 's' (takes a value) or 'b' (boolean). `help` is printed by --help.
 * Keys are the command words joined by a space.
 */
export const COMMANDS = {
  init: {
    flags: { site: 's', lang: 's', premium: 'b', 'no-premium': 'b', upstream: 's' },
    usage: 'learnctl init [--home DIR] [--site global|cn] [--lang python3] [--premium|--no-premium] [--upstream ENTRY_JS]',
    help: `Create $LEARN_HOME (default ~/.leetcode-learn, or $LEARN_HOME) with workspace/ run/ backups/ logs/ map/,
create or migrate state.db, install the catalog, and write config.json (site, lang, premium, the upstream
entry and its pinned tree hash). Without --upstream, looks for <plugin>/upstream/*/build/index.js.
Never modifies your Claude Code configuration: it lists (names only) other LeetCode MCP servers it finds in
~/.claude.json, which learner sessions deny. Prints a suggested scheduler entry instead of installing one.`,
  },
  'auth set': {
    flags: { site: 's' },
    usage: 'learnctl auth set [--home DIR] [--site global|cn]',
    help: 'Store or rotate the LEETCODE_SESSION cookie in the OS keychain. The platform tool prompts for it with hidden input. A tutor waiting for credentials in the specified learner home will verify the update.',
  },
  'auth refresh': {
    flags: { request: 's', status: 'b', later: 'b', browser: 's' },
    usage: 'learnctl auth refresh --request ID [--home DIR] [--status|--later|--browser chrome|manual]',
    help: 'Open the OS credential prompt for a pending tutor recovery request. Use --status to see its state or --later to postpone it. Use --browser chrome to recover through an authorized Chrome connection on macOS or open the leetcode.com sign-in window. Use --browser manual to show the sign-in link.',
  },
  'auth check': {
    flags: {},
    usage: 'learnctl auth check',
    help: 'Start the pinned upstream with the keychain cookie and ask it whether you are signed in. Prints only "signed in" or "not signed in". Exit 0 when signed in, 1 otherwise.',
  },
  'catalog build': {
    flags: {},
    usage: 'learnctl catalog build',
    help: 'Validate the catalog (python3 -I catalog/validate_catalog.py), install it with the audit overlay, rebuild the projections and record catalog_version_changed.',
  },
  'catalog audit': {
    flags: { auditor: 's', items: 's', 'all-items': 'b', complete: 'b', edges: 's', templates: 's', catalog: 'b' },
    usage: 'learnctl catalog audit --auditor NAME [--items a,b | --all-items] [--complete] [--edges all|type:from:to,...] [--templates all|id,...] [--catalog]',
    help: `Record a human attestation in $LEARN_HOME/catalog-audit.json and reinstall the catalog.
  --items a,b / --all-items   mark these items' approach mappings as audited
  --complete                  also mark the listed items' approach lists as complete
  --edges all|type:from:to,…  mark these edges as audited (model-proposed edges stay inert until audited)
  --templates all|id,…        mark these check templates as audited
  --catalog                   set the catalog-level audit flag (learnctl study refuses an unaudited catalog)
This asserts that a person reviewed those rows. Do not run it for rows nobody reviewed.`,
  },
  'catalog status': {
    flags: {},
    usage: 'learnctl catalog status',
    help: 'Print the installed catalog version, the audit flag, and counts of audited items, edges and templates.',
  },
  'core list': {
    flags: {},
    usage: 'learnctl core list',
    help: 'List the shipped cores (catalog/cores/*.json): small catalog subsets for a trial. Marks the one applied to this learner home.',
  },
  'core show': {
    flags: { id: 's', out: 's' },
    usage: 'learnctl core show --id CORE [--out FILE]',
    help: `Validate a core against the shipped catalog and write its audit packet as Markdown (default ./core-<id>-audit.md):
every item's approaches and rung-1 hint, every technique's content and curated worked examples, and every check template.
The packet is for the core's author, not for the learner who will study with it. It ends with the core's model review,
if one is shipped, and whether that review covers exactly this packet. Exit 1 if the core has errors.`,
  },
  'core apply': {
    flags: { id: 's', auditor: 's', complete: 'b', 'model-review': 'b' },
    usage: 'learnctl core apply --id CORE (--auditor NAME [--complete] | --model-review)',
    help: `Record the audit of a core. Replaces the audit overlay's item and template marks with exactly the core's (the
previous overlay is backed up; edge marks are kept), sets the catalog flag, reinstalls the catalog, and records the
settings goal_skills, rung1_hints and core.
  --auditor NAME   NAME, a person, reviewed every row of the core's audit packet
  --complete       NAME also checked that every accepted solution of each core item uses one of its listed approaches
  --model-review   no person audited the core: apply its shipped model review (catalog/cores/reviews/CORE.json)
                   instead. Refused unless the review covers exactly the current core file and packet. The record,
                   the doctor, study and the report all say that no person audited it.
Do not run it with --auditor for a core nobody reviewed.`,
  },
  report: {
    flags: { since: 's', json: 's', sample: 's', 'sample-out': 's', 'include-simulation': 'b' },
    usage: 'learnctl report [--since YYYY-MM-DD] [--json FILE] [--sample N --sample-out DIR] [--include-simulation]',
    help: `Summarise the trial from the event log (read-only): sessions, episodes by mode and outcome, what counted as evidence,
hints by rung and source, dropped official hints, worked examples shown, leak findings by source and severity, the model
judge's calls and cost, attribution UNKNOWN rate, checks, guard refusals and abandoned episodes.
  --json FILE                  also write the report as JSON
  --sample N --sample-out DIR  draw N tutor turns from the session transcripts for human labelling (turns.json, in the
                               Tier 0 rater format) and write the detector's verdicts separately (key.json)
  --include-simulation         also count simulation episodes, to check a setup (never study data)`,
  },
  study: {
    flags: { simulation: 'b', model: 's', 'dry-run': 'b' },
    usage: 'learnctl study [--simulation] [--model M] [--dry-run]',
    help: `Start a learner session: register a launch, materialize an immutable plugin copy under run/<launch>/plugin,
write run/<launch>/mcp.json (only the tutor) and run/<launch>/settings.json, then run
  claude --plugin-dir <copy> --strict-mcp-config --mcp-config <mcp.json> --tools "Read,Glob,Grep,Skill" --settings <settings.json>
in $LEARN_HOME/workspace. After it exits, closes the launch and finalizes the session.
  --simulation   Tier 0: allow an unaudited catalog, use the mock upstream; evidence is never study data
  --model M      pass --model M to claude
  --dry-run      do everything except starting claude; print the command line as JSON (the launch stays open until it expires)`,
  },
  'learn start': {
    flags: { session: 's', 'plugin-root': 's', transcript: 's', simulation: 'b', upstream: 's', site: 's', lang: 's', premium: 'b', 'no-premium': 'b', model: 's', json: 'b' },
    usage: 'learnctl learn start --session ID [--plugin-root DIR] [--transcript FILE] [--simulation] [--upstream ENTRY_JS] [--site global|cn] [--lang L] [--premium|--no-premium] [--json]',
    help: `In-session learn mode, run by the plugin's UserPromptSubmit hook when the learner types /leetcode-learn:learn.
Refuses when the session transcript already holds an assistant turn (start in a fresh session or after /clear),
or when no upstream entry is configured (unless --simulation). On the first run it initializes the learner home
(as init does) and applies the shipped core from its model review (recorded as model-reviewed, never under a
person's name). Then it registers an in_session launch bound to the session at once and records session_started.
  --json   print one JSON line with the result (what the hook reads)`,
  },
  'learn stop': {
    flags: { session: 's', json: 'b' },
    usage: 'learnctl learn stop --session ID [--json]',
    help: 'Close the in-session launch of a session and finalize its episodes, as SessionEnd does. Run by the hook for /leetcode-learn:learn stop.',
  },
  finalize: {
    flags: { session: 's', sweep: 'b' },
    usage: 'learnctl finalize [--session ID | --sweep]',
    help: 'Re-audit and close the open episodes of one session (--session), or of every session whose launch is closed or expired (--sweep, the default), and record session_ended if missing. Idempotent; makes no LeetCode calls.',
  },
  due: {
    flags: { notify: 'b' },
    usage: 'learnctl due [--notify]',
    help: 'Print how many re-tests and checks are due (counts only). --notify sends one desktop notification, at most once every 12 hours.',
  },
  map: {
    flags: { out: 's' },
    usage: 'learnctl map [--out FILE]',
    help: 'Render your personal map as a self-contained HTML file (no network) at $LEARN_HOME/map/index.html or FILE, and print its path.',
  },
  doctor: {
    flags: {},
    usage: 'learnctl doctor',
    help: 'Read-only health check. Prints PASS/WARN/FAIL lines, each with its evidence. Exit 1 if any check FAILs.',
  },
  rebuild: { flags: {}, usage: 'learnctl rebuild', help: 'Drop every projection and replay the event log.' },
  verify: {
    flags: {},
    usage: 'learnctl verify',
    help: 'Copy the database (VACUUM INTO), rebuild the copy from its events and compare the projection checksum with the live database. Exit 1 on a mismatch.',
  },
  backup: { flags: {}, usage: 'learnctl backup', help: 'VACUUM INTO backups/state-<UTC>.db and keep the newest 7 backups.' },
  tick: {
    flags: {},
    usage: 'learnctl tick',
    help: 'What the scheduler runs twice a day: due --notify, finalize --sweep, and a backup when the newest is older than 7 days.',
  },
  status: { flags: {}, usage: 'learnctl status', help: 'Print skill levels (from evidence only) and due counts.' },
  'skills status': {
    flags: {},
    usage: 'learnctl skills status',
    help: 'Check the protected blocks of the plugin skills (and of the newest launch copy) against the shipped hash registry. Exit 1 on drift.',
  },
};
for (const sub of ['maintain', 'eval', 'promote', 'rollback', 'freeze', 'unfreeze']) {
  COMMANDS[`skills ${sub}`] = { flags: {}, loose: true, usage: `learnctl skills ${sub}`, help: NOT_IN_V1, notInV1: true };
}
for (const c of ['export', 'purge', 'reload', 'import']) {
  COMMANDS[c] = { flags: {}, loose: true, usage: `learnctl ${c}`, help: NOT_IN_V1, notInV1: true };
}

const GROUPS = new Set(['auth', 'catalog', 'core', 'skills', 'learn']);

/** The top-level help text. */
export function topHelp() {
  const lines = ['usage: learnctl <command> [options]   (learnctl <command> --help for details)', '', 'Commands:'];
  for (const [name, spec] of Object.entries(COMMANDS)) {
    if (spec.notInV1) continue;
    lines.push(`  ${spec.usage}`);
  }
  lines.push('  learnctl skills maintain|eval|promote|rollback|freeze|unfreeze, export, purge, reload, import   (not in v1)');
  lines.push('', 'Global: --home DIR overrides $LEARN_HOME. Exit codes: 0 ok, 1 failure, 2 usage.');
  return lines.join('\n');
}

/** Help for one command. */
export function commandHelp(name) {
  const spec = COMMANDS[name];
  return `usage: ${spec.usage}\n\n${spec.help}`;
}

/**
 * Parse argv (without node and the script).
 * @returns {{command: string|null, flags: Record<string, string|boolean>, help: boolean}}
 * @throws {UsageError}
 */
export function parse(argv) {
  const words = [];
  let i = 0;
  while (i < argv.length && !argv[i].startsWith('-')) words.push(argv[i++]);
  const rest = argv.slice(i);
  if (!words.length) {
    const help = rest.includes('--help') || rest.includes('-h') || rest.length === 0;
    if (help) return { command: null, flags: {}, help: true };
    throw new UsageError(`unknown option ${rest[0]}`);
  }
  let command = words[0];
  let extra = words.slice(1);
  if (GROUPS.has(command)) {
    if (!extra.length) {
      if (rest.includes('--help') || rest.includes('-h')) return { command: null, flags: {}, help: true, group: command };
      throw new UsageError(`learnctl ${command} needs a subcommand`);
    }
    command = `${command} ${extra[0]}`;
    extra = extra.slice(1);
  }
  const spec = COMMANDS[command];
  if (!spec) throw new UsageError(`unknown command: ${command}`);
  if (extra.length && !spec.loose) throw new UsageError(`unexpected argument: ${extra[0]}`, command);

  const types = { ...GLOBAL_FLAGS, ...spec.flags };
  const flags = {};
  for (let j = 0; j < rest.length; j++) {
    const tok = rest[j];
    if (tok === '-h') { flags.help = true; continue; }
    if (!tok.startsWith('--')) {
      if (spec.loose) continue;
      throw new UsageError(`unexpected argument: ${tok}`, command);
    }
    const eq = tok.indexOf('=');
    const name = eq >= 0 ? tok.slice(2, eq) : tok.slice(2);
    const t = types[name];
    if (!t) {
      if (spec.loose) continue;
      throw new UsageError(`unknown option --${name}`, command);
    }
    if (t === 'b') {
      if (eq >= 0) throw new UsageError(`--${name} takes no value`, command);
      flags[name] = true;
    } else {
      let v;
      if (eq >= 0) v = tok.slice(eq + 1);
      else {
        v = rest[j + 1];
        if (v === undefined || v.startsWith('--')) throw new UsageError(`--${name} needs a value`, command);
        j++;
      }
      if (v === '') throw new UsageError(`--${name} needs a value`, command);
      flags[name] = v;
    }
  }
  return { command, flags, help: Boolean(flags.help) };
}
