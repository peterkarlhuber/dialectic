// Living knowledge notebook (UJ-08: F-020..F-029, F-035): profile categories, registers, disagreements, rejected ideas,
// position history, historical snapshots, search, pins, and owner requests on a specific item revision.
import { useState } from 'react';
import { get, put, del, post, idempotencyKey } from '../api.ts';
import { linkProps, navigate } from '../router.ts';
import { ErrorNotice, Loading, Markdown, useLoad, RoleTag, ROLE_LABEL } from '../ui.tsx';
import { Icon, RoleMark } from '../icons.tsx';
import { t, fmtDateTime } from '../i18n.ts';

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
  return <div className="card" role="region" aria-label={t('History of {item}', { item })}>
    <div className="row"><strong>{t('History of {item}', { item })}</strong><span style={{ flex: 1 }} /><button className="link" onClick={onClose}>{t('Close')}</button></div>
    {h.error ? <ErrorNotice error={h.error} /> : !h.data ? <Loading /> : <ol>
      {h.data.item.revisions.map((r) => <li key={r.revision}><div className="row"><span className="chip">rev {r.revision}</span><small className="muted">{t('notebook v{v}', { v: r.notebook_version })}{r.created_at ? ` · ${fmtDateTime(r.created_at)}` : ''}</small>
        <span className="chip">{t(r.lifecycle)}</span><span className="chip">{t('evidence: {s}', { s: t(r.evidence_status.replace('_', ' ')) })}</span></div>
        <strong>{r.title}</strong><Markdown text={r.body} />
        {r.positions.map((p, k) => <div key={k}><RoleTag role={p.actor === 'user' ? 'owner' : p.actor} />: {p.statement}</div>)}
        <small className="muted">{t('Reason:')} {r.reason}</small></li>)}</ol>}
  </div>;
}

function Ask({ id, item, onDone }: { id: string; item: Item; onDone: () => void }) {
  const [action, setAction] = useState<typeof ACTIONS[number]>('verify'); const [target, setTarget] = useState('both'); const [text, setText] = useState(''); const [err, setErr] = useState<unknown>();
  const send = async () => {
    try { await post(`/api/discussions/${id}/interventions`, { text: text.trim() || `${action} ${item.id}`, target, idempotency_key: idempotencyKey(), notebook_ref: { item_id: item.id, revision: item.revision, action } }); onDone(); }
    catch (e) { setErr(e); }
  };
  return <div className="card"><p><small>{t('Request on {id} revision {n} (this exact revision is attached).', { id: item.id, n: item.revision })}</small></p>
    <div className="grid2"><div><label htmlFor={`act-${item.id}`}>{t('Action')}</label><select id={`act-${item.id}`} value={action} onChange={(e) => setAction(e.target.value as typeof action)}>{ACTIONS.map((a) => <option key={a} value={a}>{t(a)}</option>)}</select></div>
      <div><label htmlFor={`tgt-${item.id}`}>{t('To')}</label><select id={`tgt-${item.id}`} value={target} onChange={(e) => setTarget(e.target.value)}><option value="both">{t('Both agents')}</option><option value="analyst">{ROLE_LABEL.analyst}</option><option value="explorer">{ROLE_LABEL.explorer}</option><option value="observer">{t('Observer (documentation only)')}</option></select></div></div>
    <label htmlFor={`txt-${item.id}`}>{t('Note (optional)')}</label><textarea id={`txt-${item.id}`} rows={2} value={text} onChange={(e) => setText(e.target.value)} />
    {err !== undefined && <ErrorNotice error={err} />}
    <div className="row"><button className="primary" onClick={send}>{t('Queue request')}</button><button className="link" onClick={onDone}>{t('Cancel')}</button></div></div>;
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
    <a className="backlink" {...linkProps(`/d/${id}`)}><Icon name="back" size={14} />{t('Workspace')}</a>
    <div className="page-head"><div className="row" style={{ gap: 12 }}><RoleMark role="observer" size={36} /><div><div className="eyebrow">{t('Kept by the Observer')}</div><h1>{t('Notebook')}</h1></div></div>
      <div className="row"><label htmlFor="ver" className="sr-only">{t('Version')}</label>
        <select id="ver" style={{ width: 'auto' }} value={version ?? ''} onChange={(e) => setVersion(e.target.value ? Number(e.target.value) : undefined)}>
          <option value="">{t('Latest')}{r.data.versions[0] ? ` (v${r.data.versions[0].version})` : ''}</option>
          {r.data.versions.map((v) => <option key={v.version} value={v.version}>v{v.version} · {t('through #{n}', { n: v.through_seq })} · {fmtDateTime(v.created_at)}</option>)}</select>
        <span className={`chip ${r.data.status === 'current' ? 'ok' : 'warn'}`}>{t(r.data.status)}</span></div></div>
    {version && <div className="notice">{t('Read-only snapshot of version {v}, exactly as recorded.', { v: version })}</div>}
    {r.data.status !== 'current' && r.data.last_status && <div className="notice warn"><small>{t(String(r.data.last_status.reason ?? r.data.last_status.error ?? ''))}</small></div>}
    {err !== undefined && <ErrorNotice error={err} />}
    {!nb.version ? <p className="muted">{t('The Observer has not produced a notebook version yet.')}</p> : <>
      <div className="overview"><Markdown text={nb.overview} /></div>
      <div className="nb-filters">
        <div className="search"><label htmlFor="nq" className="sr-only">{t('Search the notebook')}</label><Icon name="search" size={16} /><input id="nq" type="search" placeholder={t('Search the notebook')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div><label htmlFor="nt" className="sr-only">{t('Type')}</label><select id="nt" value={type} onChange={(e) => setType(e.target.value)}><option value="">{t('All types')}</option>
          {['idea', 'hypothesis', 'finding', 'question', 'evidence', 'disagreement', 'assumption', 'definition', 'proof', 'counterexample', 'experiment', 'risk', 'next_step'].map((k) => <option key={k} value={k}>{t(k.replace('_', ' '))}</option>)}</select></div>
        <div><label htmlFor="nl" className="sr-only">{t('Status')}</label><select id="nl" value={lifecycle} onChange={(e) => setLifecycle(e.target.value)}><option value="">{t('All statuses')}</option>{['active', 'revised', 'rejected', 'resolved', 'unresolved'].map((k) => <option key={k} value={k}>{t(k)}</option>)}</select></div>
        <label className="check"><input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />{t('Pinned only')}</label>
      </div>
      {it.error ? <ErrorNotice error={it.error} /> : !it.data ? <Loading /> : <>
        {groups.map((g) => <section key={g.c} aria-label={t(g.c)} className="nb-cat"><h2>{t(g.c)} <small className="muted">{g.list.length}</small></h2>
          {g.list.map((i) => <article key={i.id} className={`item${i.lifecycle === 'rejected' ? ' muted-card' : ''}`} id={i.id}>
            <div className="item-meta"><span className="id">{i.id} · rev {i.revision}</span><span className="chip">{t(i.type.replace('_', ' '))}</span>
              {i.lifecycle !== 'active' && <span className={`chip ${i.lifecycle === 'rejected' ? 'fail' : ''}`}>{t(i.lifecycle)}</span>}
              <span className={`chip ${i.evidence_status === 'supported' ? 'ok' : i.evidence_status === 'contradicted' ? 'fail' : ''}`}>{t('evidence: {s}', { s: t(i.evidence_status.replace('_', ' ')) })}</span>{i.disagreement && <span className="chip warn">{t('disagreement')}</span>}
              {i.pinned && <span className="chip"><Icon name="pin" size={12} />{t('pinned')}</span>}</div>
            <h3>{i.title}</h3><Markdown text={i.body} />
            {i.positions.length > 0 && <div className="positions">{i.positions.map((p, k) => { const role = p.actor === 'user' ? 'owner' : p.actor; return <div key={k} className="position"><RoleMark role={role} size={22} />
              <div><strong className={`role-${role}`}>{ROLE_LABEL[role] ?? role}</strong> {p.statement}{p.refs.length > 0 && <small className="muted"> · {t('refs')} {refText(p.refs)}</small>}</div></div>; })}</div>}
            <small className="muted">{t('Reason:')} {i.reason}{i.refs.length ? ` · ${t('refs')} ${refText(i.refs)}` : ''}</small>
            <div className="item-actions">
              <button className="quiet" aria-pressed={i.pinned} onClick={() => togglePin(i)}><Icon name="pin" size={14} />{i.pinned ? t('Unpin') : t('Pin')}</button>
              <button className="quiet" onClick={() => setHist(hist === i.id ? undefined : i.id)}><Icon name="history" size={14} />{t('History')}</button>
              {latest && <button className="quiet" onClick={() => setAsk(ask === i.id ? undefined : i.id)}><Icon name="send" size={14} />{t('Ask about this')}</button>}
              <button className="quiet" onClick={() => navigate(`/d/${id}?branch=item:${i.id}:${i.revision}`)}><Icon name="branch" size={14} />{t('Branch from this')}</button></div>
            {hist === i.id && <History id={id} item={i.id} onClose={() => setHist(undefined)} />}
            {ask === i.id && <Ask id={id} item={i} onDone={() => setAsk(undefined)} />}
          </article>)}</section>)}
        {!items.length && <p className="muted">{t('No items match.')}</p>}</>}</>}
  </div>;
}
