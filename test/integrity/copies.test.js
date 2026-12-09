// Files that exist in two places must not drift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT } from '../../dist/lib/paths.js';
import { settingsTemplate, claudeArgs } from '../../dist/lib/learnctl/launch.js';
import { checkSkills } from '../../dist/lib/integrity.js';

const HARNESS_COPY = path.join(PLUGIN_ROOT, '..', 'harness', 'protected-blocks.json');
test('the protected-block registry shipped in code equals the harness copy', { skip: !existsSync(HARNESS_COPY) && 'the harness is not in this checkout' }, () => {
  const a = readFileSync(path.join(PLUGIN_ROOT, 'dist', 'protected-blocks.json'), 'utf8');
  const b = readFileSync(HARNESS_COPY, 'utf8');
  assert.equal(a, b);
});

test('the skills in the plugin match their protected-block hashes', () => {
  const r = checkSkills(path.join(PLUGIN_ROOT, 'skills'));
  assert.deepEqual(r.mismatches, []);
  assert.equal(r.checked, 10);
});

test('the settings template is read from the plugin and keeps the deny and ask rules', () => {
  const t = settingsTemplate();
  const file = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'dist', 'learner-session-settings.json'), 'utf8'));
  assert.deepEqual(t, file);
  assert.ok(t.permissions.deny.includes('mcp__leetcode__*'));
  assert.ok(t.permissions.ask.some((r) => r.endsWith('__submit')));
});

test('the launch isolates the learner session from the user\'s own settings, plugins and MCP servers', () => {
  const a = claudeArgs({ copyRoot: '/p', mcpPath: '/m.json', settingsPath: '/s.json' });
  assert.deepEqual(a.slice(a.indexOf('--setting-sources'), a.indexOf('--setting-sources') + 2), ['--setting-sources', 'local']);
  assert.ok(a.includes('--strict-mcp-config'));
  assert.equal(a[a.indexOf('--tools') + 1], 'Read,Glob,Grep,Skill');
});
