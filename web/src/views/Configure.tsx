// Configuration (UJ-05, F-005, F-016): presets, modes, limits, roles, tools, observer cadence, final reserve.
import { useEffect, useState } from 'react';
import { get, put, post, type Snapshot, type SessionConfig } from '../api.ts';
import { navigate, linkProps } from '../router.ts';
import { ErrorNotice, Loading, Markdown } from '../ui.tsx';

interface Cap { provider: string; model: string; effort: string; status: string }

export function Configure({ id }: { id: string }) {
  const [snap, setSnap] = useState<Snapshot | null>(null); const [cfg, setCfg] = useState<SessionConfig | null>(null); const [preset, setPreset] = useState<string>('balanced');
  const [errors, setErrors] = useState<string[]>([]); const [caps, setCaps] = useState<Cap[]>([]); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  const [reviewAvailable, setReviewAvailable] = useState(false);
  useEffect(() => { void (async () => {
    try {
      const s = await get<Snapshot>(`/api/discussions/${id}`); setSnap(s);
      const [c, p] = await Promise.all([get<{ capabilities: Cap[] }>('/api/capabilities'), get<{ review_available: boolean }>('/api/presets')]);
      setCaps(c.capabilities.filter((x) => x.status === 'verified')); setReviewAvailable(p.review_available);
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
  const efforts = (prov: string, model: string) => caps.filter((c) => c.provider === prov && c.model === model).map((c) => c.effort);
  const models = (prov: string) => [...new Set(caps.filter((c) => c.provider === prov).map((c) => c.model))];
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
  const Role = ({ role }: { role: 'analyst' | 'explorer' | 'observer' }) => {
    const r = cfg.roles[role];
    return <div className={`card role-bar-${role}`}><strong className={`role-${role}`}>{role[0]!.toUpperCase() + role.slice(1)}</strong> <small className="muted">{r.provider === 'openai' ? 'Codex CLI' : 'Claude Code'}</small>
      <div className="grid2"><div><label htmlFor={`${role}-model`}>Model</label><select id={`${role}-model`} value={r.model} onChange={(e) => set((c) => { c.roles[role].model = e.target.value; })}>
        <option value="">—</option>{models(r.provider).map((m) => <option key={m}>{m}</option>)}</select></div>
        <div><label htmlFor={`${role}-effort`}>Effort</label><select id={`${role}-effort`} value={r.effort} onChange={(e) => set((c) => { c.roles[role].effort = e.target.value; })}>
          {[...new Set([r.effort, ...efforts(r.provider, r.model)])].map((m) => <option key={m}>{m}</option>)}</select></div></div>
      {role === 'observer' && <><label htmlFor="obs-final">Final report effort</label><select id="obs-final" value={cfg.roles.observer.final_effort} onChange={(e) => set((c) => { c.roles.observer.final_effort = e.target.value; })}>
        {[...new Set([cfg.roles.observer.final_effort, ...efforts(r.provider, r.model)])].map((m) => <option key={m}>{m}</option>)}</select></>}
    </div>;
  };
  return <div>
    <h1>Configure discussion</h1>
    <div className="card"><small className="muted">Brief</small><Markdown text={snap.brief.original_prompt ? '> ' + snap.brief.original_prompt.split('\n').join('\n> ') : '_File-only brief_'} />
      {snap.brief.attachments.length > 0 && <small className="muted">{snap.brief.attachments.length} file(s): {snap.brief.attachments.map((a) => a.name).join(', ')}</small>}</div>
    <div className="profiles" role="group" aria-label="Preset">{['quick', 'balanced', 'deep'].map((p) => <button key={p} aria-pressed={preset === p} onClick={() => loadPreset(p).catch(setErr)}>{p[0]!.toUpperCase() + p.slice(1)}</button>)}
      {preset === 'custom' && <span className="chip">custom</span>}</div>
    <p className="muted">{cfg.max_rounds} rounds max · {min(cfg.max_active_ms)} min active time (incl. {min(cfg.final_reserve_ms)} min reserved for the final report) · {cfg.mode} · observer {cfg.observer_interval === 'final' ? 'at the end' : `every ${cfg.observer_interval} round(s)`}</p>
    {!reviewAvailable && <div className="banner">In this version the final report is a <strong>direct synthesis by the Observer, not reviewed</strong> by the two agents.</div>}
    {reviewAvailable && <label className="row"><input type="checkbox" style={{ width: 'auto' }} checked={cfg.final_review} onChange={(e) => set((c) => { c.final_review = e.target.checked; })} />
      <span>Independent final review by Analyst and Explorer, then one Observer revision (reserves 4 final turns). Off: direct synthesis, labelled “not reviewed”.</span></label>}
    <details><summary>Advanced settings</summary>
      <div className="grid3">
        <div><label htmlFor="mode">Mode</label><select id="mode" value={cfg.mode} onChange={(e) => set((c) => { c.mode = e.target.value as SessionConfig['mode']; })}><option value="adaptive">Adaptive (stop when both recommend)</option><option value="fixed">Fixed rounds</option><option value="manual">Manual (authorize each turn)</option></select></div>
        <div><label htmlFor="init">First round</label><select id="init" value={cfg.initial_mode} onChange={(e) => set((c) => { c.initial_mode = e.target.value as SessionConfig['initial_mode']; })}><option value="independent">Independent, in parallel</option><option value="sequential">Sequential</option></select></div>
        <div><label htmlFor="obs">Observer updates</label><select id="obs" value={String(cfg.observer_interval)} onChange={(e) => set((c) => { c.observer_interval = (e.target.value === 'final' ? 'final' : Number(e.target.value)) as SessionConfig['observer_interval']; })}>
          {['1', '2', '3', '5'].map((x) => <option key={x} value={x}>every {x} round(s)</option>)}<option value="final">final only</option></select></div>
        <div><label htmlFor="rounds">Max rounds</label><input id="rounds" type="number" min={1} max={30} value={cfg.max_rounds} onChange={(e) => set((c) => { c.max_rounds = Number(e.target.value); })} /></div>
        <div><label htmlFor="time">Active time (min)</label><input id="time" type="number" min={1} value={min(cfg.max_active_ms)} onChange={(e) => set((c) => { c.max_active_ms = Number(e.target.value) * 60_000; })} /></div>
        <div><label htmlFor="reserve">Final reserve (min)</label><input id="reserve" type="number" min={0} value={min(cfg.final_reserve_ms)} onChange={(e) => set((c) => { c.final_reserve_ms = Number(e.target.value) * 60_000; })} /></div>
      </div>
      <fieldset><legend>Tools (enforced by the runner, not by prompts)</legend><div className="row">{(['web', 'read_inputs', 'python', 'write_artifacts'] as const).map((t) => <label key={t} className="row" style={{ fontWeight: 400 }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={cfg.tools[t]} onChange={(e) => set((c) => { c.tools[t] = e.target.checked; })} />{{ web: 'Web research (approved public endpoints)', read_inputs: 'Read attached files', python: 'Python calculations', write_artifacts: 'Write result files' }[t]}</label>)}</div></fieldset>
      <Role role="analyst" /><Role role="explorer" /><Role role="observer" />
    </details>
    {errors.length > 0 && <div className="notice error" role="alert"><strong>Cannot start yet:</strong><ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
      <a {...linkProps('/setup')}>Open setup to verify models</a></div>}
    <ErrorNotice error={err} />
    <div className="row end"><button onClick={() => save().catch(setErr)}>Save</button><button className="primary" disabled={busy} onClick={start}>{busy ? 'Starting…' : 'Start discussion'}</button></div>
  </div>;
}
