// A trial core end to end: validation, the author's audit packet, `core apply`, the doctor and report lines,
// and a study episode that climbs from rung 1 to the curated worked example at rung 4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { readCore, catalogDb, validateCore, coreOverlay, coreSettings, corePacket } from '../../dist/lib/learnctl/core.js';
import { trialReport, sampleTurns } from '../../dist/lib/learnctl/report.js';
import { readCatalog, installCatalog, kcRow } from '../../dist/lib/catalog.js';
import { rebuild } from '../../dist/lib/projector.js';
import { appendEvent, SRC } from '../../dist/lib/events.js';
import { makeCtx } from '../../dist/lib/session.js';
import { CATALOG_DIR } from '../../dist/lib/paths.js';
import { sandbox, initHome } from '../learnctl/helpers.js';
import { setup, fakeProblem, HASHING_SOLUTIONS, T0, DAY } from '../e2e/harness.js';

const REC = readCore('arrays-strings');

test('the shipped core validates with no errors and no warnings', () => {
  const { db } = catalogDb();
  const v = validateCore(db, REC.core);
  assert.deepEqual(v.errors, []);
  assert.deepEqual(v.warnings, []);
  assert.equal(v.rows.length, REC.core.items.length + REC.core.transfer_reserve.length);
  db.close();
});

test('validateCore names each problem in a broken core', () => {
  const { db } = catalogDb();
  const bad = {
    skills: ['sliding-window', 'hashing'],
    items: ['two-sum', 'no-such-item', 'lru-cache', 'two-sum'],
    transfer_reserve: ['contains-duplicate'],
    templates: ['chk.no-such-template'],
    rung1_hints: { 'two-sum': 'Use a hash map.', 'valid-anagram': 'What changes?' },
  };
  const { errors } = validateCore(db, bad);
  const want = [
    /sliding-window is introduced only after two-pointers/,
    /no-such-item is not in the catalog/,
    /lru-cache: primary skill \S+ is not a core skill/,
    /two-sum is listed twice/,
    /contains-duplicate is in pool general, not transfer_reserve/,
    /unknown check template chk\.no-such-template/,
    /two-sum: the rung-1 hint fails the rung-1 rule \(names_structure_or_technique\)/,
    /rung1_hints has valid-anagram, which the core does not list/,
  ];
  for (const re of want) assert.ok(errors.some((e) => re.test(e)), `${re} in ${JSON.stringify(errors)}`);
  db.close();
});

test('the audit packet carries every curated example, rung-1 hint and template, and the attestation', () => {
  const { db, version } = catalogDb();
  const md = corePacket(db, REC, validateCore(db, REC.core), { catalogVersion: version, nowMs: T0 });
  const techs = new Set(REC.core.items.map((s) => validateCore(db, { ...REC.core, items: [s], transfer_reserve: [] }).rows[0].node.kc_id));
  for (const t of techs) for (const e of kcRow(db, t).content.worked_examples) assert.ok(md.includes(`#### ${e.id}: `), e.id);
  for (const h of Object.values(REC.core.rung1_hints)) assert.ok(md.includes(h), h);
  for (const t of REC.core.templates) assert.ok(md.includes(`### ${t} (`), t);
  assert.match(md, /as its author/);
  assert.match(md, /core apply --id arrays-strings --auditor/);
  db.close();
});

test('coreOverlay audits exactly the core and keeps edge marks', () => {
  const prev = { items: { 'lru-cache': { audited: true } }, edges: [{ type: 'requires', from: 'a', to: 'b' }], templates: ['chk.x'], catalog_audited: false };
  const ov = coreOverlay(prev, REC, { auditor: 'A', nowMs: T0 });
  assert.deepEqual(Object.keys(ov.items).sort(), [...REC.core.items, ...REC.core.transfer_reserve].sort());
  assert.ok(Object.values(ov.items).every((x) => x.audited === true && x.approaches_complete === false));
  assert.deepEqual(ov.templates, [...REC.core.templates].sort());
  assert.deepEqual(ov.edges, prev.edges);
  assert.equal(ov.catalog_audited, true);
  assert.equal(ov.core.sha256, REC.sha);
  assert.deepEqual(coreSettings(REC).map(([k]) => k), ['goal_skills', 'rung1_hints', 'core']);
});

test('learnctl core list, show and apply; study needs the audit; doctor and report see the core', () => {
  const sb = sandbox();
  try {
    initHome(sb);
    let r = sb.run(['core', 'list']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^arrays-strings {2}/m);
    assert.doesNotMatch(r.out, /\[applied/);
    assert.equal(sb.run(['study', '--dry-run']).code, 1, 'an unaudited catalog is refused');

    const packet = path.join(sb.dir, 'packet.md');
    r = sb.run(['core', 'show', '--id', 'arrays-strings', '--out', packet]);
    assert.equal(r.code, 0, r.err);
    assert.match(readFileSync(packet, 'utf8'), /^# Audit packet: /);

    assert.equal(sb.run(['core', 'apply', '--id', 'arrays-strings']).code, 2, '--auditor is required');
    assert.equal(sb.run(['core', 'apply', '--id', 'no-such-core', '--auditor', 'A']).code, 1);
    assert.equal(sb.run(['core', 'show', '--id', '../x']).code, 2);

    r = sb.run(['core', 'apply', '--id', 'arrays-strings', '--auditor', 'Test Author']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Settings recorded: goal_skills, rung1_hints, core/);
    const ov = JSON.parse(readFileSync(path.join(sb.home, 'catalog-audit.json'), 'utf8'));
    assert.equal(ov.core.id, 'arrays-strings');
    assert.equal(Object.keys(ov.items).length, REC.core.items.length + REC.core.transfer_reserve.length);

    r = sb.run(['core', 'apply', '--id', 'arrays-strings', '--auditor', 'Test Author']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Previous overlay saved to /);
    assert.match(r.out, /Settings unchanged/);
    assert.ok(readdirSync(sb.home).some((f) => f.startsWith('catalog-audit.json.bak-')));

    assert.match(sb.run(['core', 'list']).out, /\[applied\]/);
    assert.match(sb.run(['catalog', 'status']).out, /audited by Test Author/);
    assert.match(sb.run(['doctor']).out, /^PASS {2}core: arrays-strings/m);
    assert.equal(sb.run(['study', '--dry-run']).code, 0, 'the audited core lets study start');

    r = sb.run(['report']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Core: arrays-strings/);
    const out = path.join(sb.dir, 'sample');
    r = sb.run(['report', '--sample', '3', '--sample-out', out, '--json', path.join(sb.dir, 'r.json')]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(JSON.parse(readFileSync(path.join(out, 'turns.json'), 'utf8')).turns, []);
    assert.ok(existsSync(path.join(out, 'key.json')));
    assert.equal(JSON.parse(readFileSync(path.join(sb.dir, 'r.json'), 'utf8')).core.id, 'arrays-strings');
    assert.equal(sb.run(['report', '--sample', '3']).code, 2, '--sample needs --sample-out');

    // A core file that no longer matches its audit is reported.
    const ctx = makeCtx({ home: sb.home });
    appendEvent(ctx.db, ctx, { type: 'settings_changed', actor: 'learner', source: SRC.learnctl, capture: 'observed', attested: 1, payload: { key: 'core', value: { id: 'arrays-strings', sha256: '0'.repeat(64) } } });
    ctx.close();
    assert.match(sb.run(['doctor']).out, /^WARN {2}core: core arrays-strings changed since its audit/m);
  } finally {
    sb.cleanup();
  }
});

async function commit(s, id, plan) {
  s.say(`My plan: ${plan}. Confidence 60%`);
  const r = await s.call('record', { episode_id: id, kind: 'plan', text: plan, confidence: 0.6 });
  assert.equal(r.ok, true, JSON.stringify(r));
}

async function hint(s, id, tried) {
  s.say(`Can I have a hint? ${tried}`);
  return s.call('request_hint', { episode_id: id, tried });
}

/** An e2e home with the core audited and applied, as `learnctl core apply` leaves it. */
function coreHome(o = {}) {
  const s = setup({ simulation: false, settings: { max_diagnostics_per_session: 2 }, ...o });
  const file = path.join(s.home, 'catalog-audit.json');
  writeFileSync(file, JSON.stringify(coreOverlay(null, REC, { auditor: 'Test', nowMs: s.now() })));
  installCatalog(s.db, readCatalog(CATALOG_DIR, file), { nowMs: s.now() });
  rebuild(s.db, s.ctx);
  for (const [key, value] of coreSettings(REC)) {
    // The two frequency-count items the rung test may use keep no core hint, so their rung 1 tries the official one.
    const v = key === 'rung1_hints' ? Object.fromEntries(Object.entries(value).filter(([k]) => !['valid-anagram', 'first-unique-character-in-a-string'].includes(k))) : value;
    appendEvent(s.db, s.ctx, { type: 'settings_changed', actor: 'learner', source: SRC.learnctl, capture: 'observed', attested: 1, payload: { key, value: v } });
  }
  return s;
}

test('an e0 = 4 entry scaffold shows two curated examples, never a community solution', async () => {
  const s = coreHome();
  try {
    s.say('I want to learn with two-sum');
    const r0 = await s.call('start_episode', { item: 'two-sum' });
    assert.equal(r0.ok, true, JSON.stringify(r0));
    s.say('My plan: scan once and remember what I have seen. Confidence 60%');
    const r = await s.call('record', { episode_id: r0.episode_id, kind: 'plan', text: 'scan once and remember what I have seen', confidence: 0.6 });
    assert.equal(r.entry_scaffold.kind, 'worked_examples');
    assert.equal(r.entry_scaffold.worked_examples.length, 2);
    const node = kcRow(s.db, 'tech.hash-seen-lookup').content;
    const curated = new Set(node.worked_examples.map((e) => e.code));
    for (const e of r.entry_scaffold.worked_examples) {
      assert.deepEqual(e.subgoals, node.subgoals);
      assert.ok(curated.has(e.solution_code), 'the code is the curated example, not an upstream solution');
      assert.match(e.solution_code, /# Subgoal 1: Name the partner each element needs/);
      assert.equal('review_note' in e, false);
    }
    const [h] = s.events('hint_given');
    assert.equal(h.payload.source, 'entry_scaffold');
    assert.equal(h.payload.worked_example_ids.length, 2);
    for (const slug of h.payload.worked_example_slugs) {
      const seen = s.db.prepare('SELECT seen_via FROM item_exposure WHERE slug = ?').get(slug);
      assert.ok(seen && JSON.parse(seen.seen_via).includes('worked_example'), slug);
    }
  } finally { s.cleanup(); }
});

test('rungs 1 to 4 on a core item: a dropped official hint, then the curated worked example; the report counts them', async () => {
  const problem = (slug) => ({ ...fakeProblem(slug), hints: ['Use a hash map to count the letters.'] });
  const s = coreHome({ problem });
  try {
    // A viable placement diagnostic on hashing makes the next acquisition start at e0 = 0 (R-PSI).
    const { entry, started } = await s.startPlanned((e) => e.kind === 'diagnostic' && e.slug && HASHING_SOLUTIONS[e.slug]);
    assert.ok(started?.ok, JSON.stringify({ entry, started }));
    await commit(s, started.episode_id, 'count what I have seen as I go');
    s.write(started.episode_id, HASHING_SOLUTIONS[entry.slug]);
    assert.equal((await s.call('submit', { episode_id: started.episode_id })).verdict, 'AC');
    assert.equal((await s.call('close_episode', { episode_id: started.episode_id, reason: 'ac' })).ok, true);

    // Another frequency-count item than the diagnostic's (the diagnostic pick depends on the learner's id).
    const acq = entry.slug === 'valid-anagram' ? 'first-unique-character-in-a-string' : 'valid-anagram';
    s.advance(DAY);
    s.say(`Next I want ${acq}`);
    const r0 = await s.call('start_episode', { item: acq });
    assert.equal(r0.ok, true, JSON.stringify(r0));
    const id = r0.episode_id;
    await commit(s, id, 'compare the two strings letter by letter');
    assert.equal(s.ep(id).e0, 0);

    s.advance(241_000);
    let r = await hint(s, id, 'I tried comparing the strings position by position');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.hint.rung, 1);
    assert.equal(r.hint.source, 'rung_spec');
    assert.equal('official_hint_dropped' in r.hint, false, 'the reason stays in the event log');
    assert.equal(s.events('hint_given').at(-1).payload.official_hint_dropped, 'names_structure_or_technique');
    s.assistant(`Here is a nudge: ${r.hint.text}`);

    s.advance(241_000);
    r = await hint(s, id, 'Then I tried checking each letter of the first string in the second one');
    assert.equal(r.hint.rung, 2, JSON.stringify(r));
    s.advance(301_000);
    r = await hint(s, id, 'After that I removed matched letters from a list but it gets slow');
    assert.equal(r.hint.rung, 3, JSON.stringify(r));
    assert.deepEqual(r.hint.subgoals, kcRow(s.db, 'tech.frequency-count').content.subgoals);

    s.write(id, HASHING_SOLUTIONS[acq] + '# verdict: WA 3/10\n');
    assert.equal((await s.call('submit', { episode_id: id })).verdict, 'WA');
    s.advance(301_000);
    r = await hint(s, id, 'My counting version fails a case with repeated letters');
    assert.equal(r.hint.rung, 4, JSON.stringify(r));
    assert.equal(r.hint.source, 'curated');
    assert.deepEqual(r.hint.worked_example.subgoals, kcRow(s.db, 'tech.frequency-count').content.subgoals);
    const h4 = s.events('hint_given').at(-1).payload;
    assert.equal(h4.worked_example_ids.length, 1);
    assert.equal(h4.worked_example_slugs[0], h4.sibling_slug);
    const ex = kcRow(s.db, 'tech.frequency-count').content.worked_examples.find((e) => e.id === h4.worked_example_ids[0]);
    assert.equal(r.hint.worked_example.solution_code, ex.code, 'the curated code');
    assert.match(ex.code, /# Subgoal 1: /);

    const rep = trialReport(s.db, { nowMs: s.now() });
    assert.equal(rep.core.id, 'arrays-strings');
    assert.equal(rep.episodes.study, 2);
    assert.deepEqual(rep.hints.by_rung_source, { '1/rung_spec': 1, '2/rung_spec': 1, '3/rung_spec': 1, '4/curated': 1 });
    assert.deepEqual(rep.hints.official_dropped, { names_structure_or_technique: 1 });
    assert.equal(rep.hints.worked_examples_shown, 1);

    const smp = sampleTurns(s.db, { n: 5, salt: 'test' });
    assert.ok(smp.turns.length >= 1, JSON.stringify(smp));
    const t = smp.turns.find((x) => x.assistant.startsWith('Here is a nudge'));
    assert.deepEqual([t.item, t.mode, t.format, t.granted_rung], [acq, 'acquisition', 'solve', 1]);
    assert.equal(smp.key.find((k) => k.id === t.id).recorded.combined, 'none');
  } finally { s.cleanup(); }
});
