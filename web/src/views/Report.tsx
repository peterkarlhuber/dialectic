// Report reader (F-045/046/051/055, F-030 exports): safe rendered Markdown with math, review status label.
import { useState } from 'react';
import { get, post } from '../api.ts';
import { linkProps } from '../router.ts';
import { ErrorNotice, Loading, Markdown, useLoad } from '../ui.tsx';

interface Report { id: string; version: number; status: string; status_label: string; watermark: number; draft_hash: string; markdown: string; summary: string; created_at: string;
  meta: { title?: string; limitations?: string[]; unresolved_questions?: string[]; refs?: Array<{ kind: string; id: string }>; incomplete_turns?: Array<{ role: string; round: number; status: string }> } }

export function ReportView({ id, version }: { id: string; version: number }) {
  const r = useLoad(() => get<{ report: Report }>(`/api/discussions/${id}/reports/${version}`), [id, version]);
  const list = useLoad(() => get<{ reports: Array<{ version: number; status_label: string }> }>(`/api/discussions/${id}/reports`), [id]);
  const formats = useLoad(() => get<{ formats: string[] }>(`/api/export-formats`).catch(() => ({ formats: ['md', 'json'] })), []);
  const [view, setView] = useState<'summary' | 'full'>('summary'); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  if (r.error) return <ErrorNotice error={r.error} />;
  if (!r.data) return <Loading />;
  const rep = r.data.report;
  const exp = async (format: string) => {
    setBusy(true); setErr(undefined);
    try { const e = await post<{ export: { id: string } }>(`/api/discussions/${id}/exports`, { format, report_version: rep.version }); window.location.href = `/api/discussions/${id}/exports/${e.export.id}/download`; }
    catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return <div className="report">
    <a {...linkProps(`/d/${id}`)}>← Workspace</a>
    <h1>{rep.meta.title ?? 'Report'}</h1>
    <div className="banner" role="note"><strong>{rep.status_label}</strong> · version {rep.version} · {new Date(rep.created_at).toLocaleString()} · covers events through #{rep.watermark}
      {rep.status === 'direct_not_reviewed' && <div><small>Written by the Observer from the original records without independent review by the debating agents. Statements are not validated by this label.</small></div>}</div>
    {list.data && list.data.reports.length > 1 && <div className="row"><small>Other versions:</small>{list.data.reports.filter((x) => x.version !== rep.version).map((x) => <a key={x.version} {...linkProps(`/d/${id}/reports/${x.version}`)}>v{x.version}</a>)}</div>}
    {rep.meta.incomplete_turns && rep.meta.incomplete_turns.length > 0 && <div className="notice warn">Incomplete work included: {rep.meta.incomplete_turns.map((t) => `${t.role} round ${t.round} (${t.status})`).join(', ')}</div>}
    <div className="tabs" style={{ display: 'flex' }} role="tablist"><button role="tab" aria-selected={view === 'summary'} onClick={() => setView('summary')}>Summary</button><button role="tab" aria-selected={view === 'full'} onClick={() => setView('full')}>Full report</button></div>
    {view === 'summary' ? <Markdown text={rep.summary} /> : <Markdown text={rep.markdown} />}
    {(rep.meta.limitations?.length ?? 0) > 0 && <><h2>Limitations</h2><ul>{rep.meta.limitations!.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
    {(rep.meta.unresolved_questions?.length ?? 0) > 0 && <><h2>Unresolved questions</h2><ul>{rep.meta.unresolved_questions!.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
    <h2>Export</h2>
    <div className="row">{(formats.data?.formats ?? ['md', 'json']).map((f) => <button key={f} disabled={busy} onClick={() => exp(f)}>{f.toUpperCase()}</button>)}</div>
    <small className="muted">SHA-256 of report text: <code>{rep.draft_hash}</code></small>
    <ErrorNotice error={err} />
  </div>;
}
