// Connected Discovery actions in the workspace (F-061..F-067): archive/restore, controlled deletion with preview,
// reopen with explicit limits, and branching with a reviewed context snapshot before launch.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, get, post, del, patch, type Discussion, type Turn } from '../api.ts';
import { linkProps, navigate } from '../router.ts';
import { ErrorNotice, Loading, Markdown, ROLE_LABEL } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { t } from '../i18n.ts';

function Modal({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null); const prev = useRef<Element | null>(null);
  useEffect(() => { const d = ref.current; if (!d) return;
    if (open && !d.open) { prev.current = document.activeElement; d.showModal(); }
    if (!open && d.open) { d.close(); (prev.current as HTMLElement | null)?.focus?.(); } }, [open]);
  return <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label={title} style={{ maxWidth: 'min(760px, 94vw)' }}><h2>{title}</h2>{open && children}</dialog>;
}

export type BranchOrigin = { type: 'discussion' } | { type: 'item'; id: string; revision?: number; label?: string } | { type: 'message'; id: string; label?: string };
interface Preview { snapshot: { items: Array<{ id: string; title: string }>; messages: Array<{ id: string; role: string; round: number }>; attachments: Array<{ id: string; name: string }>; report: { version: number } | null }; markdown: string; context_sha256: string }
interface NbItem { id: string; title: string; type: string }

export function BranchDialog({ id, origin, turns, onClose }: { id: string; origin: BranchOrigin | null; turns: Turn[]; onClose: () => void }) {
  const [preset, setPreset] = useState<'minimal' | 'relevant' | 'complete' | 'custom'>('relevant');
  const [title, setTitle] = useState(''); const [prompt, setPrompt] = useState('');
  const [sel, setSel] = useState<{ item_ids: string[]; turn_ids: string[]; attachment_ids: string[]; report: boolean }>({ item_ids: [], turn_ids: [], attachment_ids: [], report: false });
  const [pv, setPv] = useState<Preview | null>(null); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<NbItem[]>([]); const [atts, setAtts] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => { if (!origin) return; setPv(null); setErr(undefined);
    get<{ notebook: { items: NbItem[] } }>(`/api/discussions/${id}/notebook`).then((r) => setItems(r.notebook.items), () => {});
    get<{ brief: { attachments: Array<{ id: string; name: string }> } }>(`/api/discussions/${id}/brief`).then((r) => setAtts(r.brief.attachments), () => {}); }, [origin, id]);
  if (!origin) return <Modal open={false} title="" onClose={onClose}>{null}</Modal>;
  const body = () => ({ origin: origin.type === 'discussion' ? { type: 'discussion' } : origin.type === 'item' ? { type: 'item', id: origin.id, ...(origin.revision ? { revision: origin.revision } : {}) } : { type: 'message', id: origin.id },
    context: preset, ...(preset === 'custom' ? { include: sel } : {}), ...(title.trim() ? { title: title.trim() } : {}), ...(prompt.trim() ? { prompt: prompt.trim() } : {}) });
  const preview = () => { setBusy(true); setErr(undefined); post<Preview>(`/api/discussions/${id}/branches/preview`, body()).then(setPv, setErr).finally(() => setBusy(false)); };
  const create = () => { setBusy(true); setErr(undefined); post<{ discussion: Discussion }>(`/api/discussions/${id}/branches`, { ...body(), ...(pv ? { expected_context_sha256: pv.context_sha256 } : {}) }).then((r) => { onClose(); navigate(`/d/${r.discussion.id}/config`); },
    // The parent changed since the preview: show the error and load the new context for another review.
    (e) => { setErr(e); if (e instanceof ApiError && e.code === 'context_changed') post<Preview>(`/api/discussions/${id}/branches/preview`, body()).then(setPv, () => setPv(null)); }).finally(() => setBusy(false)); };
  const toggle = (k: 'item_ids' | 'turn_ids' | 'attachment_ids', v: string) => { setPv(null); setSel((s) => ({ ...s, [k]: s[k].includes(v) ? s[k].filter((x) => x !== v) : [...s[k], v] })); };
  const debate = turns.filter((x) => ['analyst', 'explorer'].includes(x.role) && ['initial', 'debate'].includes(x.kind) && x.status === 'complete');
  return <Modal open title={t('Branch into a new discussion')} onClose={onClose}>
    <p>{t('Origin:')} <strong>{origin.type === 'discussion' ? t('this whole discussion') : `${t(origin.type)} ${'label' in origin && origin.label ? `“${origin.label}”` : origin.id}`}</strong>. {t('The branch is a fresh draft with its own sessions, notebook and reports. The context below is copied now and never changes later, even if this discussion is edited or deleted.')}</p>
    <fieldset><legend>{t('Context to carry over')}</legend>
      {([['minimal', 'Minimal — only the origin'], ['relevant', 'Relevant — origin, pinned and linked items, latest report summary, files'], ['complete', 'Complete — all notebook items, all messages, report summary, files'], ['custom', 'Custom — choose below']] as const)
        .map(([k, l]) => <label key={k} className="check"><input type="radio" name="preset" checked={preset === k} onChange={() => { setPreset(k); setPv(null); }} />{t(l)}</label>)}</fieldset>
    {preset === 'custom' && <div className="card" style={{ maxHeight: 220, overflow: 'auto' }}>
      <strong>{t('Notebook items')}</strong>{items.map((i) => <label key={i.id} className="check"><input type="checkbox" checked={sel.item_ids.includes(i.id)} onChange={() => toggle('item_ids', i.id)} />{i.id} · {i.title}</label>)}
      <strong>{t('Messages')}</strong>{debate.map((x) => <label key={x.id} className="check"><input type="checkbox" checked={sel.turn_ids.includes(x.id)} onChange={() => toggle('turn_ids', x.id)} />{ROLE_LABEL[x.role] ?? x.role} · {t('Round {n}', { n: x.round })}</label>)}
      <strong>{t('Files')}</strong>{atts.map((a) => <label key={a.id} className="check"><input type="checkbox" checked={sel.attachment_ids.includes(a.id)} onChange={() => toggle('attachment_ids', a.id)} />{a.name}</label>)}
      <label className="check"><input type="checkbox" checked={sel.report} onChange={() => { setPv(null); setSel((s) => ({ ...s, report: !s.report })); }} />{t('Latest report summary')}</label></div>}
    <label htmlFor="bt">{t('Title (optional)')}</label><input id="bt" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
    <label htmlFor="bp">{t('New question or direction (optional)')}</label><textarea id="bp" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
    <ErrorNotice error={err} />
    {pv && <div className="card" aria-label={t('Context preview')}><p><small className="muted">{t('{a} item(s) · {b} message(s) · {c} file(s)', { a: pv.snapshot.items.length, b: pv.snapshot.messages.length, c: pv.snapshot.attachments.length })}{pv.snapshot.report ? ` · ${t('report v{v} summary', { v: pv.snapshot.report.version })}` : ''}</small></p>
      <div style={{ maxHeight: 260, overflow: 'auto' }}><Markdown text={pv.markdown} /></div></div>}
    <div className="row end"><button onClick={onClose}>{t('Cancel')}</button><button disabled={busy} onClick={preview}>{t('Preview context')}</button>
      <button className="primary" disabled={busy || !pv} onClick={create} title={pv ? '' : t('Review the context first')}>{t('Create branch')}</button></div>
  </Modal>;
}

export function DiscoveryActions({ d, onChanged, onBranch }: { d: Discussion; onChanged: () => void; onBranch: () => void }) {
  const [dlg, setDlg] = useState<null | 'reopen' | 'delete' | 'rename'>(null); const [name, setName] = useState(d.title); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  const [rounds, setRounds] = useState(2); const [minutes, setMinutes] = useState(30);
  const [branchInfo, setBranchInfo] = useState<{ branch: { parent_exists: boolean; parent_original_id: string; parent_title: string; origin_type: string; origin_id: string | null; origin_revision: number | null; context_preset: string; snapshot_verified: boolean } | null; children: Array<{ id: string; title: string }> } | null>(null);
  useEffect(() => { get<typeof branchInfo>(`/api/discussions/${d.id}/branch`).then(setBranchInfo, () => {}); }, [d.id]);
  const active = ['PREFLIGHT', 'INITIAL', 'REVEAL', 'DEBATE', 'PAUSING', 'INTERRUPTING', 'FINALIZING'].includes(d.state);
  const run = (f: () => Promise<unknown>) => { setBusy(true); setErr(undefined); f().then(() => { setDlg(null); onChanged(); }, setErr).finally(() => setBusy(false)); };
  const b = branchInfo?.branch;
  return <div>
    {b && <div className="notice"><small><Icon name="branch" size={14} /> {t('Branched from')} {b.parent_exists ? <a {...linkProps(`/d/${b.parent_original_id}`)}>“{b.parent_title}”</a> : <>“{b.parent_title}” <span className="chip warn">{t('parent deleted')}</span></>}
      {' '}· {t('origin')} {t(b.origin_type)}{b.origin_id ? ` ${b.origin_id.length > 12 ? b.origin_id.slice(0, 8) : b.origin_id}` : ''}{b.origin_revision ? ` r${b.origin_revision}` : ''} · {t('context')} {t(b.context_preset)} · {t('snapshot')} {b.snapshot_verified ? t('verified') : <span className="chip fail">{t('checksum mismatch')}</span>}</small></div>}
    {d.archived_at && <div className="notice warn">{t('This discussion is archived. It is hidden from the library until restored.')}</div>}
    <div className="row" aria-label={t('Discussion actions')} style={{ gap: 2, marginLeft: -8 }}>
      <button className="quiet" disabled={busy} onClick={() => { setName(d.title); setErr(undefined); setDlg('rename'); }}>{t('Rename…')}</button>
      {d.state !== 'DRAFT' && <button className="quiet" disabled={busy} onClick={onBranch}><Icon name="branch" size={14} />{t('Branch…')}</button>}
      {d.state === 'COMPLETED' && !d.archived_at && <button className="quiet" disabled={busy} onClick={() => setDlg('reopen')}><Icon name="refresh" size={14} />{t('Reopen…')}</button>}
      {!d.archived_at ? <button className="quiet" disabled={busy || active} title={active ? t('Pause or end the discussion first') : undefined} onClick={() => run(() => post(`/api/discussions/${d.id}/archive`, { expected_version: d.version }))}><Icon name="archive" size={14} />{t('Archive')}</button>
        : <button className="quiet" disabled={busy} onClick={() => run(() => post(`/api/discussions/${d.id}/restore`, { expected_version: d.version }))}>{t('Restore from archive')}</button>}
      <button className="quiet" disabled={busy || active} onClick={() => setDlg('delete')} title={active ? t('Pause or end the discussion first') : undefined}>{t('Delete…')}</button>
    </div>
    {active && <p className="muted" style={{ margin: '0 0 8px' }}><small>{t('Archive and delete are available once the discussion is paused, ended or blocked.')}</small></p>}
    {branchInfo && branchInfo.children.length > 0 && <p><small className="muted">{t('Branches:')} {branchInfo.children.map((c, i) => <span key={c.id}>{i ? ', ' : ''}<a {...linkProps(`/d/${c.id}`)}>{c.title}</a></span>)}</small></p>}
    
    {!dlg && <ErrorNotice error={err} />}
    <Modal open={dlg === 'reopen'} title={t('Reopen this completed discussion')} onClose={() => setDlg(null)}>
      <p>{t('The debate continues in a new epoch with fresh agent sessions. The agents get the full earlier transcript and their workspace files. All existing reports and the {n} completed round(s) are kept. A new final report is written at the end.', { n: d.completed_rounds })}</p>
      <div className="grid2"><div><label htmlFor="rr">{t('Additional rounds')}</label><input id="rr" type="number" min={1} max={20} value={rounds} onChange={(e) => setRounds(Number(e.target.value))} /></div>
        <div><label htmlFor="rm">{t('Additional active minutes')}</label><input id="rm" type="number" min={5} max={600} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} /></div></div>
      <ErrorNotice error={err} />
      <div className="row end"><button onClick={() => setDlg(null)}>{t('Cancel')}</button>
        <button className="primary" disabled={busy || !(rounds >= 1 && minutes >= 5)} onClick={() => run(() => post(`/api/discussions/${d.id}/reopen`, { expected_version: d.version, add_rounds: rounds, add_minutes: minutes }))}>{t('Reopen with these limits')}</button></div>
    </Modal>
    <Modal open={dlg === 'rename'} title={t('Rename discussion')} onClose={() => setDlg(null)}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) run(() => patch(`/api/discussions/${d.id}`, { title: name.trim().slice(0, 200), expected_version: d.version })); }}>
        <label htmlFor="rn">{t('Title')}</label><input id="rn" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoFocus />
        <ErrorNotice error={err} />
        <div className="row end" style={{ marginTop: 12 }}><button type="button" onClick={() => setDlg(null)}>{t('Cancel')}</button><button className="primary" type="submit" disabled={busy || !name.trim()}>{t('Save')}</button></div>
      </form>
    </Modal>
    {dlg === 'delete' && <DeleteDialog d={d} onClose={() => setDlg(null)} onDeleted={() => navigate('/library')} />}
  </div>;
}

/** Permanent deletion with preview and typed-title confirmation (F-062); used on the discussion page and in the library. */
export function DeleteDialog({ d, onClose, onDeleted }: { d: Pick<Discussion, 'id' | 'title'>; onClose: () => void; onDeleted: () => void }) {
  const [pv, setPv] = useState<{ children: Array<{ id: string; title: string }>; files: number; reports: number; confirm_token: string; note: string } | null>(null);
  const [typed, setTyped] = useState(''); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  // Typed confirmation word instead of the title (titles can be long prompts): DELETE, or its translation (LÖSCHEN).
  const word = t('DELETE'); const ok = [word, 'DELETE'].includes(typed.trim().toUpperCase());
  useEffect(() => { get<NonNullable<typeof pv>>(`/api/discussions/${d.id}/delete-preview`).then(setPv, setErr); }, [d.id]);
  const remove = () => { if (!pv) return; setBusy(true); setErr(undefined); del(`/api/discussions/${d.id}?confirm=${pv.confirm_token}`).then(() => { onClose(); onDeleted(); }, setErr).finally(() => setBusy(false)); };
  return <Modal open title={t('Delete this discussion permanently?')} onClose={onClose}>
    {!pv ? (err ? <ErrorNotice error={err} /> : <Loading />) : <>
      <p>{t('This removes the discussion, its messages, notebook, {r} report version(s), {f} file record(s), search entries and agent workspaces. Files still used by another discussion are kept. Usage numbers (tokens, costs, time; no content) stay in Usage & Costs as “Deleted discussion”. This cannot be undone; a backup made earlier still contains it.', { r: pv.reports, f: pv.files })}</p>
      {pv.children.length > 0 && <div className="notice warn"><p>{t(pv.note)}</p><ul>{pv.children.map((c) => <li key={c.id}>{c.title}</li>)}</ul></div>}
      <p><strong>{d.title}</strong></p>
      <label htmlFor="dc">{t('Type {word} to confirm:', { word: word })}</label><input id="dc" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
      <ErrorNotice error={err} />
      <div className="row end"><button onClick={onClose}>{t('Cancel')}</button>
        <button className="danger" disabled={busy || !ok} onClick={remove}>{t('Delete permanently')}</button></div></>}
  </Modal>;
}
