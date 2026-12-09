// Skill-file integrity (INV-20) and the vendored upstream's tree hash.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PROTECTED_BLOCKS } from './paths.js';

const BEGIN = /<!-- protected:begin id=([\w-]+) -->/g;
const END = '<!-- protected:end -->';

/** sha256 of the bytes strictly between each protected begin marker and its end marker. */
export function protectedBlocks(text) {
  const out = [];
  for (const m of text.matchAll(BEGIN)) {
    const start = m.index + m[0].length;
    const end = text.indexOf(END, start);
    if (end === -1) { out.push({ id: m[1], sha256: null, unterminated: true }); continue; }
    out.push({ id: m[1], sha256: createHash('sha256').update(Buffer.from(text.slice(start, end), 'utf8')).digest('hex') });
  }
  return out;
}

/**
 * Compare the protected blocks of every skill under skillsDir with the registry shipped in code.
 * @returns {{ok: boolean, mismatches: string[], checked: number}}
 */
export function checkSkills(skillsDir, registryPath = PROTECTED_BLOCKS) {
  const reg = JSON.parse(readFileSync(registryPath, 'utf8'));
  const want = new Map(reg.blocks.map((b) => [`${b.skill}/${b.id}`, b.sha256]));
  const mismatches = [];
  let checked = 0;
  const present = new Set();
  for (const name of existsSync(skillsDir) ? readdirSync(skillsDir) : []) {
    const f = path.join(skillsDir, name, 'SKILL.md');
    if (!existsSync(f)) continue;
    present.add(name);
    for (const b of protectedBlocks(readFileSync(f, 'utf8'))) {
      checked++;
      const key = `${name}/${b.id}`;
      if (!want.has(key)) mismatches.push(`${key}: not in the registry`);
      else if (want.get(key) !== b.sha256) mismatches.push(`${key}: hash differs`);
    }
  }
  for (const [key] of want) {
    const [skill] = key.split('/');
    if (present.has(skill) && !mismatchesHasKey(mismatches, key)) {
      const f = path.join(skillsDir, skill, 'SKILL.md');
      if (!protectedBlocks(readFileSync(f, 'utf8')).some((b) => `${skill}/${b.id}` === key)) mismatches.push(`${key}: block missing`);
    }
  }
  return { ok: mismatches.length === 0, mismatches, checked };
}
const mismatchesHasKey = (list, key) => list.some((m) => m.startsWith(key + ':'));

/** sha256 over every file under a directory (sorted relative paths and contents). */
export function treeHash(dir) {
  const h = createHash('sha256');
  const walk = (d, rel) => {
    for (const name of readdirSync(d).sort()) {
      const p = path.join(d, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = statSync(p);
      if (st.isDirectory()) walk(p, r);
      else if (st.isFile()) { h.update(r + '\0'); h.update(readFileSync(p)); h.update('\0'); }
    }
  };
  walk(dir, '');
  return h.digest('hex');
}

/** The hash pinned for an upstream entry file: the tree of the directory that holds it. */
export const upstreamHash = (entry) => treeHash(path.dirname(entry));
