// Report reader (F-045/046/047..051/053..057): safe rendered Markdown with math, explicit review status, structured
// review findings with dispositions, immutable versions, owner-requested revisions, document and package exports.
import { useEffect, useState } from 'react';
import { get, post, idempotencyKey } from '../api.ts';
import { linkProps } from '../router.ts';
import { ErrorNotice, Loading, Markdown, useLoad, ROLE_LABEL } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { UsageSummary, type DiscussionUsage } from './Usage.tsx';
import { t, tmap, fmtDateTime } from '../i18n.ts';

interface Report { id: string; version: number; status: string; status_label: string; watermark: number; draft_hash: string; markdown: string; summary: string; created_at: string; reason: string | null;
  meta: { title?: string; limitations?: string[]; unresolved_questions?: string[]; refs?: Array<{ kind: string; id: string }>; incomplete_turns?: Array<{ role: string; round: number; status: string }>;
    reviewed_draft_hash?: string; reviewers?: string[]; final_stage?: string; parent_version?: number } }
interface Finding { id: string; reviewer: string; severity: string; code: string; description: string; recommendation: string; disposition: string | null; disposition_reason: string | null; report_id: string; disposition_report_id: string | null }

const NOTE: Record<string, string> = tmap({
  direct_not_reviewed: 'Written by the Observer from the original records without independent review by the debating agents. Statements are not validated by this label.',
  draft: 'Draft written for independent review. It has not been reviewed (or the reviews could not be completed).',
  partially_reviewed: 'Only one of the two independent reviews was available; the Observer revised the draft once against it.',
  reviewed: 'Analyst and Explorer reviewed the same draft independently; the Observer revised it once and disposed every finding below. Review is not proof of correctness.',
  revised_after_review: 'This version was revised by your request after the review; the revision itself was not reviewed again.',
});
const PKG = ['transcript', 'notebook', 'sources', 'reviews', 'artifacts', 'inputs'] as const;
const PKG_LABEL: Record<string, string> = tmap({ transcript: 'transcript', notebook: 'notebook', sources: 'sources', reviews: 'reviews', artifacts: 'artifacts', inputs: 'inputs' });

export function ReportView({ id, version }: { id: string; version: number }) {
  const r = useLoad(() => get<{ report: Report; usage: DiscussionUsage }>(`/api/discussions/${id}/reports/${version}`), [id, version]);
  const list = useLoad(() => get<{ reports: Array<{ version: number; status_label: string; reason: string | null }> }>(`/api/discussions/${id}/reports`), [id]);
  const fin = useLoad(() => get<{ findings: Finding[] }>(`/api/discussions/${id}/reviews`), [id]);
  const snap = useLoad(() => get<{ discussion: { state: string } }>(`/api/discussions/${id}`), [id]);
  const formats = useLoad(() => get<{ formats: string[] }>(`/api/export-formats`).catch(() => ({ formats: ['md', 'json'] })), []);
  const [view, setView] = useState<'summary' | 'full'>('full'); const [reading, setReading] = useState(false);
  useEffect(() => { document.body.classList.toggle('reading', reading); return () => document.body.classList.remove('reading'); }, [reading]); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  const [pkg, setPkg] = useState<Record<string, boolean>>({ transcript: true, notebook: true, sources: true, reviews: true, artifacts: false, inputs: false });
  const [reason, setReason] = useState(''); const [instr, setInstr] = useState(''); const [queued, setQueued] = useState(false);
  if (r.error) return <ErrorNotice error={r.error} />;
  if (!r.data) return <Loading />;
  const rep = r.data.report;
  const findings = (fin.data?.findings ?? []).filter((f) => f.report_id === rep.id || f.disposition_report_id === rep.id);
  const exp = async (format: string) => {
    setBusy(true); setErr(undefined);
    try { const e = await post<{ export: { id: string } }>(`/api/discussions/${id}/exports`, { format, report_version: rep.version, ...(format === 'zip' ? { include: pkg } : {}) }); window.location.href = `/api/discussions/${id}/exports/${e.export.id}/download`; }
    catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const revise = async () => {
    setErr(undefined);
    try { await post(`/api/discussions/${id}/reports/${rep.version}/revise`, { reason, instructions: instr, idempotency_key: idempotencyKey() }); setQueued(true); setReason(''); setInstr(''); }
    catch (x) { setErr(x); }
  };
  const statusCls = rep.status === 'reviewed' ? 'ok' : rep.status === 'direct_not_reviewed' || rep.status === 'draft' ? 'warn' : '';
  return <div className="report-shell"><div className="report">
    <div className="row between hide-reading"><a className="backlink" {...linkProps(`/d/${id}`)}><Icon name="back" size={14} />{t('Workspace')}</a></div>
    <div className="eyebrow">{t('Final report · version {v}', { v: rep.version })}</div>
    <h1 style={{ marginTop: 6 }}>{rep.meta.title ?? t('Report')}</h1>
    <div className="report-meta"><span className={`chip ${statusCls}`}>{t(rep.status_label)}</span><span>{fmtDateTime(rep.created_at)}</span><span>{t('covers events through #{n}', { n: rep.watermark })}</span></div>
    {NOTE[rep.status] && <p className="muted" role="note" style={{ fontSize: 14, marginTop: 0 }}>{NOTE[rep.status]}{rep.reason && <> {t('Reason for this version:')} {rep.reason}</>}</p>}
    {rep.meta.incomplete_turns && rep.meta.incomplete_turns.length > 0 && <div className="notice warn">{t('Incomplete work included:')} {rep.meta.incomplete_turns.map((x) => t('{role} round {round} ({status})', { role: ROLE_LABEL[x.role] ?? x.role, round: x.round, status: t(x.status) })).join(', ')}</div>}
    <div className="report-tools">
      <div className="seg" role="tablist" aria-label={t('Report view')}><button role="tab" aria-selected={view === 'full'} onClick={() => setView('full')}>{t('Full report')}</button><button role="tab" aria-selected={view === 'summary'} onClick={() => setView('summary')}>{t('Summary')}</button></div>
      <div className="row">
        {list.data && list.data.reports.length > 1 && <div className="row hide-reading" style={{ gap: 4 }}><small className="muted">{t('Versions')}</small>{list.data.reports.map((x) => x.version === rep.version ? <span key={x.version} className="chip" aria-current="page">v{x.version}</span> : <a key={x.version} className="chip" title={t(x.status_label)} {...linkProps(`/d/${id}/reports/${x.version}`)}>v{x.version}</a>)}</div>}
        <button className="ghost" aria-pressed={reading} onClick={() => setReading(!reading)}><Icon name="reading" size={16} />{reading ? t('Exit reading mode') : t('Reading mode')}</button></div>
    </div>
    {view === 'summary' ? <Markdown text={rep.summary} /> : <Markdown text={rep.markdown} />}
    {(rep.meta.limitations?.length ?? 0) > 0 && <><h2>{t('Limitations')}</h2><ul>{rep.meta.limitations!.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
    {(rep.meta.unresolved_questions?.length ?? 0) > 0 && <><h2>{t('Unresolved questions')}</h2><ul>{rep.meta.unresolved_questions!.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
    {findings.length > 0 && <><h2>{t('Independent review findings')}</h2>
      <table className="table"><thead><tr><th>{t('ID')}</th><th>{t('Reviewer')}</th><th>{t('Severity')}</th><th>{t('Finding')}</th><th>{t('Disposition')}</th></tr></thead><tbody>
        {findings.map((f) => <tr key={f.id}><td>{f.id}</td><td>{ROLE_LABEL[f.reviewer] ?? f.reviewer}</td><td><span className={`chip ${['critical', 'high'].includes(f.severity) ? 'fail' : ''}`}>{t(f.severity)}</span></td>
          <td><strong>{f.code}</strong>: {f.description}<br /><small className="muted">{t('Recommendation:')} {f.recommendation}</small></td>
          <td>{f.disposition ? <><span className="chip">{t(f.disposition.replace(/_/g, ' '))}</span><br /><small>{f.disposition_reason}</small></> : <span className="chip warn">{t('pending')}</span>}</td></tr>)}</tbody></table></>}
    <div className="hide-reading"><UsageSummary u={r.data.usage} title={t('Usage for this version')} /><h2>{t('Export')}</h2>
    <div className="row">{(formats.data?.formats ?? ['md', 'json']).filter((f) => f !== 'zip').map((f) => <button key={f} disabled={busy} onClick={() => exp(f)}>{f.toUpperCase()}</button>)}</div>
    {formats.data?.formats.includes('zip') && <fieldset className="card"><legend>{t('Research package (ZIP with SHA-256 manifest)')}</legend>
      <div className="row">{PKG.map((k) => <label key={k} className="check"><input type="checkbox" checked={!!pkg[k]} onChange={(e) => setPkg({ ...pkg, [k]: e.target.checked })} />{PKG_LABEL[k]}</label>)}</div>
      <button disabled={busy} onClick={() => exp('zip')}>{t('Download package')}</button></fieldset>}
    <small className="muted">{t('PDF and DOCX show formulas as LaTeX source (stated in the document). SHA-256 of report text:')} <code>{rep.draft_hash}</code></small>
    {snap.data?.discussion.state === 'COMPLETED' && <details className="card"><summary>{t('Request a targeted revision')}</summary>
      <p className="muted"><small>{t('The Observer revises this version once; a new immutable version is stored with your reason. No new debate is started; earlier versions stay.')}</small></p>
      <label htmlFor="rr">{t('Reason')}</label><input id="rr" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      <label htmlFor="ri">{t('What should change?')}</label><textarea id="ri" rows={3} value={instr} onChange={(e) => setInstr(e.target.value)} />
      <div className="row end">{queued && <span className="chip ok" role="status">{t('Queued — the new version appears in the version list')}</span>}<button disabled={!reason.trim() || !instr.trim()} onClick={revise}>{t('Request revision')}</button></div></details>}
    </div><ErrorNotice error={err} />
  </div></div>;
}
