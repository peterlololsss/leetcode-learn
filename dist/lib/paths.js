// File layout of the plugin and of $LEARN_HOME.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The plugin root this code runs from (…/leetcode-learn). */
export const PLUGIN_ROOT = path.resolve(here, '..', '..');

export const SCHEMA_PATH = path.join(PLUGIN_ROOT, 'server', 'schema.sql');
export const CATALOG_DIR = path.join(PLUGIN_ROOT, 'catalog');
export const FEATURES_SCRIPT = path.join(PLUGIN_ROOT, 'dist', 'attrib', 'features.py');
export const SKILLS_DIR = path.join(PLUGIN_ROOT, 'skills');
export const PROTECTED_BLOCKS = path.join(PLUGIN_ROOT, 'dist', 'protected-blocks.json');

/** The plugin version from .claude-plugin/plugin.json. */
export function pluginVersion(root = PLUGIN_ROOT, fallback = '0.0.0') {
  try {
    return JSON.parse(readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version || fallback;
  } catch {
    return fallback;
  }
}

/** The mock LeetCode upstream used by Tier 0 simulation. */
export const MOCK_UPSTREAM = path.join(PLUGIN_ROOT, 'test', 'mock', 'leetcode-mock.js');

/**
 * The learner home: $LEARN_HOME when set; else, inside an installed plugin's processes (hooks, the tutor,
 * and learnctl run by the plugin's skills), the plugin's persistent data directory ($CLAUDE_PLUGIN_DATA);
 * else ~/.leetcode-learn.
 */
export function learnHome(env = process.env) {
  return path.resolve(env.LEARN_HOME || env.CLAUDE_PLUGIN_DATA || path.join(os.homedir(), '.leetcode-learn'));
}

/** Every path under $LEARN_HOME. */
export function homePaths(home) {
  return {
    home,
    db: path.join(home, 'state.db'),
    workspace: path.join(home, 'workspace'),
    run: path.join(home, 'run'),
    backups: path.join(home, 'backups'),
    logs: path.join(home, 'logs'),
    map: path.join(home, 'map'),
    params: path.join(home, 'params.json'),
    config: path.join(home, 'config.json'),
  };
}

/** The learner's workspace directory for an episode (named by episode id, never by slug). */
export function episodeDir(home, episodeId) {
  return path.join(home, 'workspace', episodeId);
}

/** File extension for a LeetCode language slug. */
export function langExt(lang) {
  return ({ python3: 'py', python: 'py', cpp: 'cpp', java: 'java', javascript: 'js', typescript: 'ts', golang: 'go', rust: 'rs', c: 'c', csharp: 'cs', kotlin: 'kt', swift: 'swift' })[lang] || 'txt';
}
