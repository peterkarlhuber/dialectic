// Configuration (UJ-05, F-005, F-016): presets, modes, limits, roles, tools, observer cadence, final reserve.
import { useEffect, useState } from 'react';
import { get, put, post, patch, type Snapshot, type SessionConfig } from '../api.ts';
import { navigate, linkProps } from '../router.ts';
import { ErrorNotice, Loading, Markdown } from '../ui.tsx';
import { AgentCard, BillingSummary, useAgentMeta, type AgentRole, type AgentValue } from './Agents.tsx';
import { Icon } from '../icons.tsx';

export function Configure({ id }: { id: string }) {
  const [snap, setSnap] = useState<Snapshot | null>(null); const [cfg, setCfg] = useState<SessionConfig | null>(null); const [preset, setPreset] = useState<string>('balanced');
  const [errors, setErrors] = useState<string[]>([]); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  const [reviewAvailable, setReviewAvailable] = useState(false); const [defSaved, setDefSaved] = useState(false);
  const meta = useAgentMeta();
  useEffect(() => { void (async () => {
    try {
      const s = await get<Snapshot>(`/api/discussions/${id}`); setSnap(s);
      const p = await get<{ review_available: boolean }>('/api/presets'); setReviewAvailable(p.review_available);
      if (s.config) { setCfg(s.config.session); setPreset(s.config.preset ?? 'custom'); setErrors(s.config_errors); }
      else { const prefs = await get<{ preferences: { default_preset: string } }>('/api/preferences'); await loadPreset(prefs.preferences.default_preset, s.discussion.profile); }
    } catch (e) { setErr(e); }
  })(); }, [id]); // eslint-disable-line
  const loadPreset = async (p: string, profile?: string) => {
    const r = await get<{ config: SessionConfig; errors: string[] }>(`/api/config/draft?preset=${p}&profile=${profile ?? cfg?.profile ?? 'auto'}`);
    setCfg(r.config); setErrors(r.errors); setPreset(p);
  };
  if (err && !snap) return <ErrorNotice error={err} />;
  if (!snap || !cfg) return <Loading />;
  if (snap.discussion.state !== 'DRAFT') return <div><h1>Configuration</h1><p>This discussion has started; change limits from the workspace.</p><a {...linkProps(`/d/${id}`)}>Open workspace</a></div>;
  const set = (f: (c: SessionConfig) => void) => { const n = structuredClone(cfg); f(n); setCfg(n); setPreset('custom'); };
  const min = (ms: number) => Math.round(ms / 60_000);
  const save = async (): Promise<{ ok: boolean; version: number }> => {
    const r = await put<{ errors: string[]; discussion: { version: number } }>(`/api/discussions/${id}/config`, { config: cfg, preset: preset === 'custom' ? null : preset, expected_version: snap.discussion.version });
    setErrors(r.errors); setSnap({ ...snap, discussion: { ...snap.discussion, version: r.discussion.version } });
    return { ok: r.errors.length === 0, version: r.discussion.version };
  };
  const start = async () => {
    setBusy(true); setErr(undefined);
    try { const s = await save(); if (!s.ok) return; await post(`/api/discussions/${id}/start`, { expected_version: s.version }); navigate(`/d/${id}`); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const swap = () => set((c) => { const a = c.roles.analyst, e = c.roles.explorer;
    c.roles.analyst = { ...a, provider: e.provider, auth: e.auth ?? 'subscription', model: e.model, effort: e.effort };
    c.roles.explorer = { ...e, provider: a.provider, auth: a.auth ?? 'subscription', model: a.model, effort: a.effort }; });
  const saveDefaults = async () => {
    setErr(undefined); setDefSaved(false);
    try { const r = cfg.roles; const pick = (x: AgentValue) => ({ provider: x.provider, auth: x.auth ?? 'subscription', model: x.model, effort: x.effort });
      await patch('/api/preferences', { roles: { analyst: pick(r.analyst), explorer: pick(r.explorer), observer: { ...pick(r.observer), final_effort: r.observer.final_effort } } }); setDefSaved(true); }
    catch (e) { setErr(e); }
  };
  const roleVal = (r: AgentRole): AgentValue => cfg.roles[r];
  const setRole = (r: AgentRole) => (v: AgentValue) => set((c) => { Object.assign(c.roles[r], v); });
  const PRESET_NOTE: Record<string, string> = { quick: 'A short exchange for a first orientation.', balanced: 'Enough rounds for a real debate and a reviewed report.', deep: 'Long, thorough research with more time per turn.' };
  return <div>
    <div className="page-head"><div><div className="eyebrow">New discussion · step 2 of 2</div><h1>Configure discussion</h1></div></div>
    <blockquote className="brief-quote"><Markdown text={snap.brief.original_prompt || '_File-only brief_'} />
      {snap.brief.attachments.length > 0 && <small className="muted"><Icon name="attach" size={14} /> {snap.brief.attachments.map((a) => a.name).join(', ')}</small>}</blockquote>

    <h2>Depth</h2>
    <div className="row" style={{ alignItems: 'center', gap: 12 }}>
      <div className="seg" role="group" aria-label="Preset">{['quick', 'balanced', 'deep'].map((p) => <button key={p} aria-pressed={preset === p} onClick={() => loadPreset(p).catch(setErr)}>{p[0]!.toUpperCase() + p.slice(1)}</button>)}</div>
      {preset === 'custom' ? <span className="chip">custom</span> : <small className="muted">{PRESET_NOTE[preset]}</small>}</div>
    <div className="summary" style={{ marginTop: 12 }}>
      <div><b>{cfg.max_rounds}</b><span>rounds at most</span></div>
      <div><b>{min(cfg.max_active_ms)} min</b><span>active time, {min(cfg.final_reserve_ms)} min kept for the report</span></div>
      <div><b>{{ adaptive: 'Adaptive', fixed: 'Fixed', manual: 'Manual' }[cfg.mode]}</b><span>{cfg.mode === 'adaptive' ? 'stops when both agents agree' : cfg.mode === 'manual' ? 'you authorize each turn' : 'runs all rounds'}</span></div>
      <div><b>{cfg.observer_interval === 'final' ? 'At the end' : `Every ${cfg.observer_interval === 1 ? '' : cfg.observer_interval + ' '}round${cfg.observer_interval === 1 ? '' : 's'}`}</b><span>notebook updates, in parallel</span></div>
    </div>

    <div className="row between" style={{ marginTop: 32 }}><h2 style={{ margin: 0 }}>Agents</h2>
      <div className="row"><button className="ghost" onClick={swap} title="Exchange provider, sign-in, model and effort of Analyst and Explorer"><Icon name="swap" />Swap Analyst ↔ Explorer</button>
        <button className="ghost" onClick={saveDefaults}>{defSaved ? <><Icon name="check" />Saved as defaults</> : 'Save as my defaults'}</button></div></div>
    <p className="muted" style={{ marginTop: 6 }}>Each role chooses its own provider, sign-in, model and effort — both debaters may even use the same provider; they always keep separate sessions and workspaces. Model and effort go unchanged to the official CLI.</p>
    <div className="agents">{(['analyst', 'explorer', 'observer'] as const).map((r) => <AgentCard key={r} role={r} value={roleVal(r)} onChange={setRole(r)} meta={meta} />)}</div>
    <BillingSummary roles={{ analyst: roleVal('analyst'), explorer: roleVal('explorer'), observer: roleVal('observer') }} />

    {!reviewAvailable && <div className="banner">In this version the final report is a <strong>direct synthesis by the Observer, not reviewed</strong> by the two agents.</div>}
    {reviewAvailable && <label className="check" style={{ marginTop: 16 }}><input type="checkbox" checked={cfg.final_review} onChange={(e) => set((c) => { c.final_review = e.target.checked; })} />
      <span>Independent final review by Analyst and Explorer, then one Observer revision (reserves 4 final turns). Off: direct synthesis, labelled “not reviewed”.</span></label>}
    <details style={{ marginTop: 24 }}><summary>Advanced settings</summary>
      <div className="grid3">
        <div><label htmlFor="mode">Mode</label><select id="mode" value={cfg.mode} onChange={(e) => set((c) => { c.mode = e.target.value as SessionConfig['mode']; })}><option value="adaptive">Adaptive (stop when both recommend)</option><option value="fixed">Fixed rounds</option><option value="manual">Manual (authorize each turn)</option></select></div>
        <div><label htmlFor="init">First round</label><select id="init" value={cfg.initial_mode} onChange={(e) => set((c) => { c.initial_mode = e.target.value as SessionConfig['initial_mode']; })}><option value="independent">Independent, in parallel</option><option value="sequential">Sequential</option></select></div>
        <div><label htmlFor="obs">Observer updates</label><select id="obs" value={String(cfg.observer_interval)} onChange={(e) => set((c) => { c.observer_interval = (e.target.value === 'final' ? 'final' : Number(e.target.value)) as SessionConfig['observer_interval']; })}>
          {['1', '2', '3', '5'].map((x) => <option key={x} value={x}>every {x} round(s)</option>)}<option value="final">final only</option></select></div>
        <div><label htmlFor="rounds">Max rounds</label><input id="rounds" type="number" min={1} max={30} value={cfg.max_rounds} onChange={(e) => set((c) => { c.max_rounds = Number(e.target.value); })} /></div>
        <div><label htmlFor="time">Active time (min)</label><input id="time" type="number" min={1} value={min(cfg.max_active_ms)} onChange={(e) => set((c) => { c.max_active_ms = Number(e.target.value) * 60_000; })} /></div>
        <div><label htmlFor="reserve">Final reserve (min)</label><input id="reserve" type="number" min={0} value={min(cfg.final_reserve_ms)} onChange={(e) => set((c) => { c.final_reserve_ms = Number(e.target.value) * 60_000; })} /></div>
      </div>
      <fieldset><legend>Tools <small className="muted" style={{ fontWeight: 400 }}>· enforced by the runner, not by prompts</small></legend>{(['web', 'read_inputs', 'python', 'write_artifacts'] as const).map((t) => <label key={t} className="check">
        <input type="checkbox" checked={cfg.tools[t]} onChange={(e) => set((c) => { c.tools[t] = e.target.checked; })} />{{ web: 'Web research (approved public endpoints)', read_inputs: 'Read attached files', python: 'Python calculations', write_artifacts: 'Write result files' }[t]}</label>)}</fieldset>
    </details>
    {errors.length > 0 && <div className="notice error" role="alert"><strong>Cannot start yet:</strong><ul style={{ margin: '6px 0' }}>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
      <a {...linkProps('/settings#connections')}>Provider connections</a> · <a {...linkProps('/setup')}>Setup</a></div>}
    <ErrorNotice error={err} />
    <div className="actionbar"><button onClick={() => save().catch(setErr)}>Save draft</button><button className="primary" disabled={busy} onClick={start}><Icon name="play" size={16} />{busy ? 'Starting…' : 'Start discussion'}</button></div>
  </div>;
}
