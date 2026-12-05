// Flexible agent configuration (owner decision 2026-12-05): every role picks provider, sign-in method, model and effort
// independently. Offline with the FakeRunner and test credentials; no provider is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller } from '../src/controller.ts';
import { FakeRunner, type FakeScript } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks } from '../src/observer.ts';
import { createWithBrief } from '../src/brief.ts';
import { draftConfig, saveConfig, getConfig, configErrors, type SessionConfig } from '../src/config.ts';
import { startGate } from '../src/app.ts';
import { transition, getDiscussion } from '../src/state.ts';
import { getPreferences, patchPreferences } from '../src/preferences.ts';
import { setApiKey, removeApiKey, connections } from '../src/connections.ts';
import { reportMarkdown } from '../src/exports.ts';
import { getReport } from '../src/observer.ts';
import { TEST_CLEARANCE } from '../src/clearance.ts';
import type { Exec } from '../src/setup.ts';
import type { TurnRequest } from '../src/providers.ts';
import { tempDb, seedModels, testRunnerEnv } from './helpers.ts';
import { scripted } from './scripts.ts';

type Role = 'analyst' | 'explorer' | 'observer';
type Pick = { provider: 'openai' | 'anthropic'; auth?: 'subscription' | 'api'; model?: string };

/** Pretend the owner stored API keys (the hint is all the database ever holds). */
function storeKeyHints(db: ReturnType<typeof tempDb>['db'], ...paths: string[]) {
  const h = Object.fromEntries(paths.map((p) => [p, { hint: '…test', configured_at: '2026-12-05T00:00:00Z' }]));
  db.prepare("INSERT INTO preferences (key, json) VALUES ('connections', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json").run(JSON.stringify(h));
}

function setup(roles: Partial<Record<Role, Pick>>, o: { script?: FakeScript; serial?: string[]; delayMs?: number; cfg?: (c: SessionConfig) => void } = {}) {
  const { db } = tempDb(); seedModels(db);
  const base = mkdtempSync(join(tmpdir(), 'dlx-flex-'));
  const store = new BlobStore(join(base, 'blobs'));
  const base0 = o.script ?? scripted();
  const live: Array<{ role: string; start: number; end: number }> = [];
  const runner = new FakeRunner((req, n) => ({ ...base0(req, n), delayMs: o.delayMs ?? 0 }));
  const run0 = runner.run.bind(runner);
  runner.run = async (req: TurnRequest) => { const s = Date.now(); const r = await run0(req); live.push({ role: req.role, start: s, end: Date.now() }); return r; };
  const c = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(base, 'work')), hooks: observerHooks, perTurnCapMs: 60_000, serialCredentials: o.serial });
  const d = createWithBrief(db, store, { prompt: 'Is n^2+n+41 always prime?', language: 'en' }, [], 'owner');
  const cfg = draftConfig(db, 'quick'); cfg.observer_interval = 'final'; cfg.final_review = false; cfg.max_rounds = 2;
  for (const [r, p] of Object.entries(roles) as Array<[Role, Pick]>) {
    cfg.roles[r].provider = p.provider; cfg.roles[r].auth = p.auth ?? 'subscription';
    cfg.roles[r].model = p.model ?? (p.provider === 'openai' ? 'test-gpt' : 'test-claude'); cfg.roles[r].effort = 'high';
    if (r === 'observer') cfg.roles.observer.final_effort = 'high';
  }
  o.cfg?.(cfg);
  saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  return { db, c, runner, id: d.id, live, store, base };
}
async function start(x: ReturnType<typeof setup>) { startGate(x.db, x.id); transition(x.db, x.id, 'start', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled(); return getDiscussion(x.db, x.id); }
const callsOf = (x: ReturnType<typeof setup>, role: Role) => x.runner.calls.filter((c) => c.role === role);

for (const [a, e] of [['openai', 'anthropic'], ['anthropic', 'openai'], ['openai', 'openai'], ['anthropic', 'anthropic']] as const) {
  test(`roles are not bound to providers: Analyst ${a}, Explorer ${e} — separate sessions, workspaces and initial positions`, async () => {
    const x = setup({ analyst: { provider: a }, explorer: { provider: e } });
    const d = await start(x);
    assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
    assert.ok(callsOf(x, 'analyst').every((c) => c.provider === a && c.auth === 'subscription'));
    assert.ok(callsOf(x, 'explorer').every((c) => c.provider === e && c.auth === 'subscription'));
    // Role identity is independent of the provider: role prompts and workspaces stay per role.
    const [ai, ei] = [callsOf(x, 'analyst')[0]!, callsOf(x, 'explorer')[0]!];
    assert.match(ai.systemPrompt, /Analyst/i); assert.match(ei.systemPrompt, /Explorer/i);
    assert.notEqual(ai.workspace, ei.workspace);
    // Two native sessions even with the same provider and account; never a shared one.
    const sessions = x.db.prepare("SELECT role, provider, native_ref FROM agent_session WHERE discussion_id = ? AND role IN ('analyst','explorer')").all(x.id) as Array<{ role: string; provider: string; native_ref: string }>;
    assert.equal(sessions.length, 2); assert.notEqual(sessions[0]!.native_ref, sessions[1]!.native_ref);
    assert.deepEqual(Object.fromEntries(sessions.map((s) => [s.role, s.provider])), { analyst: a, explorer: e });
    // Every later analyst turn resumes only the analyst's own session.
    const aRef = sessions.find((s) => s.role === 'analyst')!.native_ref;
    assert.ok(callsOf(x, 'analyst').slice(1).filter((c) => c.resumeRef).every((c) => c.resumeRef === aRef));
    // Reveal barrier: neither initial prompt contains the other's initial position.
    const aOut = (x.db.prepare("SELECT output FROM turn WHERE discussion_id = ? AND role = 'analyst' AND kind = 'initial'").get(x.id) as { output: string }).output;
    assert.ok(!ei.prompt.includes(aOut) && !ei.published, 'explorer started without the analyst position');
  });
}

test('Observer provider is chosen independently; different models of the same provider combine', async () => {
  const x = setup({ analyst: { provider: 'anthropic', model: 'opus' }, explorer: { provider: 'anthropic', model: 'sonnet' }, observer: { provider: 'openai', model: 'gpt-6.2-sol' } }, { cfg: (c) => { c.observer_interval = 1; } });
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  assert.ok(callsOf(x, 'analyst').every((c) => c.model === 'opus')); assert.ok(callsOf(x, 'explorer').every((c) => c.model === 'sonnet'));
  assert.ok(callsOf(x, 'observer').length > 0 && callsOf(x, 'observer').every((c) => c.provider === 'openai' && c.model === 'gpt-6.2-sol'));
  // Each turn records the configuration it actually ran with.
  const started = (x.db.prepare("SELECT payload_json FROM event WHERE discussion_id = ? AND kind = 'turn_started'").all(x.id) as Array<{ payload_json: string }>).map((r) => JSON.parse(r.payload_json));
  assert.ok(started.every((s) => s.provider && s.auth && s.model && s.effort));
});

test('mixed subscription / API sign-in per role; an API role cannot start without a stored key, and never falls back', async () => {
  const roles = { analyst: { provider: 'anthropic', auth: 'subscription' }, explorer: { provider: 'anthropic', auth: 'api' }, observer: { provider: 'openai', auth: 'api' } } as const;
  const x = setup(roles);
  const errs = configErrors(x.db, getConfig(x.db, x.id)!.session);
  assert.ok(errs.some((e) => /explorer: uses the Anthropic API key, but none is stored/.test(e)), errs.join('; '));
  assert.ok(errs.some((e) => /observer: uses the OpenAI API key, but none is stored/.test(e)));
  assert.throws(() => startGate(x.db, x.id), /none is stored/);
  storeKeyHints(x.db, 'anthropic:api', 'openai:api');
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  assert.ok(callsOf(x, 'analyst').every((c) => c.provider === 'anthropic' && c.auth === 'subscription'));
  assert.ok(callsOf(x, 'explorer').every((c) => c.provider === 'anthropic' && c.auth === 'api'));
  assert.ok(callsOf(x, 'observer').every((c) => c.provider === 'openai' && c.auth === 'api'));
  // Historic documentation: the report names provider, sign-in and model per role.
  const md = reportMarkdown(x.db, x.id, getReport(x.db, x.id));
  assert.match(md, /\| explorer \| Anthropic \| API key \(billed per use\) \| test-claude \| high \|/);
  assert.match(md, /\| analyst \| Anthropic \| subscription \| test-claude \| high \|/);
});

test('no billing substitution: an API turn rejected for quota or key blocks the discussion with a clear message; nothing retries on the other method', async () => {
  const base = scripted();
  const x = setup({ explorer: { provider: 'anthropic', auth: 'api' } }, {
    script: (req, n) => (req.role === 'explorer' ? { result: { status: 'failed', reason: 'quota', detail: 'Your credit balance is too low' }, submitted: true } : base(req, n)) as ReturnType<FakeScript> });
  storeKeyHints(x.db, 'anthropic:api');
  const d = await start(x);
  assert.equal(d.state, 'BLOCKED');
  assert.match(d.block_reason ?? '', /API usage limit or credit exhausted .* never switches to the subscription/);
  assert.equal(callsOf(x, 'explorer').length, 1, 'exactly one attempt');
  assert.ok(callsOf(x, 'explorer').every((c) => c.auth === 'api'));
});

test('credential paths a provider cannot run in parallel are queued; initial positions stay isolated', async () => {
  const both = { analyst: { provider: 'openai' }, explorer: { provider: 'openai' } } as const;
  const overlap = (l: Array<{ role: string; start: number; end: number }>) => { const [a, e] = ['analyst', 'explorer'].map((r) => l.find((x) => x.role === r)!); return a.start < e.end && e.start < a.end; };
  const par = setup(both, { delayMs: 80 }); await start(par);
  assert.ok(overlap(par.live), 'default: the independent initial analysis runs in parallel');
  const ser = setup(both, { delayMs: 80, serial: ['openai:subscription'] }); const d = await start(ser);
  assert.equal(d.state, 'COMPLETED');
  assert.ok(!overlap(ser.live), 'serialized path: one after the other');
  const ex = callsOf(ser, 'explorer')[0]!; const aOut = (ser.db.prepare("SELECT output FROM turn WHERE discussion_id = ? AND role = 'analyst' AND kind = 'initial'").get(ser.id) as { output: string }).output;
  assert.ok(!ex.prompt.includes(aOut) && !ex.published, 'queued explorer still starts without the analyst position');
});

test('personal defaults per role (provider, sign-in, model, effort) feed new drafts; old preferences and configs migrate to subscription', () => {
  const { db } = tempDb();
  // A preferences row written before sign-in methods existed.
  db.prepare("INSERT INTO preferences (key, json) VALUES ('user', ?)").run(JSON.stringify({ roles: { analyst: { model: 'm1', effort: 'high' }, explorer: { model: 'm2', effort: '' }, observer: { provider: 'openai', model: 'm3', effort: '', final_effort: '' } } }));
  const p = getPreferences(db);
  assert.deepEqual([p.roles.analyst.provider, p.roles.analyst.auth, p.roles.explorer.provider, p.roles.explorer.auth, p.roles.observer.auth], ['openai', 'subscription', 'anthropic', 'subscription', 'subscription']);
  patchPreferences(db, { roles: { analyst: { provider: 'anthropic', auth: 'subscription', model: 'opus', effort: 'max' }, explorer: { provider: 'openai', auth: 'subscription', model: 'gpt-6.2-sol', effort: 'xhigh' }, observer: { provider: 'openai', auth: 'api' } } });
  const c = draftConfig(db, 'balanced');
  assert.deepEqual([c.roles.analyst.provider, c.roles.analyst.model, c.roles.analyst.effort], ['anthropic', 'opus', 'max']);
  assert.deepEqual([c.roles.explorer.provider, c.roles.explorer.model, c.roles.explorer.effort], ['openai', 'gpt-6.2-sol', 'xhigh']);
  assert.deepEqual([c.roles.observer.provider, c.roles.observer.auth], ['openai', 'api']);
  // A stored config without sign-in methods reads as subscription; a later change of defaults leaves it unchanged.
  const store = new BlobStore(join(mkdtempSync(join(tmpdir(), 'dlx-mig-')), 'b'));
  const d = createWithBrief(db, store, { prompt: 'q' }, [], 'owner');
  const legacy = structuredClone(c); for (const r of ['analyst', 'explorer', 'observer'] as const) delete legacy.roles[r].auth;
  db.prepare('INSERT INTO config (discussion_id, version, json, actor, created_at) VALUES (?, 1, ?, ?, ?)').run(d.id, JSON.stringify({ session: legacy, preset: 'balanced', prompts: {} }), 'owner', '2026-01-01');
  assert.deepEqual((['analyst', 'explorer', 'observer'] as const).map((r) => getConfig(db, d.id)!.session.roles[r].auth), ['subscription', 'subscription', 'subscription']);
  patchPreferences(db, { roles: { analyst: { provider: 'openai' } } });
  assert.equal(getConfig(db, d.id)!.session.roles.analyst.provider, 'anthropic', 'defaults never rewrite an existing discussion');
});

test('provider and sign-in method are frozen at start (no foreign native session after a change)', async () => {
  const x = setup({ analyst: { provider: 'openai' } }, { cfg: (c) => { c.mode = 'manual'; c.max_rounds = 3; } });
  await start(x);
  for (const change of [(c: SessionConfig) => { c.roles.analyst.provider = 'anthropic'; }, (c: SessionConfig) => { c.roles.analyst.auth = 'api'; }]) {
    const c = getConfig(x.db, x.id)!.session; change(c);
    assert.throws(() => saveConfig(x.db, x.id, c, { actor: 'owner' }), /cannot change after start/);
  }
});

test('API keys go to the credential volume through stdin only; the browser and the database see a 4-character hint', async () => {
  const { db } = tempDb();
  const env = testRunnerEnv(mkdtempSync(join(tmpdir(), 'dlx-keys-')));
  const calls: Array<{ args: string[]; stdin?: string }> = [];
  const exec: Exec = async (_cmd, args, _t, stdin) => { calls.push({ args, stdin }); return { code: 0, out: '', err: '' }; };
  const KEY = 'sk-ant-api03-TESTKEYabcdefghijklmnopqrstuvwxyz0123'; // secret-scan: allow-fake
  await assert.rejects(setApiKey(db, env, 'anthropic', 'sk-proj-wrongprovider000000000000', exec), /starts with "sk-ant-"/); // secret-scan: allow-fake
  const r = await setApiKey(db, env, 'anthropic', KEY, exec);
  assert.equal(r.hint, '…0123');
  assert.ok(calls.every((c) => !c.args.join(' ').includes(KEY)), 'never in argv');
  assert.equal(calls.filter((c) => c.stdin?.includes(KEY)).length, 1, 'exactly once, through stdin');
  assert.ok(calls.some((c) => c.args.includes(`type=volume,src=${env.apiAuthVolume.anthropic},dst=/auth`)), 'into the Anthropic API volume');
  assert.ok(calls.every((c) => !c.args.some((a) => [env.authVolume.anthropic, env.authVolume.openai].some((v) => a === v || a.includes(`src=${v},`)))), 'subscription volumes untouched');
  const dump = JSON.stringify(db.prepare('SELECT * FROM preferences').all());
  assert.ok(!dump.includes(KEY) && dump.includes('…0123'));
  const conn = connections(db).find((c) => c.path === 'anthropic:api')!;
  assert.equal(conn.key_hint, '…0123'); assert.ok(!JSON.stringify(connections(db)).includes(KEY));
  const KEY2 = 'sk-proj-TESTKEYabcdefghijklmnopqrstuvwxyz9876'; // secret-scan: allow-fake
  calls.length = 0; await setApiKey(db, env, 'openai', KEY2, exec);
  const login = calls.find((c) => c.args.includes('--with-api-key'))!;
  assert.ok(login.args.includes('forced_login_method="api"') && login.stdin?.includes(KEY2), 'official Codex login, key via stdin');
  await removeApiKey(db, env, 'anthropic', exec);
  assert.equal(connections(db).find((c) => c.path === 'anthropic:api')!.key_hint, null);
});
