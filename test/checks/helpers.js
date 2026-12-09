// Shared fixtures for the checks tests: the shipped catalog, read from disk.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildAliasIndex } from '../../dist/lib/checks/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const catalogDir = join(here, '..', '..', 'catalog');

export const checkCatalog = JSON.parse(readFileSync(join(catalogDir, 'check-templates.json'), 'utf8'));
export const kcGraph = JSON.parse(readFileSync(join(catalogDir, 'kc-graph.json'), 'utf8'));
export const templates = checkCatalog.templates;
export const byId = (id) => {
  const t = templates.find((x) => x.id === id);
  if (!t) throw new Error(`no template ${id}`);
  return t;
};
export const aliasIndex = buildAliasIndex(kcGraph.nodes);
const names = new Map(kcGraph.nodes.map((n) => [n.id, n.name]));
const nodes = new Map(kcGraph.nodes.map((n) => [n.id, n]));
export const ctx = { aliasIndex, nodeName: (id) => names.get(id) ?? id };
export const ctxWithNodes = { ...ctx, node: (id) => nodes.get(id) ?? null };
