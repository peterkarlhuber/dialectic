// Usage & Costs (F-093..F-100). One usage record per provider call, written once when the call's turn row is finished.
//
// What the pinned CLIs actually report (official docs, checked 2026-12-05; see docs/USAGE_AND_COSTS.md):
// * Codex `exec --json` (`turn.completed.usage`): input_tokens (incl. cached), cached_input_tokens, output_tokens
//   (incl. reasoning), reasoning_output_tokens. No model id, no cost. The values are the THREAD total: a resumed thread
//   reports earlier turns again (openai/codex#49574).
// * Claude Code `-p --output-format stream-json` (`result`): usage {input_tokens (EXCLUDING cache), cache_read_input_tokens,
//   cache_creation_input_tokens[, cache_creation.ephemeral_5m/1h_input_tokens], output_tokens, server_tool_use}, modelUsage
//   per resolved model id {inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens, webSearchRequests,
//   costUSD, costBasis}, total_cost_usd (a client-side estimate). Since Claude Code 2.1.277 a resumed session reports the
//   session's whole spend, not only the call's own (code.claude.com/docs/en/agent-sdk/cost-tracking).
// Both are therefore treated as CUMULATIVE per native session: a resumed call's own usage is its snapshot minus the last
// recorded snapshot of the same native session. Without such a baseline the call's usage is "not available" (never 0).
//
// Normalized token fields (no double counting): input = ALL input tokens incl. cache reads and cache writes; cache_read and
// cache_write are parts of input; output includes reasoning; reasoning is a part of output.
import type { Db } from './db.ts';
import { now } from './db.ts';
import { PRICE_LIST, priceFor, type PriceList } from './pricing.ts';
import { getConfig } from './config.ts';

export interface Tok { input: number | null; cache_read: number | null; cache_write: number | null; cache_write_1h: number | null; output: number | null; reasoning: number | null; web_search: number | null; cost: number | null }
export interface UsageSnapshot { models: Record<string, Tok>; reported_cost: number | null; cost_basis_unknown: boolean }

const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const add = (a: number | null, b: number | null) => a === null ? b : b === null ? a : a + b;
const sub = (a: number | null, b: number | null) => a === null ? null : b === null ? a : a - b;
const TOK_KEYS = ['input', 'cache_read', 'cache_write', 'cache_write_1h', 'output', 'reasoning', 'web_search', 'cost'] as const;

/** Raw `usage` as stored on the turn (adapter output) → normalized cumulative snapshot, or null when nothing usable was reported. */
export function extractSnapshot(provider: string, raw: unknown, configuredModel: string | null): UsageSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  let snap: UsageSnapshot | null = null;
  if (provider === 'openai') {
    const input = num(o.input_tokens); const output = num(o.output_tokens);
    if (input === null && output === null) return null;
    snap = { models: { [configuredModel ?? '']: { input, cache_read: num(o.cached_input_tokens), cache_write: null, cache_write_1h: null, output, reasoning: num(o.reasoning_output_tokens), web_search: null, cost: null } },
      reported_cost: null, cost_basis_unknown: false };
  } else if (provider === 'anthropic') {
    const mu = o.modelUsage && typeof o.modelUsage === 'object' ? o.modelUsage as Record<string, Record<string, unknown>> : null;
    const u = o.usage && typeof o.usage === 'object' ? o.usage as Record<string, unknown> : null;
    const cc = u?.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation as Record<string, unknown> : null;
    const models: Record<string, Tok> = {}; let basisUnknown = false;
    if (mu && Object.keys(mu).length) {
      for (const [m, v] of Object.entries(mu)) {
        const inp = num(v.inputTokens); const cr = num(v.cacheReadInputTokens); const cw = num(v.cacheCreationInputTokens);
        models[m] = { input: inp === null ? null : inp + (cr ?? 0) + (cw ?? 0), cache_read: cr, cache_write: cw, cache_write_1h: null, output: num(v.outputTokens), reasoning: null,
          web_search: num(v.webSearchRequests), cost: num(v.costUSD) };
        if (v.costBasis === 'unknown') basisUnknown = true;
      }
      // The 5m/1h split is only reported for the top-level loop; use it when exactly one model was involved.
      const only = Object.keys(models); if (only.length === 1 && cc) models[only[0]!]!.cache_write_1h = num(cc.ephemeral_1h_input_tokens);
    } else if (u) {
      const inp = num(u.input_tokens); const cr = num(u.cache_read_input_tokens); const cw = num(u.cache_creation_input_tokens);
      if (inp === null && num(u.output_tokens) === null) return null;
      const st = u.server_tool_use && typeof u.server_tool_use === 'object' ? u.server_tool_use as Record<string, unknown> : {};
      models[''] = { input: inp === null ? null : inp + (cr ?? 0) + (cw ?? 0), cache_read: cr, cache_write: cw, cache_write_1h: cc ? num(cc.ephemeral_1h_input_tokens) : null, output: num(u.output_tokens),
        reasoning: null, web_search: num(st.web_search_requests), cost: null };
    } else return null;
    snap = { models, reported_cost: num(o.total_cost_usd_reported ?? o.total_cost_usd), cost_basis_unknown: basisUnknown };
  }
  if (!snap) return null;
  // A crashed Claude Code session may report all-zero usage; a submitted call always has input, so zero means "not reported".
  const total = Object.values(snap.models).reduce((s, t) => s + (t.input ?? 0) + (t.output ?? 0), 0);
  return total > 0 ? snap : null;
}

/** Usage of one call = cumulative snapshot − baseline snapshot of the same native session. Null if inconsistent. */
export function deltaSnapshot(cur: UsageSnapshot, base: UsageSnapshot | null): UsageSnapshot | null {
  if (!base) return cur;
  const models: Record<string, Tok> = {};
  for (const [m, t] of Object.entries(cur.models)) {
    const b = base.models[m]; const d = {} as Tok;
    for (const k of TOK_KEYS) d[k] = b ? sub(t[k], b[k]) : t[k];
    if (TOK_KEYS.some((k) => (d[k] ?? 0) < 0)) return null;
    models[m] = d;
  }
  // A model present in the baseline but missing now means the snapshots do not belong together.
  for (const m of Object.keys(base.models)) if (!cur.models[m]) return null;
  const rc = cur.reported_cost !== null && base.reported_cost !== null ? cur.reported_cost - base.reported_cost : null;
  if (rc !== null && rc < 0) return null;
  return { models, reported_cost: rc, cost_basis_unknown: cur.cost_basis_unknown };
}

export function totals(s: UsageSnapshot): Omit<Tok, 'cache_write_1h' | 'cost'> {
  const t = { input: null as number | null, cache_read: null as number | null, cache_write: null as number | null, output: null as number | null, reasoning: null as number | null, web_search: null as number | null };
  for (const m of Object.values(s.models)) { t.input = add(t.input, m.input); t.cache_read = add(t.cache_read, m.cache_read); t.cache_write = add(t.cache_write, m.cache_write); t.output = add(t.output, m.output); t.reasoning = add(t.reasoning, m.reasoning); t.web_search = add(t.web_search, m.web_search); }
  return t;
}

export interface CostResult { kind: 'reported' | 'estimated' | 'unavailable' | 'subscription'; usd: number | null; complete: boolean | null; note: string | null; price_version: string | null }

/** Cost of one call. Subscription calls are never priced (no hypothetical API-equivalent). */
export function computeCost(provider: string, auth: string, s: UsageSnapshot | null, list: PriceList = PRICE_LIST): CostResult {
  if (auth !== 'api') return { kind: 'subscription', usd: null, complete: null, note: null, price_version: null };
  if (!s) return { kind: 'unavailable', usd: null, complete: null, note: 'the CLI reported no usable usage for this call', price_version: null };
  if (provider === 'anthropic' && s.reported_cost !== null && !s.cost_basis_unknown)
    return { kind: 'reported', usd: round(s.reported_cost), complete: true, note: 'reported by Claude Code (client-side estimate; the provider invoice is authoritative)', price_version: null };
  let usd = 0; let priced = 0; const notes: string[] = []; let complete = true;
  for (const [model, t] of Object.entries(s.models)) {
    const p = priceFor(provider, model, list);
    if (!p) { complete = false; notes.push(model ? `no price for model "${model}"` : 'model not reported (CLI default or alias)'); continue; }
    if (t.input === null || t.output === null) { complete = false; notes.push(`incomplete token data for ${model}`); continue; }
    const cr = t.cache_read ?? 0; const cw = t.cache_write ?? 0;
    if (t.cache_read === null && provider === 'openai') { complete = false; notes.push('cached input not reported; priced as uncached'); }
    let c = Math.max(0, t.input - cr - cw) * p.input + cr * p.cache_read + t.output * p.output;
    if (cw > 0) {
      const h1 = t.cache_write_1h;
      if (h1 === null) { complete = false; notes.push('cache-write duration not reported; priced at the 5-minute rate'); }
      c += (cw - (h1 ?? 0)) * (p.cache_write_5m ?? p.input) + (h1 ?? 0) * (p.cache_write_1h ?? p.input);
    }
    if (p.long_context_threshold && t.input > p.long_context_threshold) { complete = false; notes.push(`more than ${p.long_context_threshold.toLocaleString('en')} input tokens in this call; a long-context surcharge may apply`); }
    usd += c / 1_000_000 + (t.web_search ?? 0) * list.web_search_per_1k[provider as 'openai'] / 1000;
    priced++;
  }
  if (!priced) return { kind: 'unavailable', usd: null, complete: null, note: notes.join('; '), price_version: list.version };
  return { kind: 'estimated', usd: round(usd), complete, note: notes.length ? notes.join('; ') : null, price_version: list.version };
}
const round = (x: number) => Math.round(x * 1e8) / 1e8;

interface TurnFacts { id: string; discussion_id: string; epoch: number; round: number; kind: string; role: string; status: string; started_at: string; ended_at: string | null; metadata_json: string | null; active_ms: number; session_id: string | null }

/** Record the usage of one finished turn. Idempotent (turn id is the key): a second call for the same turn does nothing. */
export function recordUsage(db: Db, turnId: string, list: PriceList = PRICE_LIST): void {
  const t = db.prepare('SELECT id, discussion_id, epoch, round, kind, role, status, started_at, ended_at, metadata_json, active_ms, session_id FROM turn WHERE id = ?').get(turnId) as TurnFacts | undefined;
  if (!t || t.status === 'running' || db.prepare('SELECT 1 FROM usage_record WHERE turn_id = ?').get(turnId)) return;
  const ev = db.prepare("SELECT payload_json FROM event WHERE turn_id = ? AND kind = 'turn_started' ORDER BY seq LIMIT 1").get(turnId) as { payload_json: string } | undefined;
  const started = ev ? JSON.parse(ev.payload_json) as { provider?: string; auth?: string; model?: string; effort?: string; continuity?: string } : {};
  const rc = getConfig(db, t.discussion_id)?.session.roles[t.role as 'analyst'];
  const provider = started.provider ?? rc?.provider ?? 'unknown';
  const auth = (started.auth ?? (rc as { auth?: string } | undefined)?.auth ?? 'subscription') === 'api' ? 'api' : 'subscription';
  const model = (started.model ?? rc?.model) || null;
  const meta = t.metadata_json ? JSON.parse(t.metadata_json) as { usage?: unknown; reason?: string; submitted?: number } : {};
  const nativeRef = t.session_id ? (db.prepare('SELECT native_ref FROM agent_session WHERE id = ?').get(t.session_id) as { native_ref: string | null } | undefined)?.native_ref ?? null : null;
  const resumed = started.continuity === 'native_resume';
  const cumulative = extractSnapshot(provider, meta.usage, model);
  let call: UsageSnapshot | null = null; let basis: 'call' | 'delta' | 'unavailable' = 'unavailable'; let note: string | null = null;
  if (!cumulative) note = meta.usage ? 'the CLI reported no usable usage (or zero) for this call' : t.status === 'complete' ? 'the CLI reported no usage for this call' : 'no usage reported (call did not complete)';
  else if (!resumed) { call = cumulative; basis = 'call'; }
  else {
    const prev = nativeRef ? db.prepare('SELECT cumulative_json FROM usage_record WHERE provider = ? AND native_ref = ? AND cumulative_json IS NOT NULL AND turn_id <> ? ORDER BY ended_at DESC LIMIT 1').get(provider, nativeRef, turnId) as { cumulative_json: string } | undefined : undefined;
    if (!prev) note = 'resumed session reports cumulative totals and no earlier total of this session was recorded';
    else { call = deltaSnapshot(cumulative, JSON.parse(prev.cumulative_json) as UsageSnapshot); if (call) basis = 'delta'; else note = 'cumulative session totals were inconsistent with the previous call'; }
  }
  // Codex reports web searches only as items: count the recorded search events of this call (never cumulative).
  if (call && provider === 'openai') {
    const n = (db.prepare("SELECT COUNT(*) AS n FROM event WHERE turn_id = ? AND kind = 'agent_event' AND json_extract(payload_json, '$.kind') = 'source' AND json_extract(payload_json, '$.data.tool') = 'web_search'").get(turnId) as { n: number }).n;
    for (const m of Object.values(call.models)) m.web_search = 0;
    const first = Object.values(call.models)[0]; if (first) first.web_search = n;
  }
  const tt = call ? totals(call) : null;
  const cost = computeCost(provider, auth, call, list);
  const ended = t.ended_at ?? now();
  const duration = t.active_ms > 0 ? t.active_ms : Math.max(0, Date.parse(ended) - Date.parse(t.started_at)) || null;
  const reported = call ? Object.keys(call.models).filter(Boolean) : cumulative ? Object.keys(cumulative.models).filter(Boolean) : [];
  db.prepare(`INSERT OR IGNORE INTO usage_record (turn_id, discussion_id, epoch, round, phase, role, provider, auth, model, models_reported, effort, started_at, ended_at, duration_ms, status, reason, submitted,
      native_ref, usage_basis, usage_note, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, reasoning_tokens, web_search_requests, cumulative_json, cost_kind, cost_usd, cost_complete, cost_note, price_version, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(t.id, t.discussion_id, t.epoch, t.round, t.kind, t.role, provider, auth, model, reported.length && provider === 'anthropic' ? JSON.stringify(reported) : null, started.effort ?? rc?.effort ?? null,
      t.started_at, ended, duration, t.status, meta.reason ?? null, meta.submitted ?? 0, nativeRef, basis, note,
      tt?.input ?? null, tt?.cache_read ?? null, tt?.cache_write ?? null, tt?.output ?? null, tt?.reasoning ?? null, tt?.web_search ?? null,
      cumulative ? JSON.stringify(cumulative) : null, cost.kind, cost.usd, cost.complete === null ? null : cost.complete ? 1 : 0, cost.note, cost.price_version, now());
}

// ------------------------------------------------------------------------------------------------ queries / aggregation

export interface UsageFilter { from?: string; to?: string; discussion_id?: string; provider?: string; auth?: string; model?: string; role?: string; effort?: string; phase?: string }
export interface UsageRow { turn_id: string; discussion_id: string; title: string | null; epoch: number; round: number; phase: string; role: string; provider: string; auth: string; model: string | null; models_reported: string | null; effort: string | null;
  started_at: string; ended_at: string; duration_ms: number | null; status: string; reason: string | null; submitted: number; usage_basis: string; usage_note: string | null;
  input_tokens: number | null; cache_read_tokens: number | null; cache_write_tokens: number | null; output_tokens: number | null; reasoning_tokens: number | null; web_search_requests: number | null;
  cost_kind: string; cost_usd: number | null; cost_complete: number | null; cost_note: string | null; price_version: string | null }

export function usageRows(db: Db, f: UsageFilter, limit = 100_000): UsageRow[] {
  const w: string[] = []; const p: Array<string | number> = [];
  if (f.from) { w.push('u.ended_at >= ?'); p.push(f.from); }
  if (f.to) { w.push('u.ended_at <= ?'); p.push(f.to); }
  for (const k of ['discussion_id', 'provider', 'auth', 'role', 'phase'] as const) if (f[k]) { w.push(`u.${k} = ?`); p.push(f[k]!); }
  if (f.model) { w.push("COALESCE(u.model, '') = ?"); p.push(f.model === '(CLI default)' ? '' : f.model); }
  if (f.effort) { w.push("COALESCE(u.effort, '') = ?"); p.push(f.effort === '(default)' ? '' : f.effort); }
  return db.prepare(`SELECT u.turn_id, u.discussion_id, d.title, u.epoch, u.round, u.phase, u.role, u.provider, u.auth, u.model, u.models_reported, u.effort, u.started_at, u.ended_at, u.duration_ms, u.status, u.reason, u.submitted,
    u.usage_basis, u.usage_note, u.input_tokens, u.cache_read_tokens, u.cache_write_tokens, u.output_tokens, u.reasoning_tokens, u.web_search_requests, u.cost_kind, u.cost_usd, u.cost_complete, u.cost_note, u.price_version
    FROM usage_record u LEFT JOIN discussion d ON d.id = u.discussion_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY u.ended_at DESC LIMIT ${Math.max(1, Math.min(limit, 100_000))}`).all(...p) as unknown as UsageRow[];
}

export interface Agg { calls: number; completed: number; failed: number; duration_ms: number; usage_calls: number; input: number | null; cache_read: number | null; cache_write: number | null; output: number | null; reasoning: number | null; web_search: number | null;
  api_calls: number; api_cost_usd: number | null; api_cost_reported_usd: number | null; api_cost_estimated_usd: number | null; api_cost_unavailable: number; api_cost_incomplete: number; subscription_calls: number; limit_errors: number }

const emptyAgg = (): Agg => ({ calls: 0, completed: 0, failed: 0, duration_ms: 0, usage_calls: 0, input: null, cache_read: null, cache_write: null, output: null, reasoning: null, web_search: null,
  api_calls: 0, api_cost_usd: null, api_cost_reported_usd: null, api_cost_estimated_usd: null, api_cost_unavailable: 0, api_cost_incomplete: 0, subscription_calls: 0, limit_errors: 0 });

function fold(a: Agg, r: UsageRow): void {
  a.calls++; if (r.status === 'complete') a.completed++; else a.failed++;
  a.duration_ms += r.duration_ms ?? 0;
  if (r.usage_basis !== 'unavailable') {
    a.usage_calls++;
    a.input = add(a.input, r.input_tokens); a.cache_read = add(a.cache_read, r.cache_read_tokens); a.cache_write = add(a.cache_write, r.cache_write_tokens);
    a.output = add(a.output, r.output_tokens); a.reasoning = add(a.reasoning, r.reasoning_tokens); a.web_search = add(a.web_search, r.web_search_requests);
  }
  if (r.auth === 'api') {
    a.api_calls++;
    if (r.cost_usd !== null && (r.cost_kind === 'reported' || r.cost_kind === 'estimated')) {
      a.api_cost_usd = round((a.api_cost_usd ?? 0) + r.cost_usd);
      if (r.cost_kind === 'reported') a.api_cost_reported_usd = round((a.api_cost_reported_usd ?? 0) + r.cost_usd); else a.api_cost_estimated_usd = round((a.api_cost_estimated_usd ?? 0) + r.cost_usd);
      if (r.cost_complete === 0) a.api_cost_incomplete++;
    } else a.api_cost_unavailable++;
  } else a.subscription_calls++;
  if (r.reason === 'quota') a.limit_errors++;
}

/** Active time = wall clock while at least one call of a discussion ran (overlapping calls count once), like F-019. */
export function activeMs(rows: UsageRow[]): number {
  const by = new Map<string, Array<[number, number]>>();
  for (const r of rows) { const s = Date.parse(r.started_at); const e = Date.parse(r.ended_at); if (Number.isFinite(s) && Number.isFinite(e) && e >= s) (by.get(r.discussion_id) ?? by.set(r.discussion_id, []).get(r.discussion_id)!).push([s, e]); }
  let total = 0;
  for (const iv of by.values()) {
    iv.sort((a, b) => a[0] - b[0]); let [cs, ce] = iv[0]!;
    for (const [s, e] of iv.slice(1)) { if (s > ce) { total += ce - cs; cs = s; ce = e; } else ce = Math.max(ce, e); }
    total += ce - cs;
  }
  return total;
}

const DIMS = { discussion: (r: UsageRow) => r.discussion_id, provider: (r: UsageRow) => r.provider, model: (r: UsageRow) => r.model ?? '(CLI default)', role: (r: UsageRow) => r.role,
  effort: (r: UsageRow) => r.effort ?? '(default)', billing: (r: UsageRow) => r.auth, phase: (r: UsageRow) => r.phase } as const;
export type Dim = keyof typeof DIMS;

export function usageReport(db: Db, f: UsageFilter, o: { tzOffsetMin?: number; recent?: number } = {}) {
  const rows = usageRows(db, f);
  const summary = emptyAgg(); const groups: Record<Dim, Map<string, Agg>> = { discussion: new Map(), provider: new Map(), model: new Map(), role: new Map(), effort: new Map(), billing: new Map(), phase: new Map() };
  const days = new Map<string, Agg>(); const titles = new Map<string, string>();
  const off = (o.tzOffsetMin ?? 0) * 60_000;
  for (const r of rows) {
    fold(summary, r);
    for (const [d, key] of Object.entries(DIMS) as Array<[Dim, (r: UsageRow) => string]>) { const k = key(r); const g = groups[d].get(k) ?? emptyAgg(); fold(g, r); groups[d].set(k, g); }
    const day = new Date(Date.parse(r.ended_at) - off).toISOString().slice(0, 10); const g = days.get(day) ?? emptyAgg(); fold(g, r); days.set(day, g);
    if (r.title !== null) titles.set(r.discussion_id, r.title);
  }
  const list = (d: Dim) => [...groups[d]].map(([key, agg]) => ({ key, label: d === 'discussion' ? titles.get(key) || 'Untitled discussion' : key, ...agg }))
    .sort((a, b) => (b.input ?? 0) + (b.output ?? 0) - ((a.input ?? 0) + (a.output ?? 0)) || b.calls - a.calls);
  const discussionsActive = new Set(rows.map((r) => r.discussion_id));
  return {
    filter: f, price_list_version: PRICE_LIST.version, currency: 'USD',
    summary: { ...summary, discussions: discussionsActive.size, active_ms: activeMs(rows), first_at: rows.at(-1)?.ended_at ?? null, last_at: rows[0]?.ended_at ?? null,
      price_versions: [...new Set(rows.map((r) => r.price_version).filter(Boolean))] },
    by: Object.fromEntries((Object.keys(DIMS) as Dim[]).map((d) => [d, list(d)])) as Record<Dim, Array<Agg & { key: string; label: string }>>,
    by_day: [...days].sort((a, b) => a[0].localeCompare(b[0])).map(([day, agg]) => ({ day, ...agg })),
    limit_errors: rows.filter((r) => r.reason === 'quota').slice(0, 20).map((r) => ({ at: r.ended_at, provider: r.provider, auth: r.auth, role: r.role, discussion_id: r.discussion_id, title: r.title })),
    recent: rows.slice(0, o.recent ?? 50).map(({ ...r }) => r),
  };
}

/** Compact per-discussion summary; `asOf` limits it to calls finished by then (historical report versions). */
export function discussionUsage(db: Db, discussionId: string, asOf?: string) {
  const rows = usageRows(db, { discussion_id: discussionId, to: asOf });
  const unrecorded = (db.prepare(`SELECT COUNT(*) AS n FROM turn t WHERE t.discussion_id = ? AND t.status <> 'running' ${asOf ? 'AND t.ended_at <= ?' : ''} AND NOT EXISTS (SELECT 1 FROM usage_record u WHERE u.turn_id = t.id)`)
    .get(...(asOf ? [discussionId, asOf] : [discussionId])) as { n: number }).n;
  const s = emptyAgg(); const byRole = new Map<string, Agg>();
  for (const r of rows) { fold(s, r); const g = byRole.get(r.role) ?? emptyAgg(); fold(g, r); byRole.set(r.role, g); }
  return {
    recorded: rows.length > 0, as_of: asOf ?? null, unrecorded_calls: unrecorded, price_list_version: PRICE_LIST.version,
    summary: { ...s, active_ms: activeMs(rows) },
    by_role: ['analyst', 'explorer', 'observer'].filter((r) => byRole.has(r)).map((r) => ({ role: r, ...byRole.get(r)! })),
    providers: [...new Set(rows.map((r) => r.provider))], models: [...new Set(rows.flatMap((r) => r.models_reported ? JSON.parse(r.models_reported) as string[] : [r.model ?? '(CLI default)']))],
    billing: [...new Set(rows.map((r) => r.auth))],
  };
}

// ------------------------------------------------------------------------------------------------ CSV export

export const CSV_COLUMNS = ['turn_id', 'ended_at', 'started_at', 'discussion_id', 'epoch', 'round', 'phase', 'role', 'provider', 'auth', 'model', 'models_reported', 'effort', 'duration_ms', 'status', 'reason', 'submitted',
  'usage_basis', 'usage_note', 'input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_tokens', 'web_search_requests', 'cost_kind', 'cost_usd', 'cost_complete', 'cost_note', 'price_version'] as const;

/** RFC 4180 CSV of usage data only: ids, attribution, tokens, costs. No prompts, outputs, titles, credentials. Cells that a
 *  spreadsheet would evaluate as a formula are prefixed with an apostrophe. Unknown values are empty, never 0. */
export function usageCsv(rows: UsageRow[]): string {
  const cell = (v: unknown) => { if (v === null || v === undefined) return ''; let s = String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [CSV_COLUMNS.join(','), ...rows.map((r) => CSV_COLUMNS.map((c) => cell((r as unknown as Record<string, unknown>)[c])).join(','))].join('\r\n') + '\r\n';
}

const fmtN = (n: number | null) => n === null ? 'not available' : n.toLocaleString('en');
const fmtUsd = (n: number | null) => n === null ? 'not available' : `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;

/** Report metadata section (Markdown export). States what is known, what was not recorded and what is an estimate. */
export function usageMarkdown(u: ReturnType<typeof discussionUsage>): string {
  const s = u.summary;
  const lines = ['## Usage', ''];
  if (!u.recorded) { lines.push(`Usage: not recorded${u.unrecorded_calls ? ` (${u.unrecorded_calls} agent call(s) ran before usage tracking existed)` : ''}.`); return lines.join('\n'); }
  const gaps = [s.api_cost_unavailable ? `${s.api_cost_unavailable} call(s) without cost` : '', s.api_cost_incomplete ? `${s.api_cost_incomplete} partial estimate(s)` : ''].filter(Boolean);
  const cost = s.api_calls === 0 ? 'no API-key calls (subscription only)' : `${fmtUsd(s.api_cost_usd)}${gaps.length ? ` (incomplete: ${gaps.join(', ')})` : ''}`;
  lines.push(`- Agent calls: ${s.calls} (${s.completed} complete, ${s.failed} not complete)${u.unrecorded_calls ? `; ${u.unrecorded_calls} earlier call(s) not recorded` : ''}`,
    `- Active time: ${Math.round(s.active_ms / 1000)} s`,
    `- Tokens (${s.usage_calls} of ${s.calls} calls reported usage): input ${fmtN(s.input)} (cache read ${fmtN(s.cache_read)}, cache write ${fmtN(s.cache_write)}), output ${fmtN(s.output)} (reasoning ${fmtN(s.reasoning)})`,
    `- API cost (USD; reported by the CLI or estimated with price list ${u.price_list_version}; the provider invoice is authoritative): ${cost}`,
    `- Subscription calls: ${s.subscription_calls} (not priced; usage counts against the plan's limits)${s.limit_errors ? `; ${s.limit_errors} usage-limit error(s)` : ''}`,
    `- Providers: ${u.providers.join(', ') || '—'} · Models: ${u.models.join(', ') || '—'} · Billing: ${u.billing.join(', ') || '—'}`, '',
    '| Role | Calls | Input tokens | Output tokens | API cost |', '|---|---:|---:|---:|---:|',
    ...u.by_role.map((r) => `| ${r.role} | ${r.calls} | ${fmtN(r.input)} | ${fmtN(r.output)} | ${r.api_calls ? fmtUsd(r.api_cost_usd) : 'subscription'} |`));
  if (u.as_of) lines.push('', `_Calls finished by ${u.as_of} (this report version); later calls are not included._`);
  return lines.join('\n');
}
