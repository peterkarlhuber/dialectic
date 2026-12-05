// Library (UJ-11; V0.1 basic: title search, state, archived filter). Full-text search, organization arrive in V0.4.
import { useState } from 'react';
import { get, type Discussion } from '../api.ts';
import { linkProps } from '../router.ts';
import { ErrorNotice, Loading, useLoad, STATE_LABEL } from '../ui.tsx';

export function Library() {
  const [q, setQ] = useState(''); const [archived, setArchived] = useState(false);
  const r = useLoad(() => get<{ discussions: Discussion[] }>(`/api/discussions?q=${encodeURIComponent(q)}&archived=${archived}`), [q, archived]);
  return <div><h1>Library</h1>
    <div className="grid2"><div><label htmlFor="lq">Search titles</label><input id="lq" type="search" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div><label className="row" style={{ fontWeight: 400, marginTop: 36 }}><input type="checkbox" style={{ width: 'auto' }} checked={archived} onChange={(e) => setArchived(e.target.checked)} />Show archived</label></div></div>
    <ErrorNotice error={r.error} />
    {r.loading && !r.data ? <Loading /> : r.data && !r.data.discussions.length ? <p className="muted">{q ? 'No discussions match.' : 'No discussions yet.'}</p> :
      <ul className="plain">{r.data?.discussions.map((d) => <li key={d.id}><a {...linkProps(`/d/${d.id}`)}>{d.title || 'Untitled'}</a>
        <div><small className="muted">{STATE_LABEL[d.state] ?? d.state} · {d.profile} · updated {new Date(d.updated_at).toLocaleString()}</small></div></li>)}</ul>}
  </div>;
}
