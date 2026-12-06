// Configuration (UJ-05, F-005, F-016): presets, modes, limits, roles, tools, observer cadence, final reserve.
import { useEffect, useState } from 'react';
import { get, put, post, patch, type Snapshot, type SessionConfig } from '../api.ts';
import { navigate, linkProps } from '../router.ts';
import { ErrorNotice, Loading, Markdown } from '../ui.tsx';
import { AgentCard, BillingSummary, useAgentMeta, type AgentRole, type AgentValue } from './Agents.tsx';
import { Icon } from '../icons.tsx';
import { t, isDe, tmap } from '../i18n.ts';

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
  if (snap.discussion.state !== 'DRAFT') return <div><h1>{t('Configuration')}</h1><p>{t('This discussion has started; change limits from the workspace.')}</p><a {...linkProps(`/d/${id}`)}>{t('Open workspace')}</a></div>;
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
  const PRESET_NOTE: Record<string, string> = tmap({ quick: 'A short exchange for a first orientation.', balanced: 'Enough rounds for a real debate and a reviewed report.', deep: 'Long, thorough research with more time per turn.' });
  return <div>
    <div className="page-head"><div><div className="eyebrow">{t('New discussion · step 2 of 2')}</div><h1>{t('Configure discussion')}</h1></div></div>
    <blockquote className="brief-quote"><Markdown text={snap.brief.original_prompt || `_${t('File-only brief')}_`} />
      {snap.brief.attachments.length > 0 && <small className="muted"><Icon name="attach" size={14} /> {snap.brief.attachments.map((a) => a.name).join(', ')}</small>}</blockquote>

    <h2>{t('Depth')}</h2>
    <div className="row" style={{ alignItems: 'center', gap: 12 }}>
      <div className="seg" role="group" aria-label={t('Preset')}>{(['quick', 'balanced', 'deep'] as const).map((p) => <button key={p} aria-pressed={preset === p} onClick={() => loadPreset(p).catch(setErr)}>{{ quick: t('Quick'), balanced: t('Balanced'), deep: t('Deep') }[p]}</button>)}</div>
      {preset === 'custom' ? <span className="chip">{t('custom')}</span> : <small className="muted">{PRESET_NOTE[preset]}</small>}</div>
    <div className="summary" style={{ marginTop: 12 }}>
      <div><b>{cfg.max_rounds}</b><span>{t('rounds at most')}</span></div>
      <div><b>{min(cfg.max_active_ms)} min</b><span>{t('active time, {n} min kept for the report', { n: min(cfg.final_reserve_ms) })}</span></div>
      <div><b>{{ adaptive: t('Adaptive'), fixed: t('Fixed'), manual: t('Manual') }[cfg.mode]}</b><span>{cfg.mode === 'adaptive' ? t('stops when both agents agree') : cfg.mode === 'manual' ? t('you authorize each turn') : t('runs all rounds')}</span></div>
      <div><b>{cfg.observer_interval === 'final' ? t('At the end') : cfg.observer_interval === 1 ? t('Every round') : t('Every {n} rounds', { n: cfg.observer_interval })}</b><span>{t('notebook updates, in parallel')}</span></div>
    </div>

    <div className="row between" style={{ marginTop: 32 }}><h2 style={{ margin: 0 }}>{t('Agents')}</h2>
      <div className="row"><button className="ghost" onClick={swap} title={t('Exchange provider, sign-in, model and effort of Analyst and Explorer')}><Icon name="swap" />{t('Swap Analyst ↔ Explorer')}</button>
        <button className="ghost" onClick={saveDefaults}>{defSaved ? <><Icon name="check" />{t('Saved as defaults')}</> : t('Save as my defaults')}</button></div></div>
    <p className="muted" style={{ marginTop: 6 }}>{t('Each role chooses its own provider, sign-in, model and effort — both debaters may even use the same provider; they always keep separate sessions and workspaces. Model and effort go unchanged to the official CLI.')}</p>
    <div className="agents">{(['analyst', 'explorer', 'observer'] as const).map((r) => <AgentCard key={r} role={r} value={roleVal(r)} onChange={setRole(r)} meta={meta} />)}</div>
    <BillingSummary roles={{ analyst: roleVal('analyst'), explorer: roleVal('explorer'), observer: roleVal('observer') }} />

    {!reviewAvailable && <div className="banner">{isDe() ? <>In dieser Version ist der Abschlussbericht eine <strong>direkte Synthese des Observers, nicht geprüft</strong> von den beiden Agenten.</> : <>In this version the final report is a <strong>direct synthesis by the Observer, not reviewed</strong> by the two agents.</>}</div>}
    {reviewAvailable && <label className="check" style={{ marginTop: 16 }}><input type="checkbox" checked={cfg.final_review} onChange={(e) => set((c) => { c.final_review = e.target.checked; })} />
      <span>{t('Independent final review by Analyst and Explorer, then one Observer revision (reserves 4 final turns). Off: direct synthesis, labelled “not reviewed”.')}</span></label>}
    <details style={{ marginTop: 24 }}><summary>{t('Advanced settings')}</summary>
      <div className="grid3">
        <div><label htmlFor="mode">{t('Mode')}</label><select id="mode" value={cfg.mode} onChange={(e) => set((c) => { c.mode = e.target.value as SessionConfig['mode']; })}><option value="adaptive">{t('Adaptive (stop when both recommend)')}</option><option value="fixed">{t('Fixed rounds')}</option><option value="manual">{t('Manual (authorize each turn)')}</option></select></div>
        <div><label htmlFor="init">{t('First round')}</label><select id="init" value={cfg.initial_mode} onChange={(e) => set((c) => { c.initial_mode = e.target.value as SessionConfig['initial_mode']; })}><option value="independent">{t('Independent, in parallel')}</option><option value="sequential">{t('Sequential')}</option></select></div>
        <div><label htmlFor="obs">{t('Observer updates')}</label><select id="obs" value={String(cfg.observer_interval)} onChange={(e) => set((c) => { c.observer_interval = (e.target.value === 'final' ? 'final' : Number(e.target.value)) as SessionConfig['observer_interval']; })}>
          {['1', '2', '3', '5'].map((x) => <option key={x} value={x}>{x === '1' ? t('every round') : t('every {n} rounds', { n: x })}</option>)}<option value="final">{t('final only')}</option></select></div>
        <div><label htmlFor="rounds">{t('Max rounds')}</label><input id="rounds" type="number" min={1} max={30} value={cfg.max_rounds} onChange={(e) => set((c) => { c.max_rounds = Number(e.target.value); })} /></div>
        <div><label htmlFor="time">{t('Active time (min)')}</label><input id="time" type="number" min={1} value={min(cfg.max_active_ms)} onChange={(e) => set((c) => { c.max_active_ms = Number(e.target.value) * 60_000; })} /></div>
        <div><label htmlFor="reserve">{t('Final reserve (min)')}</label><input id="reserve" type="number" min={0} value={min(cfg.final_reserve_ms)} onChange={(e) => set((c) => { c.final_reserve_ms = Number(e.target.value) * 60_000; })} /></div>
      </div>
      <fieldset><legend>{t('Tools')} <small className="muted" style={{ fontWeight: 400 }}>· {t('enforced by the runner, not by prompts')}</small></legend>{(['web', 'read_inputs', 'python', 'write_artifacts'] as const).map((k) => <label key={k} className="check">
        <input type="checkbox" checked={cfg.tools[k]} onChange={(e) => set((c) => { c.tools[k] = e.target.checked; })} />{{ web: t('Web research (approved public endpoints)'), read_inputs: t('Read attached files'), python: t('Python calculations'), write_artifacts: t('Write result files') }[k]}</label>)}</fieldset>
    </details>
    {errors.length > 0 && <div className="notice error" role="alert"><strong>{t('Cannot start yet:')}</strong><ul style={{ margin: '6px 0' }}>{errors.map((e, i) => <li key={i}>{t(e)}</li>)}</ul>
      <a {...linkProps('/settings#connections')}>{t('Provider connections')}</a> · <a {...linkProps('/setup')}>{t('Setup')}</a></div>}
    <ErrorNotice error={err} />
    <div className="actionbar"><button onClick={() => save().catch(setErr)}>{t('Save draft')}</button><button className="primary" disabled={busy} onClick={start}><Icon name="play" size={16} />{busy ? t('Starting…') : t('Start discussion')}</button></div>
  </div>;
}
