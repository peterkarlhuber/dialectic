// Library (UJ-11, F-058..F-061, F-068): full-text search with highlighted hits, favorites, tags, combinable filters and
// sort (saved as the default view), archive view, and the discovery map (accessible parent → branch tree).
import { useEffect, useState, Fragment } from 'react';
import { get, put, type Discussion } from '../api.ts';
import { linkProps } from '../router.ts';
import { ErrorNotice, Loading, useLoad, STATE_LABEL } from '../ui.tsx';
import { Icon } from '../icons.tsx';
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
  if (edit === null) return <span className="row" style={{ gap: 4 }}>{row.tags.map((t) => <span key={t} className="chip">{t}</span>)} <button className="quiet" onClick={() => setEdit(row.tags.join(', '))} aria-label={`Edit tags of ${row.title}`}>Tags</button></span>;
  return <form className="row" onSubmit={(e) => { e.preventDefault(); put(`/api/discussions/${row.id}/tags`, { tags: edit.split(',').map((t) => t.trim()).filter(Boolean) }).then(() => { setEdit(null); onSaved(); }, setErr); }}>
    <label className="sr-only" htmlFor={`tg-${row.id}`}>Tags (comma separated)</label>
    <input id={`tg-${row.id}`} value={edit} onChange={(e) => setEdit(e.target.value)} style={{ width: 'min(260px, 100%)' }} placeholder="comma, separated" autoFocus />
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
    <span className="node"><a {...linkProps(`/d/${n.id}`)}>{n.title || 'Untitled'}</a> <small className="muted">{STATE_LABEL[n.state] ?? n.state}{n.archived ? ' · archived' : ''}{n.origin_type ? ` · branched from ${n.origin_type}` : ''}</small></span>
    {(kids.get(n.id) ?? []).length > 0 && depth < 50 && <ul>{kids.get(n.id)!.map((c) => <Node key={c.id} n={c} depth={depth + 1} />)}</ul>}
  </li>;
  return <section aria-label="Discovery map"><p className="muted">Each discussion with the branches created from it. Branches keep their own context copies; a deleted parent is shown explicitly.</p>
    {roots.length ? <ul className="tree">{roots.map((n) => <Node key={n.id} n={n} depth={0} />)}</ul> : <p className="muted">No discussions yet.</p>}</section>;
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
  return <div>
    <div className="page-head"><div><div className="eyebrow">Connected discovery</div><h1>Library</h1></div>
      <div className="seg" role="tablist" aria-label="Library view">{(['list', 'map'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}><Icon name={t === 'list' ? 'library' : 'map'} size={15} />{t === 'list' ? 'Discussions' : 'Map'}</button>)}</div></div>
    {tab === 'map' ? <MapTree /> : <>
      <div className="search"><label htmlFor="lq" className="sr-only">Search everything</label><Icon name="search" size={18} /><input id="lq" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search prompts, messages, notebook and reports" /></div>
      <div className="lib-filters">
        <label htmlFor="ls" className="sr-only">Sort</label><select id="ls" value={v.sort ?? 'updated'} onChange={(e) => set({ sort: e.target.value as View['sort'] })}><option value="updated">Last updated</option><option value="created">Created</option><option value="title">Title</option></select>
        <label htmlFor="lt" className="sr-only">Tag</label><select id="lt" value={v.tag ?? ''} onChange={(e) => set({ tag: e.target.value || undefined })}><option value="">All tags</option>{meta.data?.tags.map((t) => <option key={t.name} value={t.name}>{t.name} ({t.n})</option>)}</select>
        <label htmlFor="lp" className="sr-only">Profile</label><select id="lp" value={v.profile ?? ''} onChange={(e) => set({ profile: e.target.value || undefined })}><option value="">All profiles</option>{PROFILES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <label htmlFor="lst" className="sr-only">Status</label><select id="lst" value={v.state ?? ''} onChange={(e) => set({ state: e.target.value || undefined })}><option value="">All statuses</option>{Object.entries(STATE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <label className="check"><input type="checkbox" checked={!!v.favorite} onChange={(e) => set({ favorite: e.target.checked })} />Favorites</label>
        <label className="check"><input type="checkbox" checked={!!v.archived} onChange={(e) => set({ archived: e.target.checked })} />Archive</label>
        <span className="spacer" />
        <button className="quiet" onClick={() => put('/api/library/view', v).then(() => setSaved(true), () => {})}>{saved ? 'Saved as default view' : 'Save view'}</button>
      </div>
      <ErrorNotice error={r.error ?? meta.error} />
      {(r.loading && !r.data) || !view ? <Loading /> : r.data && !r.data.discussions.length ? <p className="muted">{q || v.tag || v.favorite || v.profile || v.state ? 'No discussions match.' : v.archived ? 'The archive is empty.' : 'No discussions yet.'}</p> :
        <ul className="lib-list plain" aria-label="Discussions">{r.data?.discussions.map((d) => <li key={d.id} className="lib-row">
          <button className="star" aria-pressed={!!d.favorite} aria-label={d.favorite ? `Remove ${d.title} from favorites` : `Add ${d.title} to favorites`} onClick={() => fav(d)}>{d.favorite ? '★' : '☆'}</button>
          <div style={{ minWidth: 0 }}>
            <div className="row"><a className="t" {...linkProps(`/d/${d.id}`)}>{d.title || 'Untitled'}</a>{d.parent_id && <span className="chip"><Icon name="branch" size={12} />branch</span>}{d.archived_at && <span className="chip">archived</span>}</div>
            <small className="muted">{STATE_LABEL[d.state] ?? d.state} · {PROFILES.find(([k]) => k === d.profile)?.[1] ?? d.profile} · updated {new Date(d.updated_at).toLocaleString()}</small>
            {d.hits?.map((h, i) => <div key={i} className="hit"><span className="chip">{KIND[h.kind] ?? h.kind}</span> <Snippet s={h.snippet} /></div>)}
            <div style={{ marginTop: 6 }}><Tags row={d} onSaved={() => { r.reload(); meta.reload(); }} /></div>
          </div>
        </li>)}</ul>}</>}
  </div>;
}
