// Connected Discovery actions in the workspace (F-061..F-067): archive/restore, controlled deletion with preview,
// reopen with explicit limits, and branching with a reviewed context snapshot before launch.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, get, post, del, type Discussion, type Turn } from '../api.ts';
import { linkProps, navigate } from '../router.ts';
import { ErrorNotice, Loading, Markdown } from '../ui.tsx';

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
  const debate = turns.filter((t) => ['analyst', 'explorer'].includes(t.role) && ['initial', 'debate'].includes(t.kind) && t.status === 'complete');
  return <Modal open title="Branch into a new discussion" onClose={onClose}>
    <p>Origin: <strong>{origin.type === 'discussion' ? 'this whole discussion' : `${origin.type} ${'label' in origin && origin.label ? `“${origin.label}”` : origin.id}`}</strong>. The branch is a fresh draft with its own sessions, notebook and reports. The context below is copied now and never changes later, even if this discussion is edited or deleted.</p>
    <fieldset><legend>Context to carry over</legend>
      {([['minimal', 'Minimal — only the origin'], ['relevant', 'Relevant — origin, pinned and linked items, latest report summary, files'], ['complete', 'Complete — all notebook items, all messages, report summary, files'], ['custom', 'Custom — choose below']] as const)
        .map(([k, l]) => <label key={k} className="row" style={{ fontWeight: 400 }}><input type="radio" name="preset" style={{ width: 'auto' }} checked={preset === k} onChange={() => { setPreset(k); setPv(null); }} />{l}</label>)}</fieldset>
    {preset === 'custom' && <div className="card" style={{ maxHeight: 220, overflow: 'auto' }}>
      <strong>Notebook items</strong>{items.map((i) => <label key={i.id} className="row" style={{ fontWeight: 400 }}><input type="checkbox" style={{ width: 'auto' }} checked={sel.item_ids.includes(i.id)} onChange={() => toggle('item_ids', i.id)} />{i.id} · {i.title}</label>)}
      <strong>Messages</strong>{debate.map((t) => <label key={t.id} className="row" style={{ fontWeight: 400 }}><input type="checkbox" style={{ width: 'auto' }} checked={sel.turn_ids.includes(t.id)} onChange={() => toggle('turn_ids', t.id)} />{t.role} · round {t.round}</label>)}
      <strong>Files</strong>{atts.map((a) => <label key={a.id} className="row" style={{ fontWeight: 400 }}><input type="checkbox" style={{ width: 'auto' }} checked={sel.attachment_ids.includes(a.id)} onChange={() => toggle('attachment_ids', a.id)} />{a.name}</label>)}
      <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" style={{ width: 'auto' }} checked={sel.report} onChange={() => { setPv(null); setSel((s) => ({ ...s, report: !s.report })); }} />Latest report summary</label></div>}
    <label htmlFor="bt">Title (optional)</label><input id="bt" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
    <label htmlFor="bp">New question or direction (optional)</label><textarea id="bp" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
    <ErrorNotice error={err} />
    {pv && <div className="card" aria-label="Context preview"><p><small className="muted">{pv.snapshot.items.length} item(s) · {pv.snapshot.messages.length} message(s) · {pv.snapshot.attachments.length} file(s){pv.snapshot.report ? ` · report v${pv.snapshot.report.version} summary` : ''}</small></p>
      <div style={{ maxHeight: 260, overflow: 'auto' }}><Markdown text={pv.markdown} /></div></div>}
    <div className="row end"><button onClick={onClose}>Cancel</button><button disabled={busy} onClick={preview}>Preview context</button>
      <button className="primary" disabled={busy || !pv} onClick={create} title={pv ? '' : 'Review the context first'}>Create branch</button></div>
  </Modal>;
}

export function DiscoveryActions({ d, onChanged, onBranch }: { d: Discussion; onChanged: () => void; onBranch: () => void }) {
  const [dlg, setDlg] = useState<null | 'reopen' | 'delete'>(null); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  const [rounds, setRounds] = useState(2); const [minutes, setMinutes] = useState(30);
  const [delPv, setDelPv] = useState<{ children: Array<{ id: string; title: string }>; files: number; reports: number; confirm_token: string; note: string } | null>(null);
  const [typed, setTyped] = useState('');
  const [branchInfo, setBranchInfo] = useState<{ branch: { parent_exists: boolean; parent_original_id: string; parent_title: string; origin_type: string; origin_id: string | null; origin_revision: number | null; context_preset: string; snapshot_verified: boolean } | null; children: Array<{ id: string; title: string }> } | null>(null);
  useEffect(() => { get<typeof branchInfo>(`/api/discussions/${d.id}/branch`).then(setBranchInfo, () => {}); }, [d.id]);
  const active = ['PREFLIGHT', 'INITIAL', 'REVEAL', 'DEBATE', 'PAUSING', 'INTERRUPTING', 'FINALIZING'].includes(d.state);
  const run = (f: () => Promise<unknown>) => { setBusy(true); setErr(undefined); f().then(() => { setDlg(null); onChanged(); }, setErr).finally(() => setBusy(false)); };
  const b = branchInfo?.branch;
  return <div>
    {b && <div className="notice"><small>Branched from {b.parent_exists ? <a {...linkProps(`/d/${b.parent_original_id}`)}>“{b.parent_title}”</a> : <>“{b.parent_title}” <span className="chip warn">parent deleted</span></>}
      {' '}· origin {b.origin_type}{b.origin_id ? ` ${b.origin_id.length > 12 ? b.origin_id.slice(0, 8) : b.origin_id}` : ''}{b.origin_revision ? ` r${b.origin_revision}` : ''} · context {b.context_preset} · snapshot {b.snapshot_verified ? 'verified' : <span className="chip fail">checksum mismatch</span>}</small></div>}
    {d.archived_at && <div className="notice warn">This discussion is archived. It is hidden from the library until restored.</div>}
    <div className="row" aria-label="Discussion actions">
      {d.state !== 'DRAFT' && <button disabled={busy} onClick={onBranch}>Branch…</button>}
      {d.state === 'COMPLETED' && !d.archived_at && <button disabled={busy} onClick={() => setDlg('reopen')}>Reopen…</button>}
      {!d.archived_at ? <button disabled={busy || active} onClick={() => run(() => post(`/api/discussions/${d.id}/archive`, { expected_version: d.version }))}>Archive</button>
        : <button disabled={busy} onClick={() => run(() => post(`/api/discussions/${d.id}/restore`, { expected_version: d.version }))}>Restore from archive</button>}
      <button className="danger" disabled={busy || active} onClick={() => { setTyped(''); setDelPv(null); setDlg('delete'); get<NonNullable<typeof delPv>>(`/api/discussions/${d.id}/delete-preview`).then(setDelPv, setErr); }}>Delete…</button>
    </div>
    {branchInfo && branchInfo.children.length > 0 && <p><small className="muted">Branches: {branchInfo.children.map((c, i) => <span key={c.id}>{i ? ', ' : ''}<a {...linkProps(`/d/${c.id}`)}>{c.title}</a></span>)}</small></p>}
    {active && <p><small className="muted">Pause or end the discussion to archive or delete it.</small></p>}
    {!dlg && <ErrorNotice error={err} />}
    <Modal open={dlg === 'reopen'} title="Reopen this completed discussion" onClose={() => setDlg(null)}>
      <p>The debate continues in a new epoch with fresh agent sessions. The agents get the full earlier transcript and their workspace files. All existing reports and the {d.completed_rounds} completed round(s) are kept. A new final report is written at the end.</p>
      <div className="grid2"><div><label htmlFor="rr">Additional rounds</label><input id="rr" type="number" min={1} max={20} value={rounds} onChange={(e) => setRounds(Number(e.target.value))} /></div>
        <div><label htmlFor="rm">Additional active minutes</label><input id="rm" type="number" min={5} max={600} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} /></div></div>
      <ErrorNotice error={err} />
      <div className="row end"><button onClick={() => setDlg(null)}>Cancel</button>
        <button className="primary" disabled={busy || !(rounds >= 1 && minutes >= 5)} onClick={() => run(() => post(`/api/discussions/${d.id}/reopen`, { expected_version: d.version, add_rounds: rounds, add_minutes: minutes }))}>Reopen with these limits</button></div>
    </Modal>
    <Modal open={dlg === 'delete'} title="Delete this discussion permanently?" onClose={() => setDlg(null)}>
      {!delPv ? <Loading /> : <>
        <p>This removes the discussion, its messages, notebook, {delPv.reports} report version(s), {delPv.files} file record(s), search entries and agent workspaces. Files still used by another discussion are kept. This cannot be undone; a backup made earlier still contains it.</p>
        {delPv.children.length > 0 && <div className="notice warn"><p>{delPv.note}</p><ul>{delPv.children.map((c) => <li key={c.id}>{c.title}</li>)}</ul></div>}
        <label htmlFor="dc">Type the title to confirm: <strong>{d.title}</strong></label><input id="dc" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        <ErrorNotice error={err} />
        <div className="row end"><button onClick={() => setDlg(null)}>Cancel</button>
          <button className="danger" disabled={busy || typed.trim() !== d.title.trim()} onClick={() => run(() => del(`/api/discussions/${d.id}?confirm=${delPv.confirm_token}`).then(() => navigate('/library')))}>Delete permanently</button></div></>}
    </Modal>
  </div>;
}
