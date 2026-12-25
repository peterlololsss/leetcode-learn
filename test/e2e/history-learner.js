// A signed-in learner with a LeetCode history, on the built-in core and outside a simulation. The judge and the list of
// problems they worked on are fakes. Not a test itself.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setup, DAY, MIN } from './harness.js';
import { installCatalog, approachesFor } from '../../dist/lib/catalog.js';
import { loadCatalog } from '../../dist/lib/learnctl/core.js';
import { rebuild } from '../../dist/lib/projector.js';
import { CATALOG_DIR } from '../../dist/lib/paths.js';

const CORE = JSON.parse(readFileSync(path.join(CATALOG_DIR, 'cores', 'arrays-strings.json'), 'utf8'));
/** The problems of the core that practice uses, and with the ones kept for transfer probes. */
export const PRACTICE = CORE.items.map((x) => x.slug ?? x);
export const ALL = [...PRACTICE, ...CORE.transfer_reserve.map((x) => x.slug ?? x)];

/** LeetCode's own form of a date. */
export const leetcodeDate = (ms) => new Date(ms).toISOString().slice(0, 19) + '+00:00';
export const LONG_AGO = '2024-01-01T00:00:00+00:00';

/** One row of LeetCode's list of problems the learner worked on. */
export const row = (titleSlug, questionStatus = 'SOLVED', lastSubmittedAt = LONG_AGO, more = { lastResult: questionStatus === 'SOLVED' ? 'AC' : 'WA' }) =>
  ({ titleSlug, questionStatus, lastSubmittedAt, numSubmitted: 2, ...more });

/**
 * @param {(s: object) => object[]} rows  the learner's list, asked again for every page
 * @param {{signedIn?: () => boolean, upstream?: object, settings?: object, listWaitMs?: object}} [o]
 */
export function historyLearner(rows, { signedIn = () => true, upstream = {}, settings = {}, listWaitMs } = {}) {
  let slug = null;
  // The learner's code always reads as the problem's main approach.
  const extract = async () => {
    const all = approachesFor(s.db, slug).filter((a) => a.skill_id && a.passes !== 'false');
    const skill = s.db.prepare("SELECT skill_id FROM v_q WHERE slug = ? AND role = 'primary'").get(slug)?.skill_id;
    const a = all.find((x) => x.skill_id === skill) || all[0];
    return { ok: true, extractor_version: 'test', features: a ? a.signature.filter((f) => !f.startsWith('!')) : [] };
  };
  const s = setup({ simulation: false, settings, extract, listWaitMs, upstream: {
    async userStatus() { return { isSignedIn: signedIn() }; },
    async problemProgress({ offset, limit }) { const all = rows(s); return { totalNum: all.length, questions: all.slice(offset, offset + limit) }; },
    ...upstream,
  } });
  installCatalog(s.db, loadCatalog(CATALOG_DIR), { nowMs: s.now() });
  rebuild(s.db, s.ctx);

  return Object.assign(s, {
    planned: () => s.db.prepare('SELECT * FROM plan_items WHERE session_id = ? AND superseded = 0 AND started_episode_id IS NULL ORDER BY position').all(s.sessionId),
    exposure: (x) => s.db.prepare('SELECT * FROM item_exposure WHERE slug = ?').get(x),
    card: (x) => s.db.prepare('SELECT * FROM cards WHERE slug = ?').get(x),
    started: () => s.events('episode_started').at(-1).payload,
    evidence: (id) => s.db.prepare('SELECT kc_id, kind FROM node_evidence WHERE episode_id = ? ORDER BY 1, 2').all(id).map((r) => `${r.kind}:${r.kc_id}`),
    successes: (id) => s.evidence(id).filter((x) => x.startsWith('success:')),
    levels: () => s.db.prepare('SELECT kc_id, level FROM v_node_level ORDER BY 1').all().map((r) => `${r.kc_id}=${r.level}`).join(' '),
    /** The learner types `text`; the tutor opens `slug`, with the sentence they typed as `asked` when given. */
    name(text, x, asked) {
      s.say(text);
      return s.call('start_episode', { item: x, ...(asked ? { asked } : {}) });
    },
    async plan() {
      s.say('My plan is to scan it once, step by step.');
      const id = s.db.prepare('SELECT episode_id FROM v_open_episode').get().episode_id;
      slug = s.ep(id).slug;
      return s.call('record', { episode_id: id, kind: 'plan', text: 'My plan is to scan it once, step by step.' });
    },
    /** Work on an opened problem up to its close: 'alone', 'slow' (over the time limit) or 'shown' (the solution). */
    async work({ episode_id }, how = 'alone', { explain = true } = {}) {
      await s.plan();
      if (how === 'shown') {
        s.say('Please show me the solution now.');
        const shown = await s.call('reveal', { episode_id, asked: 'Please show me the solution now.' });
        if (!shown.ok) return shown;
        s.say('Thanks, I got it.');
        return s.call('close_episode', { episode_id, reason: 'revealed' });
      }
      s.advance(6 * MIN);
      for (let k = 0; how === 'slow' && k < 5; k++) {
        s.write(episode_id, 'x = 1');
        await s.call('run', { episode_id });
        s.advance(9 * MIN);
      }
      s.write(episode_id, 'class Solution:\n    def solve(self, a):\n        return 1  # ' + episode_id);
      const sent = await s.call('submit', { episode_id });
      if (!sent.ok) return sent;
      if (explain) {
        s.say('It is right because each step keeps the total correct.');
        await s.call('record', { episode_id, kind: 'self_explanation', text: 'It is right because each step keeps the total correct.' });
      }
      return s.call('close_episode', { episode_id, reason: 'ac' });
    },
    setAside(episode_id, text = 'Let us stop here for now.') {
      s.say(text);
      return s.call('close_episode', { episode_id, reason: 'parked', asked: text });
    },
    /** The next day at nine, in a new session. */
    nextDay(days = 1) {
      s.advance((days * DAY) - (s.now() % DAY) + 9 * 60 * MIN);
      s.newSession();
    },
  });
}
