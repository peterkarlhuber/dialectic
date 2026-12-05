// Smart setup (UJ-02, F-070..072): environment checks and saved defaults. Model and effort are passed unchanged to the
// official CLIs, which decide support (owner decision 2026-12-05) — there is no separate verification step.
import { useState } from 'react';
import { get, post, patch } from '../api.ts';
import { ErrorNotice, Loading, useLoad } from '../ui.tsx';
import { navigate } from '../router.ts';
import { applyTheme } from '../App.tsx';

interface Check { id: string; label: string; status: 'verified' | 'unknown' | 'fail'; detail: string; action: string | null }
export interface Prefs { theme: 'light' | 'dark' | 'system'; discussion_language: string; default_preset: string; default_profile: string; mode: string; initial_mode: string;
  roles: { analyst: { model: string; effort: string }; explorer: { model: string; effort: string }; observer: { provider: 'openai' | 'anthropic'; model: string; effort: string; final_effort: string } };
  tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean }; setup_completed: boolean }

/** Effort values accepted by the pinned CLIs (mirrors server/src/models.ts). */
export const EFFORTS: Record<'openai' | 'anthropic', string[]> = { openai: ['minimal', 'low', 'medium', 'high', 'xhigh'], anthropic: ['low', 'medium', 'high', 'xhigh', 'max'] };
export const MODEL_HINTS: Record<'openai' | 'anthropic', string[]> = { openai: [], anthropic: ['opus', 'sonnet', 'haiku'] };

/** Model id as accepted by the CLI (free text with suggestions). */
export function ModelInput({ id, provider, value, onChange }: { id: string; provider: 'openai' | 'anthropic'; value: string; onChange: (v: string) => void }) {
  return <><input id={id} list={`${id}-list`} value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder={provider === 'openai' ? 'Codex model id' : 'e.g. opus, sonnet'} autoComplete="off" spellCheck={false} />
    <datalist id={`${id}-list`}>{MODEL_HINTS[provider].map((m) => <option key={m} value={m} />)}</datalist></>;
}
const PROVIDER = { openai: 'OpenAI · Codex CLI', anthropic: 'Anthropic · Claude Code' };

export function Checks() {
  const s = useLoad(() => get<{ checked_at: string | null; checks: Check[]; ready: boolean }>('/api/setup/status'), []);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>();
  const run = async () => { setBusy(true); setErr(undefined); try { await post('/api/setup/check'); s.reload(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  return <section aria-labelledby="checks-h">
    <h2 id="checks-h">1 · Environment and official logins</h2>
    <p className="muted">Dialectic runs the unmodified official CLIs on this server with your own subscriptions. Sign-in happens only on the server via the official login flow — never paste tokens here.</p>
    <div className="row"><button className="primary" onClick={run} disabled={busy}>{busy ? 'Checking…' : 'Run checks'}</button>
      {s.data?.checked_at && <small className="muted">Last checked {new Date(s.data.checked_at).toLocaleString()}</small>}</div>
    <ErrorNotice error={err ?? s.error} />
    {s.loading && !s.data ? <Loading /> : s.data && !s.data.checks.length ? <p className="muted">Not checked yet. Nothing is reported as ready until it has been checked.</p> :
      <ul className="plain" aria-live="polite">{s.data?.checks.map((c) => <li key={c.id}>
        <div className="row"><span className={`chip ${c.status === 'verified' ? 'ok' : c.status === 'fail' ? 'fail' : 'warn'}`}>{c.status}</span><strong>{c.label}</strong></div>
        <small className="muted">{c.detail}</small>{c.action && <div><small>→ {c.action}</small></div>}</li>)}</ul>}
  </section>;
}

export function Defaults({ onSaved }: { onSaved?: () => void }) {
  const p = useLoad(() => get<{ preferences: Prefs }>('/api/preferences'), []);
  const [draft, setDraft] = useState<Prefs | null>(null); const [err, setErr] = useState<unknown>(); const [saved, setSaved] = useState(false);
  if (p.error) return <ErrorNotice error={p.error} />;
  if (!p.data) return <Loading />;
  const prefs = draft ?? p.data.preferences;
  const set = (f: (x: Prefs) => void) => { const n = structuredClone(prefs); f(n); setDraft(n); setSaved(false); };
  const RoleSel = ({ role, prov }: { role: 'analyst' | 'explorer' | 'observer'; prov: 'openai' | 'anthropic' }) => {
    const r = prefs.roles[role];
    return <div className="grid2">
      <div><label htmlFor={`${role}-m`}>{role[0]!.toUpperCase() + role.slice(1)} model</label>
        <ModelInput id={`${role}-m`} provider={prov} value={r.model} onChange={(v) => set((x) => { x.roles[role].model = v; })} /></div>
      <div><label htmlFor={`${role}-e`}>Effort</label>
        <select id={`${role}-e`} value={r.effort} onChange={(e) => set((x) => { x.roles[role].effort = e.target.value; })}>
          <option value="">preset default</option>{EFFORTS[prov].map((m) => <option key={m}>{m}</option>)}</select></div>
    </div>;
  };
  return <section aria-labelledby="def-h">
    <h2 id="def-h">2 · Defaults</h2>
    <p className="muted">Model and effort are passed unchanged to the official CLI. If the CLI does not accept them, the discussion stops with the CLI's message — Dialectic never switches to another model.</p>
    <fieldset><legend>Agents</legend>
      <RoleSel role="analyst" prov="openai" /><RoleSel role="explorer" prov="anthropic" />
      <label htmlFor="op">Observer provider</label>
      <select id="op" value={prefs.roles.observer.provider} onChange={(e) => set((x) => { x.roles.observer = { provider: e.target.value as 'openai' | 'anthropic', model: '', effort: '', final_effort: '' }; })}>
        <option value="anthropic">{PROVIDER.anthropic}</option><option value="openai">{PROVIDER.openai}</option></select>
      <RoleSel role="observer" prov={prefs.roles.observer.provider} />
      <label htmlFor="ofe">Observer final-report effort</label>
      <select id="ofe" value={prefs.roles.observer.final_effort} onChange={(e) => set((x) => { x.roles.observer.final_effort = e.target.value; })}>
        <option value="">preset default</option>{EFFORTS[prefs.roles.observer.provider].map((m) => <option key={m}>{m}</option>)}</select>
    </fieldset>
    <fieldset><legend>Discussion</legend><div className="grid3">
      <div><label htmlFor="dp">Default preset</label><select id="dp" value={prefs.default_preset} onChange={(e) => set((x) => { x.default_preset = e.target.value; })}><option value="quick">Quick</option><option value="balanced">Balanced</option><option value="deep">Deep</option></select></div>
      <div><label htmlFor="dm">Mode</label><select id="dm" value={prefs.mode} onChange={(e) => set((x) => { x.mode = e.target.value; })}><option value="adaptive">Adaptive</option><option value="fixed">Fixed rounds</option><option value="manual">Manual</option></select></div>
      <div><label htmlFor="dl">Discussion language</label><select id="dl" value={prefs.discussion_language} onChange={(e) => set((x) => { x.discussion_language = e.target.value; })}><option value="auto">Same as brief</option><option value="de">German</option><option value="en">English</option></select></div>
    </div>
      <div className="row" role="group" aria-label="Tool permissions">{(['web', 'read_inputs', 'python', 'write_artifacts'] as const).map((t) => <label key={t} className="row" style={{ fontWeight: 400 }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={prefs.tools[t]} onChange={(e) => set((x) => { x.tools[t] = e.target.checked; })} />
        {{ web: 'Web research', read_inputs: 'Read attached files', python: 'Python calculations', write_artifacts: 'Write result files' }[t]}</label>)}</div>
    </fieldset>
    <fieldset><legend>Appearance</legend>
      <div className="row" role="radiogroup" aria-label="Theme">{(['system', 'light', 'dark'] as const).map((t) => <label key={t} className="row" style={{ fontWeight: 400 }}>
        <input type="radio" name="theme" style={{ width: 'auto' }} checked={prefs.theme === t} onChange={() => { set((x) => { x.theme = t; }); applyTheme(t); }} />{t}</label>)}</div>
    </fieldset>
    <ErrorNotice error={err} />
    <div className="row end">{saved && <span className="chip ok" role="status">Saved</span>}
      <button className="primary" onClick={async () => { setErr(undefined); try { const { setup_completed: _s, ...rest } = prefs; await patch('/api/preferences', { ...rest, setup_completed: true }); setSaved(true); onSaved?.(); } catch (x) { setErr(x); } }}>Save defaults</button></div>
  </section>;
}

export function Setup() {
  return <div><h1>Setup</h1><Checks /><Defaults onSaved={() => navigate('/')} /></div>;
}
