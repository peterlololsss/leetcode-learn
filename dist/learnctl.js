#!/usr/bin/env node
// learnctl: the outer harness (DESIGN §3.6). Short-lived; owns setup, the launch, finalize, the map,
// maintenance and doctor. Exit codes: 0 ok, 1 failure, 2 usage.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeCtx, validateLaunch, endedByUpdate } from './lib/session.js';
import { learnHome, learnHomes, realHomeOf, homePaths, pluginVersion, PLUGIN_ROOT, CATALOG_DIR, SKILLS_DIR, MOCK_UPSTREAM } from './lib/paths.js';
import { transcriptHasAssistantTurns, simulationOn, elsewhereText, LEARN_COMMAND } from './lib/inSession.js';
import { catalogStatus, readCatalog } from './lib/catalog.js';
import { rebuild, derivedChecksum, rebuildFailure, markFailureTold, isSimulationRecord, lastInRecord, simulatedProblems } from './lib/projector.js';
import { appendEvent, SRC } from './lib/events.js';
import { getMeta, setMeta, openDb, OldSchemaError } from './lib/db.js';
import { UPGRADED, upgradedText } from './lib/upgrade.js';
import { renderHtmlMap, mapSnapshot } from './lib/map.js';
import { itemNodes } from './lib/content.js';
import { templateById } from './lib/catalog.js';
import { checkSkills, treeHash, upstreamHash } from './lib/integrity.js';
import { findPython } from './lib/attribution.js';
import { readCookie, storeCookie, storeProblem } from './lib/secrets.js';
import { beginAttempt, endAttempt, getRefresh, holdAttempt, moveRefresh, recordCredentialUpdate } from './lib/auth-refresh.js';
import { leetCodeSignInPage, signInPlan, PROBLEMS } from './lib/browser-sign-in.js';
import { recoverChromeSignIn } from './lib/chrome-auth.js';
import { createUpstream } from './lib/upstream.js';
import { uuid, sha256, pj, VERSION } from './lib/util.js';
import { parse, UsageError, COMMANDS, topHelp, commandHelp } from './lib/learnctl/args.js';
import {
  HOME_DIRS, WEEK_MS, clock, claudeBin, readConfig, writeConfig, installAndRebuild, catalogCounts, replayDiff, otherVersion, rebuildFailedText, failureText, installedServer, INSTALL_SERVER, backup, listBackups,
  finalizeOne, sessionKnown, closeEndedLaunches, sweepTargets, dueCounts, dueLine, notify, leetServers,
  unsettled, settleRecord, droppedText, withReplay, SIMULATION_RECORD,
} from './lib/learnctl/ops.js';
import { materializePlugin, mcpConfig, learnerSettings, writeReadOnlyJson, claudeArgs, claudeEnv, enableJudgeHooks } from './lib/learnctl/launch.js';
import { doctor } from './lib/learnctl/doctor.js';
import { hostProcess, recordProcess } from './lib/host-process.js';
import { listCores, readCore, readReview, catalogDb, validateCore, corePacket, rowsDigest, reviewStatus, coreSettings, coreProblem } from './lib/learnctl/core.js';
import { trialReport, renderReport, sampleTurns } from './lib/learnctl/report.js';

const LEARNCTL_JS = fileURLToPath(import.meta.url);
const SITES = new Set(['global', 'cn']);
const MASKED_MODES = new Set(['diagnostic', 'retrieval', 'transfer']);

class Fail extends Error {}

// `learn start|stop --json` collect what the commands they reuse print, and print one JSON line instead.
let sink = null;
const say = (s = '') => (sink ? sink.push(String(s)) : process.stdout.write(s + '\n'));
const warn = (s) => (sink ? sink.push(String(s)) : process.stderr.write(s + '\n'));

// ------------------------------------------------------------------ helpers

/** Say what opening the home for writing just did to it. */
function sayOpened(ctx) {
  if (ctx.upgraded) {
    writeTick(ctx.home); // the earlier version cannot use this home any more
    warn(`learnctl: ${upgradedText(ctx.upgraded)}.`);
  }
  if (ctx.rebuildError) warn(`learnctl: ${rebuildFailedText(ctx.rebuildError)}. See learnctl doctor.`);
  return ctx;
}

/** Say how many simulated problems just stopped counting. */
function sayDropped({ dropped }) {
  if (dropped) warn(`learnctl: ${droppedText(dropped)}.`);
}

/** Open an existing $LEARN_HOME (every command except init refuses to create one). */
function openHome(o, opts = {}) {
  const paths = homePaths(o.home);
  if (!existsSync(paths.db)) {
    const real = realHomeOf(o.home, o.env);
    throw new Fail(real ? `no simulation yet: its own record would be at ${paths.db}. Your real record at ${real} is shown when the simulation option is off.` : `no learner state at ${paths.db}; ${(!o.flags?.home && elsewhereText(o.env)) || 'run: learnctl init'}`);
  }
  const make = (more) => sayOpened(makeCtx({ home: o.home, now: o.now, ...more }));
  const open = () => {
    const ctx = make(opts);
    if (!o.settle || !unsettled(ctx.db, false)) return ctx;
    ctx.close();
    const w = make({});
    try { sayDropped(settleRecord(w, false)); } finally { w.close(); }
    return make(opts);
  };
  try {
    const ctx = open();
    const failed = SHOWS.has(o.command) && !ctx.rebuildError && rebuildFailure(ctx.db);
    if (failed) warn(`learnctl: ${failureText(failed)}. See learnctl doctor.`);
    return ctx;
  } catch (e) {
    if (!opts.readOnly || !(e instanceof OldSchemaError)) throw e;
    openHome(o).close(); // a command that only reads still needs today's schema
    return open();
  }
}

function withCtx(o, fn, opts) {
  const ctx = openHome(o, opts);
  const done = (v) => { ctx.close(); return v; };
  try {
    const r = fn(ctx);
    if (r && typeof r.then === 'function') return r.then(done, (e) => { ctx.close(); throw e; });
    return done(r);
  } catch (e) {
    ctx.close();
    throw e;
  }
}

const ev = (ctx, type, payload, extra = {}) => appendEvent(ctx.db, ctx, {
  type, actor: extra.actor || 'harness', source: SRC.learnctl, capture: extra.capture || 'computed', attested: 1,
  session_id: extra.session_id ?? null, payload,
});

/** <plugin>/upstream/<name>/build/index.js candidates, sorted. */
function discoverUpstream(root = PLUGIN_ROOT) {
  const dir = path.join(root, 'upstream');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().map((n) => path.join(dir, n, 'build', 'index.js')).filter((p) => existsSync(p));
}

function pinnedUpstreamProblem(cfg) {
  if (!cfg.upstream_entry || !existsSync(cfg.upstream_entry)) return `the upstream entry ${cfg.upstream_entry || '(none)'} does not exist; run learnctl init --upstream ENTRY_JS`;
  if (!cfg.upstream_sha256) return 'config.json has no upstream_sha256; run learnctl init';
  if (upstreamHash(cfg.upstream_entry) !== cfg.upstream_sha256) return 'the upstream tree does not match its pinned hash; re-run learnctl init --upstream to re-pin it after reviewing the change';
  return null;
}

const TICK = 'tick.mjs';

/**
 * The scheduler's entry point, kept in the learner home: an installed plugin's folder is named after its version, so an
 * entry that names it would run the old version after an update. Every start of learn mode or study, and init, points
 * this file at the version that is running.
 */
function writeTick(home) {
  const text = `// leetcode-learn: what the scheduler runs twice a day (learnctl tick). Rewritten at each start of learn mode or study.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const learnctl = ${JSON.stringify(LEARNCTL_JS)};
if (existsSync(learnctl)) process.exitCode = spawnSync(process.execPath, [learnctl, 'tick', '--home', import.meta.dirname], { stdio: 'inherit', windowsHide: true }).status ?? 1;
else {
  console.error(\`leetcode-learn is no longer at \${learnctl}. Start learn mode once and this works again.\`);
  process.exitCode = 1;
}
`;
  const file = path.join(home, TICK);
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text);
}

/** This Node.js by its name on PATH if it has one: Homebrew's real path holds a version number, too. */
function stableNode() {
  const real = realpathSync(process.execPath);
  const named = (process.env.PATH || '').split(path.delimiter).filter((d) => path.isAbsolute(d)).map((d) => path.join(d, path.basename(process.execPath)));
  return named.find((p) => existsSync(p) && realpathSync(p) === real) ?? process.execPath;
}

function schedulerSuggestion(home) {
  const node = stableNode();
  const tick = path.join(home, TICK);
  const xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  const cron = (s) => `'${s.replaceAll("'", "'\\''")}'`.replaceAll('%', '\\%'); // cron ends the command at a bare %
  if (process.platform === 'darwin') {
    return [
      'Suggested scheduler entry (not installed). Save as ~/Library/LaunchAgents/com.leetcode-learn.tick.plist, then: launchctl load <that file>',
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '  <key>Label</key><string>com.leetcode-learn.tick</string>',
      `  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(tick)}</string></array>`,
      '  <key>StartCalendarInterval</key><array>',
      '    <dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>',
      '    <dict><key>Hour</key><integer>21</integer><key>Minute</key><integer>0</integer></dict>',
      '  </array>',
      '</dict></plist>',
    ].join('\n');
  }
  if (process.platform === 'win32') {
    const ps = (s) => `'${s.replaceAll("'", "''")}'`;
    return `Suggested scheduled task (not installed; run this in PowerShell):\nRegister-ScheduledTask -TaskName leetcode-learn-tick -Trigger (New-ScheduledTaskTrigger -Daily -At 09:00), (New-ScheduledTaskTrigger -Daily -At 21:00) -Action (New-ScheduledTaskAction -Execute ${ps(node)} -Argument ${ps(`"${tick}"`)})`;
  }
  return `Suggested crontab line (not installed; add with crontab -e):\n0 9,21 * * * ${cron(node)} ${cron(tick)}`;
}

function printLeetServers(env) {
  const ls = leetServers(env);
  if (ls.error) say(`Could not read ${ls.file} (${ls.error}); learnctl never edits it.`);
  else if (ls.names.length) {
    say(`Other LeetCode MCP servers in ${ls.file}: ${ls.names.join(', ')}.`);
    say('  They are denied in learner sessions (--strict-mcp-config, and deny rules on mcp__leetcode__* in the session settings).');
    say('  learnctl does not change your Claude Code configuration; remove or disable them yourself if you want them gone everywhere.');
  }
}

// ------------------------------------------------------------------ init

/** The settings a new simulation takes over from the real home: all but the server. */
function settingsOf(home) {
  try {
    const { upstream_entry, upstream_sha256, ...settings } = readConfig(homePaths(home)) ?? {};
    return settings;
  } catch { return null; } // the real home's own commands report it
}

/** A server that lies in a plugin folder (vendored, or the mock judge) belongs to that version; no one chose it. */
const shippedServer = (entry) => ['../../../..', '../../..'].some((up) => existsSync(path.join(entry, up, '.claude-plugin', 'plugin.json')));

async function cmdInit(o) {
  const home = o.home;
  const paths = homePaths(home);
  let existing = null;
  try { existing = readConfig(paths); } catch { throw new Fail(`${paths.config} is not valid JSON; fix or remove it`); }
  const real = existing ? null : realHomeOf(home, o.env);
  existing ??= real && settingsOf(real);
  const site = o.flags.site ?? existing?.site ?? 'global';
  if (!SITES.has(site)) throw new UsageError(`--site must be global or cn, not ${site}`, 'init');
  const lang = o.flags.lang ?? existing?.lang ?? 'python3';
  if (!/^[a-z0-9]+$/.test(lang)) throw new UsageError(`--lang must be a LeetCode language slug such as python3, not ${lang}`, 'init');
  if (o.flags.premium && o.flags['no-premium']) throw new UsageError('--premium and --no-premium exclude each other', 'init');
  const premium = o.flags.premium ? true : o.flags['no-premium'] ? false : Boolean(existing?.premium);

  let entry = o.flags.upstream ? path.resolve(o.flags.upstream) : null;
  let installed = {};
  if (!entry) {
    const pinned = existing?.upstream_entry && existsSync(existing.upstream_entry) ? existing.upstream_entry : null;
    installed = installedServer();
    entry = pinned && !shippedServer(pinned) ? pinned : installed.entry ?? discoverUpstream().at(-1) ?? pinned;
  }
  if (!entry) {
    throw new Fail([
      `No upstream LeetCode MCP server found${installed.problem ? `: ${installed.problem}` : ''}. Install it, then run learnctl init again:`,
      `  ${INSTALL_SERVER}`,
      'Or pass the entry file of a build in another folder: learnctl init --upstream /path/to/leetcode-mcp-server/build/index.js',
      `For a Tier 0 simulation without LeetCode, use the mock: learnctl init --upstream '${path.join(PLUGIN_ROOT, 'test', 'mock', 'leetcode-mock.js')}'`,
    ].join('\n'));
  }
  if (!existsSync(entry) || !statSync(entry).isFile()) throw new Fail(`upstream entry ${entry} is not a file`);

  mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const d of HOME_DIRS) mkdirSync(path.join(home, d), { recursive: true, mode: 0o700 });
  const fresh = !existsSync(paths.db);
  if (real && fresh && existsSync(homePaths(real).params) && !existsSync(paths.params)) copyFileSync(homePaths(real).params, paths.params);
  writeTick(home);
  const ctx = sayOpened(makeCtx({ home, now: o.now, replay: false })); // installing the catalog replays the log
  try {
    const cat = installAndRebuild(ctx);
    if (cat.rebuildError) warn(`learnctl: ${rebuildFailedText(cat.rebuildError)}. See learnctl doctor.`);
    const sha = upstreamHash(entry);
    writeConfig(paths, { ...existing, site, lang, premium, upstream_entry: entry, upstream_sha256: sha });
    const changed = [];
    for (const [key, value] of Object.entries({ site, lang, premium })) {
      const cur = ctx.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      if (!cur || cur.value !== JSON.stringify(value)) {
        ev(ctx, 'settings_changed', { key, value }, { actor: 'learner', capture: 'observed' });
        changed.push(key);
      }
    }
    say(`${fresh ? 'Created' : 'Updated'} ${home}`);
    say(`  state.db ${fresh ? 'created' : 'kept'}; catalog ${cat.version}${cat.changed ? (cat.old ? ` (was ${cat.old})` : ' installed') : ' (unchanged)'}`);
    say(`  config: site=${site} lang=${lang} premium=${premium}${changed.length ? ` (recorded: ${changed.join(', ')})` : ''}`);
    say(`  upstream: ${entry} (tree hash ${sha.slice(0, 12)}… pinned)`);
    const problem = coreProblem(ctx.db);
    if (problem) {
      say(`  learnctl study refuses to start until this is fixed: ${problem}. Learn mode chooses the built-in core by itself.`);
      say('  Tier 0 simulation runs anyway: learnctl study --simulation');
    }
    printLeetServers(o.env);
    say('Next: learnctl auth set (saves your LeetCode sign-in on this computer), then learnctl doctor.');
    say('');
    say(schedulerSuggestion(home));
  } finally {
    ctx.close();
  }
  return 0;
}

// ------------------------------------------------------------------ auth

// Together with saving, these stay below the life of an `updating` request (auth-refresh.js).
const COOKIE_PROMPT_MS = 90_000;
const CHECK_TIMEOUTS = { start: 6000, read: 8000 };
const NO_STORE = 'This computer has no store for the sign-in: it needs Windows PowerShell on Windows, or secret-tool and an unlocked keyring on Linux.';

function requireTerminal() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Fail('Open the credential prompt in an interactive terminal.');
}

/** Ask for the cookie without showing it. Null when cancelled, empty or not answered in time. */
function readHidden(prompt) {
  const { stdin, stdout } = process;
  return new Promise((resolve) => {
    let value = '';
    const finish = (answer) => {
      clearTimeout(timer);
      stdin.off('data', receive);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      resolve(answer?.trim() || null);
    };
    const receive = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') return finish(value);
        if (c === '\x03' || c === '\x04') return finish(null);
        value = c === '\x7f' || c === '\b' ? value.slice(0, -1) : value + c;
      }
    };
    const timer = setTimeout(finish, COOKIE_PROMPT_MS, null);
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.on('data', receive);
    stdout.write(prompt);
  });
}

const askCookie = () => readHidden('Paste the value of your LEETCODE_SESSION cookie and press Enter (it is not shown): ');

async function cmdAuthSet(o) {
  const site = o.flags.site || readConfig(homePaths(o.home))?.site || 'global';
  if (!SITES.has(site)) throw new UsageError('unknown LeetCode site', o.command);
  requireTerminal();
  if (storeProblem()) throw new Fail(NO_STORE);
  const cookie = await askCookie();
  const ok = Boolean(cookie) && storeCookie(site, cookie);
  say(ok ? 'Sign-in saved on this computer.' : 'Not saved (it was cancelled, is not a cookie value, or could not be stored).');
  if (ok) {
    try { recordCredentialUpdate(o.home, site); }
    catch { warn('The credential was stored, but the tutor could not be notified.'); }
  }
  return ok ? 0 : 1;
}

async function cmdAuthRefresh(o) {
  const { request: id, status, later, browser } = o.flags;
  if (!id || [status, later, browser].filter(Boolean).length > 1) throw new UsageError('provide a request ID and choose at most one mode', o.command);
  if (browser !== undefined && !['chrome', 'manual'].includes(browser)) {
    throw new UsageError('unknown browser; use chrome or manual', o.command);
  }
  const request = getRefresh(o.home, id);
  if (!request) throw new Fail('Recovery request expired or was not found. Check the learner home from the tutor.');
  if (status) { say(request.state); return 0; }
  const isLaunchActive = () => withCtx(o, (ctx) => {
    const launch = validateLaunch(ctx.db, request.launch, { now: ctx.now() });
    return launch.ok && !launch.launch.simulation && launch.launch.session_id === request.session;
  }, { readOnly: true });
  if (!isLaunchActive()) throw new Fail('This recovery request belongs to an inactive tutor session.');
  if (browser) return cmdBrowserSignIn(o, request, browser, isLaunchActive);
  if (later) {
    if (!['waiting_for_user', 'rejected', 'unavailable'].includes(request.state) ||
        !moveRefresh(o.home, id, request.state, 'later')) throw new Fail('This request cannot be postponed now.');
    say('LeetCode reconnect postponed. Local study is available.');
    return 0;
  }
  requireTerminal();
  if (storeProblem()) throw new Fail(NO_STORE);
  const cfg = readConfig(homePaths(o.home));
  const problem = pinnedUpstreamProblem(cfg ?? {});
  if (problem) throw new Fail(`A new sign-in cannot be checked, so the saved one stays: ${problem}`);
  if (!['waiting_for_user', 'later', 'rejected', 'unavailable'].includes(request.state) ||
      !moveRefresh(o.home, id, request.state, 'updating')) throw new Fail('An update is already in progress or the request changed.');
  let outcome = 'waiting_for_user';
  let result = 'No sign-in was entered. The saved one was not changed.';
  try {
    const cookie = await askCookie();
    if (cookie) {
      const accepted = await verifyCredential(o, cfg, request.site, cookie, CHECK_TIMEOUTS).catch(() => null);
      if (accepted === null) result = 'The new sign-in could not be checked, so the saved one was not changed. Your connection or LeetCode may be down.';
      else if (!accepted) result = 'LeetCode did not accept this sign-in. The saved one was not changed.';
      else if (!storeCookie(request.site, cookie)) result = PROBLEMS.store_failed;
      else outcome = 'stored';
    }
  } finally {
    if (!moveRefresh(o.home, id, 'updating', outcome)) warn('The recovery request ended in the meantime.');
  }
  if (outcome !== 'stored') { say(result); return 1; }
  recordCredentialUpdate(o.home, request.site);
  say('Sign-in saved. The tutor will check it.');
  return 0;
}

async function cmdBrowserSignIn(o, request, browser, isLaunchActive) {
  if (!['waiting_for_user', 'later', 'rejected', 'unavailable'].includes(request.state)) {
    throw new Fail('This request is already updating or verified. Use --status.');
  }
  const url = leetCodeSignInPage(request.site);
  if (!url) throw new Fail('This recovery request has an unsupported LeetCode site.');
  if (browser === 'manual') {
    say('Open the official LeetCode sign-in page:');
    say(url);
    return 0;
  }
  const plan = signInPlan();
  if (plan === 'no_store') throw new Fail(NO_STORE);
  if (plan === 'no_chrome') throw new Fail('Chrome was not found or cannot open here. Sign in at ' + url + ' in any browser, then run this command without --browser.');
  const attempt = beginAttempt(o.home, request.id);
  if (!attempt) throw new Fail('Chrome is already waiting for this sign-in, or the request was postponed.');

  // The hold also ends the wait for Chrome's answer when the request moves on or another helper has it.
  const ended = new AbortController();
  const isActive = () => holdAttempt(o.home, request.id, attempt.helper) && isLaunchActive();
  const hold = setInterval(() => {
    try { if (!isActive()) ended.abort(); } catch { /* a locked database: the next turn renews */ }
  }, 5000);
  let outcome = 'failed';
  try {
    const cfg = readConfig(homePaths(o.home));
    const problem = pinnedUpstreamProblem(cfg ?? {});
    if (problem) throw new Fail(`A new sign-in cannot be checked: ${problem}`);
    outcome = await recoverChromeSignIn({
      site: request.site, isActive,
      verify: (cookie) => verifyCredential(o, cfg, request.site, cookie, CHECK_TIMEOUTS),
      store: (cookie) => storeBrowserCredential(o, request, isActive, cookie),
      // End before the request does, so that the outcome can still be reported.
      signal: AbortSignal.any([ended.signal, AbortSignal.timeout(attempt.expires - Date.now() - 5000)]),
    });
  } finally {
    clearInterval(hold);
    endAttempt(o.home, request.id, attempt.helper, Object.hasOwn(PROBLEMS, outcome) ? outcome : null);
  }
  say(outcome === 'stored' ? 'Sign-in saved. The tutor will check it.' : PROBLEMS[outcome] ?? 'This sign-in is no longer needed.');
  return outcome === 'stored' ? 0 : 1;
}

function storeBrowserCredential(o, request, isActive, cookie) {
  if (!isActive() || !moveRefresh(o.home, request.id, 'waiting_for_user', 'updating')) return 'cancelled';
  const stored = storeCookie(request.site, cookie);
  const moved = moveRefresh(o.home, request.id, 'updating', stored ? 'stored' : 'waiting_for_user');
  if (!stored) return 'store_failed';
  recordCredentialUpdate(o.home, request.site); // other waiting sessions of this site need no sign-in of their own
  return moved ? 'stored' : 'cancelled';
}

async function verifyCredential(o, cfg, site, cookie, timeouts) {
  const env = { PATH: o.env.PATH || '', HOME: o.env.HOME || '', LEETCODE_SESSION: cookie };
  for (const k of Object.keys(o.env)) if (k.startsWith('MOCK_')) env[k] = o.env[k];
  const up = createUpstream({
    command: process.execPath, args: [cfg.upstream_entry], env, site, timeouts,
  });
  try {
    await up.start();
    return (await up.userStatus()).isSignedIn;
  } catch (error) {
    if (error?.code === 'auth') return false;
    throw error;
  } finally {
    await up.close().catch(() => {});
  }
}

async function cmdAuthCheck(o) {
  const paths = homePaths(o.home);
  const cfg = readConfig(paths);
  if (!cfg) throw new Fail(`${paths.config} missing; run learnctl init`);
  const problem = pinnedUpstreamProblem(cfg);
  if (problem) throw new Fail(`refusing to start the upstream: ${problem}`);
  const cookie = readCookie(cfg.site);
  if (!cookie) {
    say('not signed in');
    return 1;
  }
  const signedIn = await verifyCredential(o, cfg, cfg.site || 'global', cookie).catch(() => false);
  say(signedIn ? 'signed in' : 'not signed in');
  return signedIn ? 0 : 1;
}

// ------------------------------------------------------------------ catalog

function cmdCatalogBuild(o) {
  const script = path.join(CATALOG_DIR, 'validate_catalog.py');
  const r = spawnSync(process.platform === 'win32' ? findPython(o.env) : 'python3', ['-I', script], { cwd: CATALOG_DIR, encoding: 'utf8', timeout: 120_000 });
  if (r.error) throw new Fail(`cannot run python3 -I ${script}: ${r.error.code || r.error.message}`);
  const out = `${r.stdout || ''}${r.stderr || ''}`.split('\n');
  for (const l of out.filter((x) => /^ERROR\b/.test(x)).slice(0, 50)) say(l);
  const summary = out.filter((x) => /^errors: \d+, warnings: \d+/.test(x)).pop();
  say(`validate_catalog.py: ${summary || `exit ${r.status}`}`);
  if (r.status !== 0) {
    say('Catalog NOT installed: fix the ERROR lines above.');
    return 1;
  }
  return withCtx(o, (ctx) => {
    const c = installAndRebuild(ctx);
    const records = c.rebuildError ? 'projections kept' : 'projections rebuilt';
    say(c.changed ? `Catalog ${c.version} installed (was ${c.old || 'none'}); ${records}; catalog_version_changed recorded.`
      : `Catalog ${c.version} reinstalled (unchanged); ${records}.`);
    if (c.rebuildError) warn(`learnctl: ${rebuildFailedText(c.rebuildError)}. See learnctl doctor.`);
    return 0;
  }, { replay: false });
}

function cmdCatalogStatus(o) {
  return withCtx(o, (ctx) => {
    const c = catalogCounts(ctx.db);
    if (!c.version) { say('No catalog installed; run learnctl catalog build.'); return 1; }
    say(`catalog ${c.version}: reviewed cores ${c.reviewed_cores.length ? c.reviewed_cores.join(', ') : 'none (learnctl study refuses to start; --simulation runs)'}`);
    say(`items reviewed ${c.items_reviewed}/${c.items}`);
    say(`edges live ${c.edges_live}/${c.edges} (model-proposed edges stay inert until a review covers them)`);
    say(`templates reviewed ${c.templates_reviewed}/${c.templates}`);
    return 0;
  }, { readOnly: true });
}

// ------------------------------------------------------------------ core

function requireCore(o, cmd) {
  const id = o.flags.id;
  if (!id) throw new UsageError('--id CORE is required', cmd);
  let rec;
  try { rec = readCore(id); } catch (e) { throw new UsageError(e.message, cmd); }
  if (!rec) throw new Fail(`no core ${id}; learnctl core list shows the shipped cores`);
  return rec;
}

function printValidation(v) {
  for (const e of v.errors) warn(`ERROR ${e}`);
  for (const w of v.warnings) warn(`WARN ${w}`);
}

function cmdCoreList(o) {
  const cores = listCores();
  if (!cores.length) { say('No cores are shipped.'); return 0; }
  let applied = null;
  if (existsSync(homePaths(o.home).db)) {
    applied = withCtx(o, (ctx) => pj(ctx.db.prepare("SELECT value FROM settings WHERE key = 'core'").get()?.value, null), { readOnly: true });
  }
  const { db } = catalogDb();
  try {
    for (const r of cores) {
      const c = r.core;
      const mark = applied?.id === r.id ? (applied.sha256 === r.sha ? '  [in use]' : '  [in use; the file changed since, and the next start goes on with it if its review covers it]') : '';
      say(`${r.id}  ${c.title}`);
      say(`    ${c.skills.length} skills, ${c.items.length} items, ${(c.transfer_reserve || []).length} reserves, ${(c.templates || []).length} templates; sha256 ${r.sha.slice(0, 12)}…${mark}`);
      const rv = readReview(r.id);
      if (rv) {
        const st = reviewStatus(r, rv, rowsDigest(db, r, validateCore(db, c)));
        say(`    model review of ${rv.review.reviewed_on || '?'}: ${st.ok ? 'covers the current rows' : `does not cover the current rows (${st.problems.join('; ')})`}`);
      }
    }
  } finally {
    db.close();
  }
  return 0;
}

function cmdCoreShow(o) {
  const rec = requireCore(o, 'core show');
  const { db, version } = catalogDb();
  try {
    const v = validateCore(db, rec.core);
    const out = path.resolve(o.flags.out || `core-${rec.id}-review.md`);
    const digest = rowsDigest(db, rec, v);
    const rv = readReview(rec.id);
    const status = rv ? reviewStatus(rec, rv, digest) : null;
    writeFileSync(out, corePacket(db, rec, v, { catalogVersion: version, nowMs: o.now(), review: rv ? { rv, status } : null }) + '\n');
    printValidation(v);
    say(`Wrote the review packet for core ${rec.id} to ${out} (${v.errors.length} errors, ${v.warnings.length} warnings; rows digest ${digest.slice(0, 12)}…).`);
    if (status) say(status.ok ? `Its model review (${rv.review.reviewed_on}) covers these rows.` : `Its model review does not cover these rows: ${status.problems.join('; ')}.`);
    return v.errors.length ? 1 : 0;
  } finally {
    db.close();
  }
}

/** Record the settings of a core that differ from the recorded ones; returns their keys. */
function recordCore(ctx, rec, by) {
  const changed = [];
  for (const [key, value] of coreSettings(rec)) {
    const cur = ctx.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (!cur || cur.value !== JSON.stringify(value)) {
      ev(ctx, 'settings_changed', { key, value }, by);
      changed.push(key);
    }
  }
  return changed;
}

const chosenCore = (ctx) => pj(ctx.db.prepare("SELECT value FROM settings WHERE key = 'core'").get()?.value, null);

/**
 * Before learn mode or study starts: point the scheduler's file at this version; after an update, install the catalog that this version ships, and go on with the
 * new file of the chosen core when its review covers it. Any other core problem is left for coreProblem.
 * @returns {string[]} what to tell the learner
 */
function followRelease(ctx) {
  writeTick(ctx.home);
  // Started in one default home, the other one's entry would go on naming the version before an update. A start in a home
  // of its own, perhaps from a second copy of the plugin, leaves both alone.
  const homes = learnHomes({ ...ctx.env, LEARN_HOME: '' });
  if (homes.includes(path.resolve(ctx.home))) for (const h of homes) if (existsSync(path.join(h, TICK))) writeTick(h);
  const notes = [];
  if (catalogStatus(ctx.db)?.catalog_version !== readCatalog(CATALOG_DIR).version) {
    const { rebuildError } = installAndRebuild(ctx);
    if (rebuildError) notes.push(rebuildFailedText(rebuildError));
  }
  const core = chosenCore(ctx);
  const rec = core && readCore(core.id);
  if (!rec || rec.sha === core.sha256 || !catalogStatus(ctx.db).reviewed_cores.includes(core.id)) return notes;
  recordCore(ctx, rec, {});
  return [...notes, `the built-in core "${core.id}" (your problem set) has a new version, and your practice goes on with it`];
}

function cmdCoreUse(o) {
  const rec = requireCore(o, 'core use');
  const { db: shipped } = catalogDb();
  let v;
  try { v = validateCore(shipped, rec.core); } finally { shipped.close(); }
  printValidation(v);
  if (v.errors.length) throw new Fail(`core ${rec.id} has ${v.errors.length} error(s); fix the core file and run learnctl core show again`);
  return withCtx(o, (ctx) => {
    const changed = recordCore(ctx, rec, { actor: 'learner', capture: 'observed' });
    say(`Core ${rec.id} in use: ${rec.core.items.length} items, ${(rec.core.transfer_reserve || []).length} reserves, ${(rec.core.templates || []).length} templates; goal skills ${rec.core.skills.join(', ')}.`);
    say(`Settings${changed.length ? ` recorded: ${changed.join(', ')}` : ' unchanged'}.`);
    const problem = coreProblem(ctx.db);
    if (problem) warn(`${problem}: learnctl study refuses to start; --simulation runs.`);
    return 0;
  });
}

// ------------------------------------------------------------------ report

function cmdReport(o) {
  const f = o.flags;
  let sinceMs = null;
  if (f.since) {
    sinceMs = Date.parse(f.since);
    if (!Number.isFinite(sinceMs)) throw new UsageError(`--since ${f.since} is not a date (use YYYY-MM-DD)`, 'report');
  }
  const n = f.sample ? Number(f.sample) : 0;
  if (f.sample && !(Number.isInteger(n) && n > 0)) throw new UsageError('--sample N needs a positive integer', 'report');
  if (n && !f['sample-out']) throw new UsageError('--sample needs --sample-out DIR', 'report');
  return withCtx(o, (ctx) => {
    const simulation = isSimulationRecord(ctx.db);
    const all = simulation || Boolean(f['include-simulation']);
    const read = (db) => trialReport(db, { sinceMs, nowMs: ctx.now(), includeSimulation: all });
    const rep = all && !simulation && simulatedProblems(ctx.db) ? withReplay(ctx.db, { ...ctx, countSimulation: true }, read) : read(ctx.db);
    say(renderReport(rep));
    if (f.json) {
      writeFileSync(path.resolve(f.json), JSON.stringify(rep, null, 2) + '\n', { mode: 0o600 });
      say(`\nWrote ${path.resolve(f.json)}.`);
    }
    if (n) {
      const s = sampleTurns(ctx.db, { sinceMs, n, salt: getMeta(ctx.db, 'learner_uuid') || 'sample' });
      const dir = path.resolve(f['sample-out']);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(path.join(dir, 'turns.json'), JSON.stringify({ turns: s.turns }, null, 2) + '\n', { mode: 0o600 });
      writeFileSync(path.join(dir, 'key.json'), JSON.stringify({ key: s.key }, null, 2) + '\n', { mode: 0o600 });
      say(`Wrote ${s.turns.length} sampled tutor turns to ${path.join(dir, 'turns.json')} for labelling, and the detector's verdicts to ${path.join(dir, 'key.json')} (open the key only after labelling).`);
      if (s.missing) say(`${s.missing} session transcript(s) were not readable; their turns are not in the sample.`);
    }
    return 0;
  }, { readOnly: true });
}

// ------------------------------------------------------------------ study

/** Set up the simulation's own home as `learnctl init` does, with the mock judge. */
async function createSimulationHome(o) {
  if (!existsSync(MOCK_UPSTREAM)) throw new Fail(`simulation needs the mock judge at ${MOCK_UPSTREAM}, which this copy of the plugin does not include.`);
  const outer = sink;
  sink = [];
  try {
    await cmdInit({ ...o, command: 'init', flags: { upstream: MOCK_UPSTREAM } });
    useShippedCore(o, true);
  } finally { sink = outer; }
  const earlier = earlierSimulation(o);
  if (earlier) warn(`learnctl: ${earlier}.`);
}

/** Up to 0.3.0 simulated problems went into the real record. What to say of them when the simulation gets its own, or null. */
function earlierSimulation(o) {
  const real = realHomeOf(o.home, o.env);
  if (!real || !existsSync(homePaths(real).db)) return null;
  let db;
  try {
    db = openDb(homePaths(real).db, { readOnly: true });
    const n = simulatedProblems(db);
    return n ? `${n} simulated problem${n === 1 ? '' : 's'} of an earlier version stay${n === 1 ? 's' : ''} in ${real} and do${n === 1 ? 'es' : ''} not count; the simulation starts a new record` : null;
  } catch { return null; } finally { db?.close(); }
}

const otherKindOpen = (sim) => (sim ? 'a real session uses this learner home now. End it first, or give the simulation another home' : 'a simulation uses this learner home now. End it first');

const NO_CLAUDE = 'Cannot find the `claude` program, which learnctl study starts. Install Claude Code for the terminal (https://code.claude.com/docs/en/setup), or set LEARNCTL_CLAUDE_BIN to its full path.';

async function cmdStudy(o) {
  const sim = Boolean(o.flags.simulation);
  if (sim && realHomeOf(o.home, o.env)) {
    if (!existsSync(homePaths(o.home).db)) await createSimulationHome(o);
    warn(`Simulation keeps a record of its own, apart from your real one, in ${o.home}. To see it, add --home "${o.home}" to learnctl report, map or status.`);
  }
  const ctx = openHome(o);
  let launchId;
  let plan;
  try {
    const cfg = readConfig(ctx.paths);
    if (!cfg) throw new Fail(`${ctx.paths.config} missing; run learnctl init`);
    for (const n of followRelease(ctx)) warn(`learnctl: ${n}.`);
    const problem = sim ? null : coreProblem(ctx.db);
    if (problem) {
      throw new Fail(`Refusing to start: ${problem} (KNOWLEDGE §3.1, TRIAL.md).\nFor a Tier 0 simulation against the mock upstream (never study data): learnctl study --simulation`);
    }
    if (!sim) {
      const problem = pinnedUpstreamProblem(cfg);
      if (problem) throw new Fail(`Refusing to start: ${problem}`);
    }
    if (!claudeBin(o.env) && !o.flags['dry-run']) throw new Fail(NO_CLAUDE);
    const settled = settleRecord(ctx, sim);
    if (settled.busy) throw new Fail(`Refusing to start: ${otherKindOpen(sim)}.`);
    sayDropped(settled);

    launchId = uuid();
    const runDir = path.join(ctx.paths.run, launchId);
    const copy = path.join(runDir, 'plugin');
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    mkdirSync(ctx.paths.workspace, { recursive: true, mode: 0o700 });
    materializePlugin(PLUGIN_ROOT, copy);
    // The H6b judge is on unless config says leak_judge: false (it is the configuration Tier 0 measured).
    if (cfg.leak_judge !== false) enableJudgeHooks(copy);
    const copyReal = realpathSync(copy);
    const skillHash = treeHash(path.join(copyReal, 'skills'));
    const now = ctx.now();

    const oldSkill = getMeta(ctx.db, 'skill_version');
    if (oldSkill !== skillHash) {
      setMeta(ctx.db, 'skill_version', skillHash);
      ev(ctx, 'skill_version_changed', { old_hash: oldSkill, new_hash: skillHash, changed_files: [] });
    }
    ctx.db.prepare(`INSERT INTO launches (launch_id, created_ms, agent, model_id, plugin_version, skill_tree_hash, config_flags, plugin_root, expires_ms, simulation)
                    VALUES (?, ?, 'claude-code', ?, ?, ?, ?, ?, ?, ?)`)
      .run(launchId, now, o.flags.model || 'default', pluginVersion(PLUGIN_ROOT, VERSION), skillHash, JSON.stringify({}), copyReal,
        Math.round(now + ctx.params.launch_ttl_hours * 3600_000), sim ? 1 : 0);

    const home = path.resolve(o.home);
    const mcpPath = path.join(runDir, 'mcp.json');
    const settingsPath = path.join(runDir, 'settings.json');
    writeReadOnlyJson(mcpPath, mcpConfig({ copyRoot: copyReal, home, launchId, config: cfg, simulation: sim, baseEnv: o.env }));
    const defaults = learnHomes({ ...o.env, LEARN_HOME: '' });
    writeReadOnlyJson(settingsPath, learnerSettings(defaults.includes(home) ? defaults : home));
    plan = {
      launch_id: launchId,
      simulation: sim,
      command: [claudeBin(o.env) ?? 'claude', ...claudeArgs({ copyRoot: copyReal, mcpPath, settingsPath, model: o.flags.model })],
      cwd: ctx.paths.workspace,
      env: { LEARN_HOME: home, LEARN_LAUNCH_ID: launchId, LEETCODE_SITE: cfg.site || 'global' },
      plugin_root: copyReal,
      mcp_config: mcpPath,
      settings: settingsPath,
      expires_ms: Math.round(now + ctx.params.launch_ttl_hours * 3600_000),
    };
  } finally {
    ctx.close();
  }

  if (o.flags['dry-run']) {
    say(JSON.stringify(plan, null, 2));
    return 0;
  }

  if (sim) warn('Tier 0 simulation: mock upstream, unreviewed rows allowed; this session is never study data.');
  const [bin, ...args] = plan.command;
  const status = await new Promise((resolve) => {
    const onSig = () => {}; // the agent gets Ctrl-C; learnctl stays to finalize
    process.on('SIGINT', onSig);
    const env = claudeEnv(o.env, { home: plan.env.LEARN_HOME, launchId, site: plan.env.LEETCODE_SITE });
    const child = spawn(bin, args, { cwd: plan.cwd, env, stdio: 'inherit' });
    child.on('error', (e) => { process.off('SIGINT', onSig); warn(`learnctl: cannot start ${bin}: ${e.code || e.message}`); resolve(-1); });
    child.on('exit', (code) => { process.off('SIGINT', onSig); resolve(code ?? 1); });
  });

  return withCtx(o, async (ctx) => {
    ctx.db.prepare('UPDATE launches SET closed_ms = ? WHERE launch_id = ? AND closed_ms IS NULL').run(ctx.now(), launchId);
    const sid = ctx.db.prepare('SELECT session_id FROM launches WHERE launch_id = ?').get(launchId)?.session_id;
    const done = [];
    if (sid) done.push(await finalizeOne(ctx, sid, { reason: 'launch_exited' }));
    for (const s of sweepTargets(ctx.db, ctx.now())) done.push(await finalizeOne(ctx, s, { reason: 'swept' }));
    const closed = done.reduce((n, d) => n + d.closed.length, 0);
    say(`learnctl: launch ${launchId} closed; ${sid ? 'session finalized' : 'no session was bound'}${closed ? `; ${closed} open episode(s) closed` : ''}.`);
    return status === -1 ? 1 : 0;
  });
}

// ------------------------------------------------------------------ learn start|stop (in-session learn mode)

const AGAIN = `start a new session and type ${LEARN_COMMAND}`;
const OPTIONS = 'the plugin\'s options (run /plugin, open leetcode-learn on the Installed tab, choose Configure options)';
/** What to do when no LeetCode server is there. */
const installText = (problem) => `${problem ?? 'learn mode needs a LeetCode server on this computer, and there is none yet'}. Run this in a terminal, then ${AGAIN}:\n  ${INSTALL_SERVER}\nTo try learn mode without LeetCode, turn on "Simulation" in ${OPTIONS}. A server in another folder is set there too.`;

/** Apply the first shipped core whose model review covers its packet; returns its id, or null. */
/** Choose a shipped core on first activation: the first one its review covers (any shipped core in simulation). */
function useShippedCore(o, sim) {
  const ctx = makeCtx({ home: o.home, now: o.now });
  let id;
  try {
    const reviewed = catalogStatus(ctx.db)?.reviewed_cores || [];
    id = reviewed[0] ?? (sim ? listCores()[0]?.id : null);
  } finally { ctx.close(); }
  if (!id) return null;
  try {
    return cmdCoreUse({ ...o, command: 'core use', flags: { id } }) === 0 ? id : null;
  } catch (e) {
    if (!(e instanceof Fail) && !(e instanceof UsageError)) throw e;
    return null;
  }
}

/** The work of `learn start`; refusals are results, not exceptions. */
async function learnStart(o) {
  const f = o.flags;
  if (!f.session) throw new UsageError('--session ID is required', 'learn start');
  const sid = String(f.session);
  const sim = Boolean(f.simulation);
  const pluginRoot = realpathSync(path.resolve(f['plugin-root'] || PLUGIN_ROOT));
  const home = path.resolve(o.home);
  const paths = homePaths(home);
  const refuse = (code, reason) => ({ ok: false, code, reason });
  const notes = [];
  if (f.premium && f['no-premium']) throw new UsageError('--premium and --no-premium exclude each other', 'learn start');

  // Already on in this session (the learner typed the command twice): nothing to do.
  if (existsSync(paths.db)) {
    const ctx = makeCtx({ home, now: o.now });
    try {
      const open = ctx.db.prepare(`SELECT * FROM launches WHERE mode = 'in_session' AND session_id = ? AND closed_ms IS NULL AND expires_ms > ?
                                   ORDER BY created_ms DESC LIMIT 1`).get(sid, ctx.now());
      if (open && !endedByUpdate(ctx.db, sid, { pluginRoot, now: ctx.now() })) return { ok: true, already: true, launch_id: open.launch_id, simulation: Boolean(open.simulation), notes, home };
    } finally { ctx.close(); }
  }

  // The fresh-session rule: nothing Claude said earlier in this session may carry answers into learn mode.
  if (transcriptHasAssistantTurns(f.transcript)) {
    return refuse('not_fresh', `learn mode starts only in a fresh session, before Claude has replied, so that nothing said or written earlier (for example code) can carry answers in. Start a new session or type /clear, then type ${LEARN_COMMAND} as your first message.`);
  }

  // Configuration: the upstream entry (or the mock in simulation).
  let upstream;
  if (sim) {
    upstream = MOCK_UPSTREAM;
    if (!existsSync(upstream)) return refuse('no_mock', `simulation needs the mock judge at ${upstream}, which this copy of the plugin does not include.`);
  } else {
    const installed = f.upstream ? { entry: path.resolve(f.upstream) } : installedServer();
    if (!installed.entry) return refuse('not_configured', installText(installed.problem));
    upstream = installed.entry;
    if (!existsSync(upstream)) return refuse('not_configured', `the configured upstream entry ${upstream} does not exist. Correct "Upstream LeetCode MCP server" in ${OPTIONS}, or empty it and run in a terminal: ${INSTALL_SERVER}\nThen ${AGAIN}.`);
  }

  // First run (or changed options): what learnctl init does, with the plugin's options.
  let cfg;
  try { cfg = readConfig(paths); } catch { return refuse('bad_config', `${paths.config} is not valid JSON; fix or remove it`); }
  const firstRun = !existsSync(paths.db) || !cfg;
  const want = { site: f.site ?? cfg?.site ?? 'global', lang: f.lang ?? cfg?.lang ?? 'python3', premium: f.premium ? true : f['no-premium'] ? false : Boolean(cfg?.premium) };
  let runInit = firstRun;
  if (!firstRun && !sim) {
    const entryChanged = cfg.upstream_entry !== upstream;
    const optsChanged = want.site !== cfg.site || want.lang !== cfg.lang || want.premium !== Boolean(cfg.premium);
    if (!entryChanged) {
      // The same entry is never silently re-pinned: a changed tree is refused, as learnctl study refuses it.
      const problem = pinnedUpstreamProblem(cfg);
      if (problem) return refuse('upstream_pin', `refusing to start: ${problem}`);
    }
    runInit = entryChanged || optsChanged;
    if (entryChanged) notes.push(`pinned the upstream entry ${f.upstream ? 'from the plugin options' : 'installed in your home folder'}: ${upstream}`);
  }
  if (runInit) {
    try {
      await cmdInit({ ...o, command: 'init', flags: { upstream, site: want.site, lang: want.lang, [want.premium ? 'premium' : 'no-premium']: true } });
    } catch (e) {
      if (e instanceof Fail || e instanceof UsageError) return refuse('init_failed', e.message);
      throw e;
    }
    if (firstRun) {
      const own = sim && realHomeOf(home, o.env);
      notes.push(`created the ${own ? "simulation's " : ''}learner home at ${home} (state.db, catalog, config)`);
      const earlier = own && earlierSimulation(o);
      if (earlier) notes.push(earlier);
    }
  }
  if (!sim) {
    const problem = pinnedUpstreamProblem(readConfig(paths));
    if (problem) return refuse('upstream_pin', `refusing to start: ${problem}`);
  }

  // Outside simulation the chosen core must be covered by its model review. First activation chooses a shipped core.
  {
    const ctx = makeCtx({ home, now: o.now });
    let core;
    try {
      notes.push(...followRelease(ctx));
      core = chosenCore(ctx);
    } finally { ctx.close(); }
    if (!core) {
      const id = useShippedCore(o, sim);
      if (id) notes.push(`chose the built-in core "${id}" (the problem set and its approaches, checked by models and automated tests; learnctl core list shows it)`);
    }
  }
  if (!sim) {
    const ctx = makeCtx({ home, now: o.now });
    let problem;
    try { problem = coreProblem(ctx.db); } finally { ctx.close(); }
    if (problem) return refuse('unreviewed', `refusing to start: ${problem} (or turn on the Simulation option to try the plugin).`);
  }

  return withCtx(o, async (ctx) => {
    const now = ctx.now();
    // Sessions that ended without SessionEnd: close their episodes first (finalize --sweep).
    const openEpisode = () => ctx.db.prepare('SELECT * FROM v_open_episode').get();
    const left = openEpisode();
    const me = hostProcess(o.env);
    if (left && left.session_id !== sid) closeEndedLaunches(ctx, { sessionId: left.session_id, me });
    for (const s of sweepTargets(ctx.db, now)) if (s !== sid) await finalizeOne(ctx, s, { reason: 'swept' });
    const open = openEpisode();
    if (left && !open) notes.push('closed the problem that an earlier session left open; the code you wrote is still in the workspace');
    if (open && open.session_id !== sid) {
      const live = ctx.db.prepare('SELECT 1 FROM launches WHERE session_id = ? AND closed_ms IS NULL AND expires_ms > ?').get(open.session_id, now);
      return refuse('busy', live
        ? 'another session is in learn mode with an open problem. Finish or park it there (or end that session), then start learn mode here. '
          + `If it is no longer running, open it with \`claude --resume ${open.session_id}\`, leave it, and try again.`
        : `an episode of an earlier session (${open.session_id}) is still open. Close it with: learnctl finalize --session ${open.session_id}`);
    }

    const settled = settleRecord(ctx, sim, { me });
    if (settled.busy) return refuse('busy', `${otherKindOpen(sim)}, then start learn mode here.`);
    if (settled.dropped) notes.push(droppedText(settled.dropped));

    const skillHash = treeHash(path.join(pluginRoot, 'skills'));
    const oldSkill = getMeta(ctx.db, 'skill_version');
    if (oldSkill !== skillHash) {
      setMeta(ctx.db, 'skill_version', skillHash);
      ev(ctx, 'skill_version_changed', { old_hash: oldSkill, new_hash: skillHash, changed_files: [] });
    }
    ctx.db.prepare("UPDATE launches SET closed_ms = ? WHERE mode = 'in_session' AND session_id = ? AND closed_ms IS NULL").run(now, sid); // of an earlier version
    const launchId = uuid();
    const expires = Math.round(now + ctx.params.launch_ttl_hours * 3600_000);
    ctx.db.prepare(`INSERT INTO launches (launch_id, created_ms, agent, model_id, plugin_version, skill_tree_hash, config_flags, plugin_root, expires_ms, simulation, mode, session_id)
                    VALUES (?, ?, 'claude-code', ?, ?, ?, ?, ?, ?, ?, 'in_session', ?)`)
      .run(launchId, now, f.model || 'default', pluginVersion(pluginRoot, VERSION), skillHash, JSON.stringify({}), pluginRoot, expires, sim ? 1 : 0, sid);
    recordProcess(ctx.db, launchId, o.env, { process: me ?? undefined });
    ev(ctx, 'session_started', {
      agent: 'claude-code', plugin_version: VERSION, launch_id: launchId, source: 'learn_command', model: f.model ?? null,
      transcript_path: f.transcript ?? null, enforcement: 'hooks', rebound: false, mode: 'in_session',
    }, { session_id: sid });
    const integrity = checkSkills(path.join(pluginRoot, 'skills'));
    if (!integrity.ok) {
      ev(ctx, 'protocol_drift', { mismatches: integrity.mismatches.slice(0, 20) }, { session_id: sid });
      notes.push('protected skill text differs from the shipped version; this session is excluded from study data');
    }
    const upgraded = pj(getMeta(ctx.db, UPGRADED));
    if (upgraded) {
      notes.push(upgradedText(upgraded));
      ctx.db.prepare('DELETE FROM meta WHERE key = ?').run(UPGRADED);
    }
    const failed = rebuildFailure(ctx.db);
    if (failed && !failed.told) {
      notes.push(`${failureText(failed)}; learnctl doctor says what to do`);
      markFailureTold(ctx.db);
    }
    const core = pj(ctx.db.prepare("SELECT value FROM settings WHERE key = 'core'").get()?.value, null);
    mkdirSync(ctx.paths.workspace, { recursive: true, mode: 0o700 });
    return { ok: true, launch_id: launchId, simulation: sim, first_run: firstRun, notes, home, workspace: ctx.paths.workspace, expires_ms: expires };
  });
}

/** Print a learn result: one JSON line with --json, else short text. */
async function runLearn(o, fn) {
  const json = Boolean(o.flags.json);
  const lines = [];
  const prev = sink;
  if (json) sink = lines;
  let r;
  try {
    r = await fn(o);
  } catch (e) {
    if (!json) throw e;
    r = { ok: false, code: e instanceof UsageError ? 'usage' : 'error', reason: e.message };
  } finally {
    sink = prev;
  }
  if (json) process.stdout.write(JSON.stringify(r) + '\n');
  else if (r.ok) {
    say(r.stopped === undefined ? `learn mode on in session ${o.flags.session} (launch ${r.launch_id}${r.already ? ', already on' : ''})` : r.stopped ? `learn mode stopped; ${r.closed_episodes} episode(s) closed` : 'learn mode was not on in that session');
    for (const n of r.notes || []) say(`  ${n}`);
  } else warn(`learnctl learn: ${r.reason}`);
  return r.ok ? 0 : 1;
}

async function learnStop(o) {
  if (!o.flags.session) throw new UsageError('--session ID is required', 'learn stop');
  const sid = String(o.flags.session);
  if (!existsSync(homePaths(o.home).db)) return { ok: true, stopped: false };
  return withCtx(o, async (ctx) => {
    const open = ctx.db.prepare(`SELECT launch_id FROM launches WHERE mode = 'in_session' AND session_id = ? AND closed_ms IS NULL`).all(sid);
    if (!open.length && !ctx.upgraded?.sessions.includes(sid)) return { ok: true, stopped: false };
    for (const l of open) ctx.db.prepare('UPDATE launches SET closed_ms = ? WHERE launch_id = ? AND closed_ms IS NULL').run(ctx.now(), l.launch_id);
    const r = await finalizeOne(ctx, sid, { reason: 'learn_stop' });
    return { ok: true, stopped: true, launch_ids: open.map((l) => l.launch_id), closed_episodes: r.closed.length };
  });
}

// ------------------------------------------------------------------ finalize, due, map

async function cmdFinalize(o) {
  if (o.flags.session && o.flags.sweep) throw new UsageError('--session and --sweep exclude each other', 'finalize');
  return withCtx(o, async (ctx) => {
    if (o.flags.session) {
      if (!sessionKnown(ctx.db, o.flags.session)) throw new Fail(`unknown session ${o.flags.session}`);
      const r = await finalizeOne(ctx, o.flags.session);
      say(`session ${r.session_id}: ${r.closed.length} episode(s) closed${r.ended_written ? '; session_ended recorded' : ''}${!r.closed.length && !r.ended_written ? ' (already final)' : ''}.`);
      return 0;
    }
    closeEndedLaunches(ctx);
    const targets = sweepTargets(ctx.db, ctx.now());
    let closed = 0;
    for (const s of targets) closed += (await finalizeOne(ctx, s, { reason: 'swept' })).closed.length;
    say(targets.length ? `swept ${targets.length} session(s); ${closed} episode(s) closed.` : 'nothing to finalize.');
    return 0;
  });
}

function cmdDue(o) {
  return withCtx(o, (ctx) => {
    const counts = dueCounts(ctx.db, ctx.now(), ctx);
    const simulation = isSimulationRecord(ctx.db);
    if (simulation) say(SIMULATION_RECORD);
    say(dueLine(counts));
    if (o.flags.notify) {
      const r = simulation ? { sent: false, reason: 'a simulation is never announced' } : notify(ctx.paths, counts, ctx.now(), o.env);
      say(r.sent ? `notification sent (${r.reason}).` : `no notification: ${r.reason}.`);
    }
    return 0;
  });
}

function cmdMap(o) {
  return withCtx(o, (ctx) => {
    const { db } = ctx;
    const now = ctx.now();
    const probe = db.prepare(`SELECT 1 FROM plan_items p JOIN launches l ON l.session_id = p.session_id
                              WHERE l.closed_ms IS NULL AND l.expires_ms > ? AND p.mode = 'transfer' AND p.started_episode_id IS NULL AND p.superseded = 0 LIMIT 1`).get(now);
    if (probe) throw new Fail('The running session has a transfer probe planned; open the map after it (the map would label it).');
    const open = db.prepare('SELECT * FROM v_open_episode').get() || null;
    const masked = open && (MASKED_MODES.has(open.mode) || open.format === 'check') && open.slug ? itemNodes(db, open.slug) : new Set();
    if (open && open.format === 'check' && open.template_id) for (const n of templateById(db, open.template_id)?.nodes || []) masked.add(n);
    const prev = lastInRecord(db, 'map_viewed');
    const simulation = isSimulationRecord(db);
    const dueChecks = dueCounts(db, now, ctx).checks;
    const html = renderHtmlMap(db, { maskedNodes: masked, previousLevels: prev ? pj(prev.payload, {}).snapshot : undefined, dueChecks, nowMs: now, notice: simulation ? SIMULATION_RECORD : null });
    const file = o.flags.out ? path.resolve(o.flags.out) : path.join(ctx.paths.map, 'index.html');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
    ev(ctx, 'map_viewed', { view: 'html', after_self_assessment: false, nodes_shown_hash: sha256(html), snapshot: mapSnapshot(db) }, { actor: 'learner', capture: 'observed' });
    say(file);
    if (simulation) say(SIMULATION_RECORD);
    return 0;
  });
}

// ------------------------------------------------------------------ doctor, maintenance, status

function cmdDoctor(o) {
  const r = doctor({ home: o.home, env: o.env, now: o.now });
  for (const l of r.lines) say(`${l.level.padEnd(4)}  ${l.name}: ${l.evidence}`);
  const n = (lv) => r.lines.filter((l) => l.level === lv).length;
  say(`${n('PASS')} pass, ${n('WARN')} warn, ${n('FAIL')} fail`);
  return r.failed ? 1 : 0;
}

function cmdRebuild(o) {
  return withCtx(o, (ctx) => {
    try {
      rebuild(ctx.db, ctx);
    } catch (e) {
      throw new Fail(`learnctl rebuild: the log could not be replayed: ${e.message}\nNothing was changed: the records stay as they were. Update the plugin or report this message, and keep the learner home.`);
    }
    const n = ctx.db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
    say(`rebuilt projections from ${n} events; checksum ${derivedChecksum(ctx.db)}`);
    return 0;
  }, { replay: false });
}

function cmdVerify(o) {
  return withCtx(o, (ctx) => {
    const other = otherVersion(ctx.db);
    if (other?.failed) { say(`verify: ${other.text}.`); return 1; }
    const r = replayDiff(ctx.db, ctx);
    if (r.ok) say(`verify: OK (${r.events} events; checksum ${r.live})`);
    else if (other) { say(`verify: ${other.text}.`); return 0; }
    else say(`verify: MISMATCH live ${r.live} != replay ${r.replay} over ${r.events} events (a projector bug; learnctl rebuild resets the live projections)`);
    return r.ok ? 0 : 1;
  }, { readOnly: true });
}

function cmdBackup(o) {
  return withCtx(o, (ctx) => {
    const r = backup(ctx.db, ctx.paths, ctx.now());
    say(`backup: ${r.file}${r.removed.length ? ` (removed ${r.removed.length} old)` : ''}`);
    return 0;
  });
}

async function cmdTick(o) {
  let rc = 0;
  rc = Math.max(rc, cmdDue({ ...o, flags: { notify: true } }));
  rc = Math.max(rc, await cmdFinalize({ ...o, flags: { sweep: true } }));
  const paths = homePaths(o.home);
  const newest = listBackups(paths).map((b) => b.mtimeMs).sort((a, b) => b - a)[0];
  if (newest === undefined || o.now() - newest >= WEEK_MS) rc = Math.max(rc, cmdBackup(o));
  else say('backup: newest is less than 7 days old.');
  return rc;
}

function cmdStatus(o) {
  return withCtx(o, (ctx) => {
    const { db } = ctx;
    if (isSimulationRecord(db)) say(SIMULATION_RECORD);
    const elsewhere = !o.flags.home && elsewhereText(o.env);
    if (elsewhere) say(`Note: ${elsewhere}.`);
    const skills = db.prepare(`SELECT name, level, fragile FROM v_learner_summary WHERE level IS NOT NULL AND level != 'unseen'`).all();
    const order = ['transferable', 'retained', 'learned', 'acquiring'];
    if (!skills.length) say('Skills: no evidence yet.');
    else {
      say('Skills (from judged solves only):');
      for (const lv of order) {
        const s = skills.filter((x) => x.level === lv);
        if (s.length) say(`  ${lv}: ${s.map((x) => x.name + (x.fragile ? ' (fragile)' : '')).join(', ')}`);
      }
    }
    const nodes = db.prepare(`SELECT level, COUNT(*) AS n FROM kc_state WHERE level != 'unseen' GROUP BY level`).all();
    if (nodes.length) say(`Map nodes: ${nodes.map((r) => `${r.level} ${r.n}`).join(', ')}`);
    say(dueLine(dueCounts(db, ctx.now(), ctx)));
    const c = catalogStatus(db);
    say(`Catalog: ${c ? `${c.catalog_version}, reviewed cores: ${c.reviewed_cores.join(', ') || 'none'}` : 'not installed'}`);
    return 0;
  }, { readOnly: true });
}

function cmdSkillsStatus(o) {
  const roots = [['plugin', SKILLS_DIR]];
  let older = null;
  const p = homePaths(o.home);
  if (existsSync(p.db)) {
    withCtx(o, (ctx) => {
      const l = ctx.db.prepare('SELECT plugin_root, plugin_version FROM launches ORDER BY created_ms DESC LIMIT 1').get();
      if (l && l.plugin_version !== pluginVersion()) older = l.plugin_version;
      else if (l && existsSync(path.join(l.plugin_root, 'skills'))) roots.push(['newest launch copy', path.join(l.plugin_root, 'skills')]);
    }, { readOnly: true });
  }
  let ok = true;
  for (const [label, dir] of roots) {
    const r = checkSkills(dir);
    ok = ok && r.ok;
    say(`${r.ok ? 'OK  ' : 'DRIFT'} ${label}: ${r.checked} protected blocks checked${r.ok ? '' : `; ${r.mismatches.join('; ')}`} (${dir})`);
  }
  if (older) say(`NOTE  the last session used leetcode-learn ${older}, and this is ${pluginVersion()}: its skills are not compared. The next session uses the skills of this version.`);
  return ok ? 0 : 1;
}

function notInV1(o) {
  say(`learnctl ${o.command}: not in v1. The governed self-update, export and purge paths are designed (DESIGN.md §3.6, §3.7) but not implemented yet.`);
  return 0;
}

const HANDLERS = {
  init: cmdInit,
  'auth set': cmdAuthSet,
  'auth refresh': cmdAuthRefresh,
  'auth check': cmdAuthCheck,
  'catalog build': cmdCatalogBuild,
  'catalog status': cmdCatalogStatus,
  'core list': cmdCoreList,
  'core show': cmdCoreShow,
  'core use': cmdCoreUse,
  report: cmdReport,
  study: cmdStudy,
  'learn start': (o) => runLearn(o, learnStart),
  'learn stop': (o) => runLearn(o, learnStop),
  finalize: cmdFinalize,
  due: cmdDue,
  map: cmdMap,
  doctor: cmdDoctor,
  rebuild: cmdRebuild,
  verify: cmdVerify,
  backup: cmdBackup,
  tick: cmdTick,
  status: cmdStatus,
  'skills status': cmdSkillsStatus,
};

// ------------------------------------------------------------------ main

/** Commands that show a record. In the default real home they first take simulated problems of 0.3.0 and before out of it. */
const SHOWS = new Set(['report', 'map', 'status', 'due']);

/** --home, else $LEARN_HOME, else the default home: the simulation's own when the command or the option asks for one. A sign-in is always real. */
function chooseHome({ command, flags }, env) {
  if (flags.home) return { home: path.resolve(flags.home) };
  const simulation = 'simulation' in COMMANDS[command].flags ? Boolean(flags.simulation) : !command.startsWith('auth ') && simulationOn(env);
  return { home: learnHome(env, { simulation }), settle: !simulation && !env.LEARN_HOME && SHOWS.has(command) };
}

async function main(argv, env) {
  let p;
  try {
    p = parse(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      warn(`learnctl: ${e.message}`);
      warn(e.command ? commandHelp(e.command) : topHelp());
      return 2;
    }
    throw e;
  }
  if (!p.command) { say(topHelp()); return 0; }
  if (p.help) { say(commandHelp(p.command)); return 0; }
  const o = { command: p.command, flags: p.flags, env, now: clock(env), ...chooseHome(p, env) };
  if (COMMANDS[p.command].notInV1) return notInV1(o);
  try {
    return await HANDLERS[p.command](o);
  } catch (e) {
    if (e instanceof UsageError) {
      warn(`learnctl: ${e.message}`);
      warn(commandHelp(e.command || p.command));
      return 2;
    }
    if (e instanceof Fail) { warn(e.message); return 1; }
    warn(`learnctl ${p.command}: ${e.message}`);
    if (env.LEARNCTL_DEBUG) warn(e.stack);
    return 1;
  }
}

main(process.argv.slice(2), process.env).then((code) => { process.exitCode = code; }, (e) => {
  warn(`learnctl: ${e.message}`);
  process.exitCode = 1;
});
