// Usage & Costs (F-093..F-100, TST-USAGE-*): CLI usage extraction, cumulative → per-call deltas, no double recording,
// API cost estimates with versioned prices, subscription/API separation, failed/cancelled/restart calls, historical report
// versions, filters/aggregation, CSV export, migration of existing installations. Offline (FakeRunner); no provider is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Controller } from '../src/controller.ts';
import { FakeRunner, type FakeScript } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks, listReports } from '../src/observer.ts';
import { createWithBrief } from '../src/brief.ts';
import { draftConfig, saveConfig, type SessionConfig } from '../src/config.ts';
import { startGate, buildApp } from '../src/app.ts';
import { transition } from '../src/state.ts';
import { reportMarkdown, reportJson } from '../src/exports.ts';
import { getReport } from '../src/observer.ts';
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { migrate, now } from '../src/db.ts';
import { MIGRATIONS } from '../src/migrations.ts';
import { setOwnerPassword } from '../src/auth.ts';
import { appendEvent } from '../src/events.ts';
import { deletePreview, deleteDiscussion } from '../src/library.ts';
import { extractSnapshot, usageCheck, deltaSnapshot, computeCost, recordUsage, usageReport, usageRows, usageCsv, discussionUsage, usageMarkdown, activeMs, CSV_COLUMNS, type UsageRow } from '../src/usage.ts';
import { PRICE_LIST, type PriceList } from '../src/pricing.ts';
import { tempDb, seedModels, testDeps } from './helpers.ts';
import { scripted } from './scripts.ts';

// ------------------------------------------------------------------ extraction (TST-USAGE-EXTRACT)

test('Codex turn.completed usage: input includes cached, output includes reasoning; no model or cost from the CLI', () => {
  const s = extractSnapshot('openai', { input_tokens: 24763, cached_input_tokens: 24448, output_tokens: 122, reasoning_output_tokens: 64 }, 'gpt-6.2-sol')!;
  assert.deepEqual(Object.keys(s.models), ['gpt-6.2-sol']);
  const m = s.models['gpt-6.2-sol']!;
  assert.equal(m.input, 24763); assert.equal(m.cache_read, 24448); assert.equal(m.output, 122); assert.equal(m.reasoning, 64);
  assert.equal(m.cache_write, null, 'Codex reports no cache writes: not available, not 0');
  assert.equal(s.reported_cost, null);
});

test('Claude result usage: modelUsage per resolved model, cache read/write folded into total input exactly once', () => {
  const raw = { usage: { input_tokens: 10, cache_read_input_tokens: 9000, cache_creation_input_tokens: 500, output_tokens: 700, cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 300 } },
    modelUsage: { 'claude-sonnet-5-5': { inputTokens: 10, outputTokens: 700, cacheReadInputTokens: 9000, cacheCreationInputTokens: 500, webSearchRequests: 2, costUSD: 0.0123, costBasis: 'list' } },
    total_cost_usd_reported: 0.0123 };
  const s = extractSnapshot('anthropic', raw, 'sonnet')!;
  const m = s.models['claude-sonnet-5-5']!;
  assert.equal(m.input, 9510); assert.equal(m.cache_read, 9000); assert.equal(m.cache_write, 500); assert.equal(m.cache_write_1h, 300); assert.equal(m.output, 700);
  assert.equal(m.reasoning, null, 'Claude Code reports no separate reasoning tokens'); assert.equal(m.web_search, 2); assert.equal(s.reported_cost, 0.0123);
  // Fallback without modelUsage: top-level usage, model unknown.
  const f = extractSnapshot('anthropic', { usage: { input_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 3 } }, 'sonnet')!;
  assert.deepEqual(Object.keys(f.models), ['']); assert.equal(f.models['']!.input, 5);
  assert.equal(f.reported_cost, null);
});

test('missing, malformed or all-zero usage is "not available", never zero tokens', () => {
  assert.equal(extractSnapshot('openai', undefined, 'm'), null);
  assert.equal(extractSnapshot('openai', { foo: 1 }, 'm'), null);
  assert.equal(extractSnapshot('openai', { input_tokens: -5, output_tokens: 'x' }, 'm'), null);
  assert.equal(extractSnapshot('anthropic', { usage: { input_tokens: 0, output_tokens: 0 }, modelUsage: {}, total_cost_usd_reported: 0 }, 'opus'), null, 'crashed session reports zeros');
  assert.equal(extractSnapshot('other', { input_tokens: 1 }, 'm'), null);
});

// ------------------------------------------------------------------ cumulative vs. per call (TST-USAGE-DELTA)

test('cumulative session totals → per-call delta; inconsistent totals → not available', () => {
  const a = extractSnapshot('openai', { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 100, reasoning_output_tokens: 30 }, 'gpt-6.2-sol')!;
  const b = extractSnapshot('openai', { input_tokens: 2500, cached_input_tokens: 1400, output_tokens: 260, reasoning_output_tokens: 70 }, 'gpt-6.2-sol')!;
  const d = deltaSnapshot(b, a)!.models['gpt-6.2-sol']!;
  assert.deepEqual([d.input, d.cache_read, d.output, d.reasoning], [1500, 1000, 160, 40]);
  assert.equal(deltaSnapshot(a, b), null, 'a smaller total than the baseline is inconsistent');
  const c1 = extractSnapshot('anthropic', { modelUsage: { 'claude-opus-5-5': { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 100, costUSD: 0.01 } }, total_cost_usd_reported: 0.01 }, 'opus')!;
  const c2 = extractSnapshot('anthropic', { modelUsage: { 'claude-opus-5-5': { inputTokens: 15, outputTokens: 50, cacheReadInputTokens: 100, cacheCreationInputTokens: 120, costUSD: 0.025 } }, total_cost_usd_reported: 0.025 }, 'opus')!;
  const dc = deltaSnapshot(c2, c1)!;
  assert.equal(dc.models['claude-opus-5-5']!.input, 125); assert.equal(dc.models['claude-opus-5-5']!.output, 30);
  assert.ok(Math.abs(dc.reported_cost! - 0.015) < 1e-9);
  assert.equal(deltaSnapshot(c2, null), c2, 'a new session needs no baseline');
});

// ------------------------------------------------------------------ cost (TST-USAGE-COST)

test('estimated API cost from official prices: input, cached input, output; reasoning not added twice', () => {
  const s = extractSnapshot('openai', { input_tokens: 200_000, cached_input_tokens: 80_000, cache_write_input_tokens: 0, output_tokens: 20_000, reasoning_output_tokens: 12_000 }, 'gpt-6.2-sol')!;
  s.models['gpt-6.2-sol']!.web_search = 0; // recordUsage counts Codex web searches from the call's events
  const c = computeCost('openai', 'api', s);
  assert.equal(c.kind, 'estimated'); assert.equal(c.complete, true); assert.equal(c.price_version, PRICE_LIST.version);
  assert.ok(Math.abs(c.usd! - (120_000 * 2 + 80_000 * 0.1 + 20_000 * 10) / 1e6) < 1e-9, String(c.usd)); // 0.448 USD
});

test('Anthropic cache write 5m/1h, cache read and web search are priced; unknown split is flagged incomplete', () => {
  const raw = (h1: boolean) => ({ usage: { input_tokens: 100_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 200_000, output_tokens: 50_000, ...(h1 ? { cache_creation: { ephemeral_5m_input_tokens: 50_000, ephemeral_1h_input_tokens: 150_000 } } : {}) },
    modelUsage: { 'claude-opus-5-5': { inputTokens: 100_000, outputTokens: 50_000, cacheReadInputTokens: 1_000_000, cacheCreationInputTokens: 200_000, webSearchRequests: 3, costUSD: 1, costBasis: 'unknown' } } });
  const c = computeCost('anthropic', 'api', extractSnapshot('anthropic', raw(true), 'opus'));
  assert.equal(c.kind, 'estimated', 'costBasis "unknown" → own estimate instead of the CLI figure');
  const want = (100_000 * 4 + 1_000_000 * 0.2 + 50_000 * 5 + 150_000 * 8 + 50_000 * 20) / 1e6 + 3 * 10 / 1000;
  assert.ok(Math.abs(c.usd! - want) < 1e-9, `${c.usd} vs ${want}`); assert.equal(c.complete, true);
  const u = computeCost('anthropic', 'api', extractSnapshot('anthropic', raw(false), 'opus'));
  assert.equal(u.complete, false); assert.match(u.note!, /5-minute/);
});

test('reported cost (Claude Code), unknown model, subscription and long-context cases are labelled, never invented', () => {
  const rep = computeCost('anthropic', 'api', extractSnapshot('anthropic', { modelUsage: { 'claude-sonnet-5-5': { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.5, costBasis: 'list' } }, total_cost_usd_reported: 0.5 }, 'sonnet'));
  assert.equal(rep.kind, 'reported'); assert.equal(rep.usd, 0.5);
  const unk = computeCost('openai', 'api', extractSnapshot('openai', { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 }, null));
  assert.equal(unk.kind, 'unavailable'); assert.equal(unk.usd, null); assert.match(unk.note!, /model not reported/);
  const alias = computeCost('openai', 'api', extractSnapshot('openai', { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 }, 'my-custom-model'));
  assert.equal(alias.kind, 'unavailable'); assert.match(alias.note!, /no price for model "my-custom-model"/);
  const sub = computeCost('openai', 'subscription', extractSnapshot('openai', { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 }, 'gpt-6.2-sol'));
  assert.deepEqual([sub.kind, sub.usd], ['subscription', null], 'no hypothetical API-equivalent for subscription calls');
  const long = computeCost('openai', 'api', extractSnapshot('openai', { input_tokens: 300_000, cached_input_tokens: 0, output_tokens: 1 }, 'gpt-6.2-sol'));
  assert.equal(long.kind, 'estimated'); assert.equal(long.complete, false); assert.match(long.note!, /long-context/);
  assert.equal(computeCost('openai', 'api', null).kind, 'unavailable');
});

// ------------------------------------------------------------------ integration with the controller

function storeKeyHints(db: DatabaseSync, ...paths: string[]) {
  db.prepare("INSERT INTO preferences (key, json) VALUES ('connections', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json")
    .run(JSON.stringify(Object.fromEntries(paths.map((p) => [p, { hint: '…test', configured_at: '2026-12-05T00:00:00Z' }]))));
}

/** FakeRunner script emitting usage EXACTLY like the CLIs: cumulative per native session (Codex thread / resumed Claude session). */
function cumulativeUsage(base: FakeScript = scripted(), over?: (req: Parameters<FakeScript>[0], n: number) => ReturnType<FakeScript> | undefined): FakeScript {
  const cum = new Map<string, { i: number; c: number; w: number; o: number; r: number; cost: number }>();
  return (req, n) => {
    const o = over?.(req, n); if (o) return o;
    const s = base(req, n);
    const ref = req.resumeRef ?? randomUUID();
    const t = cum.get(ref) ?? { i: 0, c: 0, w: 0, o: 0, r: 0, cost: 0 };
    if (req.provider === 'openai') { t.i += 1000; t.c += 400; t.o += 100; t.r += 30; }
    else { t.i += 50; t.c += 2000; t.w += 300; t.o += 80; t.cost += 0.01; }
    cum.set(ref, t);
    const usage = req.provider === 'openai' ? { input_tokens: t.i, cached_input_tokens: t.c, output_tokens: t.o, reasoning_output_tokens: t.r }
      : { usage: { input_tokens: t.i, cache_read_input_tokens: t.c, cache_creation_input_tokens: t.w, output_tokens: t.o }, modelUsage: { 'claude-sonnet-5-5': { inputTokens: t.i, outputTokens: t.o, cacheReadInputTokens: t.c, cacheCreationInputTokens: t.w, costUSD: t.cost, costBasis: 'list' } }, total_cost_usd_reported: Math.round(t.cost * 1e6) / 1e6 };
    return { ...s, result: { ...s.result, sessionRef: ref, usage } };
  };
}

function setup(o: { script?: FakeScript; cfg?: (c: SessionConfig) => void } = {}) {
  const { db, path } = tempDb(); seedModels(db); storeKeyHints(db, 'openai:api', 'anthropic:api');
  const base = mkdtempSync(join(tmpdir(), 'dlx-usage-'));
  const store = new BlobStore(join(base, 'blobs'));
  const runner = new FakeRunner(o.script ?? cumulativeUsage());
  const ws = new Workspaces(join(base, 'work'));
  const c = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: ws, hooks: observerHooks, perTurnCapMs: 60_000 });
  const d = createWithBrief(db, store, { prompt: 'Is n^2+n+41 always prime?', language: 'en' }, [], 'owner');
  const cfg = draftConfig(db, 'quick'); cfg.observer_interval = 1; cfg.final_review = true; cfg.max_rounds = 2; cfg.mode = 'fixed';
  Object.assign(cfg.roles.analyst, { provider: 'openai', auth: 'api', model: 'gpt-6.2-sol', effort: 'high' });
  Object.assign(cfg.roles.explorer, { provider: 'anthropic', auth: 'api', model: 'sonnet', effort: 'medium' });
  Object.assign(cfg.roles.observer, { provider: 'anthropic', auth: 'subscription', model: 'sonnet', effort: 'medium', final_effort: 'high' });
  o.cfg?.(cfg);
  saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  return { db, c, runner, id: d.id, store, path, ws };
}
async function run(x: ReturnType<typeof setup>) { startGate(x.db, x.id); transition(x.db, x.id, 'start', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled(); }

test('every provider call gets exactly one record with attribution; resumed calls count only their own tokens', async () => {
  const x = setup(); await run(x);
  const turns = x.db.prepare("SELECT id FROM turn WHERE discussion_id = ? AND status <> 'running'").all(x.id) as Array<{ id: string }>;
  const rows = usageRows(x.db, { discussion_id: x.id });
  assert.equal(rows.length, turns.length, 'one record per turn attempt'); assert.equal(rows.length, x.runner.calls.length);
  assert.equal(new Set(rows.map((r) => r.turn_id)).size, rows.length);
  for (const r of rows) {
    assert.ok(['initial', 'debate', 'notebook', 'final', 'review', 'revision'].includes(r.phase), r.phase);
    if (r.status !== 'complete') continue;
    assert.notEqual(r.usage_basis, 'unavailable', `${r.role} ${r.phase} ${r.usage_note}`);
    if (r.provider === 'openai') { assert.deepEqual([r.input_tokens, r.cache_read_tokens, r.output_tokens, r.reasoning_tokens], [1000, 400, 100, 30]); assert.equal(r.model, 'gpt-6.2-sol'); assert.equal(r.effort, 'high'); }
    else { assert.deepEqual([r.input_tokens, r.cache_read_tokens, r.cache_write_tokens, r.output_tokens], [2350, 2000, 300, 80]); assert.deepEqual(JSON.parse(r.models_reported!), ['claude-sonnet-5-5']); }
  }
  assert.ok(rows.some((r) => r.usage_basis === 'delta'), 'resumed sessions were reduced to per-call deltas');
  // Re-recording (stream replay, reconnect, restart) changes nothing.
  for (const r of rows) recordUsage(x.db, r.turn_id);
  assert.equal(usageRows(x.db, { discussion_id: x.id }).length, rows.length);
});

test('subscription and API are kept apart: subscription never priced; API cost reported (Claude) or estimated (Codex)', async () => {
  const x = setup(); await run(x);
  const rows = usageRows(x.db, { discussion_id: x.id }).filter((r) => r.status === 'complete');
  for (const r of rows) {
    if (r.auth === 'subscription') { assert.equal(r.cost_kind, 'subscription'); assert.equal(r.cost_usd, null); }
    else if (r.provider === 'openai') { assert.equal(r.cost_kind, 'estimated'); assert.ok(Math.abs(r.cost_usd! - (600 * 2 + 400 * 0.1 + 100 * 10) / 1e6) < 1e-12); assert.equal(r.price_version, PRICE_LIST.version); }
    else { assert.equal(r.cost_kind, 'reported'); assert.ok(Math.abs(r.cost_usd! - 0.01) < 1e-9); }
  }
  const rep = usageReport(x.db, {});
  const api = rep.by.billing.find((b) => b.key === 'api')!; const sub = rep.by.billing.find((b) => b.key === 'subscription')!;
  assert.ok(api.api_cost_usd! > 0); assert.equal(sub.api_cost_usd, null); assert.equal(sub.subscription_calls, sub.calls);
  assert.equal(rep.summary.api_cost_usd, api.api_cost_usd, 'the total contains API costs only');
});

test('failed, cancelled and restart-interrupted calls are recorded with status; unknown usage stays null', async () => {
  let k = 0;
  const x = setup({ script: cumulativeUsage(scripted(), (req) => req.role === 'explorer' && req.schema === 'turn' && k++ === 0
    ? { result: { status: 'failed', reason: 'quota', detail: 'usage limit reached' }, submitted: true } : undefined) });
  await run(x);
  const failed = usageRows(x.db, { discussion_id: x.id }).find((r) => r.status === 'failed')!;
  assert.equal(failed.reason, 'quota'); assert.equal(failed.input_tokens, null); assert.equal(failed.output_tokens, null);
  assert.equal(failed.usage_basis, 'unavailable'); assert.equal(failed.cost_kind, 'unavailable', 'API call without usage: cost unavailable, not $0');
  assert.equal(usageReport(x.db, {}).summary.limit_errors, 1);
  // Restart while a call was in flight → UNKNOWN turn, recorded once by recovery.
  const sid = (x.db.prepare('SELECT id FROM agent_session WHERE discussion_id = ? LIMIT 1').get(x.id) as { id: string }).id;
  const tid = randomUUID();
  x.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, session_id, started_at) VALUES (?, ?, 1, 9, 'analyst', 'debate', 'running', ?, ?)").run(tid, x.id, sid, now());
  appendEvent(x.db, x.id, 'turn_started', 'analyst', { turn_id: tid, provider: 'openai', auth: 'api', model: 'gpt-6.2-sol', effort: 'high', continuity: 'native_resume' }, tid);
  x.c.recover(); x.c.recover();
  const u = usageRows(x.db, { discussion_id: x.id }).filter((r) => r.turn_id === tid);
  assert.equal(u.length, 1); assert.equal(u[0]!.status, 'unknown'); assert.equal(u[0]!.input_tokens, null);
});

test('historical price basis: stored cost and price version never change when the price list changes', async () => {
  const x = setup(); await run(x);
  const tid = randomUUID(); const sid = (x.db.prepare('SELECT id FROM agent_session WHERE discussion_id = ? LIMIT 1').get(x.id) as { id: string }).id;
  x.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, session_id, started_at, ended_at, metadata_json) VALUES (?, ?, 1, 7, 'analyst', 'debate', 'complete', ?, ?, ?, ?)")
    .run(tid, x.id, sid, now(), now(), JSON.stringify({ reason: 'none', submitted: 1, usage: { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 0 } }));
  appendEvent(x.db, x.id, 'turn_started', 'analyst', { turn_id: tid, provider: 'openai', auth: 'api', model: 'gpt-6.2-sol', effort: 'high', continuity: 'new' }, tid);
  const old: PriceList = { ...PRICE_LIST, version: 'test-v1', models: { ...PRICE_LIST.models, openai: { ...PRICE_LIST.models.openai, 'gpt-6.2-sol': { input: 1, cache_read: 0.1, output: 1 } } } };
  recordUsage(x.db, tid, old);
  recordUsage(x.db, tid); // later call with the current list: ignored (already recorded)
  const r = usageRows(x.db, { discussion_id: x.id }).find((y) => y.turn_id === tid)!;
  assert.equal(r.price_version, 'test-v1'); assert.equal(r.cost_usd, 1);
  assert.deepEqual(usageReport(x.db, {}).summary.price_versions.sort(), [PRICE_LIST.version, 'test-v1'].sort());
});

test('historical report versions contain only the usage up to their own creation; exports carry it', async () => {
  const x = setup(); await run(x);
  const reps = listReports(x.db, x.id);
  assert.ok(reps.length >= 2, 'draft + reviewed version');
  const first = getReport(x.db, x.id, 1); const last = getReport(x.db, x.id, reps.length);
  const u1 = discussionUsage(x.db, x.id, first.created_at); const u2 = discussionUsage(x.db, x.id, last.created_at);
  assert.ok(u1.summary.calls < u2.summary.calls, `${u1.summary.calls} < ${u2.summary.calls}`);
  // Later calls (e.g. a reopened discussion) never appear in an older version.
  const before = discussionUsage(x.db, x.id, first.created_at).summary.calls;
  const tid = randomUUID(); const sid = (x.db.prepare('SELECT id FROM agent_session WHERE discussion_id = ? LIMIT 1').get(x.id) as { id: string }).id;
  x.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, session_id, started_at, ended_at, metadata_json) VALUES (?, ?, 1, 9, 'analyst', 'debate', 'complete', ?, ?, ?, '{}')").run(tid, x.id, sid, now(), now());
  recordUsage(x.db, tid);
  assert.equal(discussionUsage(x.db, x.id, first.created_at).summary.calls, before);
  const md = reportMarkdown(x.db, x.id, first);
  assert.match(md, /## Usage/); assert.match(md, new RegExp(`Agent calls: ${before} `)); assert.match(md, /later calls are not included/);
  const js = JSON.parse(reportJson(x.db, x.id, first)) as { usage: { summary: { calls: number }; as_of: string } };
  assert.equal(js.usage.summary.calls, before); assert.equal(js.usage.as_of, first.created_at);
});

test('existing installation: migration adds the ledger; old discussions show "not recorded", nothing is invented', () => {
  const p = join(mkdtempSync(join(tmpdir(), 'dlx-mig-')), 'old.sqlite');
  const db = new DatabaseSync(p); db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (let v = 0; v < 10; v++) { db.exec(MIGRATIONS[v]!); db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(v + 1, now()); }
  const did = randomUUID(); const t = now();
  db.prepare("INSERT INTO discussion (id, title, profile, state, version, epoch, completed_rounds, active_ms, brief_version, config_version, created_at, updated_at) VALUES (?, 'old', 'auto', 'COMPLETED', 1, 1, 2, 60000, 1, 1, ?, ?)").run(did, t, t);
  db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, started_at, ended_at, metadata_json) VALUES (?, ?, 1, 1, 'analyst', 'initial', 'complete', ?, ?, '{}')").run(randomUUID(), did, t, t);
  assert.equal(migrate(db), MIGRATIONS.length);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'usage_record'").get());
  const u = discussionUsage(db, did);
  assert.equal(u.recorded, false); assert.equal(u.unrecorded_calls, 1); assert.equal(u.summary.calls, 0); assert.equal(u.summary.input, null);
  assert.match(usageMarkdown(u), /not recorded/);
});

test('deleting a discussion keeps its usage (no content): totals unchanged, shown as "Deleted discussion"', async () => {
  const x = setup(); await run(x);
  const before = usageReport(x.db, {}); const n = usageRows(x.db, {}).length; assert.ok(n > 0);
  deleteDiscussion(x.db, x.store, x.ws, x.id, deletePreview(x.db, x.id).confirm_token, { held: false });
  assert.equal((x.db.prepare('SELECT COUNT(*) AS n FROM turn WHERE discussion_id = ?').get(x.id) as { n: number }).n, 0, 'content gone');
  assert.equal(x.db.prepare('SELECT 1 FROM discussion WHERE id = ?').get(x.id), undefined);
  const after = usageReport(x.db, {});
  assert.equal(usageRows(x.db, {}).length, n, 'usage records kept');
  assert.deepEqual(after.summary, before.summary, 'totals unchanged');
  const g = after.by.discussion.find((d) => d.key === x.id)!;
  assert.equal(g.label, 'Deleted discussion'); assert.equal((g as { deleted?: boolean }).deleted, true);
  assert.ok(after.recent.every((r) => r.title === null && r.deleted === 1));
  assert.ok(!JSON.stringify(after).includes('n^2+n+41'), 'no prompt or title text kept');
  assert.ok(usageCheck(x.db).every((r) => r.check === 'not_derivable'), 'CLI output is gone, nothing is claimed');
});

test('migration v14 keeps existing usage records and drops only the delete cascade', () => {
  const { db } = tempDb();
  const cols = (db.prepare('PRAGMA table_info(usage_record)').all() as Array<{ name: string }>).map((c) => c.name);
  assert.deepEqual(cols.slice(-2), ['span_json', 'cost_bound']);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_list(usage_record)').all(), []);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND tbl_name = 'usage_record' AND name LIKE 'usage_by_%'").get() as { n: number }).n, 3);
  const p = join(mkdtempSync(join(tmpdir(), 'dlx-mig14-')), 'v13.sqlite');
  const old = new DatabaseSync(p); old.exec('PRAGMA foreign_keys = ON');
  old.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (let v = 0; v < 13; v++) { old.exec(MIGRATIONS[v]!); old.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(v + 1, now()); }
  const did = randomUUID(), tid = randomUUID(), t = now();
  old.prepare("INSERT INTO discussion (id, title, profile, state, version, epoch, completed_rounds, active_ms, brief_version, config_version, created_at, updated_at) VALUES (?, 'old', 'auto', 'COMPLETED', 1, 1, 2, 60000, 1, 1, ?, ?)").run(did, t, t);
  old.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, started_at, ended_at, metadata_json) VALUES (?, ?, 1, 1, 'analyst', 'initial', 'complete', ?, ?, '{}')").run(tid, did, t, t);
  old.prepare(`INSERT INTO usage_record (turn_id, discussion_id, epoch, round, phase, role, provider, auth, started_at, ended_at, status, submitted, usage_basis, input_tokens, output_tokens, cost_kind, cost_usd, cost_complete, cost_bound, recorded_at)
    VALUES (?, ?, 1, 1, 'initial', 'analyst', 'openai', 'api', ?, ?, 'complete', 1, 'call', 1000, 100, 'estimated', 0.5, 1, 'exact', ?)`).run(tid, did, t, t, t);
  assert.equal(migrate(old), MIGRATIONS.length);
  const r = old.prepare('SELECT * FROM usage_record').get() as Record<string, unknown>;
  assert.deepEqual([r.turn_id, r.input_tokens, r.output_tokens, r.cost_usd, r.cost_bound], [tid, 1000, 100, 0.5, 'exact']);
  old.prepare('DELETE FROM discussion WHERE id = ?').run(did);
  assert.equal((old.prepare('SELECT COUNT(*) AS n FROM usage_record').get() as { n: number }).n, 1, 'no cascade');
});

// ------------------------------------------------------------------ filters, aggregation, CSV (TST-USAGE-AGG / CSV)

test('filters and aggregation: period, provider, role, model, effort, billing; active time counts overlaps once', async () => {
  const x = setup(); await run(x);
  const all = usageReport(x.db, {});
  assert.equal(all.summary.calls, usageRows(x.db, {}).length); assert.equal(all.summary.discussions, 1);
  const oa = usageReport(x.db, { provider: 'openai' });
  assert.ok(oa.summary.calls > 0 && oa.summary.calls < all.summary.calls); assert.ok(oa.recent.every((r) => r.provider === 'openai'));
  assert.equal(usageReport(x.db, { role: 'observer' }).summary.api_calls, 0);
  assert.equal(usageReport(x.db, { model: 'gpt-6.2-sol' }).summary.calls, oa.summary.calls);
  assert.equal(usageReport(x.db, { effort: 'high', role: 'analyst' }).summary.calls, oa.by.role.find((r) => r.key === 'analyst')!.calls);
  assert.equal(usageReport(x.db, { from: '2000-01-01T00:00:00.000Z', to: '2000-01-02T00:00:00.000Z' }).summary.calls, 0);
  const sum = (k: 'calls' | 'input') => all.by.role.reduce((s, r) => s + (r[k] ?? 0), 0);
  assert.equal(sum('calls'), all.summary.calls); assert.equal(sum('input'), all.summary.input);
  for (const d of ['discussion', 'provider', 'model', 'role', 'effort', 'billing', 'phase'] as const) assert.ok(all.by[d].length > 0, d);
  assert.ok(all.by_day.length >= 1);
  const row = (s: string, e: string) => ({ discussion_id: 'd', started_at: s, ended_at: e }) as UsageRow;
  assert.equal(activeMs([row('2026-01-01T00:00:00Z', '2026-01-01T00:00:10Z'), row('2026-01-01T00:00:05Z', '2026-01-01T00:00:20Z'), row('2026-01-01T00:01:00Z', '2026-01-01T00:01:05Z')]), 25_000);
});

test('CSV export: usage columns only, unknown values empty (not 0), formula injection neutralized, no prompt text', async () => {
  const x = setup();
  await run(x);
  const rows = usageRows(x.db, {});
  const csv = usageCsv([{ ...rows[0]!, usage_note: '=HYPERLINK("http://evil")', input_tokens: null }, ...rows.slice(1)]);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines.length, rows.length + 1);
  assert.match(lines[1]!, /"'=HYPERLINK\(""http:\/\/evil""\)"/);
  const cols = lines[1]!.split(','); assert.equal(cols[CSV_COLUMNS.indexOf('input_tokens')], '', 'unknown → empty');
  assert.ok(!/Is n\^2\+n\+41/.test(csv), 'no brief or prompt text'); assert.ok(!csv.includes('title'), 'no discussion titles');
  for (const c of CSV_COLUMNS) assert.ok(!/prompt|output_text|key|secret|token_hash/.test(c), c);
});

test('API: /api/usage and the CSV download require the owner session and validate filters', async () => {
  const { db, path } = tempDb(); setOwnerPassword(db, 'correct horse battery staple');
  const app = buildApp(db, { allowedHosts: ['dialectic.test'], allowedOrigins: ['https://dialectic.test'], secureCookie: true }, { ...testDeps(path) });
  const h = { host: 'dialectic.test' };
  assert.equal((await app.inject({ url: '/api/usage', headers: h })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/usage/export.csv', headers: h })).statusCode, 401);
  const l = await app.inject({ method: 'POST', url: '/api/session', headers: { ...h, origin: 'https://dialectic.test' }, payload: { password: 'correct horse battery staple' } });
  const cookie = String(l.headers['set-cookie']).split(';')[0]!;
  const r = await app.inject({ url: '/api/usage?from=2026-01-01T00:00:00.000Z&tz=-60', headers: { ...h, cookie } });
  assert.equal(r.statusCode, 200, r.body); assert.equal((r.json() as { summary: { calls: number } }).summary.calls, 0);
  assert.equal((await app.inject({ url: '/api/usage?provider=evil', headers: { ...h, cookie } })).statusCode, 400);
  assert.equal((await app.inject({ url: "/api/usage?model=a'%20OR%201=1", headers: { ...h, cookie } })).statusCode, 400);
  assert.equal((await app.inject({ url: '/api/usage?from=2026-02-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z', headers: { ...h, cookie } })).statusCode, 400);
  const c = await app.inject({ url: '/api/usage/export.csv?auth=api', headers: { ...h, cookie } });
  assert.equal(c.statusCode, 200); assert.match(String(c.headers['content-type']), /text\/csv/); assert.match(String(c.headers['content-disposition']), /attachment; filename="dialectic-usage-/);
  assert.equal(c.body.split('\r\n')[0], CSV_COLUMNS.join(','));
});
