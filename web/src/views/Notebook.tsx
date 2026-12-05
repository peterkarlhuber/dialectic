// Living knowledge notebook (UJ-08: F-020..F-029, F-035): profile categories, registers, disagreements, rejected ideas,
// position history, historical snapshots, search, pins, and owner requests on a specific item revision.
import { useState } from 'react';
import { get, put, del, post, idempotencyKey } from '../api.ts';
import { linkProps, navigate } from '../router.ts';
import { ErrorNotice, Loading, Markdown, useLoad, RoleTag } from '../ui.tsx';

interface Ref { kind: string; id: string; revision?: number }
interface Position { actor: string; statement: string; refs: Ref[] }
interface Item { id: string; type: string; revision: number; title: string; body: string; lifecycle: string; evidence_status: string; positions: Position[]; refs: Ref[]; reason: string;
  updated_version: number; category: string; pinned: boolean; disagreement: boolean }
interface Resp { notebook: { version: number; through_seq: number; overview: string; created_at: string | null }; versions: Array<{ version: number; through_seq: number; created_at: string }>; status: string; last_status: Record<string, unknown> | null }
interface ItemsResp { version: number; profile: string; categories: string[]; items: Item[] }
interface Revision { revision: number; notebook_version: number; title: string; body: string; lifecycle: string; evidence_status: string; positions: Position[]; reason: string; created_at: string | null }

const ACTIONS = ['deepen', 'challenge', 'verify', 'revisit', 'experiment'] as const;
const refText = (r: Ref[]) => r.map((x) => `${x.kind}:${x.kind === 'message' ? x.id.slice(0, 8) : x.id}`).join(', ');

function History({ id, item, onClose }: { id: string; item: string; onClose: () => void }) {
  const h = useLoad(() => get<{ item: { revisions: Revision[] } }>(`/api/discussions/${id}/notebook/items/${item}/history`), [id, item]);
  return <div className="card" role="region" aria-label={`History of ${item}`}>
    <div className="row"><strong>History of {item}</strong><span style={{ flex: 1 }} /><button className="link" onClick={onClose}>Close</button></div>
    {h.error ? <ErrorNotice error={h.error} /> : !h.data ? <Loading /> : <ol>
      {h.data.item.revisions.map((r) => <li key={r.revision}><div className="row"><span className="chip">rev {r.revision}</span><small className="muted">notebook v{r.notebook_version}{r.created_at ? ` · ${new Date(r.created_at).toLocaleString()}` : ''}</small>
        <span className="chip">{r.lifecycle}</span><span className="chip">evidence: {r.evidence_status}</span></div>
        <strong>{r.title}</strong><Markdown text={r.body} />
        {r.positions.map((p, k) => <div key={k}><RoleTag role={p.actor === 'user' ? 'owner' : p.actor} />: {p.statement}</div>)}
        <small className="muted">Reason: {r.reason}</small></li>)}</ol>}
  </div>;
}

function Ask({ id, item, onDone }: { id: string; item: Item; onDone: () => void }) {
  const [action, setAction] = useState<typeof ACTIONS[number]>('verify'); const [target, setTarget] = useState('both'); const [text, setText] = useState(''); const [err, setErr] = useState<unknown>();
  const send = async () => {
    try { await post(`/api/discussions/${id}/interventions`, { text: text.trim() || `${action} ${item.id}`, target, idempotency_key: idempotencyKey(), notebook_ref: { item_id: item.id, revision: item.revision, action } }); onDone(); }
    catch (e) { setErr(e); }
  };
  return <div className="card"><p><small>Request on <strong>{item.id}</strong> revision {item.revision} (this exact revision is attached).</small></p>
    <div className="grid2"><div><label htmlFor={`act-${item.id}`}>Action</label><select id={`act-${item.id}`} value={action} onChange={(e) => setAction(e.target.value as typeof action)}>{ACTIONS.map((a) => <option key={a}>{a}</option>)}</select></div>
      <div><label htmlFor={`tgt-${item.id}`}>To</label><select id={`tgt-${item.id}`} value={target} onChange={(e) => setTarget(e.target.value)}><option value="both">Both agents</option><option value="analyst">Analyst</option><option value="explorer">Explorer</option><option value="observer">Observer (documentation only)</option></select></div></div>
    <label htmlFor={`txt-${item.id}`}>Note (optional)</label><textarea id={`txt-${item.id}`} rows={2} value={text} onChange={(e) => setText(e.target.value)} />
    {err !== undefined && <ErrorNotice error={err} />}
    <div className="row"><button className="primary" onClick={send}>Queue request</button><button className="link" onClick={onDone}>Cancel</button></div></div>;
}

export function NotebookView({ id }: { id: string }) {
  const [version, setVersion] = useState<number | undefined>(); const [q, setQ] = useState(''); const [type, setType] = useState(''); const [lifecycle, setLifecycle] = useState(''); const [pinned, setPinned] = useState(false);
  const [hist, setHist] = useState<string>(); const [ask, setAsk] = useState<string>(); const [err, setErr] = useState<unknown>();
  const r = useLoad(() => get<Resp>(`/api/discussions/${id}/notebook${version ? `?version=${version}` : ''}`), [id, version]);
  const qs = new URLSearchParams({ ...(version ? { version: String(version) } : {}), ...(q ? { q } : {}), ...(type ? { type } : {}), ...(lifecycle ? { lifecycle } : {}), ...(pinned ? { pinned: 'true' } : {}) }).toString();
  const it = useLoad(() => get<ItemsResp>(`/api/discussions/${id}/notebook/items${qs ? `?${qs}` : ''}`), [id, qs]);
  if (r.error) return <ErrorNotice error={r.error} />;
  if (!r.data) return <Loading />;
  const nb = r.data.notebook; const latest = !version;
  const togglePin = async (i: Item) => { try { await (i.pinned ? del(`/api/discussions/${id}/notebook/items/${i.id}/pin`) : put(`/api/discussions/${id}/notebook/items/${i.id}/pin`, {})); it.reload(); } catch (e) { setErr(e); } };
  const items = it.data?.items ?? [];
  const groups = (it.data?.categories ?? []).map((c) => ({ c, list: items.filter((i) => i.category === c) })).filter((g) => g.list.length);
  return <div>
    <a {...linkProps(`/d/${id}`)}>← Workspace</a>
    <h1>Notebook</h1>
    <div className="row"><label htmlFor="ver" className="sr-only">Version</label>
      <select id="ver" style={{ width: 'auto' }} value={version ?? ''} onChange={(e) => setVersion(e.target.value ? Number(e.target.value) : undefined)}>
        <option value="">Latest{r.data.versions[0] ? ` (v${r.data.versions[0].version})` : ''}</option>
        {r.data.versions.map((v) => <option key={v.version} value={v.version}>v{v.version} · through #{v.through_seq} · {new Date(v.created_at).toLocaleString()}</option>)}</select>
      <span className={`chip ${r.data.status === 'current' ? 'ok' : 'warn'}`}>{r.data.status}</span>
      {version && <span className="chip">read-only snapshot, exactly as recorded</span>}</div>
    {r.data.status !== 'current' && r.data.last_status && <div className="notice warn"><small>{String(r.data.last_status.reason ?? r.data.last_status.error ?? '')}</small></div>}
    {err !== undefined && <ErrorNotice error={err} />}
    {!nb.version ? <p className="muted">The Observer has not produced a notebook version yet.</p> : <>
      <div className="card"><Markdown text={nb.overview} /></div>
      <div className="grid2">
        <div><label htmlFor="nq">Search</label><input id="nq" type="search" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div><label htmlFor="nt">Type</label><select id="nt" value={type} onChange={(e) => setType(e.target.value)}><option value="">All</option>
          {['idea', 'hypothesis', 'finding', 'question', 'evidence', 'disagreement', 'assumption', 'definition', 'proof', 'counterexample', 'experiment', 'risk', 'next_step'].map((t) => <option key={t}>{t}</option>)}</select></div>
        <div><label htmlFor="nl">Status</label><select id="nl" value={lifecycle} onChange={(e) => setLifecycle(e.target.value)}><option value="">All</option>{['active', 'revised', 'rejected', 'resolved', 'unresolved'].map((t) => <option key={t}>{t}</option>)}</select></div>
        <div><label className="row" style={{ marginTop: 28 }}><input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} style={{ width: 'auto' }} /> Pinned only</label></div>
      </div>
      {it.error ? <ErrorNotice error={it.error} /> : !it.data ? <Loading /> : <>
        {groups.map((g) => <section key={g.c} aria-label={g.c}><h2>{g.c} <small className="muted">({g.list.length})</small></h2>
          {g.list.map((i) => <article key={i.id} className={`card${i.lifecycle === 'rejected' ? ' muted-card' : ''}`} id={i.id}>
            <div className="row"><strong>{i.id}</strong><span className="chip">{i.type}</span><span className={`chip ${i.lifecycle === 'rejected' ? 'fail' : ''}`}>{i.lifecycle}</span>
              <span className="chip">evidence: {i.evidence_status}</span>{i.disagreement && <span className="chip warn">disagreement</span>}<small className="muted">rev {i.revision}</small>
              <span style={{ flex: 1 }} />
              <button className="link" aria-pressed={i.pinned} onClick={() => togglePin(i)}>{i.pinned ? 'Unpin' : 'Pin'}</button>
              <button className="link" onClick={() => setHist(hist === i.id ? undefined : i.id)}>History</button>
              {latest && <button className="link" onClick={() => setAsk(ask === i.id ? undefined : i.id)}>Ask about this</button>}
              <button className="link" onClick={() => navigate(`/d/${id}?branch=item:${i.id}:${i.revision}`)}>Branch from this</button></div>
            <h3>{i.title}</h3><Markdown text={i.body} />
            {i.positions.map((p, k) => <div key={k} className={`msg role-bar-${p.actor === 'user' ? 'owner' : p.actor}`} style={{ padding: 8, margin: '4px 0' }}><RoleTag role={p.actor === 'user' ? 'owner' : p.actor} />: {p.statement}
              {p.refs.length > 0 && <small className="muted"> · refs {refText(p.refs)}</small>}</div>)}
            <small className="muted">Reason: {i.reason}{i.refs.length ? ` · refs ${refText(i.refs)}` : ''}</small>
            {hist === i.id && <History id={id} item={i.id} onClose={() => setHist(undefined)} />}
            {ask === i.id && <Ask id={id} item={i} onDone={() => setAsk(undefined)} />}
          </article>)}</section>)}
        {!items.length && <p className="muted">No items match.</p>}</>}</>}
  </div>;
}
