// V0.2 workspace panels (UJ-07/UJ-09): files and sources (F-077/F-078, F-023), direction and mid-run files
// (F-036/F-037), run settings at the next safe boundary (F-042/F-043/F-044), editable/revisable interventions (F-039/F-040).
import { EFFORTS, ModelInput } from './Setup.tsx';
import { useState } from 'react';
import { get, post, put, patch, del, api, idempotencyKey, type Intervention, type Snapshot } from '../api.ts';
import { ErrorNotice, Loading, RoleTag, useLoad, fmtBytes, ROLE_LABEL, AUTH_NAME } from '../ui.tsx';
import { Icon, RoleMark, type IconName } from '../icons.tsx';

interface Artifact { id: string; turn_id: string | null; role: string; name: string; version: number; parent_version: number | null; blob_hash: string; bytes: number; mime: string; round: number | null; created_at: string }
interface Source { id: string; url: string; access_state: string; claim_check_state: string; role: string | null; round: number | null; turn_id: string | null; retrieval_event_seq: number | null }


function Preview({ id, a }: { id: string; a: Artifact }) {
  const p = useLoad(() => get<{ preview: { kind: string; text?: string; truncated?: boolean } }>(`/api/discussions/${id}/artifacts/${a.id}/preview`), [id, a.id]);
  if (p.error) return <ErrorNotice error={p.error} />;
  if (!p.data) return <Loading />;
  const pv = p.data.preview;
  if (pv.kind === 'image') return <img src={`/api/discussions/${id}/artifacts/${a.id}/download?inline=1`} alt={`${a.name} version ${a.version}`} style={{ maxWidth: '100%' }} />;
  if (pv.kind === 'text') return <><pre className="preview" style={{ whiteSpace: 'pre-wrap', maxHeight: 360, overflow: 'auto' }}>{pv.text}</pre>{pv.truncated && <small className="muted">Preview truncated — download for the full file.</small>}</>;
  return <p className="muted">No safe preview for this type; download it instead.</p>;
}

/** F-077: `onJump` switches to the discussion tab and focuses the originating turn. */
export function FilesPanel({ id, onJump: jump }: { id: string; onJump: (turnId: string | null) => void }) {
  const a = useLoad(() => get<{ artifacts: Artifact[] }>(`/api/discussions/${id}/artifacts`), [id]);
  const s = useLoad(() => get<{ sources: Source[] }>(`/api/discussions/${id}/sources`), [id]);
  const [open, setOpen] = useState<string>();
  return <section aria-label="Files and sources">
    <div className="row"><h2>Files</h2><span style={{ flex: 1 }} /><button className="link" onClick={() => { a.reload(); s.reload(); }}>Refresh</button></div>
    <p className="muted"><small>Every published agent file is kept as an immutable version (content hash, parent version). Peer access is read-only.</small></p>
    {a.error ? <ErrorNotice error={a.error} /> : !a.data ? <Loading /> : !a.data.artifacts.length ? <p className="muted">No published files yet.</p> :
      <ul className="plain">{a.data.artifacts.map((x) => <li key={x.id} className="card">
        <div className="row"><RoleTag role={x.role} /><strong>{x.name}</strong><span className="chip">v{x.version}{x.parent_version ? ` ← v${x.parent_version}` : ''}</span><small className="muted">{fmtBytes(x.bytes)} · {x.id} · sha256 {x.blob_hash.slice(0, 12)}…</small>
          <span style={{ flex: 1 }} />
          <button className="link" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? undefined : x.id)}>Preview</button>
          <a href={`/api/discussions/${id}/artifacts/${x.id}/download`}>Download</a>
          {x.turn_id && <button className="link" onClick={() => jump(x.turn_id)}>Turn{x.round ? ` r${x.round}` : ''}</button>}</div>
        {open === x.id && <Preview id={id} a={x} />}</li>)}</ul>}
    <h2>Sources</h2>
    <p className="muted"><small><strong>retrieved</strong> = fetched by an agent tool (recorded event); <strong>mentioned</strong> = only named in text; <strong>claim-checked</strong> = a retrieved source cited for a supported/contradicted notebook item. Retrieval is not validation.</small></p>
    {s.error ? <ErrorNotice error={s.error} /> : !s.data ? <Loading /> : !s.data.sources.length ? <p className="muted">No sources recorded yet.</p> :
      <table className="table"><thead><tr><th>ID</th><th>Source</th><th>Access</th><th>Claim check</th><th>Origin</th></tr></thead><tbody>
        {s.data.sources.map((x) => <tr key={x.id}><td>{x.id}</td><td style={{ wordBreak: 'break-all' }}><a href={x.url} target="_blank" rel="noopener noreferrer nofollow">{x.url}</a></td>
          <td><span className={`chip ${x.access_state === 'retrieved' ? 'ok' : ''}`}>{x.access_state}</span></td><td>{x.claim_check_state === 'claim_checked' ? <span className="chip ok">claim-checked</span> : <span className="chip">not checked</span>}</td>
          <td>{x.role ? <button className="link" onClick={() => jump(x.turn_id)}>{x.role}{x.round ? ` r${x.round}` : ''}</button> : '—'}</td></tr>)}</tbody></table>}
  </section>;
}

export function DirectionPanel({ id, snap, onDone }: { id: string; snap: Snapshot; onDone: () => void }) {
  const [objective, setObjective] = useState(snap.brief.objective ?? ''); const [constraints, setConstraints] = useState(snap.brief.constraints ?? '');
  const [files, setFiles] = useState<File[]>([]); const [err, setErr] = useState<unknown>(); const [ok, setOk] = useState('');
  const save = async () => {
    setErr(undefined); setOk('');
    try {
      let v = snap.discussion.version;
      if (objective !== (snap.brief.objective ?? '') || constraints !== (snap.brief.constraints ?? '')) {
        const r = await patch<{ discussion: { version: number } }>(`/api/discussions/${id}/brief`, { objective: objective || null, constraints: constraints || null, expected_version: v }); v = r.discussion.version;
      }
      if (files.length) { const fd = new FormData(); fd.append('expected_version', String(v)); for (const f of files) fd.append('files', f, f.name); await api('POST', `/api/discussions/${id}/attachments`, fd); }
      setFiles([]); setOk('Saved as a new brief version — both agents receive it at their next turn.'); onDone();
    } catch (e) { setErr(e); }
  };
  return <details className="card"><summary>Direction and files (brief v{snap.brief.version})</summary>
    <p className="muted"><small>The original prompt never changes. A new objective, constraints or files create a new brief version with your name and time; earlier versions stay readable.</small></p>
    <label htmlFor="dobj">Current objective</label><textarea id="dobj" rows={2} value={objective} onChange={(e) => setObjective(e.target.value)} />
    <label htmlFor="dcon">Constraints</label><textarea id="dcon" rows={2} value={constraints} onChange={(e) => setConstraints(e.target.value)} />
    <label htmlFor="dfiles">Add files</label><input id="dfiles" type="file" multiple onChange={(e) => setFiles([...(e.target.files ?? [])])} />
    <ErrorNotice error={err} />
    <div className="row end">{ok && <span className="chip ok" role="status">{ok}</span>}<button onClick={save}>Save new brief version</button></div>
  </details>;
}

export function RunSettings({ id, cfg, version, onDone }: { id: string; cfg: NonNullable<Snapshot['config']>['session']; version: number; onDone: () => void }) {
  const [c, setC] = useState(cfg); const [err, setErr] = useState<unknown>(); const [ok, setOk] = useState(false);
  const roles = ['analyst', 'explorer', 'observer'] as const;
  const set = (r: typeof roles[number], k: 'model' | 'effort', v: string) => setC({ ...c, roles: { ...c.roles, [r]: { ...c.roles[r], [k]: v } } });
  return <details className="card"><summary>Limits, cadence and models</summary>
    <p className="muted"><small>Changes apply at the next safe boundary (the running turn is never changed) and are recorded. A model change starts a new agent session with an explicit continuity notice. Agents can never extend limits.</small></p>
    <div className="grid2">
      <div><label htmlFor="lr">Max rounds</label><input id="lr" type="number" min={1} max={30} value={c.max_rounds} onChange={(e) => setC({ ...c, max_rounds: Number(e.target.value) })} /></div>
      <div><label htmlFor="lt">Active time (min)</label><input id="lt" type="number" min={1} value={Math.round(c.max_active_ms / 60_000)} onChange={(e) => setC({ ...c, max_active_ms: Number(e.target.value) * 60_000 })} /></div>
      <div><label htmlFor="lc">Observer cadence</label><select id="lc" value={String(c.observer_interval)} onChange={(e) => setC({ ...c, observer_interval: (e.target.value === 'final' ? 'final' : Number(e.target.value)) as typeof c.observer_interval })}>
        {['1', '2', '3', '5', 'final'].map((v) => <option key={v} value={v}>{v === 'final' ? 'Final only' : `Every ${v} round(s)`}</option>)}</select></div>
    </div>
    {roles.map((r) => { const pv = c.roles[r].provider as 'openai' | 'anthropic';
      return <div key={r} className="grid2"><div><label htmlFor={`m-${r}`}>{ROLE_LABEL[r]} model <small className="muted" style={{ fontWeight: 400 }}>· {AUTH_NAME[`${pv}:${c.roles[r].auth ?? 'subscription'}`]} (fixed after start)</small></label><ModelInput id={`m-${r}`} provider={pv} value={c.roles[r].model} onChange={(v) => set(r, 'model', v)} /></div>
        <div><label htmlFor={`e-${r}`}>{ROLE_LABEL[r]} effort</label><select id={`e-${r}`} value={c.roles[r].effort} onChange={(e) => set(r, 'effort', e.target.value)}>{EFFORTS[pv].map((m) => <option key={m}>{m}</option>)}</select></div></div>; })}
    <ErrorNotice error={err} />
    <div className="row end">{ok && <span className="chip ok">Saved</span>}<button onClick={async () => { setErr(undefined); setOk(false);
      try { await put(`/api/discussions/${id}/config`, { config: c, expected_version: version }); setOk(true); onDone(); } catch (e) { setErr(e); } }}>Apply at next turn</button></div>
  </details>;
}

export function InterventionCard({ id, i, onChange, onError }: { id: string; i: Intervention; onChange: () => void; onError: (e: unknown) => void }) {
  const [edit, setEdit] = useState(false); const [text, setText] = useState(i.text);
  const queued = i.status === 'queued'; const revisable = queued || i.status === 'delivered';
  const submit = async () => {
    try { await post(`/api/discussions/${id}/interventions`, { text, target: i.target, idempotency_key: idempotencyKey(), revises_id: i.id }); setEdit(false); onChange(); } catch (e) { onError(e); }
  };
  const IV: Record<string, [string, string]> = { queued: ['Queued — delivered at the next safe point', 'clock'], claimed: ['Being delivered', 'send'], delivered: ['Delivered', 'check'],
    not_delivered: ['Not delivered — the discussion ended first', 'alert'], unknown: ['Delivery unknown', 'alert'], withdrawn: ['Withdrawn', 'x'] };
  const [label, icon] = IV[i.status] ?? [i.status.replace(/_/g, ' '), 'clock'];
  const to = i.target === 'both' ? 'both agents' : i.target === 'observer' ? 'Observer (documentation only)' : i.target[0]!.toUpperCase() + i.target.slice(1);
  return <article className="msg owner-msg" aria-label={`Your message to ${to}`}><RoleMark role="owner" size={32} /><div className="msg-main">
    <header><strong className="role-name">You</strong><span className="meta">to {to} · {i.timing === 'pause_first' ? 'pause first' : 'next turn'}{i.revision && i.revision > 1 ? ` · revision ${i.revision}` : ''}</span>
      <span className={`iv-status ${i.status === 'delivered' ? 'role-analyst' : i.status === 'not_delivered' || i.status === 'unknown' ? 'chip warn' : 'muted'}`} title={i.status === 'not_delivered' ? 'The discussion ended before an agent took this instruction; it was not sent.' : undefined}><Icon name={icon as IconName} size={14} />{label}</span></header>
    {i.kind === 'notebook' && i.ref && <p style={{ margin: '0 0 6px' }}><small className="muted">{i.ref.action} on {i.ref.item_id} (revision {i.ref.revision}): {i.ref.title}</small></p>}
    {!edit ? <div className="body" style={{ whiteSpace: 'pre-wrap' }}>{i.text}</div> : <><label htmlFor={`ed-${i.id}`} className="sr-only">Revised text</label><textarea id={`ed-${i.id}`} value={text} onChange={(e) => setText(e.target.value)} /></>}
    <div className="msg-foot">
      {queued && !edit && <button className="quiet" onClick={async () => { await del(`/api/discussions/${id}/interventions/${i.id}`).catch(onError); onChange(); }}>Withdraw</button>}
      {revisable && !edit && <button className="quiet" onClick={() => setEdit(true)}>{queued ? 'Edit' : 'Revise'}</button>}
      {edit && <><button className="primary" disabled={!text.trim()} onClick={submit}>{queued ? 'Save edit' : 'Send revision'}</button><button className="quiet" onClick={() => setEdit(false)}>Cancel</button></>}
      {edit && !queued && <small className="muted">Earlier delivered work stays as it is; the revision applies from the next turn.</small>}
    </div></div></article>;
}
