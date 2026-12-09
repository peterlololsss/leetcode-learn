// A core that no person can audit: its shipped model review stands in for the audit, only while it covers exactly
// the current core file and packet, and every record says that no person audited the core.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  readCore, readReview, catalogDb, validateCore, packetDigest, reviewStatus, corePacket, coreOverlay, coreSettings,
  modelReviewStatement, attestation,
} from '../../dist/lib/learnctl/core.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { makeCtx } from '../../dist/lib/session.js';
import { sandbox, initHome } from '../learnctl/helpers.js';
import { T0 } from '../e2e/harness.js';

const REC = readCore('arrays-strings');
const RV = readReview('arrays-strings');

function shippedDigest(rec = REC) {
  const { db } = catalogDb();
  try { return packetDigest(db, rec, validateCore(db, rec.core)); } finally { db.close(); }
}

const goodRecord = (digest) => ({
  review: {
    core: 'arrays-strings', kind: 'model_review', human_audit: false, reviewed_on: '2026-11-29',
    reviewers: [{ role: 'independent review', model: 'claude-fable-5-2' }],
    core_sha256: REC.sha, packet_sha256: digest,
  },
  sha: 'f'.repeat(64),
});

test('the packet digest ignores the timestamp and catalog version, and changes with any row the packet shows', () => {
  const { db, version } = catalogDb();
  try {
    const v = validateCore(db, REC.core);
    const d = packetDigest(db, REC, v);
    assert.match(d, /^[0-9a-f]{64}$/);
    assert.equal(packetDigest(db, REC, v), d);
    assert.notEqual(corePacket(db, REC, v, { catalogVersion: version, nowMs: T0 }), corePacket(db, REC, v, { catalogVersion: version, nowMs: T0 + 1 }), 'the packet itself carries its timestamp');
    const slug = REC.core.items[0];
    const changed = { ...REC, core: { ...REC.core, rung1_hints: { ...REC.core.rung1_hints, [slug]: `${REC.core.rung1_hints[slug]} Look again.` } } };
    assert.notEqual(packetDigest(db, changed, validateCore(db, changed.core)), d, 'a changed rung-1 hint changes the digest');
    const withReview = corePacket(db, REC, v, { catalogVersion: '-', nowMs: 0, review: { rv: goodRecord(d), status: { ok: true, problems: [] } } });
    assert.match(withReview, /^## Model review$/m);
    assert.equal(packetDigest(db, REC, v), d, 'the review section is not part of what the review covers');
  } finally {
    db.close();
  }
});

test('reviewStatus accepts only a record that names no person and covers exactly this core and packet', () => {
  const d = shippedDigest();
  assert.deepEqual(reviewStatus(REC, goodRecord(d), d), { ok: true, problems: [] });
  const bad = (patch, re) => {
    const rv = goodRecord(d);
    Object.assign(rv.review, patch);
    const st = reviewStatus(REC, rv, d);
    assert.equal(st.ok, false, JSON.stringify(patch));
    assert.ok(st.problems.some((p) => re.test(p)), `${re} in ${JSON.stringify(st.problems)}`);
  };
  bad({ core: 'other' }, /is for core "other"/);
  bad({ kind: 'audit' }, /kind must be "model_review"/);
  bad({ human_audit: true }, /no person's audit/);
  bad({ reviewers: [] }, /reviewers must list/);
  bad({ reviewers: [{ role: 'review' }] }, /reviewers must list/);
  bad({ reviewed_on: 'yesterday' }, /reviewed_on must be a date/);
  bad({ core_sha256: '0'.repeat(64) }, /core file changed since the review/);
  bad({ packet_sha256: '0'.repeat(64) }, /packet shows changed since the review/);
  bad({ packet_sha256: 'x' }, /packet_sha256 must be a sha256/);
  assert.match(reviewStatus(REC, null, d).problems[0], /no model review record/);
});

test('coreOverlay and coreSettings record a model review as no person\'s audit, never with complete approaches', () => {
  const d = shippedDigest();
  const rv = goodRecord(d);
  const ov = coreOverlay(null, REC, { nowMs: T0, complete: true, review: rv, packetSha: d });
  assert.match(ov.auditor, /^model review: claude-fable-5-2 \(independent review\); no person audited it$/);
  assert.ok(Object.values(ov.items).every((x) => x.audited === true && x.approaches_complete === false));
  assert.equal(ov.core.human_audit, false);
  assert.equal(ov.core.approaches_complete, false);
  assert.equal(ov.core.packet_sha256, d);
  assert.equal(ov.core.statement, modelReviewStatement(REC));
  assert.match(ov.core.statement, /^No person audited core arrays-strings/);
  assert.equal(ov.core.review.file, 'catalog/cores/reviews/arrays-strings.json');
  const human = coreOverlay(null, REC, { auditor: 'A', nowMs: T0, packetSha: d });
  assert.equal(human.core.human_audit, true);
  assert.equal(human.core.statement, attestation(REC));
  assert.deepEqual(coreSettings(REC, { humanAudit: false, packetSha: d })[2], ['core', { id: 'arrays-strings', sha256: REC.sha, human_audit: false, packet_sha256: d }]);
});

test('the shipped model review covers exactly the current core file and packet', () => {
  assert.ok(RV, 'catalog/cores/reviews/arrays-strings.json is shipped');
  const st = reviewStatus(REC, RV, shippedDigest());
  assert.deepEqual(st.problems, [], 'when a reviewed row changes, review it again and update the record');
  assert.ok(RV.review.reviewers.some((r) => /fable/i.test(r.model)), 'an independent model reviewed it');
  assert.ok(Array.isArray(RV.review.authors) && RV.review.authors.length, 'the record names who wrote the content');
});

test('learnctl core apply --model-review: refused with --auditor or --complete; then every record says no person audited it', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    assert.equal(sb.run(['core', 'apply', '--id', 'arrays-strings', '--model-review', '--auditor', 'A']).code, 2);
    assert.equal(sb.run(['core', 'apply', '--id', 'arrays-strings', '--model-review', '--complete']).code, 2);
    let r = sb.run(['core', 'list']);
    assert.match(r.out, /model review of \d{4}-\d{2}-\d{2}: covers the current packet/);

    const packet = path.join(sb.dir, 'packet.md');
    r = sb.run(['core', 'show', '--id', 'arrays-strings', '--out', packet]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Its model review \(\d{4}-\d{2}-\d{2}\) covers this packet/);
    assert.match(readFileSync(packet, 'utf8'), /^## Model review$/m);

    r = sb.run(['core', 'apply', '--id', 'arrays-strings', '--model-review']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /applied from its model review \(no person audited it\)/);
    assert.match(r.err, /NOTE: this records that no person audited core arrays-strings/);
    const ov = JSON.parse(readFileSync(path.join(sb.home, 'catalog-audit.json'), 'utf8'));
    assert.equal(ov.core.human_audit, false);
    assert.match(ov.core.statement, /^No person audited core arrays-strings/);

    assert.match(sb.run(['core', 'list']).out, /\[applied, model review\]/);
    assert.match(sb.run(['catalog', 'status']).out, /no person audited it/);
    assert.match(sb.run(['doctor']).out, /^PASS {2}core: arrays-strings, sha256 \S+ as model-reviewed \(no person audited it/m);
    r = sb.run(['study', '--dry-run']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /no person audited it\. Evidence from this trial is provisional/);
    assert.match(sb.run(['report']).out, /model review, no person audited it: evidence is provisional/);

    // A catalog row the packet shows changed after the review: the doctor says so.
    const ctx = makeCtx({ home: sb.home });
    appendEvent(ctx.db, ctx, { type: 'settings_changed', actor: 'learner', source: SRC.learnctl, capture: 'observed', attested: 1, payload: { key: 'core', value: { id: 'arrays-strings', sha256: REC.sha, human_audit: false, packet_sha256: '0'.repeat(64) } } });
    ctx.close();
    assert.match(sb.run(['doctor']).out, /^WARN {2}core: core arrays-strings: a row its packet shows changed in the catalog since its audit/m);

    // A person's audit afterwards replaces the model review.
    r = sb.run(['core', 'apply', '--id', 'arrays-strings', '--auditor', 'Test Author']);
    assert.equal(r.code, 0, r.err);
    assert.match(sb.run(['doctor']).out, /^PASS {2}core: arrays-strings, sha256 \S+ as audited$/m);
    assert.match(sb.run(['report']).out, /audited by a person/);
  } finally {
    sb.cleanup();
  }
});
