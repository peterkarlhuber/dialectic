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

interface Check { id: string; label: string; status: 'verified' | 'unknown' | 'fail'; detail: string; action: string | null; optional?: boolean }
type RolePref = { provider: Provider; auth: Auth; model: string; effort: string };
export interface Prefs { theme: 'light' | 'dark' | 'system'; discussion_language: string; default_preset: string; default_profile: string; mode: string; initial_mode: string;
  roles: { analyst: RolePref; explorer: RolePref; observer: RolePref & { final_effort: string } };
  tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean }; setup_completed: boolean }

/** Effort values accepted by the pinned CLIs (mirrors server/src/models.ts). */
export const EFFORTS: Record<Provider, string[]> = { openai: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], anthropic: ['low', 'medium', 'high', 'xhigh', 'max'] };
export const MODEL_HINTS: Record<Provider, string[]> = {
  openai: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
  anthropic: ['opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'] };

/** Model id as accepted by the CLI (free text with suggestions). */
export function ModelInput({ id, provider, value, onChange }: { id: string; provider: Provider; value: string; onChange: (v: string) => void }) {
  return <><input id={id} list={`${id}-list`} value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="official model id" autoComplete="off" spellCheck={false} />
    <datalist id={`${id}-list`}>{MODEL_HINTS[provider].map((m) => <option key={m} value={m} />)}</datalist></>;
}

const statusChip = (s: string, optional?: boolean) => s === 'verified' ? <span className="chip ok"><Icon name="check" size={13} />verified</span>
  : s === 'fail' ? <span className={`chip ${optional ? '' : 'fail'}`}>{optional ? 'not used' : 'needs attention'}</span> : <span className="chip warn">unknown</span>;

export function Checks() {
  const s = useLoad(() => get<{ checked_at: string | null; checks: Check[]; ready: boolean }>('/api/setup/status'), []);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>();
  const run = async () => { setBusy(true); setErr(undefined); try { await post('/api/setup/check'); s.reload(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  return <section aria-labelledby="checks-h">
    <div className="row between"><h2 id="checks-h" style={{ margin: 0 }}>Environment</h2>
      <div className="row">{s.data?.checked_at && <small className="muted">Checked {new Date(s.data.checked_at).toLocaleString()}</small>}
        <button onClick={run} disabled={busy}><Icon name="refresh" size={16} />{busy ? 'Checking…' : 'Run checks'}</button></div></div>
    <p className="muted">Dialectic runs the unmodified official CLIs on this server. Subscriptions are signed in only on the server with the official login flow — never paste tokens here.</p>
    <ErrorNotice error={err ?? s.error} />
    {s.loading && !s.data ? <Loading /> : s.data && !s.data.checks.length ? <p className="notice">Not checked yet. Nothing is reported as ready until it has been checked.</p> :
      <ul className="plain" aria-live="polite">{s.data?.checks.map((c) => <li key={c.id}>
        <div className="row between"><strong style={{ fontWeight: 600 }}>{c.label}</strong>{statusChip(c.status, c.optional)}</div>
        <small className="muted">{c.detail}</small>{c.action && c.status !== 'verified' && !c.optional && <div><small>Next step: {c.action}</small></div>}</li>)}</ul>}
  </section>;
}

/** Provider connections: one card per sign-in path. API keys are written once, server-side; only a 4-character hint returns. */
export function Connections() {
  const r = useLoad(() => get<{ connections: Connection[] }>('/api/connections'), []);
  const [keys, setKeys] = useState<Record<string, string>>({}); const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<unknown>(); const [msg, setMsg] = useState('');
  const store = async (c: Connection) => { setBusy(c.path); setErr(undefined); setMsg('');
    try { await put(`/api/connections/${c.provider}/api`, { key: keys[c.path] ?? '' }); setKeys({ ...keys, [c.path]: '' }); setMsg(`${c.label} stored.`); r.reload(); } catch (e) { setErr(e); } finally { setBusy(null); } };
  const remove = async (c: Connection) => { setBusy(c.path); setErr(undefined); setMsg('');
    try { await del(`/api/connections/${c.provider}/api`); setMsg(`${c.label} removed from this server. Revoke it in the provider console if it is no longer needed.`); r.reload(); } catch (e) { setErr(e); } finally { setBusy(null); } };
  return <section aria-labelledby="conn-h" id="connections">
    <h2 id="conn-h">Provider connections</h2>
    <p className="muted">Each role signs in through exactly one of these paths. You only need the paths your discussions use; a subscription-only setup needs no API key. Subscriptions are never switched to API billing, or the other way round.</p>
    <ErrorNotice error={err ?? r.error} />{msg && <div className="notice ok" role="status">{msg}</div>}
    {!r.data ? <Loading /> : <div className="conn-list">{r.data.connections.map((c) => <div key={c.path} className="conn">
      <div className="row between"><h3><Icon name={c.method === 'api' ? 'key' : 'check'} size={16} />{c.label}</h3>
        {c.state === 'connected' ? <span className="chip ok">connected</span> : c.state === 'unknown' ? <span className="chip warn">not checked</span> : <span className="chip">not connected</span>}</div>
      <p className="muted">{c.billing}{c.used_by.length ? <> · default for {c.used_by.map((x) => ROLE_LABEL[x]).join(', ')}</> : null}</p>
      {c.method === 'subscription' ? <p><small>{c.state === 'connected' ? c.detail : <>Sign in on the server: <code>scripts/dialectic.sh login</code></>}</small></p> : <>
        {c.key_hint && <p><small>Stored key <code>{c.key_hint}</code>{c.configured_at ? ` · ${new Date(c.configured_at).toLocaleDateString()}` : ''}</small></p>}
        <form onSubmit={(e) => { e.preventDefault(); void store(c); }}>
          <label htmlFor={`key-${c.provider}`} className="sr-only">{c.label}</label>
          <input id={`key-${c.provider}`} type="password" autoComplete="off" spellCheck={false} placeholder={c.provider === 'openai' ? 'sk-…' : 'sk-ant-…'} value={keys[c.path] ?? ''} onChange={(e) => setKeys({ ...keys, [c.path]: e.target.value })} />
          <button disabled={busy === c.path || !(keys[c.path] ?? '').trim()}>{c.key_hint ? 'Replace key' : 'Store key'}</button>
          {c.key_hint && <button type="button" className="danger" disabled={busy === c.path} onClick={() => void remove(c)}>Remove</button>}
        </form></>}
    </div>)}</div>}
    <p><small className="muted">API keys go straight into a separate credential volume on the server. They never reach the database, logs, prompts, exports or this browser again, and agent programs cannot read them. A path is used for real turns only after the security test (P09) has covered it.</small></p>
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
    <h2 id="def-h">Default agents</h2>
    <p className="muted">Every new discussion starts with these choices; you can change them per discussion. Model and effort are passed unchanged to the official CLI — if it does not accept them, the discussion stops with the CLI's message and never switches to another model.</p>
    <div className="agents">{(['analyst', 'explorer', 'observer'] as const).map((r) => <AgentCard key={r} role={r} allowDefault meta={meta} value={prefs.roles[r] as AgentValue}
      onChange={(v) => set((x) => { Object.assign(x.roles[r], { provider: v.provider, auth: v.auth ?? 'subscription', model: v.model, effort: v.effort }, r === 'observer' ? { final_effort: v.final_effort ?? '' } : {}); })} />)}</div>
    <h2>Discussion defaults</h2>
    <div className="grid3">
      <div><label htmlFor="dp">Default preset</label><select id="dp" value={prefs.default_preset} onChange={(e) => set((x) => { x.default_preset = e.target.value; })}><option value="quick">Quick</option><option value="balanced">Balanced</option><option value="deep">Deep</option></select></div>
      <div><label htmlFor="dm">Mode</label><select id="dm" value={prefs.mode} onChange={(e) => set((x) => { x.mode = e.target.value; })}><option value="adaptive">Adaptive</option><option value="fixed">Fixed rounds</option><option value="manual">Manual</option></select></div>
      <div><label htmlFor="dl">Discussion language</label><select id="dl" value={prefs.discussion_language} onChange={(e) => set((x) => { x.discussion_language = e.target.value; })}><option value="auto">Same as brief</option><option value="de">German</option><option value="en">English</option></select></div>
    </div>
    <fieldset><legend>Tools</legend><div className="row" role="group" aria-label="Tool permissions" style={{ gap: '4px 20px' }}>{(['web', 'read_inputs', 'python', 'write_artifacts'] as const).map((t) => <label key={t} className="check">
      <input type="checkbox" checked={prefs.tools[t]} onChange={(e) => set((x) => { x.tools[t] = e.target.checked; })} />
      {{ web: 'Web research', read_inputs: 'Read attached files', python: 'Python calculations', write_artifacts: 'Write result files' }[t]}</label>)}</div></fieldset>
    <fieldset><legend>Appearance</legend>
      <div className="seg" role="radiogroup" aria-label="Theme">{(['system', 'light', 'dark'] as const).map((t) => <button key={t} type="button" role="radio" aria-checked={prefs.theme === t}
        onClick={() => { set((x) => { x.theme = t; }); applyTheme(t); }}>{t[0]!.toUpperCase() + t.slice(1)}</button>)}</div>
    </fieldset>
    <ErrorNotice error={err} />
    <div className="actionbar">{saved && <span className="chip ok" role="status">Saved</span>}
      <button className="primary" onClick={async () => { setErr(undefined); try { const { setup_completed: _s, ...rest } = prefs; await patch('/api/preferences', { ...rest, setup_completed: true }); setSaved(true); onSaved?.(); } catch (x) { setErr(x); } }}>Save defaults</button></div>
  </section>;
}

export function Setup() {
  return <div>
    <div className="page-head"><div><div className="eyebrow">Setup</div><h1>Get Dialectic ready</h1></div></div>
    <p className="lead">Three steps: check the server, connect the sign-in methods you want (subscription or API key, per provider), and choose your default agents.</p>
    <Checks /><Connections /><Defaults onSaved={() => navigate('/')} />
  </div>;
}
