// V0.2 Living Knowledge (W6): AT-021..026, 028, 029, 033..037, 039, 040, 043, 044, 077, 078 with the deterministic
// FakeRunner. Mock results only — never real-provider evidence.
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller } from '../src/controller.ts';
import { FakeRunner, type FakeScript } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks, latestNotebook, applyNotebookUpdate, type NotebookUpdate } from '../src/observer.ts';
import { createWithBrief, reviseBrief, getBrief } from '../src/brief.ts';
import { provenance, provenanceMarkdown } from '../src/docexport.ts';
import { getReport } from '../src/observer.ts';
import { draftConfig, saveConfig, getConfig, type SessionConfig } from '../src/config.ts';
import { transition, getDiscussion } from '../src/state.ts';
import { enqueue, claimForTurn } from '../src/interventions.ts';
import { appendEvent, seqBounds } from '../src/events.ts';
import { categoryOf, itemViews, searchItems, setPin, itemHistory, registerSources, deriveClaimChecks, listSources, listArtifacts, isDisagreement, recordArtifacts } from '../src/knowledge.ts';
import { startGate, buildApp } from '../src/app.ts';
import { setOwnerPassword } from '../src/auth.ts';
import { AppError, type Db } from '../src/db.ts';
import { tempDb, seedModels } from './helpers.ts';
import { patchPreferences } from '../src/preferences.ts';
import { scripted, FakeClock } from './scripts.ts';

interface Ctx { db: Db; c: Controller; runner: FakeRunner; clock: FakeClock; id: string; store: BlobStore; base: string }
function setup(o: { script?: FakeScript; cfg?: (c: SessionConfig) => void; prompt?: string } = {}): Ctx {
  const { db } = tempDb(); seedModels(db);
  const base = mkdtempSync(join(tmpdir(), 'dlx-w6-'));
  const store = new BlobStore(join(base, 'blobs'));
  const clock = new FakeClock();
  const runner = new FakeRunner(o.script ?? scripted(undefined, clock));
  const c = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(base, 'work')), hooks: observerHooks, clock, perTurnCapMs: 60_000, checkpointMs: 1_000_000 });
  const d = createWithBrief(db, store, { prompt: o.prompt ?? 'Is n^2+n+41 always prime?', language: 'de' }, [], 'owner');
  const cfg = draftConfig(db, 'quick'); cfg.observer_interval = 'final'; cfg.final_review = false; o.cfg?.(cfg); // direct synthesis unless a test opts into reviews (w7.test.ts)
  saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  return { db, c, runner, clock, id: d.id, store, base };
}
async function start(x: Ctx) { startGate(x.db, x.id); transition(x.db, x.id, 'start', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled(); return getDiscussion(x.db, x.id); }
const ev = (db: Db, id: string, kind: string) => (db.prepare('SELECT payload_json FROM event WHERE discussion_id = ? AND kind = ? ORDER BY seq').all(id, kind) as Array<{ payload_json: string }>).map((r) => JSON.parse(r.payload_json));
const item = (o: Partial<NotebookUpdate['changes'][number]> = {}): NotebookUpdate['changes'][number] => ({ operation: 'create', item_id: null, expected_revision: null, type: 'hypothesis', title: 'H', body: 'b',
  lifecycle: 'active', evidence_status: 'unverified', positions: [], refs: [{ kind: 'brief', id: 'v1' }], reason: 'new', ...o });
/** Apply an update at the current watermark (as the Observer would). */
function nbUpdate(db: Db, id: string, changes: NotebookUpdate['changes']) {
  const ts = seqBounds(db, id).max; const base = latestNotebook(db, id).version;
  return applyNotebookUpdate(db, id, { base_version: base, through_seq: ts, overview: `v${base + 1}`, changes }, { expectedThroughSeq: ts, observerTurnId: null });
}

test('AT-021: common item types render under profile-specific categories', () => {
  assert.equal(categoryOf('mathematics', { type: 'hypothesis', lifecycle: 'active' }), 'Conjectures');
  assert.equal(categoryOf('mathematics', { type: 'counterexample', lifecycle: 'active' }), 'Counterexamples');
  assert.equal(categoryOf('research', { type: 'evidence', lifecycle: 'active' }), 'Evidence');
  assert.equal(categoryOf('creativity', { type: 'idea', lifecycle: 'rejected' }), 'Rejected');
  assert.equal(categoryOf('innovation', { type: 'risk', lifecycle: 'active' }), 'Risks');
  assert.equal(categoryOf('critical_review', { type: 'finding', lifecycle: 'active' }), 'Findings');
  assert.equal(categoryOf('free_exploration', { type: 'disagreement', lifecycle: 'unresolved' }), 'Disagreements');
  assert.equal(categoryOf('research', { type: 'definition', lifecycle: 'active' }), 'Other');
});

test('AT-022/024/025/026/028/029: registers, disagreements, rejected kept, position history, immutable history, search and pin', () => {
  const x = setup();
  const v1 = nbUpdate(x.db, x.id, [item({ title: 'Always prime', body: 'n^2+n+41 is prime for all n' }), item({ type: 'question', title: 'Bound?', body: 'up to which n' })]);
  assert.deepEqual(v1.items.map((i) => i.id), ['K1', 'K2']);
  setPin(x.db, x.id, 'K1', true, 'owner');
  appendEvent(x.db, x.id, 'test.tick', 'system', {});
  const v2 = nbUpdate(x.db, x.id, [item({ operation: 'revise', item_id: 'K1', expected_revision: 1, lifecycle: 'rejected', evidence_status: 'contradicted', title: 'Always prime', body: 'fails at n=40',
    positions: [{ actor: 'analyst', statement: 'n=40 gives 41^2', refs: [] }, { actor: 'explorer', statement: 'still prime for n<40', refs: [] }], reason: 'counterexample n=40' }),
  item({ type: 'disagreement', title: 'Is the pattern meaningful?', body: 'analyst vs explorer', lifecycle: 'unresolved', positions: [{ actor: 'analyst', statement: 'coincidence', refs: [] }, { actor: 'explorer', statement: 'Heegner numbers', refs: [] }] })]);
  // Rejected idea retained with reason (F-025), not deleted.
  const k1 = v2.items.find((i) => i.id === 'K1')!;
  assert.equal(k1.lifecycle, 'rejected'); assert.equal(k1.reason, 'counterexample n=40'); assert.equal(v2.items.length, 3);
  // Historical notebook (F-028): version 1 unchanged.
  const old = latestNotebook(x.db, x.id, 1);
  assert.equal(old.items.find((i) => i.id === 'K1')!.lifecycle, 'active');
  assert.equal(old.items.length, 2);
  // Position history (F-026): both revisions with reasons; original contribution intact.
  const h = itemHistory(x.db, x.id, 'K1');
  assert.deepEqual(h.revisions.map((r) => [r.revision, r.notebook_version, r.lifecycle]), [[1, 1, 'active'], [2, 2, 'rejected']]);
  assert.equal(h.revisions[0]!.body, 'n^2+n+41 is prime for all n');
  // Disagreement (F-024): attributed competing positions while other points move on.
  const views = itemViews(x.db, x.id, 'research', v2);
  assert.ok(views.find((i) => i.id === 'K3')!.disagreement);
  assert.ok(!isDisagreement(k1));
  // Search and pin (F-029): pin survives the revision; search across title/body/positions.
  assert.ok(views.find((i) => i.id === 'K1')!.pinned);
  assert.deepEqual(searchItems(views, 'heegner').map((i) => i.id), ['K3']);
  assert.deepEqual(searchItems(views, '', { pinned: true }).map((i) => i.id), ['K1']);
  assert.deepEqual(searchItems(views, '', { lifecycle: 'rejected' }).map((i) => i.id), ['K1']);
  assert.throws(() => setPin(x.db, x.id, 'K99', true, 'owner'), (e: unknown) => e instanceof AppError && e.status === 404);
});

test('AT-023: sources keep mentioned / retrieved / claim-checked apart; retrieval is not validation', () => {
  const x = setup();
  const t = 'turn-src';
  x.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, started_at) VALUES (?, ?, 0, 2, 'explorer', 'debate', 'complete', '2026-01-01')").run(t, x.id);
  appendEvent(x.db, x.id, 'agent_event', 'explorer', { kind: 'tool_start', data: { id: 'f1', tool: 'WebFetch', input: { url: 'https://oeis.org/A005846' } } }, t);
  appendEvent(x.db, x.id, 'agent_event', 'explorer', { kind: 'tool_end', data: { id: 'f1', is_error: false, output: 'ok' } }, t);
  appendEvent(x.db, x.id, 'agent_event', 'explorer', { kind: 'tool_start', data: { id: 'f2', tool: 'WebFetch', input: { url: 'https://fails.example/x' } } }, t);
  appendEvent(x.db, x.id, 'agent_event', 'explorer', { kind: 'tool_end', data: { id: 'f2', is_error: true, output: '404' } }, t);
  appendEvent(x.db, x.id, 'agent_event', 'explorer', { kind: 'source', data: { tool: 'web_search', action: { url: 'https://mathworld.wolfram.com/Prime-GeneratingPolynomial.html' } } }, t);
  const n = registerSources(x.db, x.id, t, 'explorer', 'See https://oeis.org/A005846 and https://en.wikipedia.org/wiki/Heegner_number. Also https://fails.example/x.');
  assert.equal(n, 4);
  const s = listSources(x.db, x.id);
  const by = (u: string) => s.find((r) => r.url.startsWith(u))!;
  assert.equal(by('https://oeis.org').access_state, 'retrieved'); assert.ok(by('https://oeis.org').retrieval_event_seq);
  assert.equal(by('https://mathworld').access_state, 'retrieved');
  assert.equal(by('https://en.wikipedia.org').access_state, 'mentioned');
  assert.equal(by('https://fails.example').access_state, 'mentioned', 'a failed fetch is not a retrieval');
  assert.ok(s.every((r) => r.claim_check_state === 'not_checked'), 'retrieval alone is not a claim check');
  const ids = Object.fromEntries(s.map((r) => [r.url, r.id]));
  const nb = nbUpdate(x.db, x.id, [item({ evidence_status: 'supported', refs: [{ kind: 'source', id: ids['https://oeis.org/A005846']! }, { kind: 'source', id: ids['https://en.wikipedia.org/wiki/Heegner_number']! }] })]);
  deriveClaimChecks(x.db, x.id, nb);
  const s2 = listSources(x.db, x.id);
  assert.equal(s2.find((r) => r.url.startsWith('https://oeis'))!.claim_check_state, 'claim_checked');
  assert.equal(s2.find((r) => r.url.startsWith('https://en.wiki'))!.claim_check_state, 'not_checked', 'mentioned-only source never becomes claim-checked');
  // Idempotent: re-registering the same turn adds nothing.
  assert.equal(registerSources(x.db, x.id, t, 'explorer', 'https://oeis.org/A005846'), 0);
});

test('AT-033/034: targeted agent gets the instruction, the peer sees it as public context; Observer instructions go only to the Observer', async () => {
  const x = setup({ cfg: (c) => { c.max_rounds = 3; c.observer_interval = 2; } });
  enqueue(x.db, { discussionId: x.id, target: 'analyst', text: 'Prüfe n = 40', idempotencyKey: 'iv-w6-0001', actor: 'owner' });
  enqueue(x.db, { discussionId: x.id, target: 'observer', text: 'Dokumentiere alle Gegenbeispiele', idempotencyKey: 'iv-w6-0002', actor: 'owner' });
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  const calls = x.runner.calls;
  const a2 = calls.find((r) => r.role === 'analyst' && /round 2/.test(r.prompt))!;
  const e2 = calls.find((r) => r.role === 'explorer' && /round 2/.test(r.prompt))!;
  assert.match(a2.prompt, /Prüfe n = 40/);
  // PROTOCOL.md: targeted requests are public to the debate context after reveal; only the target is tasked.
  assert.match(e2.prompt, /Owner instructions that the peer answered above[\s\S]*Prüfe n = 40/, 'peer sees the targeted instruction as public context');
  assert.ok(!/Owner interventions addressed to you[\s\S]*Prüfe n = 40/.test(e2.prompt), 'the peer is not tasked with it');
  assert.ok(e2.prompt.includes('analyst says hello'), 'peer receives the targeted agent\'s public answer');
  const obs = calls.filter((r) => r.role === 'observer');
  assert.ok(obs.some((r) => r.prompt.includes('Dokumentiere alle Gegenbeispiele') && /not debate tasks/.test(r.prompt)));
  assert.ok(calls.filter((r) => r.role !== 'observer').every((r) => !r.prompt.includes('Dokumentiere')));
});

test('AT-035: notebook intervention carries an immutable item revision snapshot', async () => {
  const x = setup({ cfg: (c) => { c.max_rounds = 3; c.mode = 'manual'; } });
  await start(x); // initial turns, then waits for "next"
  nbUpdate(x.db, x.id, [item({ title: 'Always prime', body: 'claim body v1' })]);
  const r = enqueue(x.db, { discussionId: x.id, target: 'explorer', text: 'Bitte verifizieren', idempotencyKey: 'iv-w6-0003', actor: 'owner', notebookRef: { item_id: 'K1', revision: 1, action: 'verify' } });
  assert.equal(r.intervention.kind, 'notebook');
  appendEvent(x.db, x.id, 'test.tick', 'system', {});
  nbUpdate(x.db, x.id, [item({ operation: 'revise', item_id: 'K1', expected_revision: 1, body: 'claim body v2', reason: 'edit' })]);
  assert.throws(() => enqueue(x.db, { discussionId: x.id, target: 'both', text: 'x', idempotencyKey: 'iv-w6-0004', actor: 'owner', notebookRef: { item_id: 'K1', revision: 9, action: 'deepen' } }), /no revision 9/);
  for (let i = 0; i < 2; i++) { x.c.authorizeNext(x.id, getDiscussion(x.db, x.id).version); x.c.kick(x.id); await x.c.settled(); }
  const e = x.runner.calls.find((c) => c.role === 'explorer' && /round 2/.test(c.prompt))!;
  assert.match(e.prompt, /VERIFY item K1 \(revision 1/); assert.match(e.prompt, /claim body v1/); assert.ok(!e.prompt.includes('claim body v2'));
});

test('AT-036/037: mid-run files and a new objective reach both agents at the next turn; earlier manifests unchanged', async () => {
  const x = setup({ cfg: (c) => { c.max_rounds = 3; c.mode = 'manual'; } });
  await start(x);
  const before = getBrief(x.db, x.id);
  const b = reviseBrief(x.db, x.store, x.id, { objective: 'Find the smallest counterexample', expected_version: getDiscussion(x.db, x.id).version }, [{ name: 'table.csv', data: Buffer.from('n,v\n40,1681\n') }], 'owner');
  assert.equal(b.version, before.version + 1);
  assert.equal(getBrief(x.db, x.id, before.version).attachments.length, before.attachments.length, 'earlier manifest unchanged');
  assert.equal(getBrief(x.db, x.id, 1).original_prompt, 'Is n^2+n+41 always prime?');
  for (let i = 0; i < 2; i++) { x.c.authorizeNext(x.id, getDiscussion(x.db, x.id).version); x.c.kick(x.id); await x.c.settled(); }
  for (const role of ['analyst', 'explorer']) {
    const p = x.runner.calls.find((c) => c.role === role && /round 2/.test(c.prompt))!.prompt;
    assert.match(p, /revised the direction/); assert.match(p, /Find the smallest counterexample/); assert.match(p, /\/inputs\/table\.csv/);
  }
  const ctx = ev(x.db, x.id, 'turn_context').filter((e) => e.brief_version === b.version);
  assert.equal(ctx.length, 2);
});

test('AT-039/040: edit only before claim (supersedes, audit kept); revision of a delivered instruction references it', async () => {
  const x = setup({ cfg: (c) => { c.max_rounds = 3; c.mode = 'manual'; } });
  await start(x);
  const a = enqueue(x.db, { discussionId: x.id, target: 'analyst', text: 'first wording', idempotencyKey: 'iv-w6-0010', actor: 'owner' }).intervention;
  const a2 = enqueue(x.db, { discussionId: x.id, target: 'analyst', text: 'better wording', idempotencyKey: 'iv-w6-0011', actor: 'owner', revisesId: a.id }).intervention;
  assert.equal(a2.revision, 2);
  assert.equal((x.db.prepare('SELECT status FROM intervention WHERE id = ?').get(a.id) as { status: string }).status, 'superseded');
  assert.ok(ev(x.db, x.id, 'intervention_superseded').length === 1, 'audit retained');
  assert.throws(() => enqueue(x.db, { discussionId: x.id, target: 'analyst', text: 'again', idempotencyKey: 'iv-w6-0012', actor: 'owner', revisesId: a.id }), /superseded/);
  // Claimed (in flight) → cannot edit.
  const b = enqueue(x.db, { discussionId: x.id, target: 'explorer', text: 'in flight', idempotencyKey: 'iv-w6-0013', actor: 'owner' }).intervention;
  x.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, started_at) VALUES ('t-fly', ?, 0, 9, 'explorer', 'debate', 'running', '2026-01-01')").run(x.id);
  claimForTurn(x.db, x.id, 'explorer', 't-fly');
  assert.throws(() => enqueue(x.db, { discussionId: x.id, target: 'explorer', text: 'edit', idempotencyKey: 'iv-w6-0014', actor: 'owner', revisesId: b.id }), (e: unknown) => e instanceof AppError && e.code === 'already_claimed');
  x.db.prepare("DELETE FROM delivery WHERE intervention_id = ?").run(b.id); x.db.prepare("DELETE FROM intervention WHERE id = ?").run(b.id); x.db.prepare("DELETE FROM turn WHERE id = 't-fly'").run();
  x.c.authorizeNext(x.id, getDiscussion(x.db, x.id).version); x.c.kick(x.id); await x.c.settled();
  const p = x.runner.calls.find((c) => c.role === 'analyst' && /round 2/.test(c.prompt))!.prompt;
  assert.match(p, /better wording/); assert.ok(!p.includes('first wording'));
  // Delivered → a revision is a new instruction that references it; the delivered one stays delivered.
  const a3 = enqueue(x.db, { discussionId: x.id, target: 'analyst', text: 'refined after your answer', idempotencyKey: 'iv-w6-0015', actor: 'owner', revisesId: a2.id }).intervention;
  assert.equal(a3.revision, 3);
  assert.equal((x.db.prepare('SELECT status FROM intervention WHERE id = ?').get(a2.id) as { status: string }).status, 'delivered');
  for (let i = 0; i < 2; i++) { x.c.authorizeNext(x.id, getDiscussion(x.db, x.id).version); x.c.kick(x.id); await x.c.settled(); }
  const p3 = x.runner.calls.find((c) => c.role === 'analyst' && /round 3/.test(c.prompt))!.prompt;
  assert.match(p3, new RegExp(`Revision 3 of an earlier instruction ${a2.id}`)); assert.match(p3, /refined after your answer/);
});

test('AT-043: cadence change applies to future rounds without duplicate watermark updates', async () => {
  const x = setup({ cfg: (c) => { c.max_rounds = 4; c.mode = 'manual'; c.observer_interval = 'final'; } });
  await start(x);
  const cfg = getConfig(x.db, x.id)!.session; cfg.observer_interval = 1;
  saveConfig(x.db, x.id, cfg, { actor: 'owner' });
  for (let i = 0; i < 4; i++) { x.c.authorizeNext(x.id, getDiscussion(x.db, x.id).version); x.c.kick(x.id); await x.c.settled(); }
  const versions = x.db.prepare('SELECT version, through_seq FROM notebook_version WHERE discussion_id = ? ORDER BY version').all(x.id) as Array<{ version: number; through_seq: number }>;
  assert.ok(versions.length >= 2, 'updates after rounds 2 and 3');
  const ts = versions.map((v) => v.through_seq);
  assert.equal(new Set(ts).size, ts.length, 'no duplicate watermark');
  assert.deepEqual([...ts].sort((a, b) => a - b), ts, 'monotonic');
});

test('AT-044: model change → new native session + continuity notice; effort change keeps the session', async () => {
  const x = setup({ cfg: (c) => { c.max_rounds = 4; c.mode = 'manual'; } });
  await start(x);
  let cfg = getConfig(x.db, x.id)!.session; const oldModel = cfg.roles.analyst.model;
  cfg.roles.analyst.model = 'test-gpt-2'; cfg.roles.analyst.effort = 'medium';
  saveConfig(x.db, x.id, cfg, { actor: 'owner' });
  x.c.authorizeNext(x.id, getDiscussion(x.db, x.id).version); x.c.kick(x.id); await x.c.settled();
  const a2 = x.runner.calls.find((c) => c.role === 'analyst' && /round 2/.test(c.prompt))!;
  assert.equal(a2.model, 'test-gpt-2'); assert.equal(a2.resumeRef, undefined, 'new native session');
  assert.match(a2.prompt, new RegExp(`changed your model from ${oldModel} to test-gpt-2`)); assert.match(a2.prompt, /transcript/);
  assert.equal(ev(x.db, x.id, 'session_changed')[0].new_native_session, true);
  // Effort only: same session resumed, notice given.
  x.c.authorizeNext(x.id, getDiscussion(x.db, x.id).version); x.c.kick(x.id); await x.c.settled();
  cfg = getConfig(x.db, x.id)!.session; cfg.roles.analyst.effort = 'high';
  saveConfig(x.db, x.id, cfg, { actor: 'owner' });
  x.c.authorizeNext(x.id, getDiscussion(x.db, x.id).version); x.c.kick(x.id); await x.c.settled();
  const a3 = x.runner.calls.find((c) => c.role === 'analyst' && /round 3/.test(c.prompt))!;
  assert.ok(a3.resumeRef, 'session kept'); assert.match(a3.prompt, /reasoning effort from medium to high/);
  // F-013 transparency: every analyst turn records how its context was carried (shown as "context rebuilt" in the UI).
  const cont = ev(x.db, x.id, 'turn_started').filter((e) => e.kind === 'debate' || e.kind === 'initial').filter((e) => (x.db.prepare('SELECT role FROM turn WHERE id = ?').get(e.turn_id) as { role: string }).role === 'analyst').map((e) => e.continuity);
  assert.deepEqual(cont, ['new', 'reconstructed', 'native_resume']);
  // Provider cannot change at runtime; an effort the CLI does not accept is rejected.
  cfg = getConfig(x.db, x.id)!.session; cfg.roles.analyst.effort = 'ultra';
  assert.throws(() => saveConfig(x.db, x.id, cfg, { actor: 'owner' }), (e: unknown) => e instanceof AppError && e.code === 'config_invalid');
  cfg = getConfig(x.db, x.id)!.session; (cfg.roles.analyst as { provider: string }).provider = 'anthropic';
  assert.throws(() => saveConfig(x.db, x.id, cfg, { actor: 'owner' }), (e: unknown) => e instanceof AppError && ['immutable_field', 'validation'].includes(e.code));
});

test('AT-077/078: published files become immutable versions with parents; preview/download via the app', async () => {
  const x = setup({ cfg: (c) => { c.max_rounds = 3; }, script: undefined });
  let k = 0;
  x.runner.script = scripted((req) => {
    if (req.role === 'explorer' && req.workspace) {
      mkdirSync(req.workspace, { recursive: true });
      writeFileSync(join(req.workspace, 'notes.md'), `# notes ${k++ < 2 ? 'v1' : 'v2'}`);
      writeFileSync(join(req.workspace, 'same.txt'), 'unchanged');
    }
    return undefined;
  }, x.clock);
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  const arts = listArtifacts(x.db, x.id);
  const notes = arts.filter((a) => a.name === 'notes.md');
  assert.deepEqual(notes.map((a) => [a.version, a.parent_version]), [[1, null], [2, 1]]);
  assert.notEqual(notes[0]!.blob_hash, notes[1]!.blob_hash);
  assert.equal(arts.filter((a) => a.name === 'same.txt').length, 1, 'unchanged file is not re-versioned');
  assert.ok(notes.every((a) => a.turn_id), 'jump to originating turn');
  assert.equal(x.store.get(notes[0]!.blob_hash).toString(), '# notes v1', 'old version still readable (no invisible overwrite)');
  // F-012: later debate prompts name each recorded file version with its origin round and content hash.
  const lastAnalyst = x.runner.calls.filter((c) => c.role === 'analyst' && /round 3/.test(c.prompt)).at(-1)!;
  assert.ok(lastAnalyst.prompt.includes(`${notes[0]!.id} explorer/notes.md v1`), lastAnalyst.prompt.slice(-800));
  assert.ok(lastAnalyst.prompt.includes(`sha256:${notes[0]!.blob_hash.slice(0, 12)}`));
  // Through the app (auth, safe headers).
  setOwnerPassword(x.db, 'correct horse battery staple');
  const app = buildApp(x.db, { allowedHosts: ['h.test'], allowedOrigins: ['https://h.test'], secureCookie: true }, { store: x.store, runnerEnv: undefined as never, controller: x.c });
  const login = await app.inject({ method: 'POST', url: '/api/session', headers: { host: 'h.test', origin: 'https://h.test' }, payload: { password: 'correct horse battery staple' } });
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  const get = (url: string) => app.inject({ url, headers: { host: 'h.test', cookie } });
  assert.equal((await app.inject({ url: `/api/discussions/${x.id}/artifacts`, headers: { host: 'h.test' } })).statusCode, 401);
  const list = (await get(`/api/discussions/${x.id}/artifacts`)).json().artifacts as Array<{ id: string; name: string }>;
  const a1 = list.find((a) => a.name === 'notes.md')!;
  const pv = (await get(`/api/discussions/${x.id}/artifacts/${a1.id}/preview`)).json();
  assert.equal(pv.preview.kind, 'text'); assert.equal(pv.preview.text, '# notes v1');
  const dl = await get(`/api/discussions/${x.id}/artifacts/${a1.id}/download?inline=1`);
  assert.equal(dl.headers['content-type'], 'application/octet-stream', 'non-image never inline');
  assert.match(String(dl.headers['content-disposition']), /^attachment; filename="notes.md"/);
  const src = (await get(`/api/discussions/${x.id}/sources`)).json();
  assert.ok(Array.isArray(src.sources));
  const items = await get(`/api/discussions/${x.id}/notebook/items?q=x`);
  assert.equal(items.statusCode, 200);
});

test('audit F-004/F-017: the default output language is pinned into the brief at creation; later setting changes do not alter it', () => {
  const { db } = tempDb(); const store = new BlobStore(join(mkdtempSync(join(tmpdir(), 'dlx-lang-')), 'blobs'));
  patchPreferences(db, { discussion_language: 'fr' });
  const d = createWithBrief(db, store, { prompt: 'Bonjour' }, [], 'owner');
  patchPreferences(db, { discussion_language: 'de' });
  assert.equal(getBrief(db, d.id).language, 'fr');
  const e = createWithBrief(db, store, { prompt: 'x', language: 'en' }, [], 'owner');
  assert.equal(getBrief(db, e.id).language, 'en', 'explicit choice wins');
});

test('AT-027 (audit F-027): notebook items must carry at least one valid link; unlinked or invalid links are rejected', async () => {
  const x = setup({ cfg: (c) => { c.mode = 'manual'; } });
  await start(x);
  assert.throws(() => nbUpdate(x.db, x.id, [item({ refs: [] })]), /at least one reference/);
  assert.throws(() => nbUpdate(x.db, x.id, [item({ refs: [{ kind: 'message', id: 'no-such-turn' }] })]), /not a committed turn/);
  assert.equal(nbUpdate(x.db, x.id, [item()]).version, 1);
});

test('audit (disk/memory): artifact snapshots are bounded per file and per turn; skipped files are reported', () => {
  const { db } = tempDb(); const base = mkdtempSync(join(tmpdir(), 'dlx-art-')); const store = new BlobStore(join(base, 'blobs'));
  const d = createWithBrief(db, store, { prompt: 'x' }, [], 'owner');
  const dir = join(base, 'pub'); mkdirSync(dir);
  writeFileSync(join(dir, 'a.txt'), 'a'.repeat(60)); writeFileSync(join(dir, 'b.txt'), 'b'.repeat(60)); writeFileSync(join(dir, 'big.bin'), 'c'.repeat(200));
  const out = recordArtifacts(db, store, d.id, 'analyst', 't1', dir, 100, 100);
  assert.deepEqual(out.map((a) => a.name), ['a.txt']);
  const ev = db.prepare("SELECT payload_json FROM event WHERE discussion_id = ? AND kind = 'artifact_skipped'").get(d.id) as { payload_json: string };
  assert.deepEqual(JSON.parse(ev.payload_json).files, ['b.txt', 'big.bin']);
});

test('AT-052 (audit F-052): the report appendix lists remaining disagreements with every position and its references', async () => {
  const x = setup({ cfg: (c) => { c.mode = 'manual'; } });
  await start(x);
  const t = x.db.prepare("SELECT id FROM turn WHERE discussion_id = ? AND status = 'complete' AND role = 'analyst' LIMIT 1").get(x.id) as { id: string };
  nbUpdate(x.db, x.id, [item({ type: 'disagreement', title: 'Is the pattern meaningful?', lifecycle: 'unresolved',
    positions: [{ actor: 'analyst', statement: 'coincidence', refs: [{ kind: 'message', id: t.id }] }, { actor: 'explorer', statement: 'Heegner numbers', refs: [{ kind: 'brief', id: 'v1' }] }] }),
    item({ title: 'settled', lifecycle: 'resolved' })]);
  const md = provenanceMarkdown(provenance(x.db, x.id));
  assert.match(md, /### Remaining disagreements\n\n- K1 Is the pattern meaningful\?/);
  assert.ok(md.includes(`analyst: coincidence (refs: message:${t.id})`)); assert.ok(md.includes('explorer: Heegner numbers (refs: brief:v1)'));
  assert.ok(!/- K2 settled\n  -/.test(md), 'resolved items are not listed as disagreements');
});

test('AT-045 (audit F-045): a failed attempt that was redone successfully is not reported as incomplete work', async () => {
  let failed = false;
  const x = setup({ script: scripted((req) => {
    if (req.role === 'explorer' && /round 2/.test(req.prompt) && !failed) { failed = true; return { result: { status: 'failed', reason: 'process', detail: 'crash' }, submitted: false }; }
    return undefined;
  }), cfg: (c) => { c.max_rounds = 2; } });
  let d = await start(x);
  assert.equal(d.state, 'BLOCKED');
  transition(x.db, x.id, 'resume', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled();
  d = getDiscussion(x.db, x.id); assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  const meta = JSON.parse(getReport(x.db, x.id).meta_json) as { incomplete_turns: unknown[] };
  assert.deepEqual(meta.incomplete_turns, []);
  const obs = x.runner.calls.filter((r) => r.role === 'observer' && /Frozen watermark/.test(r.prompt) && /profile = /.test(r.prompt));
  assert.ok(obs.length > 0 && !obs.some((r) => /Incomplete work to label/.test(r.prompt)));
});

test('F-055/F-056: an older report version is exported with the brief, owner input and notebook as they were then', async () => {
  const x = setup({ cfg: (c) => { c.mode = 'manual'; } });
  await start(x);
  nbUpdate(x.db, x.id, [item({ title: 'Erste Hypothese' })]);
  await new Promise((r) => setTimeout(r, 5));
  const row = (at: string): import('../src/observer.ts').ReportRow => ({ id: 'r-test', version: 1, status: 'draft', watermark: seqBounds(x.db, x.id).max, draft_hash: 'h', markdown: 'Bericht', summary: 'S',
    meta_json: '{}', created_at: at, turn_id: null, epoch: 1, reason: null });
  const v1 = row(new Date().toISOString());
  await new Promise((r) => setTimeout(r, 5));
  reviseBrief(x.db, x.store, x.id, { objective: 'Spätes Ziel', expected_version: getDiscussion(x.db, x.id).version }, [], 'owner');
  enqueue(x.db, { discussionId: x.id, target: 'analyst', text: 'Späte Anweisung', idempotencyKey: 'iv-w6-late1', actor: 'owner' });
  nbUpdate(x.db, x.id, [item({ title: 'Spätere Hypothese' })]);
  const { reportMarkdown, reportJson } = await import('../src/exports.ts');
  const old = reportMarkdown(x.db, x.id, v1);
  assert.ok(old.includes('Erste Hypothese'));
  for (const later of ['Spätes Ziel', 'Späte Anweisung', 'Spätere Hypothese']) assert.ok(!old.includes(later), `older report must not contain "${later}"`);
  const oldJson = JSON.parse(reportJson(x.db, x.id, v1));
  assert.equal(oldJson.brief.version, 1); assert.equal(oldJson.provenance.discussion_ideas.length, 1);
  const cur = reportMarkdown(x.db, x.id, { ...row(new Date(Date.now() + 1000).toISOString()), version: 2 });
  for (const later of ['Spätes Ziel', 'Späte Anweisung', 'Spätere Hypothese']) assert.ok(cur.includes(later), later);
});

test('F-033/F-039: instructions no agent claimed before the run ended become "not_delivered" with an event (not "queued" forever)', async () => {
  const x = setup({ cfg: (c) => { c.mode = 'manual'; } });
  await start(x);
  const { intervention: iv } = enqueue(x.db, { discussionId: x.id, target: 'both', text: 'Zu spät', idempotencyKey: 'iv-w6-late2', actor: 'owner' });
  x.db.prepare("UPDATE delivery SET state = 'delivered' WHERE intervention_id = ? AND role = 'analyst'").run(iv.id); // one recipient already had it
  const { intervention: iv2 } = enqueue(x.db, { discussionId: x.id, target: 'observer', text: 'Auch zu spät', idempotencyKey: 'iv-w6-late3', actor: 'owner' });
  x.db.prepare("UPDATE discussion SET state = 'FINALIZING' WHERE id = ?").run(x.id);
  transition(x.db, x.id, 'complete', { actor: 'controller' });
  const st = (i: string) => (x.db.prepare('SELECT status FROM intervention WHERE id = ?').get(i) as { status: string }).status;
  assert.equal(st(iv.id), 'partially_delivered'); assert.equal(st(iv2.id), 'not_delivered');
  assert.equal(ev(x.db, x.id, 'intervention_not_delivered').length, 2);
  assert.equal((x.db.prepare("SELECT COUNT(*) AS n FROM delivery d JOIN intervention i ON i.id = d.intervention_id WHERE i.discussion_id = ? AND d.state = 'queued'").get(x.id) as { n: number }).n, 0);
});
