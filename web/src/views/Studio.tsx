// Discovery Studio (UJ-03/UJ-04, F-073, F-001..004): free prompt and/or files, optional profile and brief details.
import { useRef, useState } from 'react';
import { api, get, type Discussion, type Brief } from '../api.ts';
import { navigate, linkProps } from '../router.ts';
import { ErrorNotice, useLoad, fmtBytes, STATE_LABEL } from '../ui.tsx';
import { Icon, RoleMark } from '../icons.tsx';
import { t, isDe, fmtDate } from '../i18n.ts';

export const PROFILES: Array<[string, string]> = [['auto', 'Auto'], ['research', 'Research'], ['mathematics', 'Mathematics'], ['creativity', 'Creativity'], ['innovation', 'Innovation'], ['critical_review', 'Critical review'], ['free_exploration', 'Free exploration']];
const ACCEPT = '.pdf,.md,.markdown,.txt,.csv,.tsv,.xlsx,.docx,.json,.jsonl,.py,.js,.ts,.tsx,.jsx,.java,.c,.h,.cpp,.hpp,.cs,.go,.rs,.rb,.php,.swift,.kt,.r,.jl,.m,.sh,.sql,.html,.css,.xml,.yaml,.yml,.toml,.tex,.bib,.ipynb,.png,.jpg,.jpeg,.gif,.webp';

export function Studio() {
  const [prompt, setPrompt] = useState(''); const [files, setFiles] = useState<File[]>([]); const [profile, setProfile] = useState('auto');
  const [objective, setObjective] = useState(''); const [language, setLanguage] = useState(''); const [constraints, setConstraints] = useState('');
  const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false); const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const recent = useLoad(() => get<{ discussions: Discussion[] }>('/api/discussions'), []);
  const setup = useLoad(() => get<{ preferences: { setup_completed: boolean } }>('/api/preferences'), []);
  const add = (list: FileList | null) => { if (list) setFiles((f) => [...f, ...Array.from(list)].slice(0, 10)); };
  const canSubmit = (prompt.trim().length > 0 || files.length > 0) && !busy;
  const submit = async () => {
    setBusy(true); setErr(undefined);
    try {
      const fd = new FormData();
      fd.append('prompt', prompt); fd.append('profile', profile);
      if (objective.trim()) fd.append('objective', objective); if (language) fd.append('language', language); if (constraints.trim()) fd.append('constraints', constraints);
      for (const f of files) fd.append('files', f, f.name);
      const r = await api<{ discussion: Discussion; brief: Brief }>('POST', '/api/discussions', fd);
      navigate(`/d/${r.discussion.id}/config`);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return <div className="studio">
    {setup.data && !setup.data.preferences.setup_completed && <div className="banner">{isDe() ? <>Schließe zuerst die <a {...linkProps('/setup')}>Einrichtung</a> ab: Umgebung prüfen, die gewünschten Anmeldewege verbinden und deine Standards speichern.</>
      : <>Finish <a {...linkProps('/setup')}>setup</a> first: check the environment, connect the sign-in methods you want to use and save your defaults.</>}</div>}
    <div className="studio-hero">
      <div className="trio" aria-hidden="true"><RoleMark role="analyst" size={30} /><RoleMark role="explorer" size={30} /><RoleMark role="observer" size={30} /></div>
      <h1>{t('What do you want to explore?')}</h1>
      <p className="lead">{t('Two agents work on your question independently, then debate it. A third keeps a living notebook and writes the report.')}</p>
    </div>
    <form onSubmit={(e) => { e.preventDefault(); if (canSubmit) void submit(); }}>
      <div className={`prompt-box ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        <label htmlFor="prompt" className="sr-only">{t('Your question or task')}</label>
        <textarea id="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={t('Ask a question, describe a problem, or drop files here…')} rows={5}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSubmit) void submit(); }} />
        <div className="prompt-tools">
          <button type="button" className="ghost" onClick={() => input.current?.click()} title={t('PDF, Markdown, text, CSV, XLSX, DOCX, JSON, code, images · max 25 MB each, 10 files')}><Icon name="attach" />{t('Attach files')}</button>
          <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
          {files.length > 0 && <ul className="row" aria-label={t('Attached files')} style={{ listStyle: 'none', padding: 0, margin: 0, gap: 6 }}>{files.map((f, i) => <li key={i} className="file-pill"><Icon name="file" size={14} /><span>{f.name}</span><small className="muted">{fmtBytes(f.size)}</small>
            <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={t('Remove {name}', { name: f.name })}><Icon name="x" size={14} /></button></li>)}</ul>}
          <span className="spacer" />
          <small className="muted hide-narrow">{t('Ctrl + Enter')}</small>
          <button className="primary" disabled={!canSubmit}>{busy ? t('Creating…') : t('Continue to configuration')}<Icon name="send" size={16} /></button>
        </div>
      </div>
      <div className="row" style={{ marginTop: 16, alignItems: 'flex-start' }}>
        <span className="eyebrow" style={{ paddingTop: 7, marginRight: 4 }} id="prof-l">{t('Profile')}</span>
        <div className="profiles" role="group" aria-labelledby="prof-l">{PROFILES.map(([k, l]) => <button type="button" key={k} aria-pressed={profile === k} onClick={() => setProfile(k)}>{t(l)}</button>)}</div>
      </div>
      <details style={{ marginTop: 16 }}><summary>{t('Objective, output language, constraints')}</summary>
        <label htmlFor="obj">{t('Objective')}</label><textarea id="obj" rows={2} style={{ minHeight: 64 }} value={objective} onChange={(e) => setObjective(e.target.value)} />
        <div className="grid2"><div><label htmlFor="lang">{t('Output language')}</label><select id="lang" value={language} onChange={(e) => setLanguage(e.target.value)}>
          <option value="">{t('Default (from settings)')}</option><option value="de">{t('German')}</option><option value="en">{t('English')}</option></select></div></div>
        <label htmlFor="con">{t('Constraints')}</label><textarea id="con" rows={2} style={{ minHeight: 64 }} value={constraints} onChange={(e) => setConstraints(e.target.value)} />
      </details>
      <ErrorNotice error={err} />
    </form>
    {(recent.data?.discussions.length ?? 0) > 0 && <><h2>{t('Continue where you left off')}</h2>
      <div className="recent-grid">{recent.data!.discussions.slice(0, 6).map((d) => <a key={d.id} className="dcard" {...linkProps(`/d/${d.id}`)}>
        <span className="t">{d.title || t('Untitled')}</span>
        <small className="muted">{STATE_LABEL[d.state] ?? d.state} · {fmtDate(d.updated_at, { day: 'numeric', month: 'short' })}</small></a>)}</div></>}
  </div>;
}
