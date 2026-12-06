// rc.4 usage correctness (TST-USAGE-GAP/-SEM/-COST2/-AGG2/-PERSIST): missing intermediate measurements, unknown ≠ 0,
// cost completeness, aggregation without double counting, time filters/time zones, historical report versions,
// restart backfill. Deterministic, offline; no provider is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Controller } from '../src/controller.ts';
import { FakeRunner } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks } from '../src/observer.ts';
import { createWithBrief } from '../src/brief.ts';
import { draftConfig, saveConfig } from '../src/config.ts';
import { buildApp } from '../src/app.ts';
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { setOwnerPassword } from '../src/auth.ts';
import { appendEvent } from '../src/events.ts';
import { extractSnapshot, deltaSnapshot, totals, computeCost, recordUsage, backfillUsage, usageReport, usageRows, usageCsv, discussionUsage, usageMarkdown, dayKey, CSV_COLUMNS, costSign, joinBound, usageCheck, type UsageSnapshot } from '../src/usage.ts';
import { PRICE_LIST } from '../src/pricing.ts';
import { tempDb, seedModels, testDeps } from './helpers.ts';
import { scripted } from './scripts.ts';

// ------------------------------------------------------------------ fixture: one discussion, hand-written call history

function fixture() {
  const { db, path } = tempDb(); seedModels(db);
  const store = new BlobStore(join(mkdtempSync(join(tmpdir(), 'dlx-rc4-')), 'blobs'));
  const d = createWithBrief(db, store, { prompt: 'usage fixture', language: 'en' }, [], 'owner');
  const cfg = draftConfig(db, 'quick');
  Object.assign(cfg.roles.analyst, { provider: 'openai', auth: 'api', model: 'gpt-6.2-sol', effort: 'high' });
  Object.assign(cfg.roles.explorer, { provider: 'anthropic', auth: 'api', model: 'claude-sonnet-5-5', effort: 'medium' });
  saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  db.prepare("UPDATE schema_migrations SET applied_at = '2026-01-01T00:00:00.000Z' WHERE version = 11").run(); // ledger existed before the fixture calls
  const sid = randomUUID();
  db.prepare("INSERT INTO agent_session (id, discussion_id, epoch, role, provider, workspace_id, capability_snapshot, created_at) VALUES (?, ?, 1, 'analyst', 'openai', 'e1/analyst', '{}', ?)").run(sid, d.id, new Date().toISOString());
  let clock = Date.parse('2026-12-01T10:00:00.000Z'); let round = 0;
  /** One finished call, as the controller writes it (turn row + turn_started event), then recorded. */
  const call = (o: { usage?: unknown; ref?: string | null; resume?: boolean; submitted?: 0 | 1; status?: string; role?: 'analyst' | 'explorer'; phase?: string; at?: number; record?: boolean; noRefInMeta?: boolean; session?: string }) => {
    const id = randomUUID(); const s = new Date(o.at ?? (clock += 60_000)).toISOString(); const e = new Date(Date.parse(s) + 30_000).toISOString();
    const role = o.role ?? 'analyst'; const provider = role === 'analyst' ? 'openai' : 'anthropic'; const model = role === 'analyst' ? 'gpt-6.2-sol' : 'claude-sonnet-5-5';
    const meta: Record<string, unknown> = { reason: o.status && o.status !== 'complete' ? 'process' : 'none', submitted: o.submitted ?? 1, usage: o.usage };
    if (!o.noRefInMeta) meta.native_ref = o.ref ?? null;
    db.prepare('INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, session_id, started_at, ended_at, metadata_json) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, d.id, ++round, role, o.phase ?? 'debate', o.status ?? 'complete', o.session ?? sid, s, e, JSON.stringify(meta));
    appendEvent(db, d.id, 'turn_started', role, { turn_id: id, provider, auth: 'api', model, effort: 'high', continuity: o.resume === false ? 'new' : 'native_resume' }, id);
    if (o.record !== false) recordUsage(db, id);
    return id;
  };
  const row = (id: string) => usageRows(db, { discussion_id: d.id }).find((r) => r.turn_id === id)!;
  return { db, path, did: d.id, sid, call, row };
}
const codex = (i: number, c = 0, o = 0) => ({ input_tokens: i, cached_input_tokens: c, cache_write_input_tokens: 0, output_tokens: o, reasoning_output_tokens: 0 });

// ------------------------------------------------------------------ missing intermediate measurements (TST-USAGE-GAP)

test('A=1000, B without usage, C=3000: C is NOT given 2000; the difference is kept as a not-attributable span', () => {
  const x = fixture();
  const a = x.call({ usage: codex(1000, 0, 100), ref: 'T1', resume: false });
  const b = x.call({ ref: 'T1', status: 'failed' });                      // sent, no usage reported (e.g. timeout)
  const c = x.call({ usage: codex(3000, 0, 300), ref: 'T1' });
  const d = x.call({ usage: codex(3500, 0, 350), ref: 'T1' });             // reliable baseline again → normal delta
  assert.equal(x.row(a).usage_basis, 'call'); assert.equal(x.row(a).input_tokens, 1000);
  const rc = x.row(c);
  assert.equal(rc.usage_basis, 'unavailable'); assert.equal(rc.input_tokens, null); assert.equal(rc.output_tokens, null);
  assert.equal(rc.cost_kind, 'unavailable'); assert.equal(rc.cost_usd, null, 'no cost attributed to the single call');
  const span = JSON.parse(rc.span_json!) as { calls: number; turn_ids: string[]; input: number; output: number; cost_usd: number };
  assert.equal(span.calls, 2); assert.deepEqual(span.turn_ids, [b, c]); assert.equal(span.input, 2000); assert.equal(span.output, 200);
  assert.ok(Math.abs(span.cost_usd - (2000 * 2 + 200 * 10) / 1e6) < 1e-12);
  assert.match(rc.usage_note!, /2 calls/);
  const rd = x.row(d); assert.equal(rd.usage_basis, 'delta'); assert.equal(rd.input_tokens, 500); assert.equal(rd.output_tokens, 50);
  // Aggregation: known total = 1000 + 2000 (span) + 500 = the session's final cumulative 3500, each token counted once.
  const rep = usageReport(x.db, { discussion_id: x.did });
  assert.equal(rep.summary.input, 1500, 'attributed calls only'); assert.equal(rep.summary.unattributed!.input, 2000);
  assert.equal(rep.summary.input! + rep.summary.unattributed!.input!, 3500);
  assert.equal(rep.summary.usage_in_span, 2); assert.equal(rep.summary.usage_missing, 0);
  assert.equal(rep.summary.api_cost_unavailable, 0, 'span-covered calls are not "without cost"; the span carries their cost');
  assert.ok(Math.abs(rep.summary.unattributed!.api_cost_usd! - 0.006) < 1e-12);
  const phase = rep.by.role.find((g) => g.key === 'analyst')!;
  assert.equal(phase.input, 1500, 'no group receives the span'); assert.equal(phase.usage_in_span, 2);
  assert.match(usageMarkdown(discussionUsage(x.db, x.did)), /Not attributable to single calls \(2 calls/);
});

test('several missing calls, never-sent calls, session start without usage, foreign native session, legacy rows', () => {
  const x = fixture();
  x.call({ usage: codex(1000), ref: 'S', resume: false });
  x.call({ ref: 'S', status: 'unknown' }); x.call({ ref: 'S', status: 'failed' });
  const c = x.call({ usage: codex(4000), ref: 'S' });
  assert.equal(JSON.parse(x.row(c).span_json!).calls, 3);
  // A call that never reached the provider (submitted 0) is not a gap.
  x.call({ ref: 'S', status: 'failed', submitted: 0 });
  const e = x.call({ usage: codex(4600), ref: 'S' });
  assert.equal(x.row(e).usage_basis, 'delta'); assert.equal(x.row(e).input_tokens, 600);
  // First call of a new native session reported nothing: the next total covers both, from zero.
  const f1 = x.call({ ref: 'N2', resume: false, status: 'failed' });
  const f2 = x.call({ usage: codex(900), ref: 'N2' });
  const sp = JSON.parse(x.row(f2).span_json!) as { calls: number; turn_ids: string[]; input: number };
  assert.deepEqual([sp.calls, sp.turn_ids, sp.input], [2, [f1, f2], 900]);
  // Previous call belonged to another native session (unexpected): nothing is guessed.
  const g = x.call({ usage: codex(5000), ref: 'OTHER' });
  assert.equal(x.row(g).usage_basis, 'unavailable'); assert.equal(x.row(g).span_json, null); assert.match(x.row(g).usage_note!, /another native session/);
});

test('cumulative counter reset (Codex context-window refill), zero growth and unknown baseline fields are "not available"', () => {
  const x = fixture();
  x.call({ usage: codex(5000, 0, 100), ref: 'R', resume: false });
  const r = x.call({ usage: codex(800, 0, 20), ref: 'R' });       // total replaced → decreased
  assert.equal(x.row(r).usage_basis, 'unavailable'); assert.match(x.row(r).usage_note!, /decreased/);
  const n = x.call({ usage: codex(1300, 0, 40), ref: 'R' });      // the reset total is a valid baseline again
  assert.equal(x.row(n).usage_basis, 'delta'); assert.equal(x.row(n).input_tokens, 500);
  const z = x.call({ usage: codex(1300, 0, 40), ref: 'R' });      // no growth (e.g. rejected before the model ran): a known 0
  assert.equal(x.row(z).usage_basis, 'delta'); assert.equal(x.row(z).input_tokens, 0); assert.equal(x.row(z).cost_usd, 0);
  // sub(): an unknown baseline field is not 0.
  const base = extractSnapshot('openai', { input_tokens: 100, output_tokens: 10 }, 'm')!;           // cached not reported
  const cur = extractSnapshot('openai', { input_tokens: 300, cached_input_tokens: 150, output_tokens: 30 }, 'm')!;
  assert.equal(deltaSnapshot(cur, base)!.models.m!.cache_read, null, 'not 150 (the whole cumulative value)');
});

test('native session reference is the one each call used, not the session value at recording time', async () => {
  const { db } = tempDb(); seedModels(db);
  const base = mkdtempSync(join(tmpdir(), 'dlx-rc4c-'));
  const store = new BlobStore(join(base, 'blobs'));
  const runner = new FakeRunner(scripted());
  const c = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(base, 'work')), hooks: observerHooks, perTurnCapMs: 60_000 });
  const d = createWithBrief(db, store, { prompt: 'p', language: 'en' }, [], 'owner');
  const cfg = draftConfig(db, 'quick'); cfg.max_rounds = 2; cfg.mode = 'fixed';
  saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  const { startGate } = await import('../src/app.ts'); const { transition } = await import('../src/state.ts');
  startGate(db, d.id); transition(db, d.id, 'start', { actor: 'owner' }); c.kick(d.id); await c.settled();
  const turns = db.prepare("SELECT id, metadata_json FROM turn WHERE discussion_id = ? AND status = 'complete'").all(d.id) as Array<{ id: string; metadata_json: string }>;
  assert.ok(turns.length > 3);
  for (const t of turns) {
    const m = JSON.parse(t.metadata_json) as { native_ref?: string };
    assert.ok('native_ref' in m, 'controller stores the native ref per call');
    const rec = db.prepare('SELECT native_ref FROM usage_record WHERE turn_id = ?').get(t.id) as { native_ref: string | null };
    assert.equal(rec.native_ref, m.native_ref ?? null);
  }
});

// ------------------------------------------------------------------ CLI semantics and cost completeness (TST-USAGE-SEM / -COST2)

test('Claude: 1h cache-write split only when it provably matches; never differenced; main-loop-only usage is flagged', () => {
  const mu = (cw: number) => ({ 'claude-opus-5-5': { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 1000, cacheCreationInputTokens: cw, webSearchRequests: 0, costUSD: 0.1, costBasis: 'unknown' } });
  const ok = extractSnapshot('anthropic', { usage: { input_tokens: 100, cache_creation_input_tokens: 400, cache_creation: { ephemeral_1h_input_tokens: 300 }, output_tokens: 50 }, modelUsage: mu(400) }, 'opus')!;
  assert.equal(ok.models['claude-opus-5-5']!.cache_write_1h, 300);
  const sub = extractSnapshot('anthropic', { usage: { input_tokens: 100, cache_creation_input_tokens: 400, cache_creation: { ephemeral_1h_input_tokens: 300 }, output_tokens: 50 }, modelUsage: mu(900) }, 'opus')!;
  assert.equal(sub.models['claude-opus-5-5']!.cache_write_1h, null, 'subagent writes not in `usage`: split unknown');
  const later = extractSnapshot('anthropic', { usage: { input_tokens: 1, cache_creation_input_tokens: 600, cache_creation: { ephemeral_1h_input_tokens: 600 }, output_tokens: 1 }, modelUsage: { 'claude-opus-5-5': { ...mu(600)['claude-opus-5-5'], inputTokens: 200, outputTokens: 80 } } }, 'opus')!;
  assert.equal(deltaSnapshot(later, ok)!.models['claude-opus-5-5']!.cache_write_1h, null);
  const fallback = extractSnapshot('anthropic', { usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 5 } }, 'sonnet')!;
  assert.equal(fallback.main_loop_only, true);
  assert.equal(deltaSnapshot(fallback, fallback), null, 'main-loop-only usage is never used for a cumulative difference');
  const missingCache = extractSnapshot('anthropic', { modelUsage: { 'claude-opus-5-5': { inputTokens: 100, outputTokens: 50 } } }, 'opus')!;
  assert.equal(missingCache.models['claude-opus-5-5']!.input, null, 'input without cache categories is unknown, not input-only');
});

test('cost: unknown categories, OpenAI cache writes, web search, multiple models and rerouted models are never silently 0', () => {
  const snap = (models: UsageSnapshot['models'], extra: Partial<UsageSnapshot> = {}): UsageSnapshot => ({ models, reported_cost: null, cost_basis_unknown: false, ...extra });
  const tok = (o: Partial<UsageSnapshot['models'][string]>) => ({ input: 1000, cache_read: 0, cache_write: 0, cache_write_1h: 0, output: 100, reasoning: null, web_search: 0, cost: null, ...o });
  const a = computeCost('anthropic', 'api', snap({ 'claude-sonnet-5-5': tok({ cache_read: null }) }));
  assert.equal(a.complete, false); assert.match(a.note!, /cached input not reported/);
  const w = computeCost('anthropic', 'api', snap({ 'claude-sonnet-5-5': tok({ web_search: null }) }));
  assert.equal(w.complete, false); assert.match(w.note!, /web-search count not reported/);
  const o = computeCost('openai', 'api', snap({ 'gpt-6.2-sol': tok({ cache_write: 200, cache_write_1h: null }) }));
  assert.ok(Math.abs(o.usd! - (800 * 2 + 200 * 2.5 + 100 * 10) / 1e6) < 1e-12, String(o.usd)); assert.equal(o.complete, false); assert.match(o.note!, /30-minute/);
  const mm = computeCost('anthropic', 'api', snap({ 'claude-sonnet-5-5': tok({}), 'claude-unknown-9': tok({}) }));
  assert.equal(mm.kind, 'estimated'); assert.equal(mm.complete, false, 'one model without a price → partial estimate'); assert.match(mm.note!, /claude-unknown-9/);
  const ml = computeCost('anthropic', 'api', snap({ '': tok({}) }, { main_loop_only: true }));
  assert.equal(ml.kind, 'unavailable'); assert.match(ml.note!, /main-loop/);
  const t = totals(snap({ x: tok({ reasoning: 5 }), y: tok({}) }));
  assert.equal(t.reasoning, null, 'one model without reasoning → total reasoning unknown'); assert.equal(t.input, 2000);
  assert.equal(PRICE_LIST.version, '2026-12-06');
  for (const [m, p] of Object.entries(PRICE_LIST.models.openai)) assert.ok(p.cache_write_short && p.cache_write_long, m);
});

test('Codex model reroute: tokens kept, cost not priced with the configured model', () => {
  const x = fixture();
  const id = randomUUID(); const s = new Date().toISOString();
  x.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, session_id, started_at, ended_at, metadata_json) VALUES (?, ?, 1, 1, 'analyst', 'debate', 'complete', ?, ?, ?, ?)")
    .run(id, x.did, x.sid, s, s, JSON.stringify({ reason: 'none', submitted: 1, native_ref: 'Q', usage: codex(1000, 0, 10) }));
  appendEvent(x.db, x.did, 'turn_started', 'analyst', { turn_id: id, provider: 'openai', auth: 'api', model: 'gpt-6.2-sol', effort: 'high', continuity: 'new' }, id);
  appendEvent(x.db, x.did, 'agent_event', 'analyst', { kind: 'error', text: 'model rerouted: gpt-6.2-sol -> gpt-6-luna (Overloaded)' }, id);
  recordUsage(x.db, id);
  const r = x.row(id);
  assert.equal(r.input_tokens, 1000); assert.equal(r.cost_kind, 'unavailable'); assert.match(r.usage_note!, /rerouted/);
});

// ------------------------------------------------------------------ aggregation, filters, time zones (TST-USAGE-AGG2)

test('a span that reaches outside the selected period is not shown; its calls count as missing usage', () => {
  const x = fixture();
  x.call({ usage: codex(1000), ref: 'P', resume: false, at: Date.parse('2026-12-01T10:00:00Z') });
  x.call({ ref: 'P', status: 'failed', at: Date.parse('2026-12-01T23:50:00Z') });
  x.call({ usage: codex(2000), ref: 'P', at: Date.parse('2026-12-02T09:00:00Z') });
  const day2 = usageReport(x.db, { from: '2026-12-02T00:00:00.000Z' });
  assert.equal(day2.summary.unattributed, null); assert.equal(day2.summary.usage_missing, 1); assert.equal(day2.summary.input, null);
  const both = usageReport(x.db, {});
  assert.equal(both.summary.unattributed!.input, 1000); assert.equal(both.summary.usage_missing, 0);
});

test('time filters are normalized; day grouping uses the IANA time zone (DST-correct)', async () => {
  const x = fixture();
  x.call({ usage: codex(10), ref: 'Z', resume: false, at: Date.parse('2026-12-01T10:00:00.000Z') - 30_000 + 5_000 }); // ends 10:00:05Z
  assert.equal(usageReport(x.db, { from: '2026-12-01T10:00Z' }).summary.calls, 1, '"…T10:00Z" must not sort after "…T10:00:05.000Z"');
  assert.equal(usageReport(x.db, { to: '2026-12-01T10:00Z' }).summary.calls, 0);
  assert.equal(dayKey('2026-03-29T22:30:00.000Z', 'Europe/Vienna'), '2026-03-30', 'summer time (UTC+2)');
  assert.equal(dayKey('2026-03-29T22:30:00.000Z', -60), '2026-03-29', 'a fixed winter offset is wrong after the DST switch');
  assert.equal(dayKey('2026-01-15T23:30:00.000Z', 'Europe/Vienna'), '2026-01-16');
  setOwnerPassword(x.db, 'correct horse battery staple');
  const app = buildApp(x.db, { allowedHosts: ['dialectic.test'], allowedOrigins: ['https://dialectic.test'], secureCookie: true }, { ...testDeps(x.path) });
  const h = { host: 'dialectic.test' };
  const l = await app.inject({ method: 'POST', url: '/api/session', headers: { ...h, origin: 'https://dialectic.test' }, payload: { password: 'correct horse battery staple' } });
  const cookie = String(l.headers['set-cookie']).split(';')[0]!;
  const ok = await app.inject({ url: '/api/usage?tz=Europe%2FVienna', headers: { ...h, cookie } });
  assert.equal(ok.statusCode, 200, ok.body); assert.equal((ok.json() as { by_day: Array<{ day: string }> }).by_day[0]!.day, '2026-12-01');
  assert.equal((await app.inject({ url: '/api/usage?tz=Not%2FAZone', headers: { ...h, cookie } })).statusCode, 400);
  assert.equal((await app.inject({ url: '/api/usage?tz=-60', headers: { ...h, cookie } })).statusCode, 200);
});

test('CSV contains the span columns; a span is listed once, on the call that revealed it', () => {
  const x = fixture();
  x.call({ usage: codex(1000), ref: 'C', resume: false }); x.call({ ref: 'C', status: 'failed' }); const c = x.call({ usage: codex(1600, 0, 20), ref: 'C' });
  const csv = usageCsv(usageRows(x.db, {}));
  const lines = csv.trim().split('\r\n'); assert.equal(lines[0], CSV_COLUMNS.join(','));
  const cells = (l: string) => { const out: string[] = []; let cur = '', q = false;
    for (let i = 0; i < l.length; i++) { const ch = l[i]!; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; }
    out.push(cur); return out; };
  const cRow = lines.find((l) => l.startsWith(c))!;
  assert.equal(cells(cRow)[CSV_COLUMNS.indexOf('span_calls')], '2'); assert.equal(cells(cRow)[CSV_COLUMNS.indexOf('span_input_tokens')], '600');
  assert.equal(cells(cRow)[CSV_COLUMNS.indexOf('input_tokens')], '', 'own usage unknown → empty');
  assert.equal(lines.filter((l) => cells(l)[CSV_COLUMNS.indexOf('span_calls')] !== '').length - 1, 1);
});

// ------------------------------------------------------------------ persistence and history (TST-USAGE-PERSIST)

test('restart: missing usage records are backfilled oldest first; old turns stay "not recorded"; unknown = submitted', () => {
  const x = fixture();
  const a = x.call({ usage: codex(1000), ref: 'B', resume: false, record: false });
  const b = x.call({ usage: codex(1500), ref: 'B', record: false });
  // A turn from before the ledger existed is never reconstructed.
  x.db.prepare("UPDATE schema_migrations SET applied_at = ? WHERE version = 11").run('2026-12-01T10:01:30.000Z');
  assert.equal(backfillUsage(x.db), 1); assert.equal(backfillUsage(x.db), 0, 'idempotent');
  assert.equal(usageRows(x.db, {}).find((r) => r.turn_id === a), undefined);
  assert.equal(x.row(b).usage_basis, 'unavailable', 'baseline A was never recorded → not guessed');
  x.db.prepare("UPDATE schema_migrations SET applied_at = ? WHERE version = 11").run('2026-01-01T00:00:00.000Z');
  const c = x.call({ usage: codex(100), ref: 'B2', resume: false, record: false });
  const d = x.call({ usage: codex(250), ref: 'B2', record: false });
  backfillUsage(x.db);
  assert.equal(x.row(c).usage_basis, 'call'); assert.equal(x.row(d).usage_basis, 'delta', 'oldest first: the baseline exists'); assert.equal(x.row(d).input_tokens, 150);
  // Restart while in flight: outcome unknown → counted as possibly submitted.
  const u = randomUUID();
  x.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, session_id, started_at, ended_at) VALUES (?, ?, 1, 3, 'analyst', 'debate', 'unknown', ?, ?, ?)").run(u, x.did, x.sid, new Date().toISOString(), new Date().toISOString());
  recordUsage(x.db, u);
  assert.equal(x.row(u).submitted, 1); assert.equal(usageReport(x.db, { discussion_id: x.did }).summary.usage_missing >= 1, true);
});

test('historical report version: records written after the version (e.g. backfill) never change it', () => {
  const x = fixture();
  x.call({ usage: codex(1000, 0, 10), ref: 'H', resume: false });
  x.db.exec('UPDATE usage_record SET recorded_at = ended_at'); // recorded when it ended, as in the controller
  const late = x.call({ usage: codex(1000, 0, 10), ref: 'H2', resume: false, record: false });
  const asOf = new Date(Date.parse('2026-12-01T12:00:00Z')).toISOString();
  recordUsage(x.db, late); // recorded "now" (2026-12-06+), long after the version
  const v = discussionUsage(x.db, x.did, asOf);
  assert.equal(v.summary.calls, 1); assert.equal(v.unrecorded_calls, 1, 'shown as not recorded at that time');
  assert.equal(discussionUsage(x.db, x.did).summary.calls, 2);
});

test('aggregates keep unknown parts visible: missing usage, partial fields, cost gaps', () => {
  const x = fixture();
  x.call({ usage: codex(1000, 0, 10), ref: 'G', resume: false });
  x.call({ ref: 'G2', resume: false, status: 'failed' });                    // sent, nothing reported
  x.call({ ref: 'G3', resume: false, status: 'failed', submitted: 0 });       // never sent
  const s = usageReport(x.db, {}).summary;
  assert.equal(s.usage_missing, 1, 'only the sent call is missing'); assert.equal(s.api_cost_unavailable, 1, 'the never-sent call cost nothing');
  assert.ok(s.partial.includes('web_search') === false);
  const md = usageMarkdown(discussionUsage(x.db, x.did));
  assert.match(md, /1 call\(s\) without usage data/); assert.match(md, /lower bound/);
});

// ------------------------------------------------------------------ independent review findings (rc.4 review)

test('review: Claude span after a call that did not exit normally is a lower bound, never a complete cost', () => {
  const x = fixture();
  const claude = (cr: number, out: number, cost: number) => ({ modelUsage: { 'claude-sonnet-5-5': { inputTokens: 100, outputTokens: out, cacheReadInputTokens: cr, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: cost, costBasis: 'list' } }, total_cost_usd_reported: cost });
  x.call({ role: 'explorer', usage: claude(40_000, 2_000, 0.3), ref: 'CL', resume: false, session: x.sid });
  x.call({ role: 'explorer', ref: 'CL', status: 'unknown', session: x.sid });          // killed: totals not saved by Claude Code
  const c = x.call({ role: 'explorer', usage: claude(70_000, 3_000, 0.45), ref: 'CL', session: x.sid });
  const sp = JSON.parse(x.row(c).span_json!) as { lower_bound: boolean; cost_complete: boolean; cost_note: string };
  assert.equal(sp.lower_bound, true); assert.equal(sp.cost_complete, false); assert.match(sp.cost_note, /lower bound/);
  assert.equal(usageReport(x.db, {}).summary.unattributed!.lower_bound, true);
  assert.match(usageCsv(usageRows(x.db, {})), /,1,/); // span_lower_bound column present
});

test('review: a call whose record failed is recorded before a later span, so nothing is counted twice', () => {
  const x = fixture();
  x.call({ usage: codex(1000), ref: 'D', resume: false });
  const b = x.call({ usage: codex(2000), ref: 'D', record: false });   // record failed (journalled controller error)
  const c = x.call({ usage: codex(3000), ref: 'D' });
  assert.equal(x.row(b).usage_basis, 'delta'); assert.equal(x.row(c).usage_basis, 'delta'); assert.equal(x.row(c).span_json, null);
  backfillUsage(x.db);
  const s = usageReport(x.db, {}).summary;
  assert.equal(s.input, 3000); assert.equal(s.unattributed, null);
});

test('review: restart-interrupted fresh call gets no borrowed native ref and no downtime as active time', () => {
  const x = fixture();
  x.call({ usage: codex(1000), ref: 'R1', resume: false });
  x.call({ usage: codex(2000), ref: 'R1' });
  x.db.prepare("UPDATE agent_session SET native_ref = 'R1' WHERE id = ?").run(x.sid);
  const id = randomUUID(); const s = '2026-12-01T11:00:00.000Z';
  x.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, session_id, started_at, ended_at) VALUES (?, ?, 1, 99, 'analyst', 'initial', 'unknown', ?, ?, '2026-12-03T11:00:00.000Z')").run(id, x.did, x.sid, s);
  appendEvent(x.db, x.did, 'turn_started', 'analyst', { turn_id: id, provider: 'openai', auth: 'api', model: 'gpt-6.2-sol', effort: 'high', continuity: 'new' }, id);
  recordUsage(x.db, id);
  const u = x.db.prepare('SELECT native_ref, duration_ms FROM usage_record WHERE turn_id = ?').get(id) as { native_ref: string | null; duration_ms: number | null };
  assert.equal(u.native_ref, null); assert.equal(u.duration_ms, null);
  assert.ok(usageReport(x.db, {}).summary.active_ms < 3_600_000, 'two days of downtime are not active time');
  const d = x.call({ usage: codex(3000), ref: 'R1', at: Date.parse('2026-12-03T12:00:00Z') });
  assert.equal(x.row(d).usage_basis, 'delta'); assert.equal(x.row(d).input_tokens, 1000, 'the fresh unknown call ran in its own session');
  assert.equal(usageReport(x.db, {}).summary.input, 3000); assert.equal(usageReport(x.db, {}).summary.unattributed, null);
});

test('review: API cost is not marked incomplete by subscription spans; CSV carries span price version and start', () => {
  const x = fixture();
  x.call({ usage: codex(1000), ref: 'A1', resume: false }); x.call({ ref: 'A1', status: 'failed' }); x.call({ usage: codex(1500), ref: 'A1' });
  const s = usageReport(x.db, {}).summary;
  assert.equal(s.api_in_span, 2); assert.equal(s.usage_in_span, 2);
  x.db.exec("UPDATE usage_record SET auth = 'subscription'");
  assert.equal(usageReport(x.db, {}).summary.api_in_span, 0);
  for (const c of ['span_price_version', 'span_cost_note', 'span_from', 'span_lower_bound']) assert.ok((CSV_COLUMNS as readonly string[]).includes(c), c);
});

test('KNOWN_LIMITATIONS fix: an Observer instruction whose notebook update was rejected goes back to the queue', async () => {
  const { enqueue, claimForTurn, markDelivered, requeueRejected } = await import('../src/interventions.ts');
  const x = fixture();
  const iv = enqueue(x.db, { discussionId: x.did, target: 'observer', text: 'Record the n=40 counterexample', idempotencyKey: 'iv-rc4-0001', actor: 'owner' }).intervention;
  const t = x.call({ usage: codex(10), ref: 'O', resume: false });
  assert.equal(claimForTurn(x.db, x.did, 'observer', t).length, 1); markDelivered(x.db, x.did, t);
  assert.equal(requeueRejected(x.db, x.did, t), 1);
  const st = x.db.prepare("SELECT d.state, i.status FROM delivery d JOIN intervention i ON i.id = d.intervention_id WHERE i.id = ?").get(iv.id) as { state: string; status: string };
  assert.deepEqual([st.state, st.status], ['queued', 'queued']);
  const t2 = x.call({ usage: codex(10), ref: 'O2', resume: false });
  assert.equal(claimForTurn(x.db, x.did, 'observer', t2).length, 1, 'the next notebook update receives it again');
});

// ------------------------------------------------------------------ rc.5: lower bound vs approximate (TST-USAGE-BOUND)

const snap = (provider: 'openai' | 'anthropic', t: Partial<Record<'input' | 'cache_read' | 'cache_write' | 'cache_write_1h' | 'output' | 'reasoning' | 'web_search', number | null>>, model = provider === 'openai' ? 'gpt-6.2-sol' : 'claude-sonnet-5-5'): UsageSnapshot =>
  ({ models: { [model]: { input: 0, cache_read: 0, cache_write: 0, cache_write_1h: 0, output: 0, reasoning: 0, web_search: 0, cost: null, ...t } }, reported_cost: null, cost_basis_unknown: false });

test('rc.5: cached input unknown → estimate is approximate (≈), never a lower bound: it can exceed the true cost', () => {
  const unknown = computeCost('openai', 'api', snap('openai', { input: 100_000, cache_read: null, output: 1_000 }));
  const truth = computeCost('openai', 'api', snap('openai', { input: 100_000, cache_read: 90_000, output: 1_000 }));
  assert.equal(unknown.bound, 'approx'); assert.equal(unknown.complete, false); assert.match(unknown.note!, /may overstate/);
  assert.equal(truth.bound, 'exact');
  assert.ok(unknown.usd! > truth.usd!, 'the incomplete estimate is ABOVE the true cost, so "≥" would be false');
});

test('rc.5: gaps that can only add cost are a lower bound (≥): missing web-search count, long context, Claude cache duration, unpriced model', () => {
  assert.equal(computeCost('openai', 'api', snap('openai', { input: 1000, output: 10, web_search: null })).bound, 'lower');
  assert.equal(computeCost('openai', 'api', snap('openai', { input: 300_000, output: 10 })).bound, 'lower');
  const c = computeCost('anthropic', 'api', snap('anthropic', { input: 5000, cache_write: 4000, cache_write_1h: null, output: 10 }));
  assert.equal(c.bound, 'lower'); assert.match(c.note!, /5-minute rate/);
  const two: UsageSnapshot = { models: { ...snap('anthropic', { input: 1000, output: 10 }).models, 'claude-unknown-9': { input: 1, cache_read: 0, cache_write: 0, cache_write_1h: null, output: 1, reasoning: null, web_search: 0, cost: null } }, reported_cost: null, cost_basis_unknown: false };
  assert.equal(computeCost('anthropic', 'api', two).bound, 'lower');
  // Codex cache writes: accounting inside input_tokens unverified → direction unknown.
  assert.equal(computeCost('openai', 'api', snap('openai', { input: 5000, cache_write: 1000, output: 10 })).bound, 'approx');
  // One approximate part makes the whole estimate approximate.
  assert.equal(computeCost('openai', 'api', snap('openai', { input: 1000, cache_read: null, output: 10, web_search: null })).bound, 'approx');
  assert.equal(joinBound('lower', 'approx'), 'approx'); assert.equal(joinBound('exact', 'lower'), 'lower'); assert.equal(joinBound(null, 'exact'), 'exact');
  // Reported, exact estimate, unavailable, subscription.
  assert.equal(computeCost('anthropic', 'api', { ...snap('anthropic', { input: 10, output: 1 }), reported_cost: 0.01 }).bound, 'exact');
  assert.equal(computeCost('openai', 'api', snap('openai', { input: 10, output: 1 })).bound, 'exact');
  assert.equal(computeCost('openai', 'api', null).bound, null);
  assert.equal(computeCost('openai', 'subscription', snap('openai', { input: 10 })).bound, null);
});

test('rc.5: a Claude cost difference is not "reported" when EITHER measurement had an unknown price basis', () => {
  const s = (cost: number, basis: boolean): UsageSnapshot => ({ ...snap('anthropic', { input: 1000 * cost, output: 100 * cost }), reported_cost: cost, cost_basis_unknown: basis });
  const d1 = deltaSnapshot(s(2, false), s(1, true))!;   // earlier total had an unknown basis, current is known
  assert.equal(d1.cost_basis_unknown, true);
  const c1 = computeCost('anthropic', 'api', d1); assert.equal(c1.kind, 'estimated', 'priced from tokens, not from the unreliable reported difference');
  assert.equal(deltaSnapshot(s(2, true), s(1, false))!.cost_basis_unknown, true);
  const ok = deltaSnapshot(s(2, false), s(1, false))!; assert.equal(ok.cost_basis_unknown, false); assert.equal(computeCost('anthropic', 'api', ok).kind, 'reported');
});

test('rc.5: bounds flow into records, spans, aggregates, Markdown report and CSV', () => {
  const x = fixture();
  const cx = (i: number, o: number) => ({ input_tokens: i, cached_input_tokens: null, cache_write_input_tokens: 0, output_tokens: o, reasoning_output_tokens: 0 });
  const a = x.call({ usage: cx(100_000, 1_000), ref: 'B1', resume: false });        // cached input unknown → approx
  assert.equal(x.row(a).cost_bound, 'approx'); assert.equal(x.row(a).cost_complete, 0);
  let rep = usageReport(x.db, { discussion_id: x.did });
  assert.equal(rep.summary.api_cost_approx, 1); assert.equal(costSign(rep.summary), '≈ ');
  assert.match(usageMarkdown(discussionUsage(x.db, x.did)), /API cost[^\n]*: ≈ \$[^\n]*approximate/);
  const csv = usageCsv(usageRows(x.db, {})); assert.ok((CSV_COLUMNS as readonly string[]).includes('cost_bound') && (CSV_COLUMNS as readonly string[]).includes('span_cost_bound'));
  assert.match(csv, /,approx,/);
  // Claude span after a killed call: reported difference + possibly missing spend → lower bound (≥), not approximate.
  const y = fixture();
  const claude = (cr: number, out: number, cost: number) => ({ modelUsage: { 'claude-sonnet-5-5': { inputTokens: 100, outputTokens: out, cacheReadInputTokens: cr, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: cost, costBasis: 'list' } }, total_cost_usd_reported: cost });
  y.call({ role: 'explorer', usage: claude(40_000, 2_000, 0.3), ref: 'CL', resume: false });
  y.call({ role: 'explorer', ref: 'CL', status: 'unknown' });
  const c = y.call({ role: 'explorer', usage: claude(70_000, 3_000, 0.45), ref: 'CL' });
  assert.equal((JSON.parse(y.row(c).span_json!) as { cost_bound: string }).cost_bound, 'lower');
  const un = usageReport(y.db, {}).summary.unattributed!; assert.equal(un.api_cost_approx, 0); assert.equal(un.api_cost_incomplete, 1);
  assert.match(usageMarkdown(discussionUsage(y.db, y.did)), /API cost ≥ \$/);
  // A call without cost (sent, no usage) only lowers the known sum: "≥"; exact when nothing is missing.
  const z = fixture();
  z.call({ usage: codex(1000, 0, 10), ref: 'Z', resume: false });
  assert.equal(costSign(usageReport(z.db, {}).summary), '');
  z.call({ ref: 'Z2', resume: false, status: 'failed' });
  rep = usageReport(z.db, {}); assert.equal(rep.summary.api_cost_unavailable, 1); assert.equal(costSign(rep.summary), '≥ ');
});

test('rc.5: records from before cost_bound existed are read conservatively (incomplete → approximate)', () => {
  const x = fixture();
  const a = x.call({ usage: codex(1000, 0, 10), ref: 'O', resume: false });
  x.db.prepare('UPDATE usage_record SET cost_bound = NULL, cost_complete = 0 WHERE turn_id = ?').run(a);
  assert.equal(usageReport(x.db, {}).summary.api_cost_approx, 1);
  assert.match(usageCsv(usageRows(x.db, {})), /,approx,/);
});

test('rc.5: usage-check compares the CLI-reported totals with the stored records (owner acceptance aid)', () => {
  const x = fixture();
  x.call({ usage: codex(1000, 0, 100), ref: 'K', resume: false });
  x.call({ usage: codex(1600, 0, 160), ref: 'K' });                      // delta 600/60
  x.call({ ref: 'K', status: 'failed' });                                  // no usage
  const c = x.call({ usage: codex(3000, 0, 300), ref: 'K' });              // span 1400/140
  let rows = usageCheck(x.db);
  assert.deepEqual(rows.map((r) => r.check), ['ok', 'ok', 'no_usage', 'ok']);
  assert.deepEqual([rows[1]!.cli_input, rows[1]!.stored_input], [1600, 600]);
  assert.deepEqual([rows[3]!.span_input, rows[3]!.span_output], [1400, 140]);
  assert.equal(usageCheck(x.db, { since: rows[3]!.ended_at }).length, 1, 'filtered after the session history was read');
  assert.equal(usageCheck(x.db, { since: rows[3]!.ended_at })[0]!.check, 'ok');
  x.db.prepare('UPDATE usage_record SET span_json = json_set(span_json, \'$.input\', 2000) WHERE turn_id = ?').run(c);  // a wrong record is detected
  rows = usageCheck(x.db); assert.equal(rows[3]!.check, 'mismatch');
});

test('rc.6: Codex without a cache-write count is never a complete estimate (OpenAI has cache-write prices)', () => {
  const c = computeCost('openai', 'api', snap('openai', { input: 10_000, cache_write: null, output: 100 }));
  assert.equal(c.complete, false); assert.equal(c.bound, 'lower'); assert.match(c.note!, /cache writes not reported by Codex/);
  assert.equal(computeCost('openai', 'api', snap('openai', { input: 10_000, cache_write: 0, output: 100 })).bound, 'exact');
  const raw = extractSnapshot('openai', { input_tokens: 10_000, cached_input_tokens: 0, output_tokens: 100, reasoning_output_tokens: 0 }, 'gpt-6.2-sol'); // older CLI shape
  assert.equal(computeCost('openai', 'api', raw).complete, false);
});
