// V1.0 hardening (W9): AT-003 profiles, AT-019 raw event log provenance/sanitizing, AT-083 system status,
// long-run stability. FakeRunner only (no provider calls).
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Controller } from '../src/controller.ts';
import { FakeRunner, defaultScript, turnJson, type FakeScript } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks } from '../src/observer.ts';
import { createWithBrief } from '../src/brief.ts';
import { draftConfig, saveConfig, getConfig, type SessionConfig } from '../src/config.ts';
import { transition, getDiscussion } from '../src/state.ts';
import { startGate, buildApp } from '../src/app.ts';
import { setOwnerPassword } from '../src/auth.ts';
import { composePrompt, PROFILES } from '../src/prompts.ts';
import { systemStatus, recordRecovery } from '../src/status.ts';
import { saveSetup } from '../src/setup.ts';
import { createExport } from '../src/exports.ts';
import { createBackup, restoreBackup } from '../src/backup.ts';
import type { Db } from '../src/db.ts';
import { tempDb, seedVerified } from './helpers.ts';
import { scripted, FakeClock } from './scripts.ts';

const SECRET = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789'; // secret-scan: allow-fake
interface Ctx { db: Db; path: string; c: Controller; runner: FakeRunner; store: BlobStore; base: string }
function env(script?: (clock: FakeClock) => FakeScript): Ctx {
  const { db, path } = tempDb(); seedVerified(db);
  const base = mkdtempSync(join(tmpdir(), 'dlx-w9-')); const clock = new FakeClock();
  const store = new BlobStore(join(base, 'blobs'));
  const runner = new FakeRunner(script ? script(clock) : scripted(undefined, clock));
  const c = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(base, 'work')), hooks: observerHooks, clock, perTurnCapMs: 60_000, checkpointMs: 1_000_000 });
  return { db, path, c, runner, store, base };
}
function discussion(x: Ctx, prompt: string, profile?: string, f?: (c: SessionConfig) => void) {
  const d = createWithBrief(x.db, x.store, { prompt, profile, language: 'en' }, [], 'owner');
  const cfg = draftConfig(x.db, 'quick', profile); cfg.observer_interval = 'final'; cfg.max_rounds = 2; cfg.final_review = false; f?.(cfg);
  saveConfig(x.db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  return d.id;
}
async function run(x: Ctx, id: string) { startGate(x.db, id); transition(x.db, id, 'start', { actor: 'owner' }); x.c.kick(id); await x.c.settled(); return getDiscussion(x.db, id); }

test('AT-003: Auto plus six profiles; Auto asks the agents to adapt (no classifier call); chosen profile persisted and sent', async () => {
  assert.equal(PROFILES.length, 7);
  const texts = PROFILES.map((p) => composePrompt('role text', p, 'analyst'));
  assert.equal(new Set(texts).size, 7, 'every profile yields a distinct instruction');
  assert.match(texts[0]!, /Topic profile: auto[\s\S]*Adapt your methods to the brief yourself/);
  assert.match(composePrompt('r', 'mathematics', 'observer'), /Adapt notebook structure and report to this profile/);
  const x = env();
  const auto = discussion(x, 'Anything at all');
  const math = discussion(x, 'Prove it', 'mathematics');
  assert.equal(getDiscussion(x.db, auto).profile, 'auto'); assert.equal(getDiscussion(x.db, math).profile, 'mathematics');
  assert.equal(getConfig(x.db, math)!.session.profile, 'mathematics', 'profile in the config snapshot');
  assert.throws(() => createWithBrief(x.db, x.store, { prompt: 'x', profile: 'astrology' }, [], 'owner'), /unknown profile/);
  const bad = draftConfig(x.db, 'quick'); bad.profile = 'astrology';
  assert.throws(() => saveConfig(x.db, auto, bad, { actor: 'owner', preset: 'quick' }), 'config cannot carry an unknown profile');
  await run(x, auto);
  const calls = x.runner.calls.length;
  assert.deepEqual([...new Set(x.runner.calls.map((c) => c.role))].sort(), ['analyst', 'explorer', 'observer'], 'no extra classifier turn');
  assert.ok(x.runner.calls.filter((c) => c.role !== 'observer').every((c) => /Topic profile: auto/.test(c.systemPrompt)));
  await run(x, math);
  assert.ok(x.runner.calls.slice(calls).filter((c) => c.role !== 'observer').every((c) => /Topic profile: mathematics/.test(c.systemPrompt)));
});

test('AT-019: provider events journalled with role/provider provenance, sanitized, deltas not stored, no reconstructed reasoning', async () => {
  const x = env((clock) => scripted((req, n) => {
    if (req.schema !== 'turn') return undefined;
    const d = defaultScript(req, n);
    return { ...d, events: [...(d.events ?? []),
      { kind: 'message_delta', provider: 'codex', providerType: 'fake', text: 'partial tok' },
      { kind: 'tool_start', provider: 'codex', providerType: 'fake', data: { tool: 'bash', input: `curl -H "Authorization: Bearer ${SECRET}" https://example.org` } },
      { kind: 'reasoning_summary', provider: 'codex', providerType: 'fake', text: 'Reported summary only' }] };
  }, clock));
  const id = discussion(x, 'Event log');
  assert.equal((await run(x, id)).state, 'COMPLETED');
  const ev = x.db.prepare("SELECT actor, turn_id, payload_json FROM event WHERE discussion_id = ? AND kind = 'agent_event'").all(id) as Array<{ actor: string; turn_id: string; payload_json: string }>;
  assert.ok(ev.length > 0 && ev.every((e) => ['analyst', 'explorer', 'observer'].includes(e.actor) && e.turn_id), 'role + turn provenance');
  const payloads = ev.map((e) => JSON.parse(e.payload_json) as { kind: string; provider_type: string; text?: string });
  assert.ok(payloads.every((p) => p.provider_type === 'fake'), 'provider event type recorded');
  assert.ok(!payloads.some((p) => p.kind === 'message_delta'), 'provisional deltas are not journalled');
  const all = JSON.stringify(x.db.prepare('SELECT payload_json FROM event WHERE discussion_id = ?').all(id));
  assert.ok(!all.includes(SECRET), 'secrets redacted in the journal');
  const reasoning = payloads.filter((p) => p.kind === 'reasoning_summary');
  assert.ok(reasoning.length > 0 && reasoning.every((p) => p.text === 'Reported summary only'), 'only what the CLI reported');
  const life = (x.db.prepare("SELECT kind FROM event WHERE discussion_id = ? AND kind IN ('state_changed','turn_started','turn_completed','reveal','round_completed')").all(id) as Array<{ kind: string }>).map((e) => e.kind);
  for (const k of ['state_changed', 'turn_started', 'turn_completed', 'round_completed']) assert.ok(life.includes(k), `lifecycle ${k}`);
  const seqs = (x.db.prepare('SELECT seq FROM event WHERE discussion_id = ? ORDER BY seq').all(id) as Array<{ seq: number }>).map((r) => r.seq);
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'gap-free append-only sequence');
});

test('AT-083: system status shows auth, unknown quota, usage-limit errors, blocked discussions, recovery, storage — without secrets', async () => {
  const x = env((clock) => scripted((req) => req.role === 'explorer' && req.schema === 'turn'
    ? { result: { status: 'failed', reason: 'quota', detail: `usage limit reached for key ${SECRET}` } } : undefined, clock));
  setOwnerPassword(x.db, 'correct horse battery staple');
  saveSetup(x.db, [{ id: 'codex_auth', label: 'Codex login', status: 'verified', detail: 'Logged in using ChatGPT', action: null },
    { id: 'claude_auth', label: 'Claude login', status: 'fail', detail: 'not logged in', action: 'Run scripts/poc-owner-setup.sh' },
    { id: 'isolation', label: 'Credential isolation', status: 'unknown', detail: 'live P09', action: 'Run the live gates' }]);
  const id = discussion(x, 'Quota test');
  const d = await run(x, id);
  assert.equal(d.state, 'BLOCKED');
  recordRecovery(x.db, { unknownTurns: 1, reaped: 2 });
  const s = systemStatus(x.db, { dataDir: dirname(x.path), dbPath: x.path });
  const [openai, anthropic] = s.providers;
  assert.equal(openai!.auth.status, 'verified'); assert.equal(anthropic!.auth.status, 'fail'); assert.match(anthropic!.auth.action!, /poc-owner-setup/);
  assert.equal(anthropic!.quota.remaining, 'unknown', 'never invented');
  assert.ok(anthropic!.quota.last_limit_at, 'usage-limit error surfaced'); assert.equal(openai!.quota.last_limit_at, null);
  assert.deepEqual(s.setup.failing.map((f) => f.id), ['claude_auth']); assert.deepEqual(s.setup.unknown.map((f) => f.id), ['isolation']);
  assert.equal(s.attention[0]!.id, id); assert.match(s.attention[0]!.block_reason!, /usage limit/);
  assert.ok(s.recent_errors.some((e) => e.kind === 'turn_failed'));
  assert.deepEqual([s.recovery!.unknown_turns, s.recovery!.reaped_containers], [1, 2]);
  assert.ok(s.storage.database_bytes! > 0 && s.storage.disk && s.server.schema_version === s.server.app_schema_version);
  const app = buildApp(x.db, { allowedHosts: ['h.test'], allowedOrigins: ['https://h.test'], secureCookie: true }, { store: x.store, runnerEnv: undefined as never, controller: x.c, dataDir: x.base, dbPath: x.path });
  assert.equal((await app.inject({ url: '/api/status', headers: { host: 'h.test' } })).statusCode, 401);
  const login = await app.inject({ method: 'POST', url: '/api/session', headers: { host: 'h.test', origin: 'https://h.test' }, payload: { password: 'correct horse battery staple' } });
  const body = (await app.inject({ url: '/api/status', headers: { host: 'h.test', cookie: String(login.headers['set-cookie']).split(';')[0]! } })).body;
  assert.ok(!body.includes(SECRET), 'no secret in the status DTO');
  assert.ok(!body.includes(x.base), 'no filesystem paths');
  assert.ok(!/owner_auth|scrypt|token_hash/.test(body));
});

test('long run: 30 fixed rounds complete with bounded prompts and a consistent journal', async () => {
  const x = env((clock) => scripted((req) => req.schema === 'turn' ? { result: { status: 'complete', reason: 'none', sessionRef: req.resumeRef ?? '00000000-0000-4000-8000-0000000000ff', structured: turnJson(`${req.role} ${'long text '.repeat(400)}`) } } : undefined, clock, 1000));
  const id = discussion(x, 'Marathon', undefined, (c) => { c.mode = 'fixed'; c.max_rounds = 30; c.max_active_ms = 4 * 3600_000; c.observer_interval = 5; });
  const d = await run(x, id);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? ''); assert.equal(d.completed_rounds, 30);
  const turnPrompts = x.runner.calls.filter((c) => c.schema === 'turn').map((c) => c.prompt.length);
  assert.equal(turnPrompts.length, 60);
  assert.ok(Math.max(...turnPrompts) < 40_000, `prompt size bounded (max ${Math.max(...turnPrompts)} chars); history goes via the transcript file`);
  const n = (x.db.prepare("SELECT COUNT(*) AS n FROM turn WHERE discussion_id = ? AND kind = 'notebook' AND status = 'complete'").get(id) as { n: number }).n;
  assert.ok(n >= 6, `observer kept up (${n} notebook updates)`);
});

test('review fix H2: a committed turn whose post-commit steps failed is never sent to the provider again on resume', async () => {
  const x = env();
  const id = discussion(x, 'Publish failure', undefined, (c) => { c.mode = 'fixed'; c.max_rounds = 3; });
  const ws = (x.c as unknown as { ws: { publish: (...a: unknown[]) => unknown } }).ws;
  const orig = ws.publish.bind(ws); let fail = true;
  ws.publish = (...a: unknown[]) => { if (fail && a[2] === 'explorer' && x.runner.calls.filter((c) => c.schema === 'turn').length >= 4) { fail = false; throw new Error('EACCES: permission denied, scandir tmpXYZ'); } return orig(...a); };
  let d = await run(x, id);
  assert.equal(d.state, 'BLOCKED', 'post-commit failure blocks');
  const before = x.runner.calls.filter((c) => c.schema === 'turn').length;
  const committed = (x.db.prepare("SELECT COUNT(*) AS n FROM turn WHERE discussion_id = ? AND status = 'complete' AND kind IN ('initial','debate')").get(id) as { n: number }).n;
  transition(x.db, id, 'resume', { actor: 'owner' }); x.c.kick(id); await x.c.settled();
  d = getDiscussion(x.db, id);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? ''); assert.equal(d.completed_rounds, 3);
  const turnCalls = x.runner.calls.filter((c) => c.schema === 'turn').length;
  assert.equal(turnCalls - before, (3 * 2) - committed, 'only the not-yet-committed turns were sent');
  assert.ok(x.db.prepare("SELECT 1 FROM event WHERE discussion_id = ? AND kind = 'turn_post_commit_resumed'").get(id));
});

test('review fix L1/L2: package keeps colliding names apart; restore rejects a manifest pointing outside the backup', async () => {
  const x = env();
  const d = createWithBrief(x.db, x.store, { prompt: 'names', language: 'en' }, [{ name: 'a:b.txt', data: Buffer.from('one') }, { name: 'a?b.txt', data: Buffer.from('two') }], 'owner');
  const cfg = draftConfig(x.db, 'quick'); cfg.observer_interval = 'final'; cfg.max_rounds = 1; cfg.final_review = false;
  saveConfig(x.db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  assert.equal((await run(x, d.id)).state, 'COMPLETED');
  const e = await createExport(x.db, x.store, d.id, { format: 'zip', include: { inputs: true } });
  const JSZip = createRequire(import.meta.url)('jszip');
  const z = await JSZip.loadAsync(x.store.get(e.sha256));
  const inputs = Object.keys(z.files).filter((f: string) => f.startsWith('inputs/')).sort();
  assert.deepEqual(inputs, ['inputs/a_b.txt', 'inputs/a_b~2.txt']);
  const m = JSON.parse(await z.file('manifest.json').async('string'));
  assert.deepEqual(m.renamed, [{ path: 'inputs/a_b~2.txt', original: 'inputs/a?b.txt' }]);
  const root = join(x.base, 'bk'); const b = await createBackup(x.db, x.store, root, { held: false });
  const mp = join(root, b.name, 'manifest.json'); const man = JSON.parse(readFileSync(mp, 'utf8')); man.database.file = '../../etc/passwd'; writeFileSync(mp, JSON.stringify(man));
  assert.throws(() => restoreBackup(join(root, b.name), join(x.base, 'st')), /unexpected database file/);
});
