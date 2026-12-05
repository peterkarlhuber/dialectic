// Living knowledge notebook (UJ-08, F-020, F-027): versions, items by type, lifecycle/evidence, positions, refs.
import { useState } from 'react';
import { get } from '../api.ts';
import { linkProps } from '../router.ts';
import { ErrorNotice, Loading, Markdown, useLoad, RoleTag } from '../ui.tsx';

interface Ref { kind: string; id: string; revision?: number }
interface Item { id: string; type: string; revision: number; title: string; body: string; lifecycle: string; evidence_status: string; positions: Array<{ actor: string; statement: string; refs: Ref[] }>; refs: Ref[]; reason: string; updated_version: number }
interface Resp { notebook: { version: number; through_seq: number; overview: string; items: Item[]; created_at: string | null }; versions: Array<{ version: number; through_seq: number; created_at: string }>; status: string; last_status: Record<string, unknown> | null }

export function NotebookView({ id }: { id: string }) {
  const [version, setVersion] = useState<number | undefined>(); const [q, setQ] = useState(''); const [type, setType] = useState('');
  const r = useLoad(() => get<Resp>(`/api/discussions/${id}/notebook${version ? `?version=${version}` : ''}`), [id, version]);
  if (r.error) return <ErrorNotice error={r.error} />;
  if (!r.data) return <Loading />;
  const nb = r.data.notebook;
  const types = [...new Set(nb.items.map((i) => i.type))];
  const items = nb.items.filter((i) => (!type || i.type === type) && (!q || `${i.title} ${i.body}`.toLowerCase().includes(q.toLowerCase())));
  return <div>
    <a {...linkProps(`/d/${id}`)}>← Workspace</a>
    <h1>Notebook</h1>
    <div className="row"><label htmlFor="ver" className="sr-only">Version</label>
      <select id="ver" style={{ width: 'auto' }} value={version ?? ''} onChange={(e) => setVersion(e.target.value ? Number(e.target.value) : undefined)}>
        <option value="">Latest{r.data.versions[0] ? ` (v${r.data.versions[0].version})` : ''}</option>
        {r.data.versions.map((v) => <option key={v.version} value={v.version}>v{v.version} · through #{v.through_seq} · {new Date(v.created_at).toLocaleString()}</option>)}</select>
      <span className={`chip ${r.data.status === 'current' ? 'ok' : 'warn'}`}>{r.data.status}</span>
      {version && <span className="chip">read-only snapshot</span>}</div>
    {r.data.status !== 'current' && r.data.last_status && <div className="notice warn"><small>{String(r.data.last_status.reason ?? r.data.last_status.error ?? '')}</small></div>}
    {!nb.version ? <p className="muted">The Observer has not produced a notebook version yet.</p> : <>
      <div className="card"><Markdown text={nb.overview} /></div>
      <div className="grid2"><div><label htmlFor="nq">Search</label><input id="nq" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div><label htmlFor="nt">Type</label><select id="nt" value={type} onChange={(e) => setType(e.target.value)}><option value="">All</option>{types.map((t) => <option key={t}>{t}</option>)}</select></div></div>
      {items.map((i) => <article key={i.id} className="card" id={i.id}>
        <div className="row"><strong>{i.id}</strong><span className="chip">{i.type}</span><span className={`chip ${i.lifecycle === 'rejected' ? 'fail' : ''}`}>{i.lifecycle}</span><span className="chip">evidence: {i.evidence_status}</span><small className="muted">rev {i.revision}</small></div>
        <h3>{i.title}</h3><Markdown text={i.body} />
        {i.positions.map((p, k) => <div key={k} className={`msg role-bar-${p.actor === 'user' ? 'owner' : p.actor}`} style={{ padding: 8, margin: '4px 0' }}><RoleTag role={p.actor === 'user' ? 'owner' : p.actor} />: {p.statement}
          {p.refs.length > 0 && <small className="muted"> · refs {p.refs.map((x) => `${x.kind}:${x.id.slice(0, 8)}`).join(', ')}</small>}</div>)}
        <small className="muted">Reason: {i.reason}{i.refs.length ? ` · refs ${i.refs.map((x) => `${x.kind}:${x.id.slice(0, 8)}`).join(', ')}` : ''}</small>
      </article>)}
      {!items.length && <p className="muted">No items match.</p>}</>}
  </div>;
}
