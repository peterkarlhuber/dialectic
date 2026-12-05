// Discovery Studio (UJ-03/UJ-04, F-073, F-001..004): free prompt and/or files, optional profile and brief details.
import { useRef, useState } from 'react';
import { api, get, type Discussion, type Brief } from '../api.ts';
import { navigate, linkProps } from '../router.ts';
import { ErrorNotice, useLoad, fmtBytes, STATE_LABEL } from '../ui.tsx';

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
  return <div>
    {setup.data && !setup.data.preferences.setup_completed && <div className="banner">Finish <a {...linkProps('/setup')}>setup</a> first: check the environment, import the security clearance and save defaults.</div>}
    <h1>What do you want to explore?</h1>
    <form onSubmit={(e) => { e.preventDefault(); if (canSubmit) void submit(); }}>
      <label htmlFor="prompt" className="sr-only">Your question or task</label>
      <textarea id="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Ask a question, describe a problem, or just attach files…" rows={6}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSubmit) void submit(); }} />
      <div className={`dropzone ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        <button type="button" onClick={() => input.current?.click()}>Attach files</button> <small>or drop them here · PDF, Markdown, text, CSV, XLSX, DOCX, JSON, code, images · max 25 MB each, 10 files</small>
        <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      </div>
      {files.length > 0 && <ul className="plain" aria-label="Attached files">{files.map((f, i) => <li key={i} className="row"><span>{f.name}</span><small className="muted">{fmtBytes(f.size)}</small>
        <button type="button" className="link" onClick={() => setFiles(files.filter((_, j) => j !== i))}>remove<span className="sr-only"> {f.name}</span></button></li>)}</ul>}
      <div className="profiles" role="group" aria-label="Topic profile" style={{ marginTop: 12 }}>
        {PROFILES.map(([k, l]) => <button type="button" key={k} aria-pressed={profile === k} onClick={() => setProfile(k)}>{l}</button>)}</div>
      <details style={{ marginTop: 12 }}><summary>Optional: objective, output language, constraints</summary>
        <label htmlFor="obj">Objective</label><textarea id="obj" rows={2} value={objective} onChange={(e) => setObjective(e.target.value)} />
        <div className="grid2"><div><label htmlFor="lang">Output language</label><select id="lang" value={language} onChange={(e) => setLanguage(e.target.value)}>
          <option value="">Default (from settings)</option><option value="de">German</option><option value="en">English</option></select></div></div>
        <label htmlFor="con">Constraints</label><textarea id="con" rows={2} value={constraints} onChange={(e) => setConstraints(e.target.value)} />
      </details>
      <ErrorNotice error={err} />
      <div className="row end"><button className="primary" disabled={!canSubmit}>{busy ? 'Creating…' : 'Continue to configuration'}</button></div>
      {!prompt.trim() && !files.length && <small className="muted">Enter text or attach at least one file.</small>}
    </form>
    <h2>Recent discussions</h2>
    {recent.data && !recent.data.discussions.length && <p className="muted">Nothing yet — your discussions will appear here.</p>}
    <ul className="plain">{recent.data?.discussions.slice(0, 6).map((d) => <li key={d.id}><a {...linkProps(`/d/${d.id}`)}>{d.title || 'Untitled'}</a> <small className="muted">· {STATE_LABEL[d.state] ?? d.state} · {new Date(d.updated_at).toLocaleString()}</small></li>)}</ul>
  </div>;
}
