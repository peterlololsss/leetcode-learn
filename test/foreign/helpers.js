// An in-session learn-mode session for the transcript source audit tests: the e2e harness (real tutor, hooks,
// catalog and projector, fake judge) with its launch turned into an in_session launch bound to the session, and
// helpers that write synthetic Claude Code transcript entries. Fixtures are synthetic: no personal data, no
// LeetCode statement or hint text.
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { setup } from '../e2e/harness.js';
import { HOOKS } from '../../dist/lib/hooks.js';
import { beginAudit, safeScan, markerLine } from '../../dist/lib/foreign.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { uuid } from '../../dist/lib/util.js';

export function inSession(o = {}) {
  const s = setup(o);
  s.db.prepare("UPDATE launches SET mode = 'in_session' WHERE launch_id = ?").run(s.launchId);
  s.ctx.launch = s.db.prepare('SELECT * FROM launches WHERE launch_id = ?').get(s.launchId);
  delete s.env.LEARN_LAUNCH_ID; // the hooks now find the launch by session id, as in a normal session
  const ts = () => new Date(s.now()).toISOString();
  s.entry = (obj) => { appendFileSync(s.transcript, JSON.stringify({ uuid: uuid(), timestamp: ts(), ...obj }) + '\n'); return obj; };
  s.attach = (attachment) => s.entry({ type: 'attachment', attachment });
  /** What learnCommand does at learn start: the marker, a start scan, and the marker landing in the transcript. */
  s.begin = ({ landMarker = true } = {}) => {
    s.nonce = beginAudit(s.db, s.ctx, { sessionId: s.sessionId, launchId: s.launchId, transcriptPath: s.transcript });
    safeScan(s.db, s.ctx, { sessionId: s.sessionId, transcriptPath: s.transcript, source: SRC.hook('UserPromptSubmit'), start: true });
    if (landMarker) s.attach({ type: 'hook_additional_context', content: [`leetcode-learn: learn mode is ON\n${markerLine(s.nonce)}`], hookName: 'UserPromptSubmit', hookEvent: 'UserPromptSubmit' });
    return s.nonce;
  };
  s.stopHook = () => HOOKS.stop(s.ctx, { session_id: s.sessionId, transcript_path: s.transcript, stop_hook_active: false }, s.env);
  s.ups = (text) => {
    s.entry({ type: 'user', message: { role: 'user', content: text } });
    return HOOKS['user-prompt-submit'](s.ctx, { session_id: s.sessionId, prompt: text, transcript_path: s.transcript }, s.env);
  };
  s.foreignEvents = (kind) => s.events('foreign_context').filter((e) => !kind || e.payload.kind === kind);
  s.foreignLeaks = (episodeId) => s.events('leak_detected').filter((e) => e.payload.source === 'foreign' && (!episodeId || e.episode_id === episodeId));
  s.workspace = path.join(s.home, 'workspace');
  return s;
}

export async function commit(s, id, plan = 'scan once and remember what I have seen', conf = '70%') {
  s.say(`My plan: ${plan}. Confidence ${conf}`);
  return s.call('record', { episode_id: id, kind: 'plan', text: plan, confidence: Number(conf.replace('%', '')) / 100 });
}

/** A due re-test of two-sum, opened from the plan as episode_started stores it; the learner has not named the problem. */
export async function openRetest(s, o = {}) {
  s.say('what is next?');
  const id = 'ep_retest' + uuid().slice(0, 6);
  appendEvent(s.db, s.ctx, { type: 'episode_started', actor: 'agent', source: SRC.tutor, capture: 'observed', session_id: s.sessionId, episode_id: id, item_slug: 'two-sum', attested: 1,
    payload: { planned_item_id: 'pi_test', mode: 'retrieval', format: 'solve', goal: 'solve', slug: 'two-sum', primary_skill: 'hashing', sanitized: 1, labels_shown: 0, unseen_at_start: 0, e0: 0,
      time_box_s: 1800, simulation: 1, launch_mode: 'in_session', lang: 'python3', plan_reason: 'due_card', target_signature: [], ...o } });
  mkdirSync(path.join(s.workspace, id), { recursive: true });
  s.advance(1000);
  return id;
}
