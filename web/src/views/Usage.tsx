// Usage & Costs (F-093..F-100): calls, tokens and API cost per period, with breakdowns and the per-call ledger.
// Only what the CLIs report is shown; unknown values read "not available", never 0. Subscription usage is never priced.
import { useMemo, useState, type ReactNode } from 'react';
import { get } from '../api.ts';
import { linkProps } from '../router.ts';
import { ErrorNotice, Loading, useLoad, ROLE_LABEL, PROVIDER_NAME } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { t, tmap, fmtNum, fmtDate, fmtDateTime, locale } from '../i18n.ts';

type TokenField = 'input' | 'cache_read' | 'cache_write' | 'output' | 'reasoning' | 'web_search';
export interface Agg { calls: number; completed: number; failed: number; duration_ms: number; usage_calls: number; usage_missing: number; usage_in_span: number; api_in_span: number; partial: TokenField[]; input: number | null; cache_read: number | null; cache_write: number | null; output: number | null; reasoning: number | null;
  web_search: number | null; api_calls: number; api_cost_usd: number | null; api_cost_reported_usd: number | null; api_cost_estimated_usd: number | null; api_cost_unavailable: number; api_cost_incomplete: number; api_cost_approx: number; subscription_calls: number; limit_errors: number }
type Bound = 'exact' | 'lower' | 'approx';
interface Row { turn_id: string; discussion_id: string; title: string | null; deleted?: number; round: number; phase: string; role: string; provider: string; auth: string; model: string | null; models_reported: string | null; effort: string | null; ended_at: string;
  duration_ms: number | null; status: string; reason: string | null; usage_basis: string; usage_note: string | null; input_tokens: number | null; output_tokens: number | null; cache_read_tokens: number | null; cache_write_tokens: number | null;
  reasoning_tokens: number | null; cost_kind: string; cost_usd: number | null; cost_complete: number | null; cost_bound: Bound | null; cost_note: string | null; price_version: string | null;
  span: { calls: number; input: number | null; output: number | null; cost_usd: number | null; cost_complete: boolean | null; cost_bound?: Bound | null } | null }
/** Usage revealed by a resumed call for itself and earlier calls without usage data: known in total, attributed to no call. */
export interface Unattributed { spans: number; calls: number; lower_bound: boolean; input: number | null; output: number | null; cache_read: number | null; cache_write: number | null; api_cost_usd: number | null; api_cost_incomplete: number; api_cost_approx: number; api_cost_unavailable: number }
type Dim = 'discussion' | 'provider' | 'model' | 'role' | 'effort' | 'billing';
interface Report { price_list_version: string; summary: Agg & { discussions: number; active_ms: number; price_versions: string[]; unattributed: Unattributed | null; truncated: boolean }; by: Record<Dim, Array<Agg & { key: string; label: string; deleted?: boolean }>>;
  by_day: Array<Agg & { day: string }>; limit_errors: Array<{ at: string; provider: string; auth: string; role: string; discussion_id: string; title: string | null; deleted?: boolean }>; recent: Row[] }

// ---------------------------------------------------------------- formatting (shared with the workspace and report)
export const na = () => t('not available');
export const fmtTok = (n: number | null | undefined) => n === null || n === undefined ? na() : n >= 1e6 ? `${fmtNum(n / 1e6, n >= 1e7 ? 1 : 2)} M` : n >= 1e4 ? `${fmtNum(n / 1e3, n >= 1e5 ? 0 : 1)} k` : fmtNum(n);
export const fmtUsd = (n: number | null | undefined) => n === null || n === undefined ? na() : usd(n, n !== 0 && n < 0.01 ? 4 : 2);
const usd = (n: number, d: number) => new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
export const fmtDur = (ms: number) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`; };
export const BILLING: Record<string, string> = tmap({ api: 'API key', subscription: 'Subscription' });
/** "≥" when a token figure is a lower bound: some calls reported no usage, or left this field unknown. */
export const lowerBound = (a: Pick<Agg, 'usage_missing' | 'partial'>, f: TokenField) => a.usage_missing > 0 || a.partial?.includes(f) ? '≥ ' : '';
const tokOf = (a: Agg, f: TokenField) => a[f] === null ? na() : `${lowerBound(a, f)}${fmtTok(a[f])}`;
export const roundingNote = () => t('Amounts are shown rounded to the cent (to 4 decimals below $0.01); totals are summed from the unrounded amounts, so shown parts can differ from a shown total by a cent.');
const PHASE: Record<string, string> = tmap({ initial: 'Initial analysis', debate: 'Debate', notebook: 'Observer update', final: 'Final synthesis', review: 'Review', revision: 'Revision', report_revision: 'Report revision' });

/** Sign of a cost: "≥" only when every gap can only add cost (missing calls or parts, surcharges); "≈" when an estimate
 *  rests on an incomplete basis whose error can go either way (e.g. cached input priced as uncached). */
export const BOUND_SIGN: Record<Bound, string> = { exact: '', lower: '≥ ', approx: '≈ ' };
export const BOUND_HINT: Record<Bound, string> = tmap({ exact: 'complete calculation basis (or Claude Code’s own estimate taken over in full) — not a verified provider bill', lower: 'lower bound: the true cost is at least this', approx: 'approximate: incomplete basis, the true cost may be higher or lower' });
const boundOf = (b: Bound | null | undefined, complete: number | boolean | null | undefined): Bound | null => b ?? (complete === null || complete === undefined ? null : complete ? 'exact' : 'approx');
/** API cost with its provenance; incomplete or missing parts are always visible. */
export function CostValue({ a }: { a: Pick<Agg, 'api_calls' | 'api_cost_usd' | 'api_cost_unavailable' | 'api_cost_incomplete' | 'api_cost_approx'> & Partial<Pick<Agg, 'api_in_span'>> }) {
  if (!a.api_calls) return <span className="muted">{t('subscription')}</span>;
  const span = a.api_in_span ?? 0; const gaps = a.api_cost_unavailable + a.api_cost_incomplete + span;
  const bound: Bound = a.api_cost_approx ? 'approx' : gaps ? 'lower' : 'exact';
  const why = [a.api_cost_unavailable ? t('{n} API call(s) without a cost', { n: a.api_cost_unavailable }) : '', a.api_cost_incomplete ? t('{n} partial estimate(s)', { n: a.api_cost_incomplete }) + (a.api_cost_approx ? ', ' + t('{n} of them with an incomplete basis', { n: a.api_cost_approx }) : '') : '', span ? t('{n} call(s) whose cost is only known for several calls together', { n: span }) : ''].filter(Boolean).join(', ');
  return <span className="cost">{a.api_cost_usd === null ? <span className="muted">{na()}</span> : `${BOUND_SIGN[bound]}${fmtUsd(a.api_cost_usd)}`}{gaps > 0 && <span className="chip warn" title={`${why}. ${BOUND_HINT[bound]}`}> {bound === 'approx' ? t('approximate') : t('incomplete')}</span>}</span>;
}

const unSign = (u: Unattributed) => u.api_cost_approx ? '≈ ' : u.api_cost_incomplete + u.api_cost_unavailable ? '≥ ' : '';

// ---------------------------------------------------------------- period
type Period = 'today' | '7d' | 'month' | 'all' | 'custom';
const PERIODS: Array<[Period, string]> = [['today', 'Today'], ['7d', 'Last 7 days'], ['month', 'This month'], ['all', 'All time'], ['custom', 'Custom']];
function range(p: Period, from: string, to: string): { from?: string; to?: string } {
  const d = new Date();
  if (p === 'today') { d.setHours(0, 0, 0, 0); return { from: d.toISOString() }; }
  if (p === '7d') return { from: new Date(Date.now() - 7 * 86_400_000).toISOString() };
  if (p === 'month') { d.setDate(1); d.setHours(0, 0, 0, 0); return { from: d.toISOString() }; }
  if (p === 'custom') {
    const f = from ? new Date(`${from}T00:00:00`) : null; const t = to ? new Date(`${to}T23:59:59.999`) : null;
    return { ...(f && !isNaN(+f) ? { from: f.toISOString() } : {}), ...(t && !isNaN(+t) ? { to: t.toISOString() } : {}) };
  }
  return {};
}

function Tile({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return <div className="tile"><span className="tile-label">{label}</span><b>{value}</b>{sub && <small className="muted">{sub}</small>}</div>;
}

/** Daily token bars: one series, so no legend; exact values on hover/focus and in the accessible list. Days with calls but
 *  no token data get a hatched marker (not a zero bar); with only a few days the values are also written out. */
function DailyChart({ days: raw }: { days: Report['by_day'] }) {
  const days: Report['by_day'] = [];
  if (raw.length) for (let t = Date.parse(raw[0]!.day + 'T00:00:00Z'); t <= Date.parse(raw.at(-1)!.day + 'T00:00:00Z'); t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10); days.push(raw.find((x) => x.day === day) ?? { day, calls: 0, input: null, output: null, api_calls: 0, api_cost_usd: null, usage_missing: 0, partial: [] } as unknown as Report['by_day'][number]);
  }
  if (!days.length) return null;
  const known = (d: Report['by_day'][number]) => d.input !== null || d.output !== null;
  const vals = days.map((d) => (d.input ?? 0) + (d.output ?? 0));
  const max = Math.max(1, ...vals); const active = days.filter((d) => d.calls > 0).length;
  const fmtDay = (day: string) => fmtDate(`${day}T12:00:00Z`, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const lb = (d: Report['by_day'][number]) => lowerBound(d, 'input') || lowerBound(d, 'output');
  return <figure className={`usage-chart${days.length <= 3 ? ' few' : ''}`} aria-labelledby="uc-title">
    <figcaption id="uc-title"><strong>{t('Tokens per day')}</strong> <small className="muted">{t('input + output of calls that reported usage')} · {active === 1 ? t('1 day with calls') : t('{n} days with calls', { n: active })}{days.length > active ? ` ${t('in a {n}-day span', { n: days.length })}` : ''}</small></figcaption>
    <ol className="bars">{days.map((d, i) => { const v = vals[i]!; const nodata = d.calls > 0 && !known(d);
      const tip = `${fmtDay(d.day)}: ${nodata ? t('no token data') : `${lb(d)}${fmtTok(v)} ${t('tokens')}`} · ${t('{n} call(s)', { n: d.calls })}${d.api_calls ? ` · API ${fmtUsd(d.api_cost_usd)}` : ''}`;
      return <li key={d.day} tabIndex={0} data-tip={tip} aria-label={tip} className={nodata ? 'nodata' : undefined}><i style={{ height: nodata ? '6%' : `${Math.max(v ? 3 : 0, (v / max) * 100)}%` }} />
        {days.length <= 3 && <span className="bar-val">{nodata ? na() : `${lb(d)}${fmtTok(v)}`}</span>}</li>; })}</ol>
    <div className="bars-axis" aria-hidden="true">{days.length <= 3 ? days.map((d) => <span key={d.day}>{fmtDay(d.day)}</span>) : <><span>{fmtDay(days[0]!.day)}</span><span>{fmtDay(days.at(-1)!.day)}</span></>}</div>
  </figure>;
}

const DIMS: Array<[Dim, string]> = [['discussion', 'Discussion'], ['provider', 'Provider'], ['model', 'Model'], ['role', 'Role'], ['effort', 'Reasoning effort'], ['billing', 'Subscription vs API']];
const dimLabel = (d: Dim, g: { key: string; label: string }) => d === 'provider' ? PROVIDER_NAME[g.key] ?? g.key : d === 'role' ? ROLE_LABEL[g.key] ?? g.key : d === 'billing' ? BILLING[g.key] ?? g.key : g.label;

function Breakdown({ r }: { r: Report }) {
  const [dim, setDim] = useState<Dim>('discussion');
  const rows = r.by[dim];
  const total = Math.max(1, ...rows.map((g) => (g.input ?? 0) + (g.output ?? 0)));
  return <section aria-labelledby="bd-title"><div className="row between"><h2 id="bd-title" style={{ margin: 0 }}>{t('Breakdown')}</h2>
    <div className="seg" role="tablist" aria-label={t('Group by')}>{DIMS.map(([k, l]) => <button key={k} role="tab" aria-selected={dim === k} onClick={() => setDim(k)}>{t(l)}</button>)}</div></div>
    <div className="table-scroll"><table className="table usage-table"><thead><tr><th scope="col">{t(DIMS.find((d) => d[0] === dim)![1])}</th><th scope="col" className="num">{t('Calls')}</th><th scope="col" className="num">{t('Input')}</th><th scope="col" className="num">{t('Output')}</th>
      <th scope="col" className="num">{t('Cache read / write')}</th><th scope="col" className="num">{t('API cost')}</th><th scope="col" className="num">{t('Time')}</th></tr></thead>
      <tbody>{rows.map((g) => { const tok = (g.input ?? 0) + (g.output ?? 0); return <tr key={g.key}>
        <th scope="row">{dim === 'discussion' ? <DiscLink id={g.key} title={g.label} deleted={g.deleted} /> : dimLabel(dim, g)}<span className="share" aria-hidden="true"><i style={{ width: `${(tok / total) * 100}%` }} /></span></th>
        <td className="num">{g.calls}{g.failed ? <small className="muted"> ({t('{n} not complete', { n: g.failed })})</small> : null}</td>
        <td className="num">{tokOf(g, 'input')}</td><td className="num">{tokOf(g, 'output')}</td>
        <td className="num">{g.cache_read === null && g.cache_write === null ? na() : `${tokOf(g, 'cache_read')} / ${g.cache_write === null ? '—' : tokOf(g, 'cache_write')}`}</td>
        <td className="num"><CostValue a={g} /></td><td className="num">{fmtDur(g.duration_ms)}</td></tr>; })}
        {!rows.length && <tr><td colSpan={7} className="muted">{t('No calls in this period.')}</td></tr>}</tbody></table></div>
  </section>;
}

/** Link to the discussion, or a plain label when it was deleted (its usage is kept, its content is gone). */
function DiscLink({ id, title, deleted }: { id: string; title: string | null; deleted?: boolean | number }) {
  return deleted ? <span className="muted">{t('Deleted discussion')}</span> : <a {...linkProps(`/d/${id}`)}>{title || t('Untitled')}</a>;
}

function Billing({ r }: { r: Report }) {
  const sub = r.by.billing.find((b) => b.key === 'subscription'); const api = r.by.billing.find((b) => b.key === 'api');
  return <section aria-labelledby="bill-title"><h2 id="bill-title">{t('Subscription vs API')}</h2>
    <div className="grid2">
      <div className="card bill-card"><h3><Icon name="check" size={16} />{t('Subscription')}</h3>
        <p className="muted"><small>{t('Included in your plan, not billed per call — and not free: it counts against the plan\'s usage limits. Dialectic does not know your remaining quota and never switches to API billing.')}</small></p>
        <dl className="kv"><dt>{t('Calls')}</dt><dd>{sub?.calls ?? 0}</dd><dt>{t('Call time')}</dt><dd>{fmtDur(sub?.duration_ms ?? 0)}</dd><dt>{t('Tokens reported')}</dt><dd>{sub ? `${tokOf(sub, 'input')} ${t('in')} · ${tokOf(sub, 'output')} ${t('out')}` : '—'}</dd>
          <dt>{t('Usage-limit errors')}</dt><dd>{sub?.limit_errors ?? 0}</dd></dl></div>
      <div className="card bill-card"><h3><Icon name="key" size={16} />{t('API key')}</h3>
        <p className="muted"><small>{t('Billed by the provider per use. Costs are reported by Claude Code (its own estimate) or estimated from the price list; even an amount without “≥”/“≈” is not a verified bill — the provider invoice is authoritative.')}</small></p>
        <dl className="kv"><dt>{t('Calls')}</dt><dd>{api?.calls ?? 0}</dd><dt>{t('Cost')}</dt><dd>{api ? <CostValue a={api} /> : '—'}</dd>
          <dt>{t('Reported / estimated')}</dt><dd>{api ? `${fmtUsd(api.api_cost_reported_usd)} / ${fmtUsd(api.api_cost_estimated_usd)}` : '—'}</dd>
          <dt>{t('Without cost')}</dt><dd>{t('{n} call(s)', { n: api?.api_cost_unavailable ?? 0 })}</dd>
          {(api?.api_cost_incomplete ?? 0) > 0 && <><dt>{t('Partial estimates')}</dt><dd>{t('{n} call(s)', { n: api!.api_cost_incomplete })}{api!.api_cost_approx ? ', ' + t('{n} with an incomplete basis (≈)', { n: api!.api_cost_approx }) : ' ' + t('(lower bounds, ≥)')}</dd></>}</dl></div>
    </div><p className="muted"><small>{roundingNote()}</small></p></section>;
}

const modelsOf = (x: Row) => (x.models_reported ? (JSON.parse(x.models_reported) as string[]).join(', ') : x.model) || t('CLI default');
function TokensCell({ x }: { x: Row }) {
  if (x.usage_basis !== 'unavailable') return <>{fmtTok(x.input_tokens)} / {fmtTok(x.output_tokens)}</>;
  if (x.span) return <small className="muted" title={x.usage_note ?? undefined}>{na()}<br />{t('{n}-call total:', { n: x.span.calls })} {fmtTok(x.span.input)} / {fmtTok(x.span.output)}</small>;
  return <small className="muted">{na()}</small>;
}
function CostCell({ x }: { x: Row }) {
  if (x.cost_kind === 'subscription') return <small className="muted">{t('subscription')}</small>;
  if (x.cost_usd === null) { const sb = x.span ? boundOf(x.span.cost_bound, x.span.cost_complete) : null;
    return <small className="muted">{na()}{x.span && x.span.cost_usd !== null ? <><br />{t('{n}-call total', { n: x.span.calls })} {BOUND_SIGN[sb ?? 'exact']}{fmtUsd(x.span.cost_usd)}</> : null}</small>; }
  const b = boundOf(x.cost_bound, x.cost_complete) ?? 'exact';
  return <>{BOUND_SIGN[b]}{fmtUsd(x.cost_usd)}<br /><small className="muted">{x.cost_kind === 'reported' ? t('reported') : t('est. {v}', { v: x.price_version ?? '' })}{b === 'lower' ? ` · ${t('lower bound')}` : b === 'approx' ? ` · ${t('incomplete basis')}` : ''}</small></>;
}
function Ledger({ rows, csv }: { rows: Row[]; csv: string }) {
  return <section aria-labelledby="led-title"><div className="row between"><h2 id="led-title" style={{ margin: 0 }}>{t('Call log')}</h2>
    <a className="button" href={csv} download><Icon name="download" size={16} />{t('Export CSV')}</a></div>
    <p className="muted"><small>{t('Latest {n} calls of the selected period. The CSV contains every call of the period with usage and attribution only — no prompts, answers or credentials.', { n: rows.length })}</small></p>
    <ul className="ledger-cards" aria-label={t('Latest calls')}>{rows.map((x) => <li key={x.turn_id}>
      <div className="lc-top"><DiscLink id={x.discussion_id} title={x.title} deleted={x.deleted} /><span className="lc-cost" title={x.cost_note ?? undefined}><CostCell x={x} /></span></div>
      <div className="lc-meta">{ROLE_LABEL[x.role] ?? x.role} · {PHASE[x.phase] ?? x.phase}{x.phase === 'debate' ? ` ${x.round}` : ''} · <span className={`chip ${x.status === 'complete' ? '' : 'warn'}`}>{t(x.status)}</span>{x.reason === 'quota' ? ` · ${t('usage limit')}` : ''}</div>
      <div className="lc-meta"><span className="lc-model">{PROVIDER_NAME[x.provider] ?? x.provider} · {modelsOf(x)}{x.effort ? ` · ${x.effort}` : ''}</span> · {BILLING[x.auth]}</div>
      <div className="lc-meta lc-foot"><span title={x.usage_note ?? undefined}>{t('In / out')} <TokensCell x={x} /></span><span>{fmtDateTime(x.ended_at, { dateStyle: 'short', timeStyle: 'short' })}{x.duration_ms ? ` · ${fmtDur(x.duration_ms)}` : ''}</span></div>
    </li>)}{!rows.length && <li className="muted">{t('No calls in this period.')}</li>}</ul>
    <div className="table-scroll ledger-table"><table className="table usage-table ledger"><thead><tr><th scope="col">{t('Finished')}</th><th scope="col">{t('Call')}</th><th scope="col">{t('Agent')}</th><th scope="col">{t('Status')}</th><th scope="col" className="num">{t('In / out')}</th><th scope="col" className="num">{t('Cost')}</th></tr></thead>
      <tbody>{rows.map((x) => <tr key={x.turn_id}>
        <td><small>{fmtDateTime(x.ended_at)}</small></td>
        <td><DiscLink id={x.discussion_id} title={x.title} deleted={x.deleted} /><br /><small className="muted">{ROLE_LABEL[x.role] ?? x.role} · {PHASE[x.phase] ?? x.phase}{x.phase === 'debate' ? ` ${x.round}` : ''}</small></td>
        <td><small>{PROVIDER_NAME[x.provider] ?? x.provider} · {modelsOf(x)}{x.effort ? ` · ${x.effort}` : ''}<br /><span className="muted">{BILLING[x.auth]}{x.duration_ms ? ` · ${fmtDur(x.duration_ms)}` : ''}</span></small></td>
        <td><span className={`chip ${x.status === 'complete' ? '' : 'warn'}`}>{t(x.status)}</span>{x.reason === 'quota' && <><br /><small className="muted">{t('usage limit')}</small></>}</td>
        <td className="num" title={x.usage_note ?? undefined}><TokensCell x={x} /></td>
        <td className="num" title={x.cost_note ?? undefined}><CostCell x={x} /></td></tr>)}
        {!rows.length && <tr><td colSpan={6} className="muted">{t('No calls in this period.')}</td></tr>}</tbody></table></div></section>;
}

export function UsageView() {
  const [period, setPeriod] = useState<Period>('7d'); const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const qs = useMemo(() => { const p = new URLSearchParams({ ...range(period, from, to), tz: Intl.DateTimeFormat().resolvedOptions().timeZone || String(new Date().getTimezoneOffset()) }); return p.toString(); }, [period, from, to]);
  const r = useLoad(() => get<Report>(`/api/usage?${qs}`), [qs]);
  const s = r.data?.summary;
  return <div className="usage-page">
    <div className="page-head"><div><div className="eyebrow">{t('Insights')}</div><h1>{t('Usage & Costs')}</h1></div>
      <div className="seg" role="radiogroup" aria-label={t('Period')}>{PERIODS.map(([k, l]) => <button key={k} role="radio" aria-checked={period === k} onClick={() => setPeriod(k)}>{t(l)}</button>)}</div></div>
    {period === 'custom' && <div className="row usage-range"><label htmlFor="uf">{t('From')}</label><input id="uf" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      <label htmlFor="ut">{t('To')}</label><input id="ut" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>}
    <ErrorNotice error={r.error} />
    {!r.data ? <Loading what="Loading usage" /> : <>
      <div className="tiles" role="group" aria-label={t('Summary')}>
        <Tile label={t('API cost (USD)')} value={<CostValue a={s!} />} sub={s!.api_calls ? `${t('{n} API call(s)', { n: s!.api_calls })}${s!.unattributed?.api_cost_usd ? ` · + ${unSign(s!.unattributed)}${fmtUsd(s!.unattributed.api_cost_usd)} ${t('not attributable')}` : ''}${s!.price_versions.length ? ` · ${t('prices {v}', { v: s!.price_versions.join(', ') })}` : ''}` : t('no API-key calls')} />
        <Tile label={t('Agent calls')} value={s!.calls} sub={`${t('{n} complete', { n: s!.completed })} · ${t('{n} not complete', { n: s!.failed })}`} />
        <Tile label={t('Input tokens')} value={tokOf(s!, 'input')} sub={`${t('cache read')} ${tokOf(s!, 'cache_read')} · ${t('write')} ${tokOf(s!, 'cache_write')}`} />
        <Tile label={t('Output tokens')} value={tokOf(s!, 'output')} sub={`${t('reasoning')} ${tokOf(s!, 'reasoning')}`} />
        <Tile label={t('Discussions')} value={s!.discussions} sub={s!.web_search ? t('{n} web searches', { n: s!.web_search }) : undefined} />
        <Tile label={t('Active discussion time')} value={fmtDur(s!.active_ms)} sub={t('overlapping calls counted once')} />
      </div>
      {(s!.usage_missing > 0 || s!.unattributed || s!.truncated) && <div className="notice warn usage-gaps" role="note"><small>
        {s!.usage_missing > 0 && <>{t('{a} of {b} calls may have used tokens but reported none (failed or interrupted before a result, or a resumed session without a usable earlier total). Their tokens and costs are missing, so totals marked “≥” are lower bounds.', { a: s!.usage_missing, b: s!.calls })} </>}
        {s!.unattributed && <>{t('In {s} resumed session(s), {n} calls are only known together: {i} input / {o} output tokens', { s: s!.unattributed.spans, n: s!.unattributed.calls, i: fmtTok(s!.unattributed.input), o: fmtTok(s!.unattributed.output) })}{s!.unattributed.api_cost_usd !== null ? ` ${t('and {c} API cost', { c: `${unSign(s!.unattributed)}${fmtUsd(s!.unattributed.api_cost_usd)}` })}` : ''}{s!.unattributed.lower_bound ? ` ${t('(a lower bound: Claude Code may not carry over the spend of calls that did not exit normally)')}` : ''}. {t('This is not attributed to any single call, model, phase or day and is not included in the figures above or below.')}</>}
        {s!.truncated && <> {t('Only the latest 100,000 calls are included; narrow the period to see the rest.')}</>}
      </small></div>}
      <p className="muted" role="note"><small>{t('Only usage the official CLIs report is shown. Unknown values say “{na}”. API costs are estimates (USD); the provider\'s invoice is authoritative. An amount without a marker has a complete calculation basis (or is Claude Code’s own estimate taken over in full); it is not a verified provider bill. “≥” marks a lower bound (missing parts can only add cost), “≈” an estimate on an incomplete basis that may be too high or too low. Subscription calls are not priced.', { na: na() })} {roundingNote()}</small></p>
      <DailyChart days={r.data.by_day} />
      <Breakdown r={r.data} />
      <Billing r={r.data} />
      {r.data.limit_errors.length > 0 && <section aria-labelledby="lim-title"><h2 id="lim-title">{t('Usage-limit messages')}</h2><ul className="plain">{r.data.limit_errors.map((e, i) => <li key={i}>
        <span className="chip warn"><Icon name="alert" size={13} />{BILLING[e.auth]}</span> {PROVIDER_NAME[e.provider] ?? e.provider} · {ROLE_LABEL[e.role] ?? e.role} {t('in')} <DiscLink id={e.discussion_id} title={e.title} deleted={e.deleted} /> <small className="muted">{fmtDateTime(e.at)}</small></li>)}</ul></section>}
      <Ledger rows={r.data.recent} csv={`/api/usage/export.csv?${qs}`} />
    </>}
  </div>;
}

/** Compact, quiet per-discussion summary (workspace and report). */
export interface DiscussionUsage { recorded: boolean; as_of: string | null; unrecorded_calls: number; price_list_version: string; summary: Agg & { active_ms: number; unattributed: Unattributed | null }; by_role: Array<Agg & { role: string }>; providers: string[]; models: string[]; billing: string[] }
export function UsageSummary({ u, title }: { u: DiscussionUsage; title: string }) {
  const s = u.summary;
  if (!u.recorded) return <details className="usage-line"><summary><Icon name="usage" size={14} />{title}: {t('not recorded')}</summary>
    <p className="muted"><small>{u.unrecorded_calls ? `${t('{n} agent call(s) ran before usage tracking existed.', { n: u.unrecorded_calls })} ` : ''}{t('No usage is reconstructed retroactively.')}</small></p></details>;
  return <details className="usage-line"><summary><Icon name="usage" size={14} />{title}: {t('{n} calls', { n: s.calls })} · {s.input === null && s.output === null ? na() : `${lowerBound(s, 'input') || lowerBound(s, 'output')}${fmtTok((s.input ?? 0) + (s.output ?? 0))}`} {t('tokens')} · {s.api_calls ? <>API <CostValue a={s} /></> : t('subscription')}</summary>
    <div className="table-scroll"><table className="table usage-table compact"><thead><tr><th scope="col">{t('Role')}</th><th scope="col" className="num">{t('Calls')}</th><th scope="col" className="num">{t('Input')}</th><th scope="col" className="num">{t('Output')}</th><th scope="col" className="num">{t('API cost')}</th></tr></thead>
      <tbody>{u.by_role.map((r) => <tr key={r.role}><th scope="row">{ROLE_LABEL[r.role] ?? r.role}</th><td className="num">{r.calls}</td><td className="num">{tokOf(r, 'input')}</td><td className="num">{tokOf(r, 'output')}</td><td className="num"><CostValue a={r} /></td></tr>)}</tbody></table></div>
    <p className="muted" style={{ margin: '6px 0 0' }}><small>{t('Active time')} {fmtDur(s.active_ms)} · {u.providers.map((p) => PROVIDER_NAME[p] ?? p).join(', ')} · {u.models.join(', ')} · {u.billing.map((b) => BILLING[b] ?? b).join(', ')}
      {u.unrecorded_calls ? ` · ${t('{n} earlier call(s) not recorded', { n: u.unrecorded_calls })}` : ''}{s.usage_missing ? ` · ${t('{n} call(s) without token data (totals are lower bounds)', { n: s.usage_missing })}` : ''}{s.unattributed ? ` · ${t('{n} calls only known together:', { n: s.unattributed.calls })} ${fmtTok(s.unattributed.input)} ${t('in')} / ${fmtTok(s.unattributed.output)} ${t('out')}${s.unattributed.api_cost_usd !== null ? `, ${unSign(s.unattributed)}${fmtUsd(s.unattributed.api_cost_usd)}` : ''} ${t('(not in the table)')}` : ''}{u.as_of ? ` · ${t('calls up to this report version')}` : ''}. <a {...linkProps('/usage')}>{t('Usage & Costs')}</a></small></p>
  </details>;
}
