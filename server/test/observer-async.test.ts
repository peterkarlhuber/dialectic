// F-031 (UJ-08): the Observer is an independent job on a committed watermark, serialized per notebook; the debate
// continues while it works. Deterministic FakeRunner tests (TEST-ONLY), no real provider call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, monotonic } from '../src/controller.ts';
import { FakeRunner, type FakeScript } from '../src/fake-runner.ts';
import type { TurnRequest } from '../src/providers.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks, latestNotebook } from '../src/observer.ts';
import { createWithBrief } from '../src/brief.ts';
import { draftConfig, saveConfig, type SessionConfig } from '../src/config.ts';
import { transition, getDiscussion } from '../src/state.ts';
import { startGate } from '../src/app.ts';
import { enqueue } from '../src/interventions.ts';
import { TEST_CLEARANCE, type ClearanceGuard } from '../src/clearance.ts';
import { now, type Db } from '../src/db.ts';
import { tempDb, seedModels } from './helpers.ts';
import { scripted } from './scripts.ts';

interface Span { role: string; schema: string | null; start: number; end: number; prompt: string; deadlineMs: number }
interface Ctx { db: Db; c: Controller; runner: FakeRunner; id: string; spans: Span[]; maxObservers: () => number }

const isObs = (s: { schema?: string | null }) => s.schema === 'notebook-update';

function setup(o: { observerMs?: number; debateMs?: number; parallel?: boolean; cfg?: (c: SessionConfig) => void; clearance?: ClearanceGuard;
  over?: (req: TurnRequest, n: number) => ReturnType<FakeScript> | undefined } = {}): Ctx {
  const { db } = tempDb(); seedModels(db);
  const base = mkdtempSync(join(tmpdir(), 'dlx-obs-'));
  const store = new BlobStore(join(base, 'blobs'));
  const inner = scripted(o.over);
  const spans: Span[] = []; let running = 0; let max = 0;
  const runner = new FakeRunner((req, n) => {
    const r = inner(req, n);
    return { ...r, delayMs: r.delayMs ?? (isObs(req) ? o.observerMs ?? 120 : o.debateMs ?? 15) };
  });
  const run = runner.run.bind(runner);
  runner.run = async (req) => {
    const s: Span = { role: req.role, schema: req.schema ?? null, start: performance.now(), end: 0, prompt: req.prompt, deadlineMs: req.deadlineMs };
    spans.push(s); if (isObs(req)) { running++; max = Math.max(max, running); }
    try { return await run(req); } finally { s.end = performance.now(); if (isObs(req)) running--; }
  };
  const c = new Controller({ clearance: o.clearance ?? TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(base, 'work')), hooks: observerHooks,
    clock: monotonic, perTurnCapMs: 60_000, checkpointMs: 1_000_000, observerParallel: o.parallel ?? true });
  const d = createWithBrief(db, store, { prompt: 'Is n^2+n+41 always prime?', language: 'en' }, [], 'owner');
  const cfg = draftConfig(db, 'quick'); cfg.mode = 'fixed'; cfg.max_rounds = 4; cfg.observer_interval = 1; cfg.final_review = false; o.cfg?.(cfg);
  saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  return { db, c, runner, id: d.id, spans, maxObservers: () => max };
}
function begin(x: Ctx) { startGate(x.db, x.id); transition(x.db, x.id, 'start', { actor: 'owner' }); x.c.kick(x.id); }
async function until(cond: () => boolean, ms = 5000) { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition'); await new Promise((r) => setTimeout(r, 2)); } }
const obsSpans = (x: Ctx) => x.spans.filter(isObs);
const debSpans = (x: Ctx) => x.spans.filter((s) => s.schema === 'turn');
const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
const jobs = (x: Ctx) => x.db.prepare("SELECT state FROM job WHERE discussion_id = ? AND kind = 'notebook_refresh'").all(x.id) as Array<{ state: string }>;
const kinds = (x: Ctx) => (x.db.prepare('SELECT kind FROM event WHERE discussion_id = ? ORDER BY seq').all(x.id) as Array<{ kind: string }>).map((r) => r.kind);

test('F-031 #1 #2 #3: the Observer works in the background, overlapping debate turns; the debate goes on; one job per notebook', async () => {
  const x = setup();
  begin(x); await x.c.settled();
  assert.equal(getDiscussion(x.db, x.id).state, 'COMPLETED', getDiscussion(x.db, x.id).block_reason ?? '');
  const obs = obsSpans(x); const deb = debSpans(x);
  assert.ok(obs.length >= 2, 'cadence jobs ran');
  assert.ok(obs.some((o) => deb.some((t) => overlaps(o, t))), '#1 an Observer turn overlaps a debate turn in time');
  assert.ok(obs.some((o) => deb.some((t) => t.start > o.start && t.start < o.end)), '#2 a debate turn STARTED while the Observer was still working');
  assert.equal(x.maxObservers(), 1, '#3 never two Observer jobs at once');
  assert.ok(jobs(x).every((j) => j.state !== 'queued' && j.state !== 'running'), 'no job left behind');
});

test('F-031 #4 #5 #6: requests during a running job are coalesced and still honoured; each job uses its committed watermark; notebook versions stay atomic', async () => {
  const x = setup({ observerMs: 150, cfg: (c) => { c.observer_interval = 'final'; c.mode = 'manual'; c.max_rounds = 3; } });
  begin(x); await x.c.settled(); // manual mode: initial positions, waits for "next"
  const first = x.c.requestNotebookRefresh(x.id);
  await until(() => x.c.observerBusy(x.id));
  // While it runs the debate continues (manual next) and two more refreshes are requested.
  x.c.authorizeNext(x.id, getDiscussion(x.db, x.id).version); x.c.kick(x.id);
  const second = x.c.requestNotebookRefresh(x.id); const third = x.c.requestNotebookRefresh(x.id);
  assert.equal(first.coalesced, false); assert.equal(second.coalesced, false, 'a new request while a job RUNS is queued, not lost');
  assert.equal(third.coalesced, true); assert.equal(third.job_id, second.job_id, 'further requests merge into the queued one');
  await x.c.settled();
  assert.ok(jobs(x).every((j) => j.state === 'done'), JSON.stringify(jobs(x)));
  const versions = x.db.prepare('SELECT version, through_seq, json FROM notebook_version WHERE discussion_id = ? ORDER BY version').all(x.id) as Array<{ version: number; through_seq: number; json: string }>;
  assert.deepEqual(versions.map((v) => v.version), versions.map((_, i) => i + 1), '#6 consecutive versions, no gaps or duplicates');
  for (let i = 1; i < versions.length; i++) assert.ok(versions[i]!.through_seq > versions[i - 1]!.through_seq, '#4 the later job covers newer material');
  // #5: every notebook version cites only turns committed at or before its own watermark, and equals the frozen watermark of its prompt.
  const obs = obsSpans(x);
  for (const v of versions) {
    assert.ok(obs.some((o) => o.prompt.includes(`through_seq = ${v.through_seq}`)), `version ${v.version} stored with the prompt's frozen watermark`);
    const refs = (JSON.parse(v.json) as { items: Array<{ positions: Array<{ refs: Array<{ kind: string; id: string }> }> }> }).items.flatMap((i) => i.positions.flatMap((p) => p.refs)).filter((r) => r.kind === 'message');
    for (const r of refs) {
      const seq = (x.db.prepare("SELECT seq FROM event WHERE discussion_id = ? AND turn_id = ? AND kind = 'turn_completed'").get(x.id, r.id) as { seq: number }).seq;
      assert.ok(seq <= v.through_seq, 'cited turn committed within the watermark');
    }
  }
  assert.ok(versions.length >= 2);
});

test('F-031 #7: a failing Observer job does not stop the debate', async () => {
  const x = setup({ over: (req) => isObs(req) && /cadence/.test(req.prompt) ? { result: { status: 'failed', reason: 'process', detail: 'observer crashed' }, submitted: false } : undefined });
  begin(x); await x.c.settled();
  const d = getDiscussion(x.db, x.id);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  assert.ok(kinds(x).includes('notebook_stale'), 'the failure is visible as a stale notebook');
  assert.ok(debSpans(x).length >= 8, 'all debate turns ran');
});

test('F-031 #8: pause, interrupt, resume and end work while the Observer runs', async () => {
  const x = setup({ observerMs: 400, debateMs: 20, cfg: (c) => { c.max_rounds = 6; } });
  begin(x);
  await until(() => x.c.observerBusy(x.id));
  transition(x.db, x.id, 'pause', { actor: 'owner' }); x.c.kick(x.id);
  await until(() => getDiscussion(x.db, x.id).state === 'PAUSED');
  assert.ok(x.c.observerBusy(x.id), 'pause does not wait for the Observer; it keeps working while PAUSED');
  transition(x.db, x.id, 'resume', { actor: 'owner' }); x.c.kick(x.id);
  await until(() => x.c.observerBusy(x.id) && getDiscussion(x.db, x.id).state === 'DEBATE');
  transition(x.db, x.id, 'interrupt', { actor: 'owner' }); x.c.kick(x.id);
  await until(() => getDiscussion(x.db, x.id).state === 'PAUSED' && !x.c.observerBusy(x.id));
  // The interrupted DEBATE turn needs the usual acknowledgement; the cancelled background Observer turn never does.
  let ackIds: string[] = [];
  try { x.c.acknowledgeUnknown(x.id, false); } catch (e) { ackIds = [...(e as Error).message.matchAll(/[0-9a-f-]{36}/g)].map((m) => m[0]); }
  for (const tid of ackIds) assert.notEqual((x.db.prepare('SELECT kind FROM turn WHERE id = ?').get(tid) as { kind: string }).kind, 'notebook');
  assert.ok((x.db.prepare("SELECT COUNT(*) AS n FROM turn WHERE discussion_id = ? AND kind = 'notebook' AND status IN ('cancelled','partial')").get(x.id) as { n: number }).n >= 1, 'the Observer was interrupted too');
  x.c.acknowledgeUnknown(x.id, true);
  transition(x.db, x.id, 'resume', { actor: 'owner' }); x.c.kick(x.id);
  await until(() => x.c.observerBusy(x.id));
  transition(x.db, x.id, 'end', { actor: 'owner' }); x.c.kick(x.id);
  await x.c.settled();
  assert.equal(getDiscussion(x.db, x.id).state, 'COMPLETED', getDiscussion(x.db, x.id).block_reason ?? '');
  assert.ok(jobs(x).every((j) => j.state === 'done' || j.state === 'failed'));
});

test('F-031 #9: a restart leaves no Observer job blocked and does not block the discussion for an Observer turn', async () => {
  const x = setup({ cfg: (c) => { c.mode = 'manual'; c.observer_interval = 'final'; } });
  begin(x); await x.c.settled();
  x.db.prepare("INSERT INTO job (id, discussion_id, kind, state, idempotency_key, created_at, updated_at) VALUES ('j-run', ?, 'notebook_refresh', 'running', 'nb-run', ?, ?)").run(x.id, now(), now());
  x.db.prepare("INSERT INTO job (id, discussion_id, kind, state, idempotency_key, created_at, updated_at) VALUES ('j-q', ?, 'notebook_refresh', 'queued', 'nb-q', ?, ?)").run(x.id, now(), now());
  x.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, started_at) VALUES ('t-obs', ?, 1, 1, 'observer', 'notebook', 'running', ?)").run(x.id, now());
  const c2 = new Controller({ clearance: TEST_CLEARANCE, db: x.db, runner: x.runner, store: x.c.store, workspaces: x.c.ws, hooks: observerHooks, clock: monotonic, observerParallel: true });
  const before = obsSpans(x).length;
  c2.recover(); await c2.settled();
  const st = (id: string) => (x.db.prepare('SELECT state FROM job WHERE id = ?').get(id) as { state: string }).state;
  assert.equal(st('j-run'), 'failed', 'the interrupted job is closed, not resumed blindly');
  assert.equal(st('j-q'), 'done', 'the queued request still runs after the restart');
  assert.equal((x.db.prepare("SELECT status FROM turn WHERE id = 't-obs'").get() as { status: string }).status, 'unknown');
  assert.notEqual(getDiscussion(x.db, x.id).state, 'BLOCKED', 'an unknown Observer turn does not block the debate');
  assert.equal(obsSpans(x).length, before + 1, 'exactly one new Observer call (the queued request), the unknown one is never repeated');
});

test('F-031 #10: End waits for a running Observer job; finalization starts from one consistent notebook', async () => {
  const x = setup({ observerMs: 300, debateMs: 10, cfg: (c) => { c.max_rounds = 8; } });
  begin(x);
  await until(() => x.c.observerBusy(x.id));
  transition(x.db, x.id, 'end', { actor: 'owner' }); x.c.kick(x.id);
  await x.c.settled();
  assert.equal(getDiscussion(x.db, x.id).state, 'COMPLETED', getDiscussion(x.db, x.id).block_reason ?? '');
  const lastObsEnd = Math.max(...obsSpans(x).filter((s) => !/final reconciliation/.test(s.prompt)).map((s) => s.end));
  const report = x.spans.find((s) => s.schema === 'report')!;
  assert.ok(report.start >= lastObsEnd, 'the final report starts only after the background Observer job ended');
  const nb = latestNotebook(x.db, x.id);
  const lastDebate = x.db.prepare("SELECT MAX(seq) AS s FROM event WHERE discussion_id = ? AND kind = 'turn_completed' AND actor != 'observer'").get(x.id) as { s: number };
  assert.ok(nb.through_seq >= lastDebate.s, 'the final notebook covers every committed debate turn');
});

test('F-031 #11: limits stay effective — overlapping jobs count active time once, Observer deadlines respect the budget', async () => {
  const x = setup({ observerMs: 320, debateMs: 160 }); // overlap must clearly exceed scheduling overhead on slow CI runners (2 CI flakes at 80/40 ms)
  const t0 = performance.now();
  begin(x); await x.c.settled();
  const wall = performance.now() - t0;
  const d = getDiscussion(x.db, x.id);
  const busy = x.spans.reduce((a, s) => a + (s.end - s.start), 0);
  assert.ok(busy > d.active_ms + 50, `overlap is not double-counted (sum of turns ${Math.round(busy)} ms > active ${d.active_ms} ms)`);
  assert.ok(d.active_ms <= wall + 20, 'active time never exceeds wall clock');
  const cfg = draftConfig(x.db, 'quick');
  for (const o of obsSpans(x)) assert.ok(o.deadlineMs <= cfg.max_active_ms, 'Observer turn deadline inside the active-time budget');
});

test('F-031 #12: sequential fallback (parallel sessions not supported) never overlaps and still updates the notebook', async () => {
  const x = setup({ parallel: false, observerMs: 60, debateMs: 20 });
  begin(x); await x.c.settled();
  assert.equal(getDiscussion(x.db, x.id).state, 'COMPLETED', getDiscussion(x.db, x.id).block_reason ?? '');
  const obs = obsSpans(x); const deb = debSpans(x);
  assert.ok(obs.length >= 2);
  assert.ok(!obs.some((o) => deb.some((t) => overlaps(o, t))), 'no Observer turn overlaps a debate turn');
  assert.ok(latestNotebook(x.db, x.id).version >= 2);
});

test('F-031 #13: background Observer jobs cannot bypass the security clearance', async () => {
  let allow = true;
  const guard: ClearanceGuard = {
    check: async () => guard.last()!,
    last: () => ({ valid: allow, state: allow ? 'cleared' : 'revoked', reason: allow ? 'TEST' : 'revoked by owner (test)', checked_at: now(), record: null, differences: [] }),
  };
  const x = setup({ observerMs: 50, clearance: guard, cfg: (c) => { c.mode = 'manual'; } });
  begin(x); await x.c.settled();
  allow = false;
  const calls = x.runner.calls.length;
  const nbTurns = () => (x.db.prepare("SELECT COUNT(*) AS n FROM turn WHERE discussion_id = ? AND kind = 'notebook'").get(x.id) as { n: number }).n;
  const before = nbTurns();
  enqueue(x.db, { discussionId: x.id, target: 'observer', text: 'Document the counterexample', idempotencyKey: 'iv-obs-sec-1', actor: 'owner' }); // new material
  x.c.requestNotebookRefresh(x.id); await x.c.settled();
  assert.equal(x.runner.calls.length, calls, 'no provider call without a valid clearance');
  assert.equal(nbTurns(), before, 'refused before a turn row exists (nothing submitted)');
  assert.ok(kinds(x).includes('controller_error') || kinds(x).includes('notebook_stale'), 'the refusal is journalled');
  assert.ok(jobs(x).every((j) => j.state !== 'queued' && j.state !== 'running'));
});
