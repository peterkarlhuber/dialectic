// Smart setup (UJ-02, F-070..072) and Provider connections (2026-12-05 owner decision): environment checks, the four
// sign-in paths (ChatGPT subscription, OpenAI API key, Claude subscription, Anthropic API key) and personal defaults per
// role. Model and effort are passed unchanged to the official CLIs; there is no separate verification step.
import { useState } from 'react';
import { get, post, patch, put, del } from '../api.ts';
import type { Provider, Auth } from '../api.ts';
import { ErrorNotice, Loading, useLoad, ROLE_LABEL } from '../ui.tsx';
import { navigate } from '../router.ts';
import { applyTheme } from '../App.tsx';
import { Icon } from '../icons.tsx';
import { AgentCard, useAgentMeta, type AgentValue, type Connection } from './Agents.tsx';
import { t, fmtDateTime, fmtDate, LANGS, getLang } from '../i18n.ts';
import { switchLang } from '../App.tsx';

interface Check { id: string; label: string; status: 'verified' | 'unknown' | 'fail'; detail: string; action: string | null; optional?: boolean }
type RolePref = { provider: Provider; auth: Auth; model: string; effort: string };
export interface Prefs { theme: 'light' | 'dark' | 'system'; ui_language?: 'en' | 'de'; discussion_language: string; default_preset: string; default_profile: string; mode: string; initial_mode: string;
  roles: { analyst: RolePref; explorer: RolePref; observer: RolePref & { final_effort: string } };
  tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean }; setup_completed: boolean }

/** Effort values accepted by the pinned CLIs (mirrors server/src/models.ts). */
export const EFFORTS: Record<Provider, string[]> = { openai: ['low', 'medium', 'high', 'xhigh', 'max'], anthropic: ['low', 'medium', 'high', 'xhigh', 'max'] };
export const MODEL_HINTS: Record<Provider, string[]> = {
  openai: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
  anthropic: ['opus', 'sonnet', 'haiku', 'fable', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'] };

/** Model id as accepted by the CLI (free text with suggestions). */
export function ModelInput({ id, provider, value, onChange }: { id: string; provider: Provider; value: string; onChange: (v: string) => void }) {
  return <><input id={id} list={`${id}-list`} value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder={t('official model id')} autoComplete="off" spellCheck={false} />
    <datalist id={`${id}-list`}>{MODEL_HINTS[provider].map((m) => <option key={m} value={m} />)}</datalist></>;
}

const statusChip = (s: string, optional?: boolean) => s === 'verified' ? <span className="chip ok"><Icon name="check" size={13} />{t('verified')}</span>
  : s === 'fail' ? <span className={`chip ${optional ? '' : 'fail'}`}>{optional ? t('not used') : t('needs attention')}</span> : <span className="chip warn">{t('unknown')}</span>;

export function Checks() {
  const s = useLoad(() => get<{ checked_at: string | null; checks: Check[]; ready: boolean }>('/api/setup/status'), []);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>();
  const run = async () => { setBusy(true); setErr(undefined); try { await post('/api/setup/check'); s.reload(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  return <section aria-labelledby="checks-h">
    <div className="row between"><h2 id="checks-h" style={{ margin: 0 }}>{t('Environment')}</h2>
      <div className="row">{s.data?.checked_at && <small className="muted">{t('Checked {at}', { at: fmtDateTime(s.data.checked_at) })}</small>}
        <button onClick={run} disabled={busy}><Icon name="refresh" size={16} />{busy ? t('Checking…') : t('Run checks')}</button></div></div>
    <p className="muted">{t('Dialectic runs the unmodified official CLIs on this server. Subscriptions are signed in only on the server with the official login flow — never paste tokens here.')}</p>
    <ErrorNotice error={err ?? s.error} />
    {s.loading && !s.data ? <Loading /> : s.data && !s.data.checks.length ? <p className="notice">{t('Not checked yet. Nothing is reported as ready until it has been checked.')}</p> :
      <ul className="plain" aria-live="polite">{s.data?.checks.map((c) => <li key={c.id}>
        <div className="row between"><strong style={{ fontWeight: 600 }}>{t(c.label)}</strong>{statusChip(c.status, c.optional)}</div>
        <small className="muted">{t(c.detail)}</small>{c.action && c.status !== 'verified' && !c.optional && <div><small>{t('Next step:')} {t(c.action)}</small></div>}</li>)}</ul>}
  </section>;
}

/** Provider connections: one card per sign-in path. API keys are written once, server-side; only a 4-character hint returns. */
export function Connections() {
  const r = useLoad(() => get<{ connections: Connection[] }>('/api/connections'), []);
  const [keys, setKeys] = useState<Record<string, string>>({}); const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<unknown>(); const [msg, setMsg] = useState('');
  const store = async (c: Connection) => { setBusy(c.path); setErr(undefined); setMsg('');
    try { await put(`/api/connections/${c.provider}/api`, { key: keys[c.path] ?? '' }); setKeys({ ...keys, [c.path]: '' }); setMsg(t('{label} stored.', { label: t(c.label) })); r.reload(); } catch (e) { setErr(e); } finally { setBusy(null); } };
  const remove = async (c: Connection) => { setBusy(c.path); setErr(undefined); setMsg('');
    try { await del(`/api/connections/${c.provider}/api`); setMsg(t('{label} removed from this server. Revoke it in the provider console if it is no longer needed.', { label: t(c.label) })); r.reload(); } catch (e) { setErr(e); } finally { setBusy(null); } };
  return <section aria-labelledby="conn-h" id="connections">
    <h2 id="conn-h">{t('Provider connections')}</h2>
    <p className="muted">{t('Each role signs in through exactly one of these paths. You only need the paths your discussions use; a subscription-only setup needs no API key. Subscriptions are never switched to API billing, or the other way round.')}</p>
    <ErrorNotice error={err ?? r.error} />{msg && <div className="notice ok" role="status">{msg}</div>}
    {!r.data ? <Loading /> : <div className="conn-list">{r.data.connections.map((c) => <div key={c.path} className="conn">
      <div className="row between"><h3><Icon name={c.method === 'api' ? 'key' : 'check'} size={16} />{t(c.label)}</h3>
        {c.state === 'connected' ? <span className="chip ok">{t('connected')}</span> : c.state === 'unknown' ? <span className="chip warn">{t('not checked')}</span> : <span className="chip">{t('not connected')}</span>}</div>
      <p className="muted">{t(c.billing)}{c.used_by.length ? <> · {t('default for {roles}', { roles: c.used_by.map((x) => ROLE_LABEL[x]).join(', ') })}</> : null}</p>
      {c.method === 'subscription' ? <p><small>{c.state === 'connected' ? t(c.detail) : <>{t('Sign in on the server:')} <code>scripts/dialectic.sh login</code></>}</small></p> : <>
        {c.key_hint && <p><small>{t('Stored key')} <code>{c.key_hint}</code>{c.configured_at ? ` · ${fmtDate(c.configured_at)}` : ''}</small></p>}
        <form onSubmit={(e) => { e.preventDefault(); void store(c); }}>
          <label htmlFor={`key-${c.provider}`} className="sr-only">{t(c.label)}</label>
          <input id={`key-${c.provider}`} type="password" autoComplete="off" spellCheck={false} placeholder={c.provider === 'openai' ? 'sk-…' : 'sk-ant-…'} value={keys[c.path] ?? ''} onChange={(e) => setKeys({ ...keys, [c.path]: e.target.value })} />
          <button disabled={busy === c.path || !(keys[c.path] ?? '').trim()}>{c.key_hint ? t('Replace key') : t('Store key')}</button>
          {c.key_hint && <button type="button" className="danger" disabled={busy === c.path} onClick={() => void remove(c)}>{t('Remove')}</button>}
        </form></>}
    </div>)}</div>}
    <p><small className="muted">{t('API keys go straight into a separate credential volume on the server. They never reach the database, logs, prompts, exports or this browser again, and agent programs cannot read them. A path is used for real turns only after the security test (P09) has covered it.')}</small></p>
  </section>;
}

export function Defaults({ onSaved }: { onSaved?: () => void }) {
  const p = useLoad(() => get<{ preferences: Prefs }>('/api/preferences'), []);
  const meta = useAgentMeta();
  const [draft, setDraft] = useState<Prefs | null>(null); const [err, setErr] = useState<unknown>(); const [saved, setSaved] = useState(false);
  if (p.error) return <ErrorNotice error={p.error} />;
  if (!p.data) return <Loading />;
  const prefs = draft ?? p.data.preferences;
  const set = (f: (x: Prefs) => void) => { const n = structuredClone(prefs); f(n); setDraft(n); setSaved(false); };
  return <section aria-labelledby="def-h">
    <h2 id="def-h">{t('Default agents')}</h2>
    <p className="muted">{t('Every new discussion starts with these choices; you can change them per discussion. Model and effort are passed unchanged to the official CLI — if it does not accept them, the discussion stops with the CLI\'s message and never switches to another model.')}</p>
    <div className="agents">{(['analyst', 'explorer', 'observer'] as const).map((r) => <AgentCard key={r} role={r} allowDefault meta={meta} value={prefs.roles[r] as AgentValue}
      onChange={(v) => set((x) => { Object.assign(x.roles[r], { provider: v.provider, auth: v.auth ?? 'subscription', model: v.model, effort: v.effort }, r === 'observer' ? { final_effort: v.final_effort ?? '' } : {}); })} />)}</div>
    <h2>{t('Discussion defaults')}</h2>
    <div className="grid3">
      <div><label htmlFor="dp">{t('Default preset')}</label><select id="dp" value={prefs.default_preset} onChange={(e) => set((x) => { x.default_preset = e.target.value; })}><option value="quick">{t('Quick')}</option><option value="balanced">{t('Balanced')}</option><option value="deep">{t('Deep')}</option></select></div>
      <div><label htmlFor="dm">{t('Mode')}</label><select id="dm" value={prefs.mode} onChange={(e) => set((x) => { x.mode = e.target.value; })}><option value="adaptive">{t('Adaptive')}</option><option value="fixed">{t('Fixed rounds')}</option><option value="manual">{t('Manual')}</option></select></div>
      <div><label htmlFor="dl">{t('Discussion language')}</label><select id="dl" value={prefs.discussion_language} onChange={(e) => set((x) => { x.discussion_language = e.target.value; })}><option value="auto">{t('Same as brief')}</option><option value="de">{t('German')}</option><option value="en">{t('English')}</option></select></div>
    </div>
    <fieldset><legend>{t('Tools')}</legend><div className="row" role="group" aria-label={t('Tool permissions')} style={{ gap: '4px 20px' }}>{(['web', 'read_inputs', 'python', 'write_artifacts'] as const).map((k) => <label key={k} className="check">
      <input type="checkbox" checked={prefs.tools[k]} onChange={(e) => set((x) => { x.tools[k] = e.target.checked; })} />
      {{ web: t('Web research'), read_inputs: t('Read attached files'), python: t('Python calculations'), write_artifacts: t('Write result files') }[k]}</label>)}</div></fieldset>
    <fieldset><legend>{t('Appearance')}</legend>
      <div className="seg" role="radiogroup" aria-label={t('Theme')}>{(['system', 'light', 'dark'] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={prefs.theme === k}
        onClick={() => { set((x) => { x.theme = k; }); applyTheme(k); }}>{{ system: t('System'), light: t('Light'), dark: t('Dark') }[k]}</button>)}</div>
      <p className="field-label" id="ui-lang-l">{t('Interface language')}</p>
      <div className="seg" role="radiogroup" aria-labelledby="ui-lang-l">{LANGS.map(([k, l]) => <button key={k} type="button" role="radio" lang={k} aria-checked={getLang() === k} onClick={() => switchLang(k)}>{l}</button>)}</div>
      <p><small className="muted">{t('Applies immediately and only to the interface. The language agents write in is the discussion language above.')}</small></p>
    </fieldset>
    <ErrorNotice error={err} />
    <div className="actionbar">{saved && <span className="chip ok" role="status">{t('Saved')}</span>}
      <button className="primary" onClick={async () => { setErr(undefined); try { const { setup_completed: _s, ui_language: _l, ...rest } = prefs; await patch('/api/preferences', { ...rest, setup_completed: true }); setSaved(true); onSaved?.(); } catch (x) { setErr(x); } }}>{t('Save defaults')}</button></div>
  </section>;
}

export function Setup() {
  return <div>
    <div className="page-head"><div><div className="eyebrow">{t('Setup')}</div><h1>{t('Get Dialectic ready')}</h1></div></div>
    <p className="lead">{t('Three steps: check the server, connect the sign-in methods you want (subscription or API key, per provider), and choose your default agents.')}</p>
    <Checks /><Connections /><Defaults onSaved={() => navigate('/')} />
  </div>;
}
