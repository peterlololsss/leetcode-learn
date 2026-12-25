// The only way anything is written to `events`: BEGIN IMMEDIATE; INSERT; project; COMMIT.
import { uuid, VERSION } from './util.js';
import { tx, getMeta } from './db.js';
import { project } from './projector.js';
import { CLOSE_V } from './levels.js';

export const SRC = {
  tutor: `tutor/${VERSION}`,
  learnctl: `learnctl/${VERSION}`,
  hook: (event) => `hook:${event}/${VERSION}`,
};

/**
 * Append one event and apply it to the projections in the same transaction.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} ctx   {params, now(), simulation?, skillVersion?}
 * @param {{type, actor, source, capture, session_id?, episode_id?, item_slug?, attested?, payload?, ts_ms?, event_uuid?}} ev
 * @returns {object} the stored row, with event_id and parsed payload
 */
export function appendEvent(db, ctx, ev) {
  return tx(db, () => {
    const row = {
      event_uuid: ev.event_uuid || uuid(),
      ts_ms: ev.ts_ms ?? ctx.now(),
      type: ev.type,
      actor: ev.actor,
      source: ev.source,
      capture: ev.capture,
      session_id: ev.session_id ?? null,
      episode_id: ev.episode_id ?? null,
      item_slug: ev.item_slug ?? null,
      skill_version: ctx.skillVersion ?? getMeta(db, 'skill_version'),
      catalog_version: getMeta(db, 'catalog_version'),
      attested: ev.attested ? 1 : 0,
      payload_v: ev.type === 'episode_closed' ? CLOSE_V : 1,
      payload: ev.payload || {},
    };
    // Idempotency: a hook that fires twice with the same uuid writes once.
    const dup = db.prepare('SELECT event_id FROM events WHERE event_uuid = ?').get(row.event_uuid);
    if (dup) return { ...row, event_id: dup.event_id, duplicate: true };
    const r = db.prepare(`INSERT INTO events (event_uuid, ts_ms, type, actor, source, capture, session_id, episode_id, item_slug,
                            skill_version, catalog_version, attested, payload_v, payload)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row.event_uuid, row.ts_ms, row.type, row.actor, row.source, row.capture, row.session_id, row.episode_id, row.item_slug,
        row.skill_version, row.catalog_version, row.attested, row.payload_v, JSON.stringify(row.payload));
    row.event_id = Number(r.lastInsertRowid);
    project(db, row, ctx, { live: true });
    return row;
  });
}

/** Events of one episode in log order, payloads parsed. */
export function episodeEvents(db, episodeId, { beforeEventId = Number.MAX_SAFE_INTEGER } = {}) {
  return db.prepare('SELECT * FROM events WHERE episode_id = ? AND event_id < ? ORDER BY event_id').all(episodeId, beforeEventId)
    .map(parseRow);
}

export function parseRow(r) {
  return { ...r, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload };
}

/** Learner messages of a session after an event id (for the verbatim rule). */
export function learnerMessagesSince(db, sessionId, afterEventId) {
  return db.prepare(`SELECT event_id, json_extract(payload, '$.text') AS text FROM events
                     WHERE type = 'learner_message' AND session_id = ? AND event_id > ? ORDER BY event_id`).all(sessionId, afterEventId);
}
