// Controller tests with the deterministic FakeRunner (no provider): T-STATE, T-LIMIT, T-QUEUE, T-ISOLATION
// (controller part), T-SCHEMA (notebook), AT-007..016, 018, 020, 030, 032, 041, 042, 081. These are mock
// results and never count as real-provider evidence.
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, type Clock } from '../src/controller.ts';
import { FakeRunner, defaultScript, turnJson, type FakeScript } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks, latestNotebook, applyNotebookUpdate, getReport } from '../src/observer.ts';
import { createWithBrief } from '../src/brief.ts';
import { draftConfig, saveConfig, getConfig, type SessionConfig } from '../src/config.ts';
import { transition, getDiscussion, busyGate } from '../src/state.ts';
import { enqueue } from '../src/interventions.ts';
import { createExport } from '../src/exports.ts';
import { startGate } from '../src/app.ts';
import { AppError, type Db } from '../src/db.ts';
import { tempDb, seedModels } from './helpers.ts';
import { scripted, FakeClock } from './scripts.ts';

interface Ctx { db: Db; c: Controller; runner: FakeRunner; clock: FakeClock; id: string; store: BlobStore }
function setup(o: { script?: FakeScript; cfg?: (c: SessionConfig) => void; clock?: FakeClock; prompt?: string } = {}): Ctx {
  const { db, path } = tempDb(); seedModels(db);
  const base = mkdtempSync(join(tmpdir(), 'dlx-ctl-'));
  const store = new BlobStore(join(base, 'blobs'));
  const clock = o.clock ?? new FakeClock();
  const runner = new FakeRunner(o.script ?? scripted(undefined, clock));
  const c = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(base, 'work')), hooks: observerHooks, clock, perTurnCapMs: 60_000, checkpointMs: 1_000_000 });
  const d = createWithBrief(db, store, { prompt: o.prompt ?? 'Is n^2+n+41 always prime?', language: 'de' }, [{ name: 'data.csv', data: Buffer.from('n,v\n1,43\n') }], 'owner');
  const cfg = draftConfig(db, 'quick'); cfg.observer_interval = 'final'; cfg.final_review = false; o.cfg?.(cfg); // direct synthesis unless a test opts into reviews (w7.test.ts)
  saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  void path;
  return { db, c, runner, clock, id: d.id, store };
}
async function start(x: Ctx) { startGate(x.db, x.id); transition(x.db, x.id, 'start', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled(); return getDiscussion(x.db, x.id); }
const kinds = (db: Db, id: string) => (db.prepare('SELECT kind FROM event WHERE discussion_id = ? ORDER BY seq').all(id) as Array<{ kind: string }>).map((e) => e.kind);
const turnRows = (db: Db, id: string) => db.prepare('SELECT role, round, kind, status, output, metadata_json FROM turn WHERE discussion_id = ? ORDER BY started_at, rowid').all(id) as Array<{ role: string; round: number; kind: string; status: string; output: string; metadata_json: string }>;

test('AT-007/008/009: independent parallel initial turns, reveal barrier, alternation, round cap → direct report → COMPLETED', async () => {
  const x = setup();
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  const t = turnRows(x.db, x.id);
  assert.deepEqual(t.map((r) => `${r.role}:${r.round}:${r.kind}:${r.status}`), [
    'analyst:1:initial:complete', 'explorer:1:initial:complete', 'analyst:2:debate:complete', 'explorer:2:debate:complete', 'analyst:3:debate:complete', 'explorer:3:debate:complete', 'observer:3:notebook:complete', 'observer:3:final:complete']);
  const [a1, e1] = x.runner.calls;
  assert.equal(a1!.published, undefined, 'no peer mount before reveal'); assert.equal(e1!.published, undefined);
  assert.notEqual(a1!.workspace, e1!.workspace);
  assert.ok(!a1!.prompt.includes('explorer says') && !e1!.prompt.includes('analyst says'), 'no peer output before reveal');
  assert.ok(a1!.prompt.includes('Is n^2+n+41 always prime?') && e1!.prompt.includes('Is n^2+n+41 always prime?'), 'same exact brief');
  assert.match(a1!.prompt, /\/inputs\/data\.csv/); assert.match(a1!.prompt, /German/);
  const a2 = x.runner.calls[2]!;
  assert.ok(a2.published, 'published mount after reveal'); assert.ok(a2.resumeRef, 'native resume preferred');
  assert.match(a2.prompt, /explorer says hello/);
  const ev = kinds(x.db, x.id);
  const done = ev.flatMap((k, i) => (k === 'turn_completed' ? [i] : []));
  assert.ok(ev.indexOf('reveal') > done[1]! && ev.indexOf('reveal') < done[2]!, 'reveal after both initial commits, before round 2');
  assert.ok(ev.includes('agent_event'), 'tool events journalled');
  assert.equal(ev.filter((k) => k === 'limit_reached').length, 1);
  const rep = getReport(x.db, x.id);
  assert.equal(rep.status, 'direct_not_reviewed');
  const md = await createExport(x.db, x.store, x.id, { format: 'md' });
  assert.match(x.store.get(md.sha256).toString(), /NOT reviewed/);
  assert.match(x.store.get(md.sha256).toString(), /e\^\{i\\pi\}\+1=0/);
  const js = JSON.parse(x.store.get((await createExport(x.db, x.store, x.id, { format: 'json' })).sha256).toString());
  assert.equal(js.report.status, 'direct_not_reviewed'); assert.equal(js.brief.original_prompt, 'Is n^2+n+41 always prime?');
});

test('AT-008: initial turns overlap in time (parallel) and one failure preserves the other; resume retries only the missing side', async () => {
  let running = 0, maxRunning = 0;
  const clock = new FakeClock();
  const x = setup({ clock, script: scripted((req, n) => {
    if (req.role === 'explorer' && n <= 2) return { result: { status: 'failed', reason: 'auth', detail: 'not logged in' }, submitted: false, delayMs: 5 };
    return undefined;
  }, clock) });
  const orig = x.runner.run.bind(x.runner);
  x.runner.run = async (r) => { running++; maxRunning = Math.max(maxRunning, running); await new Promise((s) => setTimeout(s, 5)); try { return await orig(r); } finally { running--; } };
  let d = await start(x);
  assert.equal(maxRunning, 2, 'both initial turns ran concurrently');
  assert.equal(d.state, 'BLOCKED'); assert.match(d.block_reason!, /login/);
  assert.deepEqual(turnRows(x.db, x.id).map((r) => `${r.role}:${r.status}`), ['analyst:complete', 'explorer:failed']);
  transition(x.db, x.id, 'resume', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled();
  d = getDiscussion(x.db, x.id);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  assert.equal(x.runner.calls.filter((r) => r.role === 'analyst' && r.prompt.includes('INDEPENDENT')).length, 1, 'completed side not repeated');
});

test('AT-010: adaptive stops only when both recommend conclude at the end of the same round ≥ 2; fixed ignores it', async () => {
  const conclude = scripted((req, n) => req.schema === 'turn' ? { result: { status: 'complete', reason: 'none', structured: turnJson(`${req.role} ${n}`, 'conclude'), sessionRef: '00000000-0000-4000-8000-000000000001' } } : undefined);
  const a = setup({ script: conclude, cfg: (c) => { c.max_rounds = 6; } });
  await start(a);
  assert.equal(Math.max(...turnRows(a.db, a.id).filter((r) => r.role !== 'observer').map((r) => r.round)), 2, 'round 1 conclude ignored; stops after round 2');
  const f = setup({ script: conclude, cfg: (c) => { c.max_rounds = 4; c.mode = 'fixed'; } });
  await start(f);
  assert.equal(turnRows(f.db, f.id).filter((r) => r.role !== 'observer').length, 8, 'fixed runs all 4 rounds');
  const one = scripted((req, n) => req.schema === 'turn' ? { result: { status: 'complete', reason: 'none', structured: turnJson(`${req.role} ${n}`, req.role === 'analyst' ? 'conclude' : 'continue') } } : undefined);
  const m = setup({ script: one, cfg: (c) => { c.max_rounds = 4; } });
  await start(m);
  assert.equal(turnRows(m.db, m.id).filter((r) => r.role !== 'observer').length, 8, 'one-sided conclude continues');
});

test('AT-010 manual: start authorizes initial turns; each further turn needs explicit authorization', async () => {
  const x = setup({ cfg: (c) => { c.mode = 'manual'; } });
  let d = await start(x);
  assert.equal(d.state, 'DEBATE'); assert.equal(turnRows(x.db, x.id).length, 2);
  d = x.c.authorizeNext(x.id, d.version); x.c.kick(x.id); await x.c.settled();
  assert.equal(turnRows(x.db, x.id).length, 3);
  assert.throws(() => x.c.authorizeNext(x.id, d.version), (e: AppError) => e.status === 409);
});

test('T-SCHEMA: malformed turn metadata defaults to continue without retry', async () => {
  const x = setup({ script: scripted((req) => req.schema === 'turn' && req.role === 'analyst' ? { result: { status: 'complete', reason: 'none', finalText: 'plain markdown, no JSON' } } : undefined) });
  await start(x);
  const a = turnRows(x.db, x.id).filter((r) => r.role === 'analyst');
  assert.equal(a.length, 3, 'no extra calls for metadata');
  assert.equal(a[0]!.output, 'plain markdown, no JSON');
  const m = JSON.parse(a[0]!.metadata_json); assert.equal(m.recommendation, 'continue'); assert.equal(m.metadata_invalid, true);
});

test('AT-012/013: pause finishes the current turn then pauses; interrupt kills the active turn, keeps partial output', async () => {
  const x = setup({ script: scripted((req) => req.schema === 'turn' && /round 2/.test(req.prompt) && req.role === 'analyst' ? { ...defaultScript(req, 99), delayMs: 200 } : undefined) });
  startGate(x.db, x.id); transition(x.db, x.id, 'start', { actor: 'owner' }); x.c.kick(x.id);
  while (turnRows(x.db, x.id).length < 3) await new Promise((r) => setTimeout(r, 5));
  transition(x.db, x.id, 'pause', { actor: 'owner' }); x.c.kick(x.id);
  await x.c.settled();
  let d = getDiscussion(x.db, x.id);
  assert.equal(d.state, 'PAUSED'); assert.equal(turnRows(x.db, x.id)[2]!.status, 'complete', 'current turn finished');
  assert.equal(d.next_role, 'explorer');
  transition(x.db, x.id, 'resume', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled();
  assert.equal(getDiscussion(x.db, x.id).state, 'COMPLETED');

  const y = setup({ script: scripted((req) => req.schema === 'turn' && /round 2/.test(req.prompt) && req.role === 'analyst' ? { ...defaultScript(req, 98), delayMs: 5_000 } : undefined) });
  enqueue(y.db, { discussionId: y.id, target: 'analyst', text: 'consider n=40', idempotencyKey: 'iv-000001', actor: 'owner' });
  startGate(y.db, y.id); transition(y.db, y.id, 'start', { actor: 'owner' }); y.c.kick(y.id);
  while (turnRows(y.db, y.id).length < 3) await new Promise((r) => setTimeout(r, 5));
  const t0 = Date.now();
  transition(y.db, y.id, 'interrupt', { actor: 'owner' }); y.c.kick(y.id); await y.c.settled();
  assert.ok(Date.now() - t0 < 2_000, 'interrupt does not wait for the turn');
  d = getDiscussion(y.db, y.id);
  assert.equal(d.state, 'PAUSED');
  const t = turnRows(y.db, y.id)[2]!;
  assert.equal(t.status, 'cancelled'); assert.equal(t.output, 'partial text before interrupt');
  const del = y.db.prepare('SELECT state FROM delivery').get() as { state: string };
  assert.equal(del.state, 'unknown', 'delivery of an interrupted submitted turn is UNKNOWN, never resent');
});

test('T-QUEUE: interventions reach only the target at the next safe boundary (held during isolation); pause_first pauses', async () => {
  const x = setup({ cfg: (c) => { c.max_rounds = 3; } });
  enqueue(x.db, { discussionId: x.id, target: 'explorer', text: 'Prüfe n = 40 explizit', idempotencyKey: 'iv-000002', actor: 'owner' });
  await start(x);
  const calls = x.runner.calls;
  assert.ok(!calls[0]!.prompt.includes('Prüfe n = 40') && !calls[1]!.prompt.includes('Prüfe n = 40'), 'held until reveal');
  const e2 = calls.find((r) => r.role === 'explorer' && /round 2/.test(r.prompt))!;
  assert.match(e2.prompt, /Prüfe n = 40 explizit/);
  assert.ok(!calls.find((r) => r.role === 'analyst' && /round 2/.test(r.prompt))!.prompt.includes('Prüfe n = 40'));
  assert.equal((x.db.prepare('SELECT status FROM intervention').get() as { status: string }).status, 'delivered');

  const y = setup({ cfg: (c) => { c.max_rounds = 3; } });
  let d = await (async () => { startGate(y.db, y.id); transition(y.db, y.id, 'start', { actor: 'owner' }); enqueue(y.db, { discussionId: y.id, target: 'both', text: 'Stop and think', timing: 'pause_first', idempotencyKey: 'iv-000003', actor: 'owner' }); y.c.kick(y.id); await y.c.settled(); return getDiscussion(y.db, y.id); })();
  assert.equal(d.state, 'PAUSED');
  assert.ok(kinds(y.db, y.id).includes('pause_first_triggered'));
  transition(y.db, y.id, 'resume', { actor: 'owner' }); y.c.kick(y.id); await y.c.settled();
  d = getDiscussion(y.db, y.id);
  assert.equal(d.state, 'COMPLETED');
  assert.match(y.runner.calls.find((r) => r.role === 'analyst' && /round 2/.test(r.prompt))!.prompt, /Stop and think/);
});

test('T-QUEUE/T-STATE: UNKNOWN outcome blocks; resume requires acknowledgement; never auto-resubmitted', async () => {
  const x = setup({ script: scripted((req, n) => req.role === 'analyst' && /round 2/.test(req.prompt) && n === 3 ? { result: { status: 'unknown', reason: 'unknown', detail: 'stream ended without terminal record' } } : undefined) });
  let d = await start(x);
  assert.equal(d.state, 'BLOCKED');
  const before = x.runner.calls.length;
  assert.throws(() => x.c.acknowledgeUnknown(x.id, false), /UNKNOWN/);
  x.c.kick(x.id); await x.c.settled();
  assert.equal(x.runner.calls.length, before, 'kicking a blocked discussion never resubmits');
  x.c.acknowledgeUnknown(x.id, true);
  transition(x.db, x.id, 'resume', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled();
  d = getDiscussion(x.db, x.id);
  assert.equal(d.state, 'COMPLETED');
  assert.equal(turnRows(x.db, x.id).filter((r) => r.status === 'unknown').length, 1, 'unknown attempt preserved');
});

test('AT-081/T-STATE: restart recovery marks in-flight turns UNKNOWN and blocks; clean running states continue server-side', async () => {
  const x = setup({ script: scripted((req) => req.role === 'explorer' && /round 2/.test(req.prompt) ? { ...defaultScript(req, 77), delayMs: 10_000 } : undefined) });
  startGate(x.db, x.id); transition(x.db, x.id, 'start', { actor: 'owner' }); x.c.kick(x.id);
  while (turnRows(x.db, x.id).length < 4) await new Promise((r) => setTimeout(r, 5));
  // Simulate a crash: a fresh controller over the same DB while the old in-memory loop is discarded.
  const c2 = new Controller({ clearance: TEST_CLEARANCE, db: x.db, runner: new FakeRunner(scripted()), store: x.store, workspaces: x.c.ws, hooks: observerHooks, clock: x.clock, perTurnCapMs: 60_000 });
  const r = c2.recover();
  assert.equal(r.unknownTurns, 1);
  await c2.settled();
  const d = getDiscussion(x.db, x.id);
  assert.equal(d.state, 'BLOCKED'); assert.match(d.block_reason!, /restarted/);
  x.c.kick(x.id); // old loop gets aborted by test end
  for (const a of (x.c as unknown as { aborts: Map<string, Set<AbortController>> }).aborts.get(x.id) ?? []) a.abort();
  await x.c.settled();

  const y = setup({ cfg: (c) => { c.mode = 'manual'; } });
  await start(y);
  const c3 = new Controller({ clearance: TEST_CLEARANCE, db: y.db, runner: y.runner, store: y.store, workspaces: y.c.ws, hooks: observerHooks, clock: y.clock });
  assert.equal(c3.recover().unknownTurns, 0);
  await c3.settled();
  assert.equal(getDiscussion(y.db, y.id).state, 'DEBATE');
});

test('AT-016/T-LIMIT: active time cap with final reserve stops debate; no extra spend after the cap', async () => {
  const clock = new FakeClock();
  // quick: 25 min total, 10 min reserve. Each turn costs 4 min of fake wall clock; parallel initial counted once.
  const x = setup({ clock, script: scripted(undefined, clock, 4 * 60_000), cfg: (c) => { c.max_rounds = 30; } });
  const d = await start(x);
  const t = turnRows(x.db, x.id);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  assert.ok(kinds(x.db, x.id).includes('limit_reached'));
  const lr = x.db.prepare("SELECT payload_json FROM event WHERE discussion_id = ? AND kind = 'limit_reached'").get(x.id) as { payload_json: string };
  assert.equal(JSON.parse(lr.payload_json).reason, 'reserve_reached');
  assert.ok(t.filter((r) => r.role !== 'observer').length <= 4);
  assert.ok(x.runner.calls.every((r) => r.deadlineMs <= 60_000));
  // 2026-12-06 (owner's first real run): the debate ran up to the reserve, so the final notebook reconciliation was
  // skipped ("no budget before final reserve") and the notebook stayed stale. It belongs to the final phase and may
  // use the reserve (leaving 1 min per planned report turn).
  assert.ok(kinds(x.db, x.id).includes('notebook_version'), 'final reconciliation ran from the reserve');
  assert.equal(x.db.prepare("SELECT COUNT(*) AS n FROM event WHERE discussion_id = ? AND kind = 'notebook_stale'").get(x.id)!.n, 0);

  const clock2 = new FakeClock();
  const y = setup({ clock: clock2, script: scripted(undefined, clock2, 8 * 60_000), cfg: (c) => { c.max_rounds = 30; c.final_reserve_ms = 2 * 60_000; c.max_active_ms = 15 * 60_000; } });
  const d2 = await start(y);
  assert.equal(d2.state, 'BLOCKED', 'no time left for the final report → BLOCKED, never fake COMPLETED');
  assert.match(d2.block_reason!, /final report/);
});

test('T-SCHEMA/T-PROVENANCE: notebook cadence, stable IDs, stale base and invalid refs rejected atomically', async () => {
  const x = setup({ cfg: (c) => { c.observer_interval = 1; c.max_rounds = 2; } });
  await start(x);
  const nb = latestNotebook(x.db, x.id);
  assert.ok(nb.version >= 2, `notebook versions: ${nb.version}`);
  assert.deepEqual(nb.items.map((i) => i.id).slice(0, 2), ['K1', 'K2']);
  const v = nb.version;
  assert.throws(() => applyNotebookUpdate(x.db, x.id, { base_version: v - 1, through_seq: nb.through_seq + 1, overview: 'o', changes: [] }, { expectedThroughSeq: nb.through_seq + 1, observerTurnId: null }), /stale base_version/);
  const bad = { base_version: v, through_seq: nb.through_seq, overview: 'o', changes: [
    { operation: 'revise' as const, item_id: 'K1', expected_revision: 1, type: 'hypothesis', title: 't', body: 'b', lifecycle: 'rejected', evidence_status: 'contradicted', positions: [], refs: [{ kind: 'message' as const, id: 'not-a-turn' }], reason: 'r' }] };
  assert.throws(() => applyNotebookUpdate(x.db, x.id, bad, { expectedThroughSeq: nb.through_seq, observerTurnId: null }), /not a committed turn/);
  assert.equal(latestNotebook(x.db, x.id).version, v, 'no mutation on error');
  const good = { ...bad, changes: [{ ...bad.changes[0]!, refs: [{ kind: 'knowledge' as const, id: 'K2' }] }] };
  const after = applyNotebookUpdate(x.db, x.id, good, { expectedThroughSeq: nb.through_seq, observerTurnId: null });
  const k1 = after.items.find((i) => i.id === 'K1')!;
  assert.equal(k1.revision, 2); assert.equal(k1.lifecycle, 'rejected', 'rejected ideas are kept, not deleted');
  assert.throws(() => applyNotebookUpdate(x.db, x.id, { ...good, base_version: after.version, changes: [{ ...good.changes[0]!, expected_revision: 1 }] }, { expectedThroughSeq: nb.through_seq, observerTurnId: null }), /expected revision/);
  const dup = { base_version: after.version, through_seq: nb.through_seq, overview: 'o', changes: [{ ...good.changes[0]!, expected_revision: 2 }, { ...good.changes[0]!, expected_revision: 2 }] };
  assert.throws(() => applyNotebookUpdate(x.db, x.id, dup, { expectedThroughSeq: nb.through_seq, observerTurnId: null }), /duplicate/);
  const createWithId = { base_version: after.version, through_seq: nb.through_seq, overview: 'o', changes: [{ ...good.changes[0]!, operation: 'create' as const, item_id: 'K99', expected_revision: null }] };
  assert.throws(() => applyNotebookUpdate(x.db, x.id, createWithId, { expectedThroughSeq: nb.through_seq, observerTurnId: null }), /create requires/);
});

test('observer output that fails validation leaves the notebook unchanged and marks it', async () => {
  const x = setup({ cfg: (c) => { c.observer_interval = 1; c.max_rounds = 2; }, script: scripted((req) => req.schema === 'notebook-update' ? { result: { status: 'complete', reason: 'none', structured: { base_version: 7, through_seq: 0, overview: 'x', changes: [] } } } : undefined) });
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  assert.equal(latestNotebook(x.db, x.id).version, 0);
  assert.ok(kinds(x.db, x.id).includes('notebook_rejected'));
});

test('sequential initial mode: explorer sees the analyst initial position', async () => {
  const x = setup({ cfg: (c) => { c.initial_mode = 'sequential'; c.max_rounds = 2; } });
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  const e1 = x.runner.calls[1]!;
  assert.equal(e1.role, 'explorer'); assert.match(e1.prompt, /Sequential mode/); assert.match(e1.prompt, /analyst says hello/);
  assert.ok(!x.runner.calls[0]!.published);
});

test('native resume unavailable → transparent reconstruction from the full transcript file', async () => {
  const x = setup({ script: scripted((req, n) => req.schema === 'turn' ? { result: { status: 'complete', reason: 'none', structured: turnJson(`${req.role} msg ${n}`) } } : undefined), cfg: (c) => { c.max_rounds = 2; } });
  await start(x);
  const a2 = x.runner.calls.find((r) => r.role === 'analyst' && /round 2/.test(r.prompt))!;
  assert.equal(a2.resumeRef, undefined);
  assert.match(a2.prompt, /\/published\/_context\/analyst\/transcript\.md/);
  assert.ok(a2.published, 'transcript is reachable through the read-only published mount');
  assert.match(a2.prompt, /Original brief/);
});

test('audit F-013: a failed native resume drops the dead session; the next attempt reconstructs from the transcript', async () => {
  let failed = false;
  const x = setup({ script: scripted((req) => {
    if (req.role === 'analyst' && req.resumeRef && !failed) { failed = true; return { result: { status: 'failed', reason: 'process', detail: 'session not found' }, submitted: false }; }
    return undefined;
  }), cfg: (c) => { c.max_rounds = 2; } });
  let d = await start(x);
  assert.ok(failed, 'the resume attempt happened'); assert.equal(d.state, 'BLOCKED');
  assert.ok(kinds(x.db, x.id).includes('session_reset'));
  transition(x.db, x.id, 'resume', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled();
  d = getDiscussion(x.db, x.id);
  const retry = x.runner.calls.filter((r) => r.role === 'analyst' && /round 2/.test(r.prompt)).at(-1)!;
  assert.equal(retry.resumeRef, undefined); assert.match(retry.prompt, /transcript\.md/);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
});

test('AT-032: limit change after start is versioned; caps below progress rejected', async () => {
  const x = setup({ cfg: (c) => { c.mode = 'manual'; } });
  const d = await start(x);
  const cfg = draftConfig(x.db, 'quick'); cfg.observer_interval = 'final'; cfg.final_review = false; cfg.mode = 'manual'; cfg.max_rounds = 10;
  const r = saveConfig(x.db, x.id, cfg, { actor: 'owner', expectedVersion: d.version });
  assert.equal(r.version, 2);
  cfg.max_rounds = 0;
  assert.throws(() => saveConfig(x.db, x.id, cfg, { actor: 'owner' }), /validation|round/);
});

test('review #2: a submitted turn that times out is never re-sent without owner acknowledgement', async () => {
  const x = setup({ script: scripted((req, n) => req.role === 'analyst' && /round 2/.test(req.prompt) && n === 3 ? { result: { status: 'failed', reason: 'timeout', detail: 'deadline' }, submitted: true } : undefined) });
  let d = await start(x);
  assert.equal(d.state, 'BLOCKED'); assert.match(d.block_reason!, /acknowledgement/);
  const before = x.runner.calls.length;
  assert.throws(() => x.c.acknowledgeUnknown(x.id, false), /UNKNOWN|acknowledge/);
  x.c.kick(x.id); await x.c.settled();
  assert.equal(x.runner.calls.length, before);
  x.c.acknowledgeUnknown(x.id, true);
  transition(x.db, x.id, 'resume', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled();
  d = getDiscussion(x.db, x.id);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  // A failure before submission (e.g. login missing) leaves the slot open: resume retries without acknowledgement.
  const y = setup({ script: scripted((req, n) => req.role === 'analyst' && /round 2/.test(req.prompt) && n === 3 ? { result: { status: 'failed', reason: 'auth', detail: 'not logged in' }, submitted: false } : undefined) });
  assert.equal((await start(y)).state, 'BLOCKED');
  y.c.acknowledgeUnknown(y.id, false);
  transition(y.db, y.id, 'resume', { actor: 'owner' }); y.c.kick(y.id); await y.c.settled();
  assert.equal(getDiscussion(y.db, y.id).state, 'COMPLETED');
});

test('review #3: sequential mode delivers queued interventions in round 2, not silently in round 1', async () => {
  const x = setup({ cfg: (c) => { c.initial_mode = 'sequential'; c.max_rounds = 3; } });
  enqueue(x.db, { discussionId: x.id, target: 'both', text: 'Beachte n = 40', idempotencyKey: 'iv-000010', actor: 'owner' });
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  for (const r of x.runner.calls.slice(0, 2)) assert.ok(!r.prompt.includes('Beachte n = 40'), 'not in initial positions');
  for (const role of ['analyst', 'explorer']) assert.match(x.runner.calls.find((r) => r.role === role && /round 2/.test(r.prompt))!.prompt, /Beachte n = 40/);
});

test('review #4: a preflight failure can be resumed after the cause is fixed', async () => {
  const x = setup();
  let fail = true;
  x.runner.prepare = async () => { if (fail) throw new Error('docker unavailable'); };
  let d = await start(x);
  assert.equal(d.state, 'BLOCKED'); assert.equal(d.resume_state, 'PREFLIGHT');
  fail = false;
  transition(x.db, x.id, 'resume', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled();
  d = getDiscussion(x.db, x.id);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
});

test('review #5/#6: recovery fails stale running jobs; a paused refresh cannot run beside another active discussion', async () => {
  const x = setup({ cfg: (c) => { c.mode = 'manual'; } });
  await start(x);
  transition(x.db, x.id, 'pause', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled();
  assert.equal(getDiscussion(x.db, x.id).state, 'PAUSED');
  x.db.prepare("INSERT INTO job (id, discussion_id, kind, state, idempotency_key, created_at, updated_at) VALUES ('j-stale', ?, 'notebook_refresh', 'running', 'nb-stale', '2026-01-01', '2026-01-01')").run(x.id);
  const c2 = new Controller({ clearance: TEST_CLEARANCE, db: x.db, runner: x.runner, store: x.store, workspaces: x.c.ws, hooks: observerHooks, clock: x.clock });
  c2.recover(); await c2.settled();
  assert.equal((x.db.prepare("SELECT state FROM job WHERE id = 'j-stale'").get() as { state: string }).state, 'failed');
  assert.ok(kinds(x.db, x.id).includes('job_failed'));
  // Another discussion is running → refresh of the paused one is refused (one active debate).
  const other = createWithBrief(x.db, x.store, { prompt: 'other', language: 'de' }, [], 'owner');
  x.db.prepare("UPDATE discussion SET state = 'DEBATE' WHERE id = ?").run(other.id);
  assert.throws(() => c2.requestNotebookRefresh(x.id), (e: unknown) => e instanceof AppError && e.code === 'busy');
  x.db.prepare("UPDATE discussion SET state = 'PAUSED' WHERE id = ?").run(other.id);
  const j = c2.requestNotebookRefresh(x.id);
  assert.equal(j.coalesced, false);
  // While that refresh is queued, starting another discussion waits.
  assert.throws(() => startGate(x.db, other.id), (e: unknown) => e instanceof AppError && (e.code === 'busy' || e.code === 'config_invalid'));
});

test('audit F-030 (HIGH): a refresh queued before End is dropped, never waits forever and never blocks another discussion', async () => {
  const x = setup({ cfg: (c) => { c.mode = 'manual'; } });
  await start(x);
  transition(x.db, x.id, 'pause', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled();
  // Queued while PAUSING-like timing: insert directly, then the owner ends before it ran.
  x.db.prepare("INSERT INTO job (id, discussion_id, kind, state, idempotency_key, created_at, updated_at) VALUES ('j-q', ?, 'notebook_refresh', 'queued', 'nb-q', '2026-01-01', '2026-01-01')").run(x.id);
  transition(x.db, x.id, 'end', { actor: 'owner' });
  assert.equal((x.db.prepare("SELECT state FROM job WHERE id = 'j-q'").get() as { state: string }).state, 'failed');
  const other = createWithBrief(x.db, x.store, { prompt: 'other', language: 'de' }, [], 'owner');
  x.db.prepare("UPDATE discussion SET state = 'COMPLETED' WHERE id = ?").run(x.id);
  assert.doesNotThrow(() => busyGate(x.db, other.id));
  // A leftover queued refresh on a finished discussion (older data) is cleaned up on restart.
  x.db.prepare("INSERT INTO job (id, discussion_id, kind, state, idempotency_key, created_at, updated_at) VALUES ('j-old', ?, 'notebook_refresh', 'queued', 'nb-old', '2026-01-01', '2026-01-01')").run(x.id);
  new Controller({ clearance: TEST_CLEARANCE, db: x.db, runner: x.runner, store: x.store, workspaces: x.c.ws, hooks: observerHooks, clock: x.clock }).recover();
  assert.equal((x.db.prepare("SELECT state FROM job WHERE id = 'j-old'").get() as { state: string }).state, 'failed');
});

test('AT-005 (owner decision 2026-12-05): model/effort go unchanged to the CLI; a CLI rejection blocks with a clear message, no retry, no substitution', async () => {
  const x = setup({ script: (req, n) => req.role === 'explorer'
    ? { result: { status: 'failed', reason: 'unsupported_model', detail: 'model "test-claude" not available' }, submitted: false }
    : defaultScript(req, n) });
  const d = await start(x);
  assert.equal(d.state, 'BLOCKED'); assert.match(String(d.block_reason), /CLI rejected the configured model or effort/);
  const ex = x.runner.calls.filter((c) => c.role === 'explorer');
  assert.equal(ex.length, 1, 'never retried automatically');
  assert.equal(ex[0]!.model, 'test-claude', 'exact owner choice passed through'); assert.equal(ex[0]!.effort, getConfig(x.db, x.id)!.session.roles.explorer.effort);
  assert.ok(x.runner.calls.every((c) => c.role !== 'explorer' || c.model === 'test-claude'), 'no substitute model tried');
});
