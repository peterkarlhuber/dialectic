// System status (F-083): what is checked, what is unknown, what needs attention — with actionable next steps.
import { get } from '../api.ts';
import { linkProps } from '../router.ts';
import { ErrorNotice, Loading, useLoad, STATE_LABEL, ROLE_LABEL, fmtBytes } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { t, fmtDateTime } from '../i18n.ts';

interface Fix { id: string; label: string; detail: string; action: string | null }
interface Provider { provider: string; cli: string; auth: { status: string; detail: string; action: string | null; checked_at: string | null };
  last_turn: { at: string; outcome: string; usage: unknown } | null; quota: { remaining: string; note: string; last_limit_at: string | null }; last_auth_failure_at: string | null }
interface Status { version: string; generated_at: string; server: { uptime_s: number; node: string; schema_version: number; app_schema_version: number };
  setup: { checked_at: string | null; ready: boolean; failing: Fix[]; unknown: Fix[] }; providers: Provider[];
  attention: Array<{ id: string; title: string; state: string; block_reason: string | null; updated_at: string }>; recent_errors: Array<{ discussion_id: string; title: string; kind: string; at: string; message: string }>;
  recovery: { at: string; unknown_turns: number; reaped_containers: number } | null;
  storage: { database_bytes: number | null; files: number; file_bytes: number; disk: { free_bytes: number; total_bytes: number } | null; low_disk: boolean | null };
  backups: { configured: boolean; count: number; last: { name: string; created_at: string } | null };
  connections: Array<{ path: string; label: string; state: string; used_by: string[]; key_hint: string | null }> }

const chip = (s: string) => <span className={`chip ${s === 'verified' ? 'ok' : s === 'fail' ? 'fail' : 'warn'}`}>{t(s)}</span>;
const when = (at: string | null | undefined) => at ? fmtDateTime(at) : t('never');

export function StatusView() {
  const r = useLoad(() => get<Status>('/api/status'), []);
  if (r.error) return <ErrorNotice error={r.error} />;
  if (!r.data) return <Loading what="Loading system status" />;
  const s = r.data;
  return <div><div className="page-head"><div><div className="eyebrow">{t('System')}</div><h1>{t('System status')}</h1></div>
    <div className="row"><small className="muted">{t('As of {at}', { at: when(s.generated_at) })}</small><button onClick={r.reload}><Icon name="refresh" size={16} />{t('Refresh')}</button></div></div>
    <section><h2>{t('Setup')}</h2>
      <p>{s.setup.checked_at ? <>{t('Last checked {at}', { at: when(s.setup.checked_at) })} · {s.setup.ready ? chip('verified') : chip('fail')}</> : <>{t('Setup checks have not been run.')} <a {...linkProps('/setup')}>{t('Run them now')}</a>.</>}</p>
      {[...s.setup.failing.map((f) => ({ ...f, st: 'fail' })), ...s.setup.unknown.map((f) => ({ ...f, st: 'unknown' }))].map((f) => <div key={f.id} className="card">
        <div className="row">{chip(f.st)}<strong>{t(f.label)}</strong></div><small className="muted">{t(f.detail)}</small>{f.action && <p><small>{t('Next step:')} {t(f.action)}</small></p>}</div>)}
    </section>
    <section><h2>{t('Sign-in paths')}</h2>
      <ul className="plain">{s.connections.map((c) => <li key={c.path} className="row between"><span><strong style={{ fontWeight: 600 }}>{t(c.label)}</strong>{c.key_hint ? <small className="muted"> · {t('key {hint}', { hint: c.key_hint })}</small> : null}{c.used_by.length ? <small className="muted"> · {t('default for {roles}', { roles: c.used_by.map((x) => ROLE_LABEL[x] ?? x).join(', ') })}</small> : null}</span>
        {c.state === 'connected' ? chip('verified') : c.used_by.length ? chip(c.state === 'unknown' ? 'unknown' : 'fail') : <span className="chip">{t('not used')}</span>}</li>)}</ul>
      <p><small><a {...linkProps('/settings#connections')}>{t('Manage provider connections')}</a></small></p>
    </section>
    <section><h2>{t('Providers')}</h2>
      <div className="grid2">{s.providers.map((p) => <div key={p.provider} className="card"><h3 style={{ marginTop: 0 }}>{p.provider === 'openai' ? 'OpenAI' : 'Anthropic'} <small className="muted">· {p.cli}</small></h3>
        <p>{t('Subscription sign-in:')} {chip(p.auth.status)} <small className="muted">{t(p.auth.detail)}</small></p>{p.auth.action && p.auth.status !== 'verified' && <p><small>{t('Next step:')} {t(p.auth.action)}</small></p>}
        <p>{t('Remaining quota:')} <span className="chip warn">{t(p.quota.remaining)}</span> <small className="muted">{t(p.quota.note)}</small></p>
        <p><small>{t('Last usage-limit error: {a} · last sign-in failure during a turn: {b}', { a: when(p.quota.last_limit_at), b: when(p.last_auth_failure_at) })}</small></p>
        <p><small>{t('Last turn:')} {p.last_turn ? `${when(p.last_turn.at)} (${p.last_turn.outcome === 'none' ? 'ok' : t(p.last_turn.outcome)})` : t('none yet')}</small></p>
        </div>)}</div>
    </section>
    <section><h2>{t('Needs attention')}</h2>
      {s.attention.length ? <ul className="plain">{s.attention.map((d) => <li key={d.id}><a {...linkProps(`/d/${d.id}`)}>{d.title || t('Untitled')}</a> <span className="chip">{STATE_LABEL[d.state] ?? d.state}</span>
        {d.block_reason && <div><small className="muted">{t(d.block_reason)}</small></div>}</li>)}</ul> : <p className="muted">{t('Nothing is running, paused or blocked.')}</p>}
    </section>
    <section><h2>{t('Recent errors')}</h2>
      {s.recent_errors.length ? <ul className="plain">{s.recent_errors.map((e, i) => <li key={i}><small>{when(e.at)} · {t(e.kind.replace(/_/g, ' '))} · <a {...linkProps(`/d/${e.discussion_id}`)}>{e.title || t('Untitled')}</a>{e.message ? ` — ${e.message}` : ''}</small></li>)}</ul> : <p className="muted">{t('No errors recorded.')}</p>}
    </section>
    <section><h2>{t('Recovery and storage')}</h2>
      <p><small>{t('Last server start:')} {s.recovery ? `${when(s.recovery.at)} — ${t('{a} in-flight turn(s) marked unknown, {b} leftover runner container(s) removed', { a: s.recovery.unknown_turns, b: s.recovery.reaped_containers })}` : t('not recorded')} · {t('uptime')} {Math.floor(s.server.uptime_s / 3600)} h {Math.floor((s.server.uptime_s % 3600) / 60)} min</small></p>
      <p><small>Levuvo Dialectic {s.version} · {t('Database schema v{v} (app v{a})', { v: s.server.schema_version, a: s.server.app_schema_version })} · {s.storage.database_bytes !== null ? fmtBytes(s.storage.database_bytes) : t('size unknown')} · {t('{n} stored file(s)', { n: s.storage.files })}, {fmtBytes(s.storage.file_bytes)}
        {s.storage.disk && <> · {t('disk free {a} of {b}', { a: fmtBytes(s.storage.disk.free_bytes), b: fmtBytes(s.storage.disk.total_bytes) })}</>}</small> {s.storage.low_disk && <span className="chip fail">{t('low disk space')}</span>}</p>
      <p><small>{t('Backups:')} {s.backups.configured ? `${s.backups.count} · ${t('last {at}', { at: s.backups.last ? when(s.backups.last.created_at) : t('never') })}` : t('not configured')} · <a {...linkProps('/settings')}>{t('Create a backup')}</a></small></p>
    </section>
  </div>;
}
