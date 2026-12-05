// W3/W4 API: capability probe (fake runner), run routes, notebook/report/export endpoints, manual next.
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

test('AT-005: capability probe — verified only after a real-shaped successful call; substitution refused; failures stay unknown', async () => {
  const { db, path } = tempDb();
  const ok = new FakeRunner((req) => ({ events: [{ kind: 'init', provider: 'claude', providerType: 'system/init', data: { model: req.model, claude_code_version: '2.1.337' } }],
    result: { status: 'complete', reason: 'none', finalText: /exactly: (\S+)/.exec(req.prompt)![1] } }));
  assert.equal((await verifyCapability(db, ok, dirname(path), 'anthropic', 'claude-x', 'high')).status, 'verified');
  const sub = new FakeRunner((req) => ({ events: [{ kind: 'init', provider: 'claude', providerType: 'system/init', data: { model: 'other-model' } }], result: { status: 'complete', reason: 'none', finalText: /exactly: (\S+)/.exec(req.prompt)![1] } }));
  const s = await verifyCapability(db, sub, dirname(path), 'anthropic', 'claude-y', 'high');
  assert.equal(s.status, 'unsupported'); assert.match(s.detail!, /substitution refused/);
  const auth = new FakeRunner(() => ({ result: { status: 'failed', reason: 'auth', detail: 'not logged in' }, submitted: false }));
  assert.equal((await verifyCapability(db, auth, dirname(path), 'openai', 'gpt-z', 'high')).status, 'unknown');
  const bad = new FakeRunner(() => ({ result: { status: 'failed', reason: 'unsupported_model', detail: 'model not found' } }));
  assert.equal((await verifyCapability(db, bad, dirname(path), 'openai', 'gpt-w', 'high')).status, 'unsupported');
  assert.equal(getCapability(db, 'openai', 'gpt-z', 'high')!.status, 'unknown');
});

test('run routes: start → completed discussion → turns, notebook, report, MD/JSON export download; probe requires authorization', async () => {
  const { db, path } = tempDb(); setOwnerPassword(db, PW); seedVerified(db);
  const deps = testDeps(path);
  const runner = new FakeRunner(scripted());
  const controller = new Controller({ db, runner, store: deps.store, workspaces: new Workspaces(join(dirname(path), 'work')), hooks: observerHooks, perTurnCapMs: 60_000 });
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
