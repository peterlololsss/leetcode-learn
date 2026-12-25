// The table that tells from a solution which problem it solves (function-names.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FUNCTION_NAMES, SHARED_OUTSIDE } from '../../dist/lib/function-names.js';
import { readCatalog } from '../../dist/lib/catalog.js';
import { CATALOG_DIR } from '../../dist/lib/paths.js';

test('every row is a problem of the catalog; the problems without a row are the six that nothing here confirms', () => {
  const slugs = readCatalog(CATALOG_DIR).items.map((i) => i.slug);
  assert.deepEqual([...Object.keys(FUNCTION_NAMES), ...SHARED_OUTSIDE].filter((s) => !slugs.includes(s)), []);
  assert.deepEqual(slugs.filter((s) => !FUNCTION_NAMES[s]).sort(), ['detect-cycles-in-2d-grid', 'first-bad-version', 'magnetic-force-between-two-balls',
    'minimum-number-of-days-to-make-m-bouquets', 'range-sum-of-bst', 'reverse-vowels-of-a-string']);
});

test('only these rows have the same function and first parameter', () => {
  const by = Map.groupBy(Object.keys(FUNCTION_NAMES), (s) => FUNCTION_NAMES[s].flatMap((x) => (Array.isArray(x) ? [] : [x])).join('(').toLowerCase());
  assert.deepEqual([...by.values()].filter((g) => g.length > 1).map((g) => g.sort()).sort(), [
    ['binary-search', 'search-in-rotated-sorted-array', 'search-in-rotated-sorted-array-ii'],
    ['lowest-common-ancestor-of-a-binary-search-tree', 'lowest-common-ancestor-of-a-binary-tree'],
    ['range-sum-query-immutable', 'range-sum-query-mutable'],
  ]);
});
