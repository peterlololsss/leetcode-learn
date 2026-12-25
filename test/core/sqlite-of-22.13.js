// `node --import` this file and node:sqlite has only what it had in Node 22.13.0, the lowest version we promise
// (doc/api/sqlite.md of that release). Anything newer is missing, so using it fails as it does there. Not a test itself.
import { register } from 'node:module';

const wrapper = `
import * as real from 'node:sqlite';
const only = (names, target, get) => { for (const n of names) Object.defineProperty(target, n, { value(...a) { return get(this)[n](...a); } }); };
class StatementSync { #s; constructor(s) { this.#s = s; }
  get sourceSQL() { return this.#s.sourceSQL; } get expandedSQL() { return this.#s.expandedSQL; } static of(x) { return x.#s; } }
only(['all', 'get', 'iterate', 'run', 'setAllowBareNamedParameters', 'setReadBigInts'], StatementSync.prototype, StatementSync.of);
export class DatabaseSync { #d; constructor(file, o = {}) {
    for (const k of Object.keys(o)) if (!['open', 'readOnly', 'enableForeignKeyConstraints', 'enableDoubleQuotedStringLiterals', 'allowExtension'].includes(k)) throw new TypeError('not in Node 22.13: ' + k);
    this.#d = new real.DatabaseSync(file, o); }
  prepare(sql) { return new StatementSync(this.#d.prepare(sql)); } static of(x) { return x.#d; } }
only(['close', 'exec', 'function', 'open', 'createSession', 'applyChangeset', 'enableLoadExtension', 'loadExtension'], DatabaseSync.prototype, DatabaseSync.of);
export { StatementSync };
export const constants = real.constants;`;
const url = 'data:text/javascript,' + encodeURIComponent(wrapper);
const hooks = `export async function resolve(name, context, next) {
  return name === 'node:sqlite' && !context.parentURL?.startsWith('data:') ? { url: ${JSON.stringify(url)}, shortCircuit: true } : next(name, context); }`;
register('data:text/javascript,' + encodeURIComponent(hooks));
