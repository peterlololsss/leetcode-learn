// `learnctl study` building blocks: the immutable per-launch plugin copy, the per-launch mcp.json
// (the only place the tutor is registered; IMPLEMENTATION §1) and settings.json, and the command line.
import { readdirSync, lstatSync, mkdirSync, copyFileSync, chmodSync, writeFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT } from '../paths.js';

/** Top-level entries of the plugin root that never go into a launch copy. */
const SKIP_TOP = new Set(['test', 'upstream', 'node_modules']);

/** The learner-session settings template, shipped inside the plugin. */
export const SETTINGS_TEMPLATE_PATH = path.join(PLUGIN_ROOT, 'dist', 'learner-session-settings.json');

/** Built-in copy of the template, used when the plugin is installed without the harness directory. */
const SETTINGS_TEMPLATE_FALLBACK = {
  permissions: {
    deny: [
      'Read(//ABS_LEARN_HOME/state.db*)',
      'Read(//ABS_LEARN_HOME/run/**)',
      'Read(//ABS_LEARN_HOME/backups/**)',
      'Read(//ABS_LEARN_HOME/logs/**)',
      'Read(//ABS_LEARN_HOME/map/**)',
      'mcp__leetcode__*',
      'mcp__LeetCode__*',
    ],
    ask: [
      'mcp__tutor__submit',
      'mcp__tutor__reveal',
      'mcp__plugin_leetcode-learn_tutor__submit',
      'mcp__plugin_leetcode-learn_tutor__reveal',
    ],
  },
  disableAllHooks: false,
};

/**
 * Copy the plugin root into `dest` as plain files: skips test/, upstream/, node_modules/, every dotfile
 * except .claude-plugin (so the plugin's own .mcp.json, the in-session tutor, stays out), and every symlink
 * (--plugin-dir rejects links that leave the root). The copy's plugin.json loses its userConfig: the options
 * configure in-session learn mode only, and an isolated launch takes its settings from config.json. Files are
 * made read-only. @returns {{files: number}}
 */
export function materializePlugin(src, dest) {
  let files = 0;
  const walk = (from, to, depth) => {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from).sort()) {
      if (depth === 0 && SKIP_TOP.has(name)) continue;
      if (name.startsWith('.') && name !== '.claude-plugin') continue;
      const p = path.join(from, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p, path.join(to, name), depth + 1);
      else if (st.isFile()) {
        const q = path.join(to, name);
        if (depth === 1 && name === 'plugin.json' && path.basename(from) === '.claude-plugin') {
          const manifest = JSON.parse(readFileSync(p, 'utf8'));
          delete manifest.userConfig;
          writeFileSync(q, JSON.stringify(manifest, null, 2) + '\n');
        } else copyFileSync(p, q);
        chmodSync(q, (st.mode & 0o111) ? 0o555 : 0o444);
        files++;
      }
    }
  };
  walk(src, dest, 0);
  return { files };
}

/**
 * Merge the optional H6b judge hook (dist/optional-judge.hooks.json) into a launch copy's hooks.json.
 * Called before the copy is used; the file is made read-only again.
 */
export function enableJudgeHooks(copyRoot) {
  const file = path.join(copyRoot, 'hooks', 'hooks.json');
  const extra = JSON.parse(readFileSync(path.join(copyRoot, 'dist', 'optional-judge.hooks.json'), 'utf8'));
  const hooks = JSON.parse(readFileSync(file, 'utf8'));
  for (const [event, list] of Object.entries(extra.hooks)) hooks.hooks[event] = [...(hooks.hooks[event] || []), ...list];
  chmodSync(file, 0o644);
  writeFileSync(file, JSON.stringify(hooks, null, 2) + '\n');
  chmodSync(file, 0o444);
}

/** Write a JSON file and make it read-only. */
export function writeReadOnlyJson(file, obj) {
  writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  chmodSync(file, 0o444);
}

/**
 * The per-launch MCP config: only `tutor`, run from the copy, with the env tutor.js reads (plus LEARNCTL_PYTHON
 * from `baseEnv` when set).
 * In simulation the upstream is the mock from the source plugin root and nothing is hash-pinned.
 */
export function mcpConfig({ copyRoot, home, launchId, config, simulation, sourceRoot = PLUGIN_ROOT, baseEnv = process.env }) {
  const env = {
    LEARN_HOME: home,
    LEARN_LAUNCH_ID: launchId,
    LEETCODE_SITE: config.site || 'global',
    LEARNER_LANG: config.lang || 'python3',
    LEETCODE_PREMIUM: config.premium ? 'true' : 'false',
  };
  // The feature extractor's interpreter (attribution.js findPython). claudeEnv strips LEARNCTL_* from the
  // agent's environment, so it reaches the tutor only through here.
  if (baseEnv.LEARNCTL_PYTHON) env.LEARNCTL_PYTHON = baseEnv.LEARNCTL_PYTHON;
  if (simulation) {
    env.TUTOR_UPSTREAM_ENTRY = path.join(sourceRoot, 'test', 'mock', 'leetcode-mock.js');
  } else {
    env.TUTOR_UPSTREAM_ENTRY = config.upstream_entry;
    env.TUTOR_UPSTREAM_SHA256 = config.upstream_sha256;
  }
  return {
    mcpServers: {
      tutor: { type: 'stdio', command: process.execPath, args: [path.join(copyRoot, 'dist', 'tutor.js'), 'serve'], env },
    },
  };
}

/** The settings template, from the harness directory when present, else the built-in copy. */
export function settingsTemplate() {
  if (existsSync(SETTINGS_TEMPLATE_PATH)) return JSON.parse(readFileSync(SETTINGS_TEMPLATE_PATH, 'utf8'));
  return structuredClone(SETTINGS_TEMPLATE_FALLBACK);
}

/**
 * Substitute the absolute home into the template. Claude Code permission rules do not expand env vars,
 * and `//path` means an absolute path, so `//ABS_LEARN_HOME` becomes `//` + the home without its leading
 * slash. When the home's real path differs (a symlinked home, /var vs /private/var on macOS), each deny
 * rule is emitted for both spellings. On Windows Claude Code matches `C:\Users\a` as `/c/Users/a`. `homes`: one home, or
 * all whose state the session must not read.
 */
export function learnerSettings(homes, template = settingsTemplate()) {
  const spellings = [...new Set([].concat(homes).flatMap((home) => [path.resolve(home), real(home)]))]
    .map((h) => (process.platform === 'win32' ? h.replace(/^([A-Za-z]):/, (_, d) => d.toLowerCase()).replaceAll('\\', '/') : h))
    .map((h) => h.replace(/^\/+/, '').replace(/\/+$/, ''));
  const sub = (rule) => (rule.includes('//ABS_LEARN_HOME')
    ? spellings.map((h) => rule.split('//ABS_LEARN_HOME').join('//' + h))
    : [rule]);
  const out = structuredClone(template);
  const perms = out.permissions || {};
  for (const k of Object.keys(perms)) {
    if (Array.isArray(perms[k])) perms[k] = [...new Set(perms[k].flatMap((r) => (typeof r === 'string' ? sub(r) : [r])))];
  }
  const text = JSON.stringify(out);
  if (text.includes('ABS_LEARN_HOME')) throw new Error('settings template has an ABS_LEARN_HOME placeholder that is not of the form //ABS_LEARN_HOME');
  return out;
}

const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };

/** argv for the claude launch (without the executable). */
export function claudeArgs({ copyRoot, mcpPath, settingsPath, model }) {
  // --setting-sources local: from the learner workspace this loads no user or project settings, so the
  // user's own plugins, skills, hooks and memory never run in a learner session (they could inject past
  // solutions). --plugin-dir and --settings still apply.
  // Skill is in --tools because the protocol lives in the plugin's skills: without it the agent cannot load
  // them (a headless check found it reading the disk for them instead). It grants no tool, only skill text.
  const a = ['--plugin-dir', copyRoot, '--strict-mcp-config', '--mcp-config', mcpPath, '--tools', 'Read,Glob,Grep,Skill', '--settings', settingsPath,
    '--setting-sources', 'local'];
  if (model) a.push('--model', model);
  return a;
}

/**
 * The environment for claude: caller settings plus the launch and tutor site, minus any cookie. Without CLAUDE_PLUGIN_*
 * too: started from a shell inside Claude Code they can be another plugin's, and Claude Code sets this plugin's itself.
 */
export function claudeEnv(base, { home, launchId, site }) {
  const env = { ...base, LEARN_HOME: home, LEARN_LAUNCH_ID: launchId, LEETCODE_SITE: site };
  delete env.LEETCODE_SESSION;
  for (const k of Object.keys(env)) if (/^(LEARNCTL_|CLAUDE_PLUGIN_)/i.test(k)) delete env[k];
  return env;
}
