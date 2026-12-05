// Smart setup (UJ-02, F-070..072): environment checks, verified model capabilities, saved defaults.
import { useState } from 'react';
import { get, post, del, patch } from '../api.ts';
import { ErrorNotice, Loading, useLoad, Confirm } from '../ui.tsx';
import { navigate } from '../router.ts';
import { applyTheme } from '../App.tsx';

interface Check { id: string; label: string; status: 'verified' | 'unknown' | 'fail'; detail: string; action: string | null }
interface Cap { provider: 'openai' | 'anthropic'; model: string; effort: string; status: string; cli_version: string | null; checked_at: string; detail: string | null }
export interface Prefs { theme: 'light' | 'dark' | 'system'; discussion_language: string; default_preset: string; default_profile: string; mode: string; initial_mode: string;
  roles: { analyst: { model: string; effort: string }; explorer: { model: string; effort: string }; observer: { provider: 'openai' | 'anthropic'; model: string; effort: string; final_effort: string } };
  tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean }; setup_completed: boolean }

const EFFORTS = { openai: ['minimal', 'low', 'medium', 'high', 'xhigh'], anthropic: ['low', 'medium', 'high', 'xhigh', 'max'] };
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

export function Capabilities() {
  const caps = useLoad(() => get<{ capabilities: Cap[] }>('/api/capabilities'), []);
  const [form, setForm] = useState<{ provider: 'openai' | 'anthropic'; model: string; effort: string }>({ provider: 'openai', model: '', effort: 'high' });
  const [err, setErr] = useState<unknown>(); const [verify, setVerify] = useState<Cap | null>(null); const [busy, setBusy] = useState<string | null>(null);
  const key = (c: { provider: string; model: string; effort: string }) => `${c.provider}/${c.model}/${c.effort}`;
  return <section aria-labelledby="caps-h">
    <h2 id="caps-h">2 · Models and effort levels</h2>
    <p className="muted">Only pairs verified by a real call on this server can be used. Model IDs are never assumed or substituted.</p>
    <form className="card" onSubmit={async (e) => { e.preventDefault(); setErr(undefined); try { await post('/api/capabilities', form); setForm({ ...form, model: '' }); caps.reload(); } catch (x) { setErr(x); } }}>
      <div className="grid3">
        <div><label htmlFor="cp">Provider</label><select id="cp" value={form.provider} onChange={(e) => { const p = e.target.value as 'openai' | 'anthropic'; setForm({ provider: p, model: form.model, effort: EFFORTS[p].includes(form.effort) ? form.effort : 'high' }); }}>
          <option value="openai">{PROVIDER.openai}</option><option value="anthropic">{PROVIDER.anthropic}</option></select></div>
        <div><label htmlFor="cm">Model ID</label><input id="cm" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="exact CLI model id" required /></div>
        <div><label htmlFor="ce">Effort</label><select id="ce" value={form.effort} onChange={(e) => setForm({ ...form, effort: e.target.value })}>{EFFORTS[form.provider].map((x) => <option key={x}>{x}</option>)}</select></div>
      </div>
      <div className="row end"><button>Add candidate</button></div>
    </form>
    <ErrorNotice error={err ?? caps.error} />
    {caps.data && !caps.data.capabilities.length && <p className="muted">No candidates yet.</p>}
    <ul className="plain">{caps.data?.capabilities.map((c) => <li key={key(c)}>
      <div className="row"><span className={`chip ${c.status === 'verified' ? 'ok' : c.status === 'unsupported' ? 'fail' : 'warn'}`}>{c.status}</span>
        <strong>{c.model}</strong><span className="muted">{c.provider} · effort {c.effort}</span>
        <span style={{ flex: 1 }} />
        <button onClick={() => setVerify(c)} disabled={busy === key(c)}>{busy === key(c) ? 'Verifying…' : 'Verify'}</button>
        <button className="danger" onClick={async () => { await del('/api/capabilities', { provider: c.provider, model: c.model, effort: c.effort }).catch(setErr); caps.reload(); }}>Remove</button></div>
      {c.detail && <small className="muted">{c.detail}</small>}</li>)}</ul>
    <Confirm open={!!verify} title="Verify with a real call?" confirmLabel="Make one real call" onCancel={() => setVerify(null)} onConfirm={async () => {
      const c = verify!; setVerify(null); setBusy(key(c)); setErr(undefined);
      try { await post('/api/capabilities/verify', { provider: c.provider, model: c.model, effort: c.effort, authorize_live_call: true }); } catch (x) { setErr(x); } finally { setBusy(null); caps.reload(); } }}>
      <p>This sends one very small request through the official {verify ? PROVIDER[verify.provider] : ''} with your subscription (it counts toward your usage limits). No API billing is used.</p>
    </Confirm>
  </section>;
}

export function Defaults({ onSaved }: { onSaved?: () => void }) {
  const p = useLoad(() => Promise.all([get<{ preferences: Prefs }>('/api/preferences'), get<{ capabilities: Cap[] }>('/api/capabilities')]), []);
  const [draft, setDraft] = useState<Prefs | null>(null); const [err, setErr] = useState<unknown>(); const [saved, setSaved] = useState(false);
  if (p.error) return <ErrorNotice error={p.error} />;
  if (!p.data) return <Loading />;
  const prefs = draft ?? p.data[0].preferences;
  const verified = p.data[1].capabilities.filter((c) => c.status === 'verified');
  const models = (prov: string) => [...new Set(verified.filter((c) => c.provider === prov).map((c) => c.model))];
  const efforts = (prov: string, model: string) => verified.filter((c) => c.provider === prov && c.model === model).map((c) => c.effort);
  const set = (f: (x: Prefs) => void) => { const n = structuredClone(prefs); f(n); setDraft(n); setSaved(false); };
  const RoleSel = ({ role, prov }: { role: 'analyst' | 'explorer' | 'observer'; prov: 'openai' | 'anthropic' }) => {
    const r = prefs.roles[role];
    return <div className="grid2">
      <div><label htmlFor={`${role}-m`}>{role[0]!.toUpperCase() + role.slice(1)} model</label>
        <select id={`${role}-m`} value={r.model} onChange={(e) => set((x) => { x.roles[role].model = e.target.value; x.roles[role].effort = ''; })}>
          <option value="">— choose a verified model —</option>{models(prov).map((m) => <option key={m}>{m}</option>)}</select></div>
      <div><label htmlFor={`${role}-e`}>Effort</label>
        <select id={`${role}-e`} value={r.effort} onChange={(e) => set((x) => { x.roles[role].effort = e.target.value; })}>
          <option value="">preset default</option>{efforts(prov, r.model).map((m) => <option key={m}>{m}</option>)}</select></div>
    </div>;
  };
  return <section aria-labelledby="def-h">
    <h2 id="def-h">3 · Defaults</h2>
    {!verified.length && <div className="notice warn">No verified models yet — verify at least one model per role above.</div>}
    <fieldset><legend>Agents</legend>
      <RoleSel role="analyst" prov="openai" /><RoleSel role="explorer" prov="anthropic" />
      <label htmlFor="op">Observer provider</label>
      <select id="op" value={prefs.roles.observer.provider} onChange={(e) => set((x) => { x.roles.observer = { provider: e.target.value as 'openai' | 'anthropic', model: '', effort: '', final_effort: '' }; })}>
        <option value="anthropic">{PROVIDER.anthropic}</option><option value="openai">{PROVIDER.openai}</option></select>
      <RoleSel role="observer" prov={prefs.roles.observer.provider} />
      <label htmlFor="ofe">Observer final-report effort</label>
      <select id="ofe" value={prefs.roles.observer.final_effort} onChange={(e) => set((x) => { x.roles.observer.final_effort = e.target.value; })}>
        <option value="">preset default</option>{efforts(prefs.roles.observer.provider, prefs.roles.observer.model).map((m) => <option key={m}>{m}</option>)}</select>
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
  return <div><h1>Setup</h1><Checks /><Capabilities /><Defaults onSaved={() => navigate('/')} /></div>;
}
