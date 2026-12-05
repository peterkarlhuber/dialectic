// W3/W4 API: capability probe (fake runner), run routes, notebook/report/export endpoints, manual next.
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { buildApp } from '../src/app.ts';
import { setOwnerPassword } from '../src/auth.ts';
import { Controller } from '../src/controller.ts';
import { FakeRunner, defaultScript } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { observerHooks } from '../src/observer.ts';
import { verifyCapability } from '../src/probe.ts';
import { getCapability } from '../src/capabilities.ts';
import { tempDb, testDeps, seedVerified } from './helpers.ts';
import { scripted } from './scripts.ts';

const HOST = 'h.test', ORIGIN = 'https://h.test', PW = 'correct horse battery staple';

test('AT-005 / A02: capability probe separates requested, accepted, observed and verified; substitution refused; failures stay unknown', async () => {
  const { db, path } = tempDb();
  const marker = (req: { prompt: string }) => /exactly: (\S+)/.exec(req.prompt)![1];
  const claudeRun = (initModel: string | undefined, modelUsage?: Record<string, unknown>) => new FakeRunner((req) => ({
    events: [{ kind: 'init', provider: 'claude', providerType: 'system/init', data: { model: initModel ?? req.model, claude_code_version: '2.1.337' } },
      ...(modelUsage ? [{ kind: 'usage' as const, provider: 'claude' as const, providerType: 'result/success', data: { modelUsage } }] : [])],
    result: { status: 'complete', reason: 'none', finalText: marker(req) } }));
  // CLI-reported init model only: accepted, model NOT verified (no provider confirmation), effort unverified.
  let cap = await verifyCapability(db, claudeRun(undefined), dirname(path), 'anthropic', 'claude-x', 'high');
  assert.equal(cap.status, 'accepted');
  let ev = JSON.parse(cap.evidence_json!);
  assert.equal(ev.model.status, 'unverified'); assert.equal(ev.effort.status, 'unverified'); assert.equal(ev.model.requested, 'claude-x'); assert.equal(ev.model.accepted, true);
  // Provider-reported modelUsage with the requested id (dated suffix allowed): model verified, effort still unverified → accepted, never "verified".
  cap = await verifyCapability(db, claudeRun(undefined, { 'claude-x-20261101': { outputTokens: 3 } }), dirname(path), 'anthropic', 'claude-x', 'medium');
  ev = JSON.parse(cap.evidence_json!);
  assert.equal(ev.model.status, 'verified'); assert.equal(ev.effort.status, 'unverified'); assert.equal(cap.status, 'accepted');
  // Substitution: provider-reported model differs → unsupported.
  const s1 = await verifyCapability(db, claudeRun(undefined, { 'other-model': {} }), dirname(path), 'anthropic', 'claude-y', 'high');
  assert.equal(s1.status, 'unsupported'); assert.match(s1.detail!, /substitution refused/);
  const s2 = await verifyCapability(db, claudeRun('other-model'), dirname(path), 'anthropic', 'claude-z', 'high');
  assert.equal(s2.status, 'unsupported');
  // Codex: no model echo → accepted; a server-reported reroute is a mismatch.
  const codexOk = new FakeRunner((req) => ({ events: [{ kind: 'session_ref', provider: 'codex', providerType: 'thread.started', data: { session_id: 'x' } }], result: { status: 'complete', reason: 'none', finalText: marker(req) } }));
  cap = await verifyCapability(db, codexOk, dirname(path), 'openai', 'gpt-a', 'high');
  assert.equal(cap.status, 'accepted'); assert.equal(JSON.parse(cap.evidence_json!).model.status, 'unverified');
  const codexReroute = new FakeRunner((req) => ({ events: [{ kind: 'stderr_text', provider: 'codex', providerType: 'stderr', text: 'WARN server reported model gpt-mini while requested model was gpt-b' }], result: { status: 'complete', reason: 'none', finalText: marker(req) } }));
  assert.equal((await verifyCapability(db, codexReroute, dirname(path), 'openai', 'gpt-b', 'high')).status, 'unsupported');
  const auth = new FakeRunner(() => ({ result: { status: 'failed', reason: 'auth', detail: 'not logged in' }, submitted: false }));
  assert.equal((await verifyCapability(db, auth, dirname(path), 'openai', 'gpt-z', 'high')).status, 'unknown');
  const bad = new FakeRunner(() => ({ result: { status: 'failed', reason: 'unsupported_model', detail: 'model not found' } }));
  assert.equal((await verifyCapability(db, bad, dirname(path), 'openai', 'gpt-w', 'high')).status, 'unsupported');
  assert.equal(getCapability(db, 'openai', 'gpt-z', 'high')!.status, 'unknown');
  // Probe calls are marked as isolated test calls with every tool disabled.
  assert.equal(codexOk.calls[0]!.purpose, 'capability_probe');
  assert.deepEqual(codexOk.calls[0]!.tools, { web: false, read_inputs: false, python: false, write_artifacts: false });
});

test('A03: the probe awaits workspace preparation before the provider call; a failing preparation makes no call; one probe per pair at a time', async () => {
  const { db, path } = tempDb();
  const order: string[] = [];
  const slow = new FakeRunner((req) => { order.push('run'); return { result: { status: 'complete', reason: 'none', finalText: /exactly: (\S+)/.exec(req.prompt)![1] }, delayMs: 30 }; });
  slow.prepare = async () => { await new Promise((r) => setTimeout(r, 50)); order.push('prepared'); };
  const [a, b] = await Promise.allSettled([verifyCapability(db, slow, dirname(path), 'openai', 'gpt-p', 'high'), verifyCapability(db, slow, dirname(path), 'openai', 'gpt-p', 'high')]);
  assert.deepEqual(order, ['prepared', 'run'], 'run starts only after prepare resolved; the concurrent duplicate never ran');
  assert.equal(a.status, 'fulfilled');
  assert.equal(b.status, 'rejected'); assert.equal((b as PromiseRejectedResult).reason.code, 'probe_running');
  const broken = new FakeRunner(); broken.prepare = async () => { throw new Error('chown failed'); };
  await assert.rejects(verifyCapability(db, broken, dirname(path), 'openai', 'gpt-q', 'high'), /chown failed/);
  assert.equal(broken.calls.length, 0, 'no provider call after a failed preparation');
  // The pair can be probed again after a failure (in-flight guard released).
  assert.equal((await verifyCapability(db, slow, dirname(path), 'openai', 'gpt-q', 'high')).status, 'accepted');
});

test('run routes: start → completed discussion → turns, notebook, report, MD/JSON export download; probe requires authorization', async () => {
  const { db, path } = tempDb(); setOwnerPassword(db, PW); seedVerified(db);
  const deps = testDeps(path);
  const runner = new FakeRunner(scripted());
  const controller = new Controller({ clearance: TEST_CLEARANCE, db, runner, store: deps.store, workspaces: new Workspaces(join(dirname(path), 'work')), hooks: observerHooks, perTurnCapMs: 60_000 });
  const app = buildApp(db, { allowedHosts: [HOST], allowedOrigins: [ORIGIN], secureCookie: true }, { ...deps, controller });
  const l = await app.inject({ method: 'POST', url: '/api/session', headers: { host: HOST, origin: ORIGIN }, payload: { password: PW } });
  const h = { host: HOST, origin: ORIGIN, cookie: String(l.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': l.json().csrf as string };
  const c = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: h });
  assert.equal((await c('POST', '/api/capabilities/verify', { provider: 'openai', model: 'm', effort: 'high', authorize_live_call: false })).json().error, 'authorization_required');
  let d = (await c('POST', '/api/discussions', { prompt: 'Was ist 2+3?' })).json().discussion;
  const cfg = (await c('GET', '/api/config/draft?preset=quick')).json().config; cfg.mode = 'manual'; cfg.observer_interval = 1;
  d = (await c('PUT', `/api/discussions/${d.id}/config`, { config: cfg, expected_version: d.version })).json().discussion;
  const st = await c('POST', `/api/discussions/${d.id}/start`, { expected_version: d.version });
  assert.equal(st.statusCode, 200, st.body);
  await controller.settled();
  let snap = (await c('GET', `/api/discussions/${d.id}`)).json();
  assert.equal(snap.discussion.state, 'DEBATE'); assert.equal(snap.awaiting_next, true);
  const nx = await c('POST', `/api/discussions/${d.id}/next`, { expected_version: snap.discussion.version });
  assert.equal(nx.statusCode, 200, nx.body); await controller.settled();
  const turns = (await c('GET', `/api/discussions/${d.id}/turns`)).json().turns;
  assert.ok(turns.length >= 3); assert.equal(turns[0].metadata.recommendation, 'continue');
  const refresh = await c('POST', `/api/discussions/${d.id}/notebook/refresh`);
  assert.equal(refresh.statusCode, 202); await controller.settled();
  const nb = (await c('GET', `/api/discussions/${d.id}/notebook`)).json();
  assert.ok(nb.notebook.version >= 1); assert.equal(nb.status, 'current');
  snap = (await c('GET', `/api/discussions/${d.id}`)).json();
  await c('POST', `/api/discussions/${d.id}/end`, { expected_version: snap.discussion.version }); await controller.settled();
  snap = (await c('GET', `/api/discussions/${d.id}`)).json();
  assert.equal(snap.discussion.state, 'COMPLETED', snap.discussion.block_reason);
  const reps = (await c('GET', `/api/discussions/${d.id}/reports`)).json().reports;
  assert.equal(reps[0].status_label, 'Reviewed by Analyst and Explorer'); // quick preset: independent reviews on (V0.3)
  assert.equal(reps.at(-1).status_label, 'Draft — not reviewed', 'the reviewed draft is kept as its own version');
  const rep = (await c('GET', `/api/discussions/${d.id}/reports/1`)).json().report;
  assert.match(rep.markdown, /Findings/);
  const ex = (await c('POST', `/api/discussions/${d.id}/exports`, { format: 'md' })).json().export;
  const dl = await c('GET', `/api/discussions/${d.id}/exports/${ex.id}/download`);
  assert.equal(dl.statusCode, 200); assert.match(String(dl.headers['content-disposition']), /attachment; filename=".*report-v2\.md"/);
  assert.match(dl.body, /Reviewed by Analyst and Explorer/);
  void defaultScript;
});
