// Usage & Costs (F-093..F-100). One usage record per provider call, written once when the call's turn row is finished.
//
// What the pinned CLIs report (checked 2026-12-06 against official docs and source; details: docs/USAGE_AND_COSTS.md):
// * Codex 0.174.0 `exec --json` `turn.completed.usage` = the THREAD's `total_token_usage` (codex-rs/exec
//   event_processor_with_jsonl_output.rs `usage_from_last_total`): input_tokens (incl. cached), cached_input_tokens,
//   cache_write_input_tokens, output_tokens (incl. reasoning), reasoning_output_tokens. A resumed thread is seeded from the
//   last persisted TokenCount of its rollout, so it reports earlier calls again. `turn.failed` carries no usage. All zeros =
//   no token count was received. On a context-window overflow Codex replaces the total (fill_to_context_window), i.e. the
//   cumulative counter can RESET. A server-side model reroute is reported as an error item "model rerouted: a -> b".
// * Claude Code 2.1.337 `-p --output-format stream-json` final `result`: `modelUsage` per resolved model id and
//   `total_cost_usd` include subagents and, for a resumed session (>= 2.1.277), the session's earlier spend restored from
//   its transcript (saved only when the process exits normally). `usage` covers the top-level loop only and its scope on a
//   resumed call is not documented. A crashed session may report all zeros (code.claude.com/docs/en/agent-sdk/cost-tracking).
// Both are therefore treated as CUMULATIVE per native session: a resumed call's own usage is its snapshot minus the
// snapshot of the IMMEDIATELY preceding call of the same native session. If calls in between reported no usage, the
// difference covers several calls: it is kept as a "span" on the later record and attributed to no single call.
//
// Normalized token fields (no double counting): input = ALL input tokens incl. cache reads and cache writes; cache_read and
// cache_write are parts of input; output includes reasoning; reasoning is a part of output. Unknown = null, never 0.
import type { Db } from './db.ts';
import { now } from './db.ts';
import { PRICE_LIST, priceFor, type PriceList } from './pricing.ts';
import { getConfig } from './config.ts';

export interface Tok { input: number | null; cache_read: number | null; cache_write: number | null; cache_write_1h: number | null; output: number | null; reasoning: number | null; web_search: number | null; cost: number | null }
/** main_loop_only: Claude Code reported only `usage` (top-level loop, no per-model breakdown): subagent usage may be
 *  missing and its scope on resumed calls is undocumented, so it is never used for a cumulative difference. */
export interface UsageSnapshot { models: Record<string, Tok>; reported_cost: number | null; cost_basis_unknown: boolean; main_loop_only?: boolean }
/** Usage revealed by a resumed call that covers it AND earlier calls of the same native session without usage data. */
export interface UsageSpan { calls: number; turn_ids: string[]; from: string; input: number | null; cache_read: number | null; cache_write: number | null; output: number | null; reasoning: number | null; web_search: number | null;
  cost_kind: CostResult['kind']; cost_usd: number | null; cost_complete: boolean | null; cost_bound?: CostBound | null; cost_note: string | null; price_version: string | null;
  /** Claude Code restores session totals only after a normal exit: spend of an earlier call that did not exit normally may
   *  be missing from the difference, so it is a lower bound. */
  lower_bound?: boolean }

const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
/** Sum where an unknown part makes the sum a lower bound: used ONLY for aggregates that track missing parts separately. */
const add = (a: number | null, b: number | null) => a === null ? b : b === null ? a : a + b;
/** Difference of two cumulative values: unknown if either side is unknown (an unknown baseline is not 0). */
const sub = (a: number | null, b: number | null) => a === null || b === null ? null : a - b;
const TOK_KEYS = ['input', 'cache_read', 'cache_write', 'cache_write_1h', 'output', 'reasoning', 'web_search', 'cost'] as const;

/** Raw `usage` as stored on the turn (adapter output) → normalized cumulative snapshot, or null when nothing usable was reported. */
export function extractSnapshot(provider: string, raw: unknown, configuredModel: string | null): UsageSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  let snap: UsageSnapshot | null = null;
  if (provider === 'openai') {
    const input = num(o.input_tokens); const output = num(o.output_tokens);
    if (input === null && output === null) return null;
    snap = { models: { [configuredModel ?? '']: { input, cache_read: num(o.cached_input_tokens), cache_write: num(o.cache_write_input_tokens), cache_write_1h: null, output, reasoning: num(o.reasoning_output_tokens), web_search: null, cost: null } },
      reported_cost: null, cost_basis_unknown: false };
  } else if (provider === 'anthropic') {
    const mu = o.modelUsage && typeof o.modelUsage === 'object' ? o.modelUsage as Record<string, Record<string, unknown>> : null;
    const u = o.usage && typeof o.usage === 'object' ? o.usage as Record<string, unknown> : null;
    const cc = u?.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation as Record<string, unknown> : null;
    const models: Record<string, Tok> = {}; let basisUnknown = false;
    if (mu && Object.keys(mu).length) {
      for (const [m, v] of Object.entries(mu)) {
        const inp = num(v.inputTokens); const cr = num(v.cacheReadInputTokens); const cw = num(v.cacheCreationInputTokens);
        models[m] = { input: inp === null || cr === null || cw === null ? null : inp + cr + cw, cache_read: cr, cache_write: cw, cache_write_1h: null, output: num(v.outputTokens), reasoning: null,
          web_search: num(v.webSearchRequests), cost: num(v.costUSD) };
        if (v.costBasis === 'unknown') basisUnknown = true;
      }
      // The 5m/1h split exists only in `usage` (top-level loop). Use it only when it provably covers the same cache writes:
      // exactly one model and the same cache-write total as modelUsage (no subagent or helper writes in between).
      const only = Object.keys(models);
      if (only.length === 1 && cc && num(u?.cache_creation_input_tokens) !== null && num(u?.cache_creation_input_tokens) === models[only[0]!]!.cache_write) models[only[0]!]!.cache_write_1h = num(cc.ephemeral_1h_input_tokens);
    } else if (u) {
      const inp = num(u.input_tokens); const cr = num(u.cache_read_input_tokens); const cw = num(u.cache_creation_input_tokens);
      if (inp === null && num(u.output_tokens) === null) return null;
      const st = u.server_tool_use && typeof u.server_tool_use === 'object' ? u.server_tool_use as Record<string, unknown> : {};
      models[''] = { input: inp === null || cr === null || cw === null ? null : inp + cr + cw, cache_read: cr, cache_write: cw, cache_write_1h: cc ? num(cc.ephemeral_1h_input_tokens) : null, output: num(u.output_tokens),
        reasoning: null, web_search: num(st.web_search_requests), cost: null };
    } else return null;
    snap = { models, reported_cost: num(o.total_cost_usd_reported ?? o.total_cost_usd), cost_basis_unknown: basisUnknown, ...(mu && Object.keys(mu).length ? {} : { main_loop_only: true }) };
  }
  if (!snap) return null;
  // A crashed session (Claude) or a call without any token count (Codex) reports all zeros: "not reported", not 0.
  const total = Object.values(snap.models).reduce((s, t) => s + (t.input ?? 0) + (t.output ?? 0), 0);
  return total > 0 ? snap : null;
}

/** Usage between two cumulative snapshots of the same native session (base null = session start). Null when the snapshots
 *  are inconsistent (a counter decreased, e.g. a Codex context-window reset; a model vanished) or when a
 *  main-loop-only snapshot is involved. The 5m/1h cache-write split is never differenced (its scope is per call). */
export function deltaSnapshot(cur: UsageSnapshot, base: UsageSnapshot | null): UsageSnapshot | null {
  if (!base) return cur;
  if (cur.main_loop_only || base.main_loop_only) return null;
  const models: Record<string, Tok> = {};
  for (const [m, t] of Object.entries(cur.models)) {
    const b = base.models[m]; const d = {} as Tok;
    for (const k of TOK_KEYS) d[k] = b ? sub(t[k], b[k]) : t[k];
    d.cache_write_1h = null;
    if (TOK_KEYS.some((k) => (d[k] ?? 0) < 0)) return null;
    models[m] = d;
  }
  for (const m of Object.keys(base.models)) if (!cur.models[m]) return null;
  const rc = cur.reported_cost !== null && base.reported_cost !== null ? cur.reported_cost - base.reported_cost : null;
  if (rc !== null && rc < 0) return null;
  // An unknown price basis of EITHER measurement makes the reported difference unreliable (it is then estimated from tokens).
  return { models, reported_cost: rc, cost_basis_unknown: cur.cost_basis_unknown || base.cost_basis_unknown };
}

/** Token totals of one snapshot across models. A field is null when ANY model left it unknown (no silent 0). */
export function totals(s: UsageSnapshot): Omit<Tok, 'cache_write_1h' | 'cost'> {
  const ms = Object.values(s.models);
  const f = (k: 'input' | 'cache_read' | 'cache_write' | 'output' | 'reasoning' | 'web_search') => ms.length && ms.every((m) => m[k] !== null) ? ms.reduce((a, m) => a + m[k]!, 0) : null;
  return { input: f('input'), cache_read: f('cache_read'), cache_write: f('cache_write'), output: f('output'), reasoning: f('reasoning'), web_search: f('web_search') };
}

/** How an amount relates to the true cost: exact (reported, or estimated with every part known), lower (incomplete, but
 *  every gap can only ADD cost: a missing part, a surcharge, a pricier cache duration → shown "≥"), approx (incomplete
 *  and the error can go either way, e.g. cached input priced as uncached → shown "≈"). Null for unavailable/subscription. */
export type CostBound = 'exact' | 'lower' | 'approx';
export interface CostResult { kind: 'reported' | 'estimated' | 'unavailable' | 'subscription'; usd: number | null; complete: boolean | null; bound: CostBound | null; note: string | null; price_version: string | null }
/** Bound of a sum or of an amount with a further gap that can only add cost. */
export const joinBound = (a: CostBound | null, b: CostBound | null): CostBound | null => a === null ? b : b === null ? a : a === 'approx' || b === 'approx' ? 'approx' : a === 'lower' || b === 'lower' ? 'lower' : 'exact';

/** Cost of one call. Subscription calls are never priced (no hypothetical API-equivalent). An estimate that misses any
 *  part (unknown model price, unreported token category, cache duration, long-context surcharge) is marked incomplete,
 *  and as a lower bound only when every gap can only add cost. */
export function computeCost(provider: string, auth: string, s: UsageSnapshot | null, list: PriceList = PRICE_LIST): CostResult {
  if (auth !== 'api') return { kind: 'subscription', usd: null, complete: null, bound: null, note: null, price_version: null };
  if (!s) return { kind: 'unavailable', usd: null, complete: null, bound: null, note: 'the CLI reported no usable usage for this call', price_version: null };
  if (provider === 'anthropic' && s.reported_cost !== null && !s.cost_basis_unknown)
    return { kind: 'reported', usd: round(s.reported_cost), complete: true, bound: 'exact', note: 'reported by Claude Code (client-side estimate; the provider invoice is authoritative)', price_version: null };
  let usd = 0; let priced = 0; const notes: string[] = []; let bound: CostBound = 'exact';
  // 'lower': the gap can only add cost (missing part, surcharge); 'approx': the error direction is unknown.
  const flag = (n: string, dir: 'lower' | 'approx') => { bound = joinBound(bound, dir)!; if (!notes.includes(n)) notes.push(n); };
  if (s.main_loop_only) flag('Claude Code reported only main-loop usage; subagent usage may be missing', 'lower');
  for (const [model, t] of Object.entries(s.models)) {
    const p = priceFor(provider, model, list);
    if (!p) { flag(model ? `no price for model "${model}"` : 'model not reported (CLI default, alias or rerouted)', 'lower'); continue; }
    if (t.input === null || t.output === null) { flag(`incomplete token data for ${model}`, 'lower'); continue; }
    if (t.cache_read === null) flag('cached input not reported; priced as uncached (may overstate the cost)', 'approx');
    if (t.cache_write === null && provider === 'anthropic') flag('cache writes not reported; priced as uncached input', 'approx');
    // Codex without cache_write_input_tokens: writes are either inside input_tokens (priced below the write rate) or
    // missing altogether; both can only understate, so the estimate is incomplete and a lower bound.
    if (t.cache_write === null && provider === 'openai' && p.cache_write_short !== undefined) flag('cache writes not reported by Codex; additional cache-write cost possible', 'lower');
    const cr = t.cache_read ?? 0; const cw = t.cache_write ?? 0;
    let c = Math.max(0, t.input - cr - cw) * p.input + cr * p.cache_read + t.output * p.output;
    if (cw > 0) {
      const long = provider === 'anthropic' ? t.cache_write_1h : null;
      // Claude: the 1-hour rate is never below the 5-minute rate, so the assumption can only understate. Codex: the
      // accounting of cache writes inside input_tokens is unverified, so the error direction is unknown.
      if (long === null) {
        if (provider === 'anthropic') flag('cache-write duration not reported; priced at the 5-minute rate', (p.cache_write_long ?? Infinity) >= (p.cache_write_short ?? Infinity) ? 'lower' : 'approx');
        else flag('cache-write duration not reported by Codex; priced at the 30-minute rate (assumes cache writes are part of input_tokens; unverified)', 'approx');
      }
      if (p.cache_write_short === undefined) flag(`no cache-write price for ${model}; priced as uncached input`, 'approx');
      c += (cw - (long ?? 0)) * (p.cache_write_short ?? p.input) + (long ?? 0) * (p.cache_write_long ?? p.cache_write_short ?? p.input);
    }
    if (p.long_context_threshold && t.input > p.long_context_threshold) flag(`more than ${p.long_context_threshold.toLocaleString('en')} input tokens in this call; a long-context surcharge may apply`, 'lower');
    if (t.web_search === null) flag('web-search count not reported', 'lower');
    usd += c / 1_000_000 + (t.web_search ?? 0) * list.web_search_per_1k[provider as 'openai'] / 1000;
    priced++;
  }
  if (!priced) return { kind: 'unavailable', usd: null, complete: null, bound: null, note: notes.join('; '), price_version: list.version };
  return { kind: 'estimated', usd: round(usd), complete: bound === 'exact', bound, note: notes.length ? notes.join('; ') : null, price_version: list.version };
}
const round = (x: number) => Math.round(x * 1e8) / 1e8;

interface TurnFacts { id: string; discussion_id: string; epoch: number; round: number; kind: string; role: string; status: string; started_at: string; ended_at: string | null; metadata_json: string | null; active_ms: number; session_id: string | null }
interface TurnMeta { usage?: unknown; reason?: string; submitted?: number; native_ref?: string | null }
const parseMeta = (j: string | null): TurnMeta => { try { return j ? JSON.parse(j) as TurnMeta : {}; } catch { return {}; } };
/** A call that provably never reached the provider cannot have consumed tokens. Unknown outcomes (restart) count as sent. */
const neverSent = (status: string, m: TurnMeta) => m.submitted === 0 || (m.submitted === undefined && status !== 'unknown' && status !== 'running');

type Baseline = { kind: 'none'; note: string } | { kind: 'base'; base: UsageSnapshot | null; gap: string[]; from: string | null };
/** Walk back through the earlier calls of the same agent session (newest first) to the last call of the SAME native session
 *  that recorded a cumulative total. Calls in between that may have consumed tokens but reported none are the gap. */
function baselineFor(db: Db, t: TurnFacts, ref: string | null): Baseline {
  if (!ref || !t.session_id) return { kind: 'none', note: 'resumed session reports cumulative totals and its native session reference is unknown' };
  const prev = db.prepare(`SELECT p.id, p.status, p.started_at, p.metadata_json, u.turn_id AS rec, u.native_ref AS rec_ref, u.cumulative_json,
      (SELECT json_extract(e.payload_json, '$.continuity') FROM event e WHERE e.turn_id = p.id AND e.kind = 'turn_started' ORDER BY e.seq LIMIT 1) AS continuity
    FROM turn p LEFT JOIN usage_record u ON u.turn_id = p.id
    WHERE p.session_id = ? AND p.id <> ? AND (p.started_at < ? OR (p.started_at = ? AND p.rowid < (SELECT rowid FROM turn WHERE id = ?)))
    ORDER BY p.started_at DESC, p.rowid DESC LIMIT 500`).all(t.session_id, t.id, t.started_at, t.started_at, t.id) as Array<{ id: string; status: string; started_at: string; metadata_json: string | null; rec: string | null; rec_ref: string | null; cumulative_json: string | null; continuity: string | null }>;
  const gap: string[] = []; let from: string | null = null;
  for (const p of prev) {
    const m = parseMeta(p.metadata_json);
    if (neverSent(p.status, m)) continue;
    const pref = p.rec ? p.rec_ref : 'native_ref' in m ? m.native_ref ?? null : undefined;
    // A fresh (not resumed) call whose native session is unknown cannot have started the session being resumed now: that
    // session's id was known before (it is resumed), so the unknown call ran in a session of its own.
    if (p.continuity !== 'native_resume' && (pref === null || pref === undefined)) continue;
    if (pref !== undefined && pref !== null && pref !== ref) return gap.length ? { kind: 'none', note: 'earlier calls of this session reported no usage and the session start is unknown' } : { kind: 'none', note: 'the previous call belonged to another native session' };
    if (p.cumulative_json && pref === ref) return { kind: 'base', base: JSON.parse(p.cumulative_json) as UsageSnapshot, gap, from };
    gap.unshift(p.id); from = p.started_at;
    if (p.continuity !== 'native_resume') return pref === ref ? { kind: 'base', base: null, gap, from } : { kind: 'none', note: 'earlier calls of this session reported no usage and the session start is unknown' };
  }
  return { kind: 'none', note: gap.length ? 'earlier calls of this session reported no usage and no earlier total was recorded' : 'resumed session reports cumulative totals and no earlier total of this session was recorded' };
}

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
  const meta = parseMeta(t.metadata_json);
  // The native session this call used (stored by the controller since rc.4); older turns fall back to the session's current ref.
  const resumed = started.continuity === 'native_resume';
  // Without it (restart-interrupted or pre-rc.4 turns) the session's current ref is only trustworthy for a resumed call.
  const nativeRef = 'native_ref' in meta ? meta.native_ref ?? null
    : resumed && t.session_id ? (db.prepare('SELECT native_ref FROM agent_session WHERE id = ?').get(t.session_id) as { native_ref: string | null } | undefined)?.native_ref ?? null : null;
  const submitted = meta.submitted ?? (t.status === 'unknown' ? 1 : 0);
  const interrupted = t.status === 'unknown' && !t.metadata_json; // server restarted during the call: real duration unknown
  // Earlier calls of the same agent session without a record (e.g. the record failed) are recorded first, oldest first, so
  // their own usage is never counted again inside a later span.
  const since = ledgerSince(db);
  if (resumed && t.session_id && since) for (const p of db.prepare("SELECT id FROM turn WHERE session_id = ? AND id <> ? AND status <> 'running' AND started_at <= ? AND started_at >= ? AND NOT EXISTS (SELECT 1 FROM usage_record u WHERE u.turn_id = turn.id) ORDER BY started_at, rowid").all(t.session_id, t.id, t.started_at, since) as Array<{ id: string }>) recordUsage(db, p.id, list);
  const cumulative = extractSnapshot(provider, meta.usage, model);
  let call: UsageSnapshot | null = null; let basis: 'call' | 'delta' | 'unavailable' = 'unavailable'; let note: string | null = null; let spanSnap: UsageSnapshot | null = null; let span: Omit<UsageSpan, 'cost_kind' | 'cost_usd' | 'cost_complete' | 'cost_bound' | 'cost_note' | 'price_version' | 'input' | 'cache_read' | 'cache_write' | 'output' | 'reasoning' | 'web_search'> | null = null;
  if (!cumulative) note = meta.usage ? 'the CLI reported no usable usage (or zero) for this call' : t.status === 'complete' ? 'the CLI reported no usage for this call' : 'no usage reported (call did not complete)';
  else if (!resumed) { call = cumulative; basis = 'call'; }
  else {
    const b = baselineFor(db, t, nativeRef);
    if (b.kind === 'none') note = b.note;
    else {
      const d = deltaSnapshot(cumulative, b.base);
      if (!d) note = 'cumulative session totals decreased, did not grow or do not match the previous call (e.g. a counter reset); usage of this call is unknown';
      else if (!b.gap.length) { call = d; basis = 'delta'; }
      else {
        spanSnap = d; span = { calls: b.gap.length + 1, turn_ids: [...b.gap, t.id], from: b.from ?? t.started_at, ...(provider === 'anthropic' ? { lower_bound: true } : {}) };
        note = `the session total grew over ${b.gap.length + 1} calls (${b.gap.length} earlier call(s) of this session reported no usage); the difference is shown as not attributable, not as this call's usage`;
      }
    }
  }
  // Codex reports web searches only as items: count the recorded search events of this call (never cumulative). Spans
  // cover calls whose events are not all known to be complete, so their web-search count stays unknown.
  if (call && provider === 'openai') {
    const n = (db.prepare("SELECT COUNT(*) AS n FROM event WHERE turn_id = ? AND kind = 'agent_event' AND json_extract(payload_json, '$.kind') = 'source' AND json_extract(payload_json, '$.data.tool') = 'web_search'").get(turnId) as { n: number }).n;
    for (const m of Object.values(call.models)) m.web_search = 0;
    const first = Object.values(call.models)[0]; if (first) first.web_search = n;
  }
  // A server-side model reroute (Codex) means the configured model did not price the whole call.
  const rerouted = provider === 'openai' ? (db.prepare("SELECT json_extract(payload_json, '$.text') AS t FROM event WHERE turn_id = ? AND kind = 'agent_event' AND json_extract(payload_json, '$.kind') = 'error' AND json_extract(payload_json, '$.text') LIKE 'model rerouted:%' LIMIT 1").get(turnId) as { t: string } | undefined)?.t : undefined;
  const priceable = (s: UsageSnapshot | null) => s && rerouted ? { ...s, models: Object.fromEntries(Object.values(s.models).map((m, i) => [i ? `?${i}` : '', m])) } : s;
  if (rerouted) note = [note, rerouted.slice(0, 200)].filter(Boolean).join('; ');
  const tt = call ? totals(call) : null;
  const cost = computeCost(provider, auth, priceable(call), list);
  let spanJson: string | null = null;
  if (span && spanSnap) {
    const st = totals(spanSnap); const sc = computeCost(provider, auth, priceable(spanSnap), list);
    const lbNote = span.lower_bound ? 'Claude Code keeps session totals only after a normal exit, so spend of the earlier call(s) may be missing: lower bound' : null;
    // Spend missing from a Claude span can only add cost: exact/lower stay a lower bound, approx stays approx.
    spanJson = JSON.stringify({ ...span, ...st, web_search: provider === 'openai' ? null : st.web_search, cost_kind: sc.kind, cost_usd: sc.usd,
      cost_complete: sc.complete === null ? null : sc.complete && !span.lower_bound, cost_bound: span.lower_bound ? joinBound(sc.bound, sc.usd === null ? null : 'lower') : sc.bound, cost_note: [sc.note, lbNote].filter(Boolean).join('; ') || null, price_version: sc.price_version } satisfies UsageSpan);
  }
  const ended = t.ended_at ?? now();
  const duration = interrupted ? null : t.active_ms > 0 ? t.active_ms : Math.max(0, Date.parse(ended) - Date.parse(t.started_at)) || null;
  const reported = call ? Object.keys(call.models).filter(Boolean) : cumulative ? Object.keys(cumulative.models).filter(Boolean) : [];
  // For a call without own usage, an API cost is "unavailable", never $0 (the span carries the known difference).
  const own = call ? cost : auth === 'api' ? { kind: 'unavailable' as const, usd: null, complete: null, bound: null, note: span ? 'not attributable to this single call; see the session span' : cost.note ?? 'no usage for this call', price_version: null } : cost;
  db.prepare(`INSERT OR IGNORE INTO usage_record (turn_id, discussion_id, epoch, round, phase, role, provider, auth, model, models_reported, effort, started_at, ended_at, duration_ms, status, reason, submitted,
      native_ref, usage_basis, usage_note, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, reasoning_tokens, web_search_requests, cumulative_json, cost_kind, cost_usd, cost_complete, cost_bound, cost_note, price_version, recorded_at, span_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(t.id, t.discussion_id, t.epoch, t.round, t.kind, t.role, provider, auth, model, reported.length && provider === 'anthropic' ? JSON.stringify(reported) : null, started.effort ?? rc?.effort ?? null,
      t.started_at, ended, duration, t.status, meta.reason ?? null, submitted ? 1 : 0, nativeRef, basis, note,
      tt?.input ?? null, tt?.cache_read ?? null, tt?.cache_write ?? null, tt?.output ?? null, tt?.reasoning ?? null, tt?.web_search ?? null,
      cumulative ? JSON.stringify(cumulative) : null, own.kind, own.usd, own.complete === null ? null : own.complete ? 1 : 0, own.bound, own.note, own.price_version, now(), spanJson);
}

/** Startup reconciliation: finished turns that have no usage record although usage tracking existed when they ended (e.g. the
 *  record failed and was journalled as a controller error) get one now, oldest first so cumulative baselines line up.
 *  Turns from before the ledger existed stay "not recorded". Idempotent. */
/** When the usage ledger (migration v11) was installed: earlier turns are never reconstructed. */
const ledgerSince = (db: Db) => (db.prepare('SELECT applied_at FROM schema_migrations WHERE version = 11').get() as { applied_at: string } | undefined)?.applied_at;
export function backfillUsage(db: Db): number {
  const since = ledgerSince(db);
  if (!since) return 0;
  const missing = db.prepare("SELECT t.id FROM turn t WHERE t.status <> 'running' AND t.started_at >= ? AND NOT EXISTS (SELECT 1 FROM usage_record u WHERE u.turn_id = t.id) ORDER BY t.started_at, t.rowid").all(since) as Array<{ id: string }>;
  for (const m of missing) recordUsage(db, m.id);
  return missing.length;
}

/** Owner acceptance aid (read-only): for each recorded call, the totals the CLI actually reported (re-read from the turn's
 *  stored CLI result) next to the stored record, and whether the record follows from them: own usage = reported total
 *  (fresh call) or reported total minus the previous reported total of the same native session (resumed call / span).
 *  check: ok | mismatch | no_usage (CLI reported none) | not_derivable (no usable earlier total; nothing stored; or the discussion was deleted)
 *  This proves internal consistency only, not the CLI's cumulative semantics or the actual provider billing. */
export interface UsageCheckRow { ended_at: string; turn_id: string; role: string; provider: string; auth: string; basis: string; session: string | null;
  cli_input: number | null; cli_output: number | null; stored_input: number | null; stored_output: number | null; span_input: number | null; span_output: number | null; check: 'ok' | 'mismatch' | 'no_usage' | 'not_derivable' }
export function usageCheck(db: Db, o: { since?: string; discussion_id?: string } = {}): UsageCheckRow[] {
  const since = isoBound(o.since); // all records are read: a resumed call is checked against its session's previous total
  const rows = db.prepare(`SELECT u.*, t.id AS t_id, t.metadata_json FROM usage_record u LEFT JOIN turn t ON t.id = u.turn_id ORDER BY u.started_at, u.rowid`).all() as unknown as Array<UsageRow & { native_ref: string | null; cumulative_json: string | null; metadata_json: string | null; t_id: string | null }>;
  const last = new Map<string, { input: number | null; output: number | null }>();
  return rows.map((r) => {
    const raw = (() => { try { return (JSON.parse(r.metadata_json ?? '{}') as { usage?: unknown }).usage; } catch { return undefined; } })();
    const cli = extractSnapshot(r.provider, raw, r.model); const ct = cli ? totals(cli) : null;
    const key = r.native_ref ? `${r.provider}:${r.native_ref}` : null; const prev = key ? last.get(key) : undefined;
    const sp = r.span_json ? JSON.parse(r.span_json) as UsageSpan : null;
    const own = { input: r.input_tokens, output: r.output_tokens };
    const diff = (k: 'input' | 'output') => ct?.[k] == null ? null : prev ? sub(ct[k], prev[k]) : ct[k];
    let check: UsageCheckRow['check'];
    if (r.t_id === null) check = 'not_derivable'; // discussion deleted: the CLI output is gone, only the record is kept
    else if (!ct) check = own.input === null && own.output === null && !sp ? 'no_usage' : 'mismatch';
    else if (r.usage_basis === 'call') check = own.input === ct.input && own.output === ct.output ? 'ok' : 'mismatch';
    else if (r.usage_basis === 'delta') check = prev && own.input === diff('input') && own.output === diff('output') ? 'ok' : 'mismatch';
    else if (sp) check = sp.input === diff('input') && sp.output === diff('output') ? 'ok' : 'mismatch';
    else check = own.input === null && own.output === null ? 'not_derivable' : 'mismatch';
    if (key && ct) last.set(key, { input: ct.input, output: ct.output });
    return { ended_at: r.ended_at, turn_id: r.turn_id, role: r.role, provider: r.provider, auth: r.auth, basis: r.usage_basis, session: r.native_ref ? r.native_ref.slice(0, 8) : null,
      cli_input: ct?.input ?? null, cli_output: ct?.output ?? null, stored_input: own.input, stored_output: own.output, span_input: sp?.input ?? null, span_output: sp?.output ?? null, check, discussion_id: r.discussion_id };
  }).filter((x) => (!since || x.ended_at >= since) && (!o.discussion_id || x.discussion_id === o.discussion_id)).map(({ discussion_id: _d, ...x }) => x);
}

// ------------------------------------------------------------------------------------------------ queries / aggregation

export interface UsageFilter { from?: string; to?: string; discussion_id?: string; provider?: string; auth?: string; model?: string; role?: string; effort?: string; phase?: string;
  /** Only records that already existed at this time (historical report versions: later backfills never change them). */
  recorded_to?: string }
export interface UsageRow { turn_id: string; discussion_id: string; title: string | null; /** 1 = discussion was deleted; its usage is kept (v14). */ deleted: number; epoch: number; round: number; phase: string; role: string; provider: string; auth: string; model: string | null; models_reported: string | null; effort: string | null;
  started_at: string; ended_at: string; duration_ms: number | null; status: string; reason: string | null; submitted: number; usage_basis: string; usage_note: string | null;
  input_tokens: number | null; cache_read_tokens: number | null; cache_write_tokens: number | null; output_tokens: number | null; reasoning_tokens: number | null; web_search_requests: number | null;
  cost_kind: string; cost_usd: number | null; cost_complete: number | null; cost_bound: CostBound | null; cost_note: string | null; price_version: string | null; recorded_at: string; span_json: string | null }

/** Timestamps are stored as `toISOString()`; a filter bound is normalized the same way so string comparison is exact
 *  (e.g. "…T00:00Z" would otherwise sort after "…T00:00:05.000Z"). Invalid → undefined. */
export const isoBound = (x: string | undefined): string | undefined => { if (!x) return undefined; const t = Date.parse(x); return Number.isFinite(t) ? new Date(t).toISOString() : undefined; };

export const MAX_ROWS = 100_000;
export function usageRows(db: Db, f: UsageFilter, limit = MAX_ROWS): UsageRow[] {
  const w: string[] = []; const p: Array<string | number> = [];
  const from = isoBound(f.from), to = isoBound(f.to), rto = isoBound(f.recorded_to);
  if (from) { w.push('u.ended_at >= ?'); p.push(from); }
  if (to) { w.push('u.ended_at <= ?'); p.push(to); }
  if (rto) { w.push('u.recorded_at <= ?'); p.push(rto); }
  for (const k of ['discussion_id', 'provider', 'auth', 'role', 'phase'] as const) if (f[k]) { w.push(`u.${k} = ?`); p.push(f[k]!); }
  if (f.model) { w.push("COALESCE(u.model, '') = ?"); p.push(f.model === '(CLI default)' ? '' : f.model); }
  if (f.effort) { w.push("COALESCE(u.effort, '') = ?"); p.push(f.effort === '(default)' ? '' : f.effort); }
  return db.prepare(`SELECT u.turn_id, u.discussion_id, d.title, (d.id IS NULL) AS deleted, u.epoch, u.round, u.phase, u.role, u.provider, u.auth, u.model, u.models_reported, u.effort, u.started_at, u.ended_at, u.duration_ms, u.status, u.reason, u.submitted,
    u.usage_basis, u.usage_note, u.input_tokens, u.cache_read_tokens, u.cache_write_tokens, u.output_tokens, u.reasoning_tokens, u.web_search_requests, u.cost_kind, u.cost_usd, u.cost_complete, u.cost_bound, u.cost_note, u.price_version, u.recorded_at, u.span_json
    FROM usage_record u LEFT JOIN discussion d ON d.id = u.discussion_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY u.ended_at DESC, u.turn_id LIMIT ${Math.max(1, Math.min(limit, MAX_ROWS))}`).all(...p) as unknown as UsageRow[];
}

const TOKEN_FIELDS = ['input', 'cache_read', 'cache_write', 'output', 'reasoning', 'web_search'] as const;
type TokenField = typeof TOKEN_FIELDS[number];
const ROW_FIELD: Record<TokenField, keyof UsageRow> = { input: 'input_tokens', cache_read: 'cache_read_tokens', cache_write: 'cache_write_tokens', output: 'output_tokens', reasoning: 'reasoning_tokens', web_search: 'web_search_requests' };

/** Aggregates are sums of what is KNOWN. Everything unknown is counted next to them, so a view can never look complete when
 *  it is not: usage_missing = calls that may have consumed tokens but have none recorded; usage_in_span = such calls whose
 *  usage is contained in a not-attributable session span (shown separately); partial = token fields some calls left unknown.
 *  api_cost_incomplete = estimates with a gap (lower bound or approximate); api_cost_approx = those whose error direction is
 *  unknown. The API cost sum is a lower bound ("≥") only while api_cost_approx is 0, otherwise approximate ("≈"). */
export interface Agg { calls: number; completed: number; failed: number; duration_ms: number; usage_calls: number; usage_missing: number; usage_in_span: number; api_in_span: number; partial: TokenField[];
  input: number | null; cache_read: number | null; cache_write: number | null; output: number | null; reasoning: number | null; web_search: number | null;
  api_calls: number; api_cost_usd: number | null; api_cost_reported_usd: number | null; api_cost_estimated_usd: number | null; api_cost_unavailable: number; api_cost_incomplete: number; api_cost_approx: number; subscription_calls: number; limit_errors: number }
/** Usage that a resumed call revealed for itself AND earlier calls without usage data: counted once, attributed to no call. */
export interface Unattributed { spans: number; calls: number; lower_bound: boolean; input: number | null; cache_read: number | null; cache_write: number | null; output: number | null; reasoning: number | null; web_search: number | null;
  api_cost_usd: number | null; api_cost_incomplete: number; api_cost_approx: number; api_cost_unavailable: number }

const emptyAgg = (): Agg => ({ calls: 0, completed: 0, failed: 0, duration_ms: 0, usage_calls: 0, usage_missing: 0, usage_in_span: 0, api_in_span: 0, partial: [], input: null, cache_read: null, cache_write: null, output: null, reasoning: null, web_search: null,
  api_calls: 0, api_cost_usd: null, api_cost_reported_usd: null, api_cost_estimated_usd: null, api_cost_unavailable: 0, api_cost_incomplete: 0, api_cost_approx: 0, subscription_calls: 0, limit_errors: 0 });

/** Records from before rc.5 carry no bound: an incomplete one is treated as approximate (direction unknown). */
const boundOf = (b: CostBound | null | undefined, complete: number | boolean | null): CostBound | null => b ?? (complete === null ? null : complete ? 'exact' : 'approx');

function fold(a: Agg, r: UsageRow, covered: Set<string>): void {
  a.calls++; if (r.status === 'complete') a.completed++; else a.failed++;
  a.duration_ms += r.duration_ms ?? 0;
  if (r.usage_basis !== 'unavailable') {
    a.usage_calls++;
    for (const k of TOKEN_FIELDS) { const v = r[ROW_FIELD[k]] as number | null; a[k] = add(a[k], v); if (v === null && !a.partial.includes(k)) a.partial.push(k); }
  } else if (r.submitted !== 0) { if (covered.has(r.turn_id)) { a.usage_in_span++; if (r.auth === 'api') a.api_in_span++; } else a.usage_missing++; }
  if (r.auth === 'api') {
    a.api_calls++;
    if (r.cost_usd !== null && (r.cost_kind === 'reported' || r.cost_kind === 'estimated')) {
      a.api_cost_usd = round((a.api_cost_usd ?? 0) + r.cost_usd);
      if (r.cost_kind === 'reported') a.api_cost_reported_usd = round((a.api_cost_reported_usd ?? 0) + r.cost_usd); else a.api_cost_estimated_usd = round((a.api_cost_estimated_usd ?? 0) + r.cost_usd);
      if (r.cost_complete === 0) { a.api_cost_incomplete++; if (boundOf(r.cost_bound, r.cost_complete) === 'approx') a.api_cost_approx++; }
    } else if (r.submitted !== 0 && !covered.has(r.turn_id)) a.api_cost_unavailable++; // never sent = nothing billed; span-covered = in `unattributed`
  } else a.subscription_calls++;
  if (r.reason === 'quota') a.limit_errors++;
}

/** Spans whose calls are ALL part of the given rows (same filter/period): counted once in `unattributed`; their calls are
 *  "covered". A span that reaches outside the selection is left out and its calls stay "usage missing". */
function spansOf(rows: UsageRow[]): { covered: Set<string>; un: Unattributed | null } {
  const ids = new Set(rows.map((r) => r.turn_id)); const covered = new Set<string>(); let un: Unattributed | null = null;
  for (const r of rows) {
    if (!r.span_json) continue;
    let sp: UsageSpan; try { sp = JSON.parse(r.span_json) as UsageSpan; } catch { continue; }
    if (!sp.turn_ids?.length || !sp.turn_ids.every((id) => ids.has(id))) continue;
    for (const id of sp.turn_ids) covered.add(id);
    un ??= { spans: 0, calls: 0, lower_bound: false, input: null, cache_read: null, cache_write: null, output: null, reasoning: null, web_search: null, api_cost_usd: null, api_cost_incomplete: 0, api_cost_approx: 0, api_cost_unavailable: 0 };
    un.spans++; un.calls += sp.calls; if (sp.lower_bound) un.lower_bound = true;
    for (const k of TOKEN_FIELDS) un[k] = add(un[k], sp[k]);
    if (r.auth === 'api') { if (sp.cost_usd !== null) { un.api_cost_usd = round((un.api_cost_usd ?? 0) + sp.cost_usd); if (sp.cost_complete === false) { un.api_cost_incomplete++; if (boundOf(sp.cost_bound, false) === 'approx') un.api_cost_approx++; } } else un.api_cost_unavailable++; }
  }
  return { covered, un };
}

/** Active time = wall clock while at least one call of a discussion ran (overlapping calls count once), like F-019. */
export function activeMs(rows: UsageRow[]): number {
  const by = new Map<string, Array<[number, number]>>();
  for (const r of rows) { if (r.duration_ms === null) continue; // restart-interrupted: real end unknown, downtime is not activity
    const s = Date.parse(r.started_at); const e = Date.parse(r.ended_at); if (Number.isFinite(s) && Number.isFinite(e) && e >= s) (by.get(r.discussion_id) ?? by.set(r.discussion_id, []).get(r.discussion_id)!).push([s, e]); }
  let total = 0;
  for (const iv of by.values()) {
    iv.sort((a, b) => a[0] - b[0]); let [cs, ce] = iv[0]!;
    for (const [s, e] of iv.slice(1)) { if (s > ce) { total += ce - cs; cs = s; ce = e; } else ce = Math.max(ce, e); }
    total += ce - cs;
  }
  return total;
}

/** Calendar day of an instant in the viewer's time zone: an IANA name (DST-correct) or, for older clients, a fixed
 *  getTimezoneOffset() value in minutes. */
export function dayKey(iso: string, tz: string | number | undefined): string {
  const t = Date.parse(iso);
  if (typeof tz === 'string' && tz) return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
  return new Date(t - (typeof tz === 'number' ? tz : 0) * 60_000).toISOString().slice(0, 10);
}
export const validTimeZone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

const DIMS = { discussion: (r: UsageRow) => r.discussion_id, provider: (r: UsageRow) => r.provider, model: (r: UsageRow) => r.model ?? '(CLI default)', role: (r: UsageRow) => r.role,
  effort: (r: UsageRow) => r.effort ?? '(default)', billing: (r: UsageRow) => r.auth, phase: (r: UsageRow) => r.phase } as const;
export type Dim = keyof typeof DIMS;

export function usageReport(db: Db, f: UsageFilter, o: { tz?: string | number; recent?: number } = {}) {
  const rows = usageRows(db, f);
  const { covered, un } = spansOf(rows);
  const summary = emptyAgg(); const groups: Record<Dim, Map<string, Agg>> = { discussion: new Map(), provider: new Map(), model: new Map(), role: new Map(), effort: new Map(), billing: new Map(), phase: new Map() };
  const days = new Map<string, Agg>(); const titles = new Map<string, string>(); const gone = new Set<string>();
  for (const r of rows) {
    fold(summary, r, covered);
    for (const [d, key] of Object.entries(DIMS) as Array<[Dim, (r: UsageRow) => string]>) { const k = key(r); const g = groups[d].get(k) ?? emptyAgg(); fold(g, r, covered); groups[d].set(k, g); }
    const day = dayKey(r.ended_at, o.tz); const g = days.get(day) ?? emptyAgg(); fold(g, r, covered); days.set(day, g);
    if (r.title !== null) titles.set(r.discussion_id, r.title);
    if (r.deleted) gone.add(r.discussion_id);
  }
  const list = (d: Dim) => [...groups[d]].map(([key, agg]) => ({ key, label: d === 'discussion' ? (gone.has(key) ? 'Deleted discussion' : titles.get(key) || 'Untitled discussion') : key, ...(d === 'discussion' && gone.has(key) ? { deleted: true } : {}), ...agg }))
    .sort((a, b) => (b.input ?? 0) + (b.output ?? 0) - ((a.input ?? 0) + (a.output ?? 0)) || b.calls - a.calls);
  const discussionsActive = new Set(rows.map((r) => r.discussion_id));
  return {
    filter: f, price_list_version: PRICE_LIST.version, currency: 'USD',
    summary: { ...summary, discussions: discussionsActive.size, active_ms: activeMs(rows), first_at: rows.at(-1)?.ended_at ?? null, last_at: rows[0]?.ended_at ?? null,
      price_versions: [...new Set(rows.map((r) => r.price_version).filter(Boolean))], unattributed: un, truncated: rows.length >= MAX_ROWS },
    by: Object.fromEntries((Object.keys(DIMS) as Dim[]).map((d) => [d, list(d)])) as Record<Dim, Array<Agg & { key: string; label: string }>>,
    by_day: [...days].sort((a, b) => a[0].localeCompare(b[0])).map(([day, agg]) => ({ day, ...agg })),
    limit_errors: rows.filter((r) => r.reason === 'quota').slice(0, 20).map((r) => ({ at: r.ended_at, provider: r.provider, auth: r.auth, role: r.role, discussion_id: r.discussion_id, title: r.title, deleted: !!r.deleted })),
    recent: rows.slice(0, o.recent ?? 50).map(({ span_json, ...r }) => ({ ...r, span: span_json ? JSON.parse(span_json) as UsageSpan : null })),
  };
}

/** Compact per-discussion summary; `asOf` limits it to calls finished AND recorded by then (historical report versions). */
export function discussionUsage(db: Db, discussionId: string, asOf?: string) {
  const rows = usageRows(db, { discussion_id: discussionId, to: asOf, recorded_to: asOf });
  const a = isoBound(asOf);
  const unrecorded = (db.prepare(`SELECT COUNT(*) AS n FROM turn t WHERE t.discussion_id = ? AND t.status <> 'running' ${a ? 'AND t.ended_at <= ?' : ''}
      AND NOT EXISTS (SELECT 1 FROM usage_record u WHERE u.turn_id = t.id ${a ? 'AND u.recorded_at <= ?' : ''})`)
    .get(...(a ? [discussionId, a, a] : [discussionId])) as { n: number }).n;
  const { covered, un } = spansOf(rows);
  const s = emptyAgg(); const byRole = new Map<string, Agg>();
  for (const r of rows) { fold(s, r, covered); const g = byRole.get(r.role) ?? emptyAgg(); fold(g, r, covered); byRole.set(r.role, g); }
  return {
    recorded: rows.length > 0, as_of: asOf ?? null, unrecorded_calls: unrecorded, price_list_version: PRICE_LIST.version,
    summary: { ...s, active_ms: activeMs(rows), unattributed: un },
    by_role: ['analyst', 'explorer', 'observer'].filter((r) => byRole.has(r)).map((r) => ({ role: r, ...byRole.get(r)! })),
    providers: [...new Set(rows.map((r) => r.provider))], models: [...new Set(rows.flatMap((r) => r.models_reported ? JSON.parse(r.models_reported) as string[] : [r.model ?? '(CLI default)']))],
    billing: [...new Set(rows.map((r) => r.auth))],
  };
}

// ------------------------------------------------------------------------------------------------ CSV export

export const CSV_COLUMNS = ['turn_id', 'ended_at', 'started_at', 'discussion_id', 'epoch', 'round', 'phase', 'role', 'provider', 'auth', 'model', 'models_reported', 'effort', 'duration_ms', 'status', 'reason', 'submitted',
  'usage_basis', 'usage_note', 'input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_tokens', 'web_search_requests', 'cost_kind', 'cost_usd', 'cost_complete', 'cost_bound', 'cost_note', 'price_version',
  'span_calls', 'span_turn_ids', 'span_input_tokens', 'span_cache_read_tokens', 'span_cache_write_tokens', 'span_output_tokens', 'span_reasoning_tokens', 'span_web_search_requests', 'span_cost_kind', 'span_cost_usd', 'span_cost_complete', 'span_cost_bound',
  'span_cost_note', 'span_price_version', 'span_from', 'span_lower_bound', 'recorded_at'] as const;

/** RFC 4180 CSV of usage data only: ids, attribution, tokens, costs. No prompts, outputs, titles, credentials. Cells that a
 *  spreadsheet would evaluate as a formula are prefixed with an apostrophe. Unknown values are empty, never 0. span_* =
 *  usage this call revealed together with earlier calls of its session (not this call's own usage; never add it twice).
 *  cost_bound: exact | lower (true cost is at least this) | approx (incomplete basis, error direction unknown). */
export function usageCsv(rows: UsageRow[]): string {
  const cell = (v: unknown) => { if (v === null || v === undefined) return ''; let s = String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const flat = (r: UsageRow): Record<string, unknown> => {
    let sp: UsageSpan | null = null; try { sp = r.span_json ? JSON.parse(r.span_json) as UsageSpan : null; } catch { sp = null; }
    return { ...r, cost_bound: boundOf(r.cost_bound, r.cost_complete), span_calls: sp?.calls, span_turn_ids: sp?.turn_ids.join(' '), span_input_tokens: sp?.input, span_cache_read_tokens: sp?.cache_read, span_cache_write_tokens: sp?.cache_write, span_output_tokens: sp?.output,
      span_reasoning_tokens: sp?.reasoning, span_web_search_requests: sp?.web_search, span_cost_kind: sp?.cost_kind, span_cost_usd: sp?.cost_usd, span_cost_complete: sp ? sp.cost_complete === null ? null : sp.cost_complete ? 1 : 0 : null,
      span_cost_bound: sp ? boundOf(sp.cost_bound, sp.cost_complete) : null, span_cost_note: sp?.cost_note, span_price_version: sp?.price_version, span_from: sp?.from, span_lower_bound: sp ? sp.lower_bound ? 1 : 0 : null };
  };
  return [CSV_COLUMNS.join(','), ...rows.map((r) => { const f = flat(r); return CSV_COLUMNS.map((c) => cell(f[c])).join(','); })].join('\r\n') + '\r\n';
}

const fmtN = (n: number | null) => n === null ? 'not available' : n.toLocaleString('en');
const fmtUsd = (n: number | null) => n === null ? 'not available' : `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;

/** Sign of a summed API cost: "" when exact, "≥ " when every gap can only add cost, "≈ " when some estimate may also overstate. */
export const costSign = (a: { api_cost_usd: number | null; api_cost_unavailable: number; api_cost_incomplete: number; api_cost_approx: number; api_in_span?: number }) =>
  a.api_cost_usd === null ? '' : a.api_cost_approx ? '≈ ' : a.api_cost_unavailable + a.api_cost_incomplete + (a.api_in_span ?? 0) ? '≥ ' : '';

/** Report metadata section (Markdown export). States what is known, what was not recorded and what is an estimate. */
export function usageMarkdown(u: ReturnType<typeof discussionUsage>): string {
  const s = u.summary;
  const lines = ['## Usage', ''];
  if (!u.recorded) { lines.push(`Usage: not recorded${u.unrecorded_calls ? ` (${u.unrecorded_calls} agent call(s) ran before usage tracking existed)` : ''}.`); return lines.join('\n'); }
  const gaps = [s.api_cost_unavailable ? `${s.api_cost_unavailable} call(s) without cost` : '', s.api_cost_incomplete ? `${s.api_cost_incomplete} partial estimate(s)` : '', s.api_in_span ? `${s.api_in_span} call(s) only priced together` : ''].filter(Boolean);
  const cost = s.api_calls === 0 ? 'no API-key calls (subscription only)' : `${costSign(s)}${fmtUsd(s.api_cost_usd)}${gaps.length ? ` (incomplete: ${gaps.join(', ')}; ${s.api_cost_approx ? 'approximate: the error can go either way' : 'lower bound'})` : ''}`;
  const lower = s.usage_missing || s.partial.includes('input') || s.partial.includes('output') ? ' — lower bound' : '';
  lines.push(`- Agent calls: ${s.calls} (${s.completed} complete, ${s.failed} not complete)${u.unrecorded_calls ? `; ${u.unrecorded_calls} earlier call(s) not recorded` : ''}`,
    `- Active time: ${Math.round(s.active_ms / 1000)} s`,
    `- Tokens (${s.usage_calls} of ${s.calls} calls with own usage${s.usage_missing ? `; ${s.usage_missing} call(s) without usage data` : ''}${lower}): input ${fmtN(s.input)} (cache read ${fmtN(s.cache_read)}, cache write ${fmtN(s.cache_write)}), output ${fmtN(s.output)} (reasoning ${fmtN(s.reasoning)})`);
  if (s.unattributed) { const x = s.unattributed;
    lines.push(`- Not attributable to single calls (${x.calls} calls of resumed sessions whose earlier calls reported no usage; not included above): input ${fmtN(x.input)}, output ${fmtN(x.output)}${x.api_cost_usd !== null ? `, API cost ${costSign(x)}${fmtUsd(x.api_cost_usd)}` : ''}${x.lower_bound ? ' (tokens: lower bound)' : ''}`); }
  lines.push(`- API cost (USD; reported by the CLI or estimated with price list ${u.price_list_version}; an amount without ≥/≈ has a complete calculation basis but is not a verified bill — the provider invoice is authoritative; sums use unrounded amounts): ${cost}`,
    `- Subscription calls: ${s.subscription_calls} (not priced; usage counts against the plan's limits)${s.limit_errors ? `; ${s.limit_errors} usage-limit error(s)` : ''}`,
    `- Providers: ${u.providers.join(', ') || '—'} · Models: ${u.models.join(', ') || '—'} · Billing: ${u.billing.join(', ') || '—'}`, '',
    '| Role | Calls | Input tokens | Output tokens | API cost |', '|---|---:|---:|---:|---:|',
    ...u.by_role.map((r) => `| ${r.role} | ${r.calls} | ${fmtN(r.input)}${r.usage_missing ? '*' : ''} | ${fmtN(r.output)}${r.usage_missing ? '*' : ''} | ${r.api_calls ? `${costSign(r)}${fmtUsd(r.api_cost_usd)}${r.api_cost_unavailable + r.api_cost_incomplete + r.api_in_span ? ' (incomplete)' : ''}` : 'subscription'} |`));
  if (u.by_role.some((r) => r.usage_missing)) lines.push('', '\\* lower bound: some calls of this role reported no usage.');
  if (u.as_of) lines.push('', `_Calls finished by ${u.as_of} (this report version); later calls are not included._`);
  return lines.join('\n');
}
