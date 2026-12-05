// Library (UJ-11, F-058..F-061, F-068): full-text search with highlighted hits, favorites, tags, combinable filters and
// sort (saved as the default view), archive view, and the discovery map (accessible parent → branch tree).
import { useEffect, useState, Fragment } from 'react';
import { get, put, type Discussion } from '../api.ts';
import { linkProps } from '../router.ts';
import { ErrorNotice, Loading, useLoad, STATE_LABEL } from '../ui.tsx';
import { PROFILES } from './Studio.tsx';

interface Row extends Discussion { favorite: number; tags: string[]; hits?: Array<{ kind: string; ref: string; snippet: string }> }
interface View { sort?: 'updated' | 'created' | 'title'; tag?: string; favorite?: boolean; profile?: string; state?: string; archived?: boolean }
interface MapNode { id: string; title: string; state: string; archived: boolean; parent_id: string | null; parent_original_id: string | null; parent_title: string | null; parent_missing: boolean; origin_type: string | null }
const KIND: Record<string, string> = { brief: 'brief', message: 'message', knowledge: 'notebook', report: 'report' };

/** FTS snippet with [[…]] markers → text with <mark> (no HTML interpretation of content). */
function Snippet({ s }: { s: string }) {
  return <>{s.split(/(\[\[.*?\]\])/).map((p, i) => p.startsWith('[[') && p.endsWith(']]') ? <mark key={i}>{p.slice(2, -2)}</mark> : <Fragment key={i}>{p}</Fragment>)}</>;
}

function Tags({ row, onSaved }: { row: Row; onSaved: () => void }) {
  const [edit, setEdit] = useState<string | null>(null); const [err, setErr] = useState<unknown>();
  if (edit === null) return <span>{row.tags.map((t) => <span key={t} className="chip">{t}</span>)} <button className="link" onClick={() => setEdit(row.tags.join(', '))} aria-label={`Edit tags of ${row.title}`}>Tags</button></span>;
  return <form className="row" onSubmit={(e) => { e.preventDefault(); put(`/api/discussions/${row.id}/tags`, { tags: edit.split(',').map((t) => t.trim()).filter(Boolean) }).then(() => { setEdit(null); onSaved(); }, setErr); }}>
    <label className="sr-only" htmlFor={`tg-${row.id}`}>Tags (comma separated)</label>
    <input id={`tg-${row.id}`} value={edit} onChange={(e) => setEdit(e.target.value)} style={{ width: 260 }} placeholder="comma, separated" autoFocus />
    <button className="primary">Save tags</button><button type="button" onClick={() => setEdit(null)}>Cancel</button><ErrorNotice error={err} /></form>;
}

function MapTree() {
  const r = useLoad(() => get<{ nodes: MapNode[] }>('/api/library/map'), []);
  if (r.error) return <ErrorNotice error={r.error} />;
  if (!r.data) return <Loading />;
  const nodes = r.data.nodes; const kids = new Map<string, MapNode[]>();
  for (const n of nodes) if (n.parent_id) kids.set(n.parent_id, [...(kids.get(n.parent_id) ?? []), n]);
  const roots = nodes.filter((n) => !n.parent_id);
  const Node = ({ n, depth }: { n: MapNode; depth: number }): React.ReactElement => <li>
    {n.parent_missing && <div><small className="chip warn">parent deleted: “{n.parent_title}”</small></div>}
    <a {...linkProps(`/d/${n.id}`)}>{n.title || 'Untitled'}</a> <small className="muted">{STATE_LABEL[n.state] ?? n.state}{n.archived ? ' · archived' : ''}{n.origin_type ? ` · branched from ${n.origin_type}` : ''}</small>
    {(kids.get(n.id) ?? []).length > 0 && depth < 50 && <ul role="group">{kids.get(n.id)!.map((c) => <Node key={c.id} n={c} depth={depth + 1} />)}</ul>}
  </li>;
  return <section aria-label="Discovery map"><p className="muted">Each discussion with the branches created from it. Branches keep their own context copies; a deleted parent is shown explicitly.</p>
    {roots.length ? <ul className="tree" role="tree">{roots.map((n) => <Node key={n.id} n={n} depth={0} />)}</ul> : <p className="muted">No discussions yet.</p>}</section>;
}

export function Library() {
  const [q, setQ] = useState(''); const [view, setView] = useState<View | null>(null); const [tab, setTab] = useState<'list' | 'map'>('list'); const [saved, setSaved] = useState(false);
  const meta = useLoad(() => get<{ view: View; tags: Array<{ name: string; n: number }> }>('/api/library/view'), []);
  useEffect(() => { if (meta.data && !view) setView(meta.data.view); }, [meta.data]); // eslint-disable-line
  const v = view ?? {};
  const qs = new URLSearchParams(Object.entries({ q, sort: v.sort, tag: v.tag, favorite: v.favorite ? 'true' : undefined, profile: v.profile, state: v.state, archived: v.archived ? 'true' : undefined })
    .filter(([, x]) => x !== undefined && x !== '') as Array<[string, string]>).toString();
  const r = useLoad(() => view ? get<{ discussions: Row[] }>(`/api/discussions?${qs}`) : Promise.resolve(undefined), [qs, !!view]);
  const set = (p: Partial<View>) => { setView({ ...v, ...p }); setSaved(false); };
  const fav = (row: Row) => put(`/api/discussions/${row.id}/favorite`, { favorite: !row.favorite }).then(r.reload, () => {});
  return <div><h1>Library</h1>
    <div className="tabs" role="tablist">{(['list', 'map'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t === 'list' ? 'Discussions' : 'Map'}</button>)}</div>
    {tab === 'map' ? <MapTree /> : <>
      <div className="grid2">
        <div><label htmlFor="lq">Search everything</label><input id="lq" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Prompts, messages, notebook, reports" /></div>
        <div><label htmlFor="ls">Sort</label><select id="ls" value={v.sort ?? 'updated'} onChange={(e) => set({ sort: e.target.value as View['sort'] })}><option value="updated">Last updated</option><option value="created">Created</option><option value="title">Title</option></select></div>
        <div><label htmlFor="lt">Tag</label><select id="lt" value={v.tag ?? ''} onChange={(e) => set({ tag: e.target.value || undefined })}><option value="">All tags</option>{meta.data?.tags.map((t) => <option key={t.name} value={t.name}>{t.name} ({t.n})</option>)}</select></div>
        <div><label htmlFor="lp">Profile</label><select id="lp" value={v.profile ?? ''} onChange={(e) => set({ profile: e.target.value || undefined })}><option value="">All profiles</option>{PROFILES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div><label htmlFor="lst">Status</label><select id="lst" value={v.state ?? ''} onChange={(e) => set({ state: e.target.value || undefined })}><option value="">All</option>{Object.entries(STATE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="row" style={{ marginTop: 28 }}>
          <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" style={{ width: 'auto' }} checked={!!v.favorite} onChange={(e) => set({ favorite: e.target.checked })} />Favorites</label>
          <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" style={{ width: 'auto' }} checked={!!v.archived} onChange={(e) => set({ archived: e.target.checked })} />Archive</label>
          <button onClick={() => put('/api/library/view', v).then(() => setSaved(true), () => {})}>{saved ? 'Saved as default view' : 'Save view'}</button></div>
      </div>
      <ErrorNotice error={r.error ?? meta.error} />
      {(r.loading && !r.data) || !view ? <Loading /> : r.data && !r.data.discussions.length ? <p className="muted">{q || v.tag || v.favorite || v.profile || v.state ? 'No discussions match.' : v.archived ? 'The archive is empty.' : 'No discussions yet.'}</p> :
        <ul className="plain" aria-label="Discussions">{r.data?.discussions.map((d) => <li key={d.id} className="card">
          <div className="row"><button className="link" aria-pressed={!!d.favorite} aria-label={d.favorite ? `Remove ${d.title} from favorites` : `Add ${d.title} to favorites`} onClick={() => fav(d)}>{d.favorite ? '★' : '☆'}</button>
            <a {...linkProps(`/d/${d.id}`)}>{d.title || 'Untitled'}</a>{d.parent_id && <small className="chip">branch</small>}{d.archived_at && <small className="chip">archived</small>}</div>
          <div><small className="muted">{STATE_LABEL[d.state] ?? d.state} · {d.profile} · updated {new Date(d.updated_at).toLocaleString()}</small></div>
          {d.hits?.map((h, i) => <div key={i}><small><span className="chip">{KIND[h.kind] ?? h.kind}</span> <Snippet s={h.snippet} /></small></div>)}
          <Tags row={d} onSaved={() => { r.reload(); meta.reload(); }} />
        </li>)}</ul>}</>}
  </div>;
}
