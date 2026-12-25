// The episode state machine (DESIGN §2.4): which calls are legal in which phase. Every tool result
// carries allowed_next, so the model learns the legal next move instead of guessing.

export const OPEN_PHASES = ['PRESENTED', 'ATTEMPTING', 'FAILURE_ANALYSIS', 'CONSOLIDATING', 'REVEALED', 'ANSWERED'];
export const isOpen = (phase) => OPEN_PHASES.includes(phase);

/**
 * Legal next calls for an open episode.
 * @param {{phase, format, mode, first_ac_ms?}|null} ep
 * @param {{hasSelfExplanation?: boolean}} [f]
 */
export function allowedNext(ep, f = {}) {
  if (!ep || !isOpen(ep.phase)) return ['session_plan()', 'start_episode(item)'];
  const close = (r) => `close_episode(reason=${r})`;
  const parkish = [close('parked'), close('timeout')];
  if (ep.format === 'check') {
    if (ep.phase === 'PRESENTED') return ['record(kind=check_answer)', 'reveal(episode_id, asked)', close('parked'), close('timeout')];
    if (ep.phase === 'ANSWERED') return ['record(kind=self_explanation)', 'record(kind=check_dispute)', close('answered')];
    return [];
  }
  if (ep.format === 'recall') {
    return ep.phase === 'PRESENTED' ? ['record(kind=recall_answer)', close('ac'), ...parkish] : [close('ac')];
  }
  switch (ep.phase) {
    case 'PRESENTED': {
      const r = ['record(kind=plan)', close('seen_before'), close('parked')];
      if (ep.mode === 'diagnostic') r.push(close('no_first_step'));
      else r.splice(1, 0, 'request_hint(episode_id, asked)', 'reveal(episode_id, asked)');
      return r;
    }
    case 'ATTEMPTING': {
      const r = ['run(episode_id, input?)', 'submit(episode_id)', 'record(kind=restatement)', ...parkish];
      if (ep.mode !== 'diagnostic') r.splice(2, 0, 'request_hint(episode_id, asked)', 'reveal(episode_id, asked)');
      if (ep.mode === 'diagnostic') r.push(close('no_first_step'));
      return r;
    }
    case 'FAILURE_ANALYSIS':
      return ['record(kind=failure_prediction)', 'run(episode_id, input?)', ...(ep.mode !== 'diagnostic' ? ['request_hint(episode_id, asked)', 'reveal(episode_id, asked)'] : []), ...parkish];
    case 'CONSOLIDATING': {
      const r = ['record(kind=self_explanation)'];
      if (f.hasSelfExplanation) r.push('record(kind=link)');
      r.push('record(kind=restatement)', 'reveal(episode_id, asked)', close('ac'));
      return r;
    }
    case 'REVEALED':
      return ['record(kind=restatement)', 'record(kind=self_explanation)', 'run(episode_id, input?)', close('revealed')];
    default:
      return [];
  }
}

/** Is `kind` legal for record() in this phase? (tutor-tools.json record guards) */
export function recordLegal(ep, kind, f = {}) {
  if (!ep || !isOpen(ep.phase)) return false;
  switch (kind) {
    case 'plan': return ep.phase === 'PRESENTED' && ep.format === 'solve';
    case 'failure_prediction': return ep.phase === 'FAILURE_ANALYSIS';
    case 'self_explanation': return ['CONSOLIDATING', 'REVEALED', 'ANSWERED'].includes(ep.phase);
    case 'restatement': return true;
    case 'recall_answer': return ep.format === 'recall' && ep.phase === 'PRESENTED';
    case 'check_answer': return ep.format === 'check' && ep.phase === 'PRESENTED';
    case 'check_dispute': return ep.format === 'check' && ep.phase === 'ANSWERED';
    case 'link': return ep.phase === 'CONSOLIDATING' && Boolean(f.hasSelfExplanation);
    default: return false;
  }
}
