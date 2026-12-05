// Research workspace (UJ-07/UJ-09, F-014, F-032, F-041, F-042, F-081/082): isolated initial view before reveal,
// chronological stream after, actual tool events, composer with queue + withdraw, controls, observer sidebar.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { get, post, idempotencyKey, type Snapshot, type Turn, type Intervention } from '../api.ts';
import { linkProps, navigate } from '../router.ts';
import { ErrorNotice, Loading, Markdown, RoleTag, Confirm, fmtMs, STATE_LABEL } from '../ui.tsx';
import { FilesPanel, DirectionPanel, RunSettings, InterventionCard } from './WorkspacePanels.tsx';
import { DiscoveryActions, BranchDialog, type BranchOrigin } from './Discovery.tsx';

interface NotebookResp { notebook: { version: number; through_seq: number; overview: string; items: Array<{ id: string; type: string; title: string; lifecycle: string; evidence_status: string }> }; status: string; observer_job: { state: string; trigger: string; since: string } | null }
interface AgentEvent { seq: number; ts: string; actor: string; kind: string; provider_type: string; text?: string; data?: Record<string, unknown> }
type Conn = 'connecting' | 'live' | 'reconnecting' | 'offline';

const PROVIDER_LABEL: Record<string, string> = { analyst: 'Codex', explorer: 'Claude', observer: 'Observer' };

function useDiscussionStream(id: string, cursor: number | undefined, onChange: (kind: string, data: Record<string, unknown>) => void): Conn {
  const [conn, setConn] = useState<Conn>('connecting');
  const cb = useRef(onChange); cb.current = onChange;
  useEffect(() => {
    if (cursor === undefined) return;
    let es: EventSource | null = null; let closed = false; let after = cursor; let retry: ReturnType<typeof setTimeout> | undefined; let attempts = 0;
    const open = () => {
      es = new EventSource(`/api/discussions/${id}/events?after=${after}`);
      es.onopen = () => { attempts = 0; setConn('live'); };
      es.onerror = () => {
        if (closed) return;
        setConn(navigator.onLine ? 'reconnecting' : 'offline');
        if (es?.readyState === EventSource.CLOSED) { es = null; retry = setTimeout(open, Math.min(30_000, 1000 * 2 ** attempts++)); } // bounded backoff
      };
      es.onmessage = () => {};
      const handler = (ev: MessageEvent) => { if (ev.lastEventId) after = Number(ev.lastEventId); let data: Record<string, unknown> = {}; try { data = JSON.parse(ev.data); } catch { /* ignore */ } cb.current(ev.type, data); };
      for (const k of ['state_changed', 'turn_started', 'turn_completed', 'turn_partial', 'turn_failed', 'turn_unknown', 'turn_cancelled', 'agent_event', 'reveal', 'round_completed', 'notebook_version', 'notebook_stale',
        'notebook_rejected', 'intervention_queued', 'intervention_claimed', 'intervention_delivered', 'intervention_unknown', 'intervention_withdrawn', 'intervention_not_delivered', 'config_changed', 'report_created', 'limit_reached',
        'brief_revised', 'controller_error', 'next_authorized', 'pause_first_triggered', 'notebook_refresh_requested', 'notebook_job_finished', 'turn_unknown_acknowledged']) es.addEventListener(k, handler);
      es.addEventListener('reset', (ev) => { es?.close(); es = null; cb.current('reset', JSON.parse((ev as MessageEvent).data)); });
    };
    open();
    const online = () => { if (!es && !closed) { clearTimeout(retry); open(); } };
    window.addEventListener('online', online);
    return () => { closed = true; clearTimeout(retry); es?.close(); window.removeEventListener('online', online); };
  }, [id, cursor]);
  return conn;
}

function ToolActivity({ id, turn, live }: { id: string; turn: Turn; live: AgentEvent[] }) {
  const [events, setEvents] = useState<AgentEvent[] | null>(null);
  const shown = events ?? live;
  const tools = shown.filter((e) => ['tool_start', 'tool_end', 'source', 'artifact', 'plan', 'error', 'reasoning_summary'].includes(e.kind));
  return <details className="tools" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open && !events) get<{ events: AgentEvent[] }>(`/api/discussions/${id}/turns/${turn.id}/events`).then((r) => setEvents(r.events), () => {}); }}>
    <summary>Tool activity{tools.length ? ` (${tools.length})` : ''}</summary>
    {events && !tools.length && <p>No tool events were reported by the CLI for this turn.</p>}
    {tools.map((e) => <div key={e.seq}><small>{e.kind.replace('_', ' ')} · {e.provider_type}</small>
      {e.text && <pre>{e.text}</pre>}{e.data && <pre>{JSON.stringify(e.data, null, 1).slice(0, 4000)}</pre>}</div>)}
  </details>;
}

/** F-014: while a turn runs, show the latest complete interim message / reasoning summary / tool step the CLI reported
 * (provisional; the committed answer replaces it). Token deltas are not shown: structured turns stream raw JSON. */
function LiveProgress({ live }: { live: AgentEvent[] }) {
  const last = [...live].reverse().find((e) => (e.kind === 'message_final' || e.kind === 'reasoning_summary') && e.text);
  const tool = [...live].reverse().find((e) => e.kind === 'tool_start');
  return <div aria-live="polite"><p className="muted">Working…{live.length ? ` ${live.length} event(s)` : ''}{tool ? ` · last step: ${tool.provider_type}` : ''}</p>
    {last && <div className="body provisional"><small className="chip">provisional</small><Markdown text={last.text!.slice(-4000)} /></div>}</div>;
}

function TurnCard({ id, t, live, onBranch }: { id: string; t: Turn; live: AgentEvent[]; onBranch?: (o: BranchOrigin) => void }) {
  const meta = t.metadata as { recommendation?: string; metadata_invalid?: boolean; new_insights?: string[]; unresolved_issues?: string[] } | null;
  const label = t.kind === 'initial' ? 'Initial position' : t.kind === 'notebook' ? 'Notebook update' : t.kind === 'final' ? 'Final synthesis (draft)' : t.kind === 'review' ? 'Independent review of the draft report'
    : t.kind === 'revision' ? 'Revised final report' : t.kind === 'report_revision' ? `Report revision (your request, ${t.id.slice(0, 8)})` : `Round ${t.round}`;
  return <article className={`msg role-bar-${t.role}`} aria-label={`${t.role} ${label}`} id={`turn-${t.id}`} tabIndex={-1}>
    <header><RoleTag role={t.role} provider={PROVIDER_LABEL[t.role]} /><small className="muted">{label} · {t.ended_at ? new Date(t.ended_at).toLocaleTimeString() : 'running'} · {fmtMs(t.active_ms)}</small>
      {t.status !== 'complete' && <span className={`chip ${t.status === 'running' ? '' : 'warn'}`}>{t.status === 'running' ? 'working…' : t.status}</span>}
      {t.continuity === 'reconstructed' && <span className="chip warn" title="The native agent session could not be resumed (or the model changed). This turn ran in a new session whose context was rebuilt from the recorded transcript; provider-side memory of earlier turns was not available.">context rebuilt</span>}
      {meta?.recommendation && <span className="chip">recommends: {meta.recommendation}</span>}{meta?.metadata_invalid && <span className="chip warn" title="Structured metadata missing or invalid; defaulted to continue">metadata invalid</span>}</header>
    {t.kind === 'notebook' || t.kind === 'final' || t.kind === 'revision' || t.kind === 'report_revision' ? <p className="muted">{t.status === 'complete' ? (t.kind === 'notebook' ? 'Notebook updated (see sidebar).' : 'Report version created — open it from the report link above.') : t.error}</p>
      : t.kind === 'review' && t.output ? <ReviewSummary text={t.output} />
      : t.output ? <div className="body"><Markdown text={t.output} /></div> : t.status === 'running' ? <LiveProgress live={live} /> : <p className="muted">{t.error ?? 'No output.'}</p>}
    {t.status !== 'complete' && t.output && <p className="muted"><small>This output is {t.status} and labelled as such everywhere.</small></p>}
    <div className="row"><ToolActivity id={id} turn={t} live={live} />
      {onBranch && t.status === 'complete' && ['initial', 'debate'].includes(t.kind) && t.role !== 'observer' && <button className="link" onClick={() => onBranch({ type: 'message', id: t.id, label: `${t.role} ${label}` })}>Branch from here</button>}</div>
  </article>;
}

export function Workspace({ id }: { id: string }) {
  const [snap, setSnap] = useState<Snapshot | null>(null); const [turns, setTurns] = useState<Turn[]>([]); const [nb, setNb] = useState<NotebookResp | null>(null);
  const [live, setLive] = useState<Record<string, AgentEvent[]>>({}); const [err, setErr] = useState<unknown>(); const [cursor, setCursor] = useState<number>();
  const [tab, setTab] = useState<'discussion' | 'notebook' | 'activity' | 'files'>('discussion'); const [confirm, setConfirm] = useState<null | 'interrupt' | 'end'>(null);
  const [barHidden, setBarHidden] = useState(() => !!localStorage.getItem('dlx-nb-hidden'));
  const [text, setText] = useState(''); const [target, setTarget] = useState('both'); const [timing, setTiming] = useState<'next' | 'pause_first'>('next'); const [busy, setBusy] = useState(false);
  const [reports, setReports] = useState<Array<{ version: number; status_label: string }>>([]);
  const [branch, setBranch] = useState<BranchOrigin | null>(() => { const p = new URLSearchParams(location.search).get('branch'); const m = p ? /^item:(K\d{1,6})(?::(\d{1,6}))?$/.exec(p) : null; return m ? { type: 'item', id: m[1]!, ...(m[2] ? { revision: Number(m[2]) } : {}) } : null; });
  const atBottom = useRef(true); const endRef = useRef<HTMLDivElement>(null); const pendingKey = useRef<string>(idempotencyKey());
  const refresh = useCallback(async () => {
    try {
      const [s, t, n, r] = await Promise.all([get<Snapshot>(`/api/discussions/${id}`), get<{ turns: Turn[] }>(`/api/discussions/${id}/turns`),
        get<NotebookResp>(`/api/discussions/${id}/notebook`), get<{ reports: Array<{ version: number; status_label: string }> }>(`/api/discussions/${id}/reports`)]);
      setSnap(s); setTurns(t.turns); setNb(n); setReports(r.reports); setErr(undefined); return s;
    } catch (e) { setErr(e); return null; }
  }, [id]);
  useEffect(() => { setCursor(undefined); void refresh().then((s) => s && setCursor(s.cursor)); }, [id, refresh]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const conn = useDiscussionStream(id, cursor, (kind, data) => {
    if (kind === 'reset') { void refresh().then((s) => s && setCursor(s.cursor)); return; }
    if (kind === 'agent_event' && typeof data.turnId === 'string') { const ev = { seq: data.seq as number, ts: data.ts as string, actor: data.actor as string, ...(data.payload as object) } as AgentEvent; setLive((l) => ({ ...l, [data.turnId as string]: [...(l[data.turnId as string] ?? []), ev].slice(-200) })); return; }
    clearTimeout(timer.current); timer.current = setTimeout(() => void refresh(), 150);
  });
  useEffect(() => { const onScroll = () => { atBottom.current = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80; }; window.addEventListener('scroll', onScroll); return () => window.removeEventListener('scroll', onScroll); }, []);
  useEffect(() => { if (atBottom.current) endRef.current?.scrollIntoView({ block: 'end' }); }, [turns.length]);

  if (err && !snap) return <ErrorNotice error={err} />;
  if (!snap) return <Loading what="Loading discussion" />;
  const d = snap.discussion; const cfg = snap.config?.session;
  if (d.state === 'DRAFT') { navigate(`/d/${id}/config`, true); return null; }
  const revealed = snap.revealed;
  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true); setErr(undefined);
    try { await post(`/api/discussions/${id}/${action}`, { expected_version: d.version, ...extra }); await refresh(); } catch (e) { setErr(e); await refresh(); } finally { setBusy(false); }
  };
  const send = async () => {
    if (!text.trim()) return; setBusy(true); setErr(undefined);
    try { await post(`/api/discussions/${id}/interventions`, { text, target, timing, idempotency_key: pendingKey.current }); setText(''); pendingKey.current = idempotencyKey(); await refresh(); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const debateTurns = turns.filter((t) => t.role !== 'observer' || ['final', 'revision', 'report_revision'].includes(t.kind));
  const initial = turns.filter((t) => t.kind === 'initial');
  const stream: Array<{ at: string; node: ReactNode }> = [
    ...debateTurns.filter((t) => revealed || t.kind !== 'initial').map((t) => ({ at: t.started_at, node: <TurnCard key={t.id} id={id} t={t} live={live[t.id] ?? []} onBranch={setBranch} /> })),
    ...snap.interventions.filter((i: Intervention) => i.status !== 'superseded').map((i: Intervention) => ({ at: i.created_at, node: <InterventionCard key={i.id} id={id} i={i} onChange={() => void refresh()} onError={setErr} /> })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const can = (a: string) => snap.allowed_actions.includes(a);
  // Mirrors the server rule (controller needsAck): submitted, non-complete attempts need explicit acknowledgement.
  const needsAck = turns.some((t) => { if (t.kind === 'notebook') return false; const m = (t.metadata ?? {}) as { acknowledged?: number; submitted?: number };
    return !m.acknowledged && (t.status === 'unknown' || (['failed', 'cancelled', 'partial'].includes(t.status) && m.submitted === 1)); });
  const wide = window.innerWidth > 1100; // F-074: the sidebar can be collapsed on wide screens; below 1100 px it is a tab
  const observer = <aside className={`observer ${tab === 'notebook' ? 'show' : ''}`} aria-label="Observer notebook">
    <div className="card role-bar-observer"><RoleTag role="observer" />
      <p><small className="muted">{nb?.notebook.version ? `Version ${nb.notebook.version} · covers events through #${nb.notebook.through_seq}` : 'No notebook version yet'} · <span className={nb?.status === 'current' ? '' : nb?.status === 'updating' || nb?.status === 'queued' ? 'chip' : 'chip warn'}>{nb?.status}</span></small></p>
      {nb?.observer_job && <p className="observer-activity" role="status"><span className={nb.observer_job.state === 'running' ? 'pulse' : ''} aria-hidden="true">●</span> {nb.observer_job.state === 'running'
        ? 'Observer is updating the notebook in the background — the discussion continues.' : 'Notebook update queued; it starts as soon as the Observer is free.'} <small className="muted">({nb.observer_job.trigger})</small></p>}
      {nb?.notebook.overview && <Markdown text={nb.notebook.overview} />}
      <ul className="plain">{nb?.notebook.items.slice(-8).map((i) => <li key={i.id}><small className="muted">{i.id} · {i.type} · {i.lifecycle} · {i.evidence_status}</small><div>{i.title}</div></li>)}</ul>
      <div className="row"><a {...linkProps(`/d/${id}/notebook`)}>Open notebook</a>
        {['DEBATE', 'PAUSED'].includes(d.state) && <button onClick={() => post(`/api/discussions/${id}/notebook/refresh`).then(refresh, setErr)}>Refresh</button>}</div>
    </div></aside>;

  return <div>
    <h1>{d.title || 'Untitled discussion'}</h1>
    <div className="statusbar" role="status" aria-live="polite">
      <span className="chip">{STATE_LABEL[d.state] ?? d.state}</span>
      <small className="muted">Round {Math.max(d.completed_rounds, 1)}{cfg ? ` of max ${cfg.max_rounds}` : ''} · active {fmtMs(d.active_ms)}{cfg ? ` of ${fmtMs(cfg.max_active_ms)}` : ''}</small>
      <span className={`chip ${conn === 'live' ? 'ok' : 'warn'}`}>{conn === 'live' ? 'live' : conn}</span>
      <span style={{ flex: 1 }} />
      {can('pause') && <button disabled={busy} onClick={() => act('pause')}>Pause</button>}
      {can('resume') && <button className="primary" disabled={busy} onClick={() => act('resume', needsAck ? { acknowledge_unknown: true } : {})}>{needsAck ? 'Acknowledge and resume' : 'Resume'}</button>}
      {snap.awaiting_next && <button className="primary" disabled={busy} onClick={() => act('next')}>Next turn</button>}
      {can('interrupt') && <button disabled={busy} onClick={() => setConfirm('interrupt')}>Interrupt</button>}
      {can('end') && <button className="danger" disabled={busy} onClick={() => setConfirm('end')}>End</button>}
    </div>
    {d.state === 'BLOCKED' && <div className="notice warn" role="alert"><strong>Blocked:</strong> {d.block_reason ?? 'see events'}
      {needsAck && <p><small>A provider call was already sent and did not complete (outcome unknown, timed out, cancelled or partial); the provider may have processed it. “Acknowledge and resume” allows one new attempt; it is never repeated automatically.</small></p>}</div>}
    {snap.awaiting_next && <div className="banner">Manual mode: the next turn ({d.next_role}) starts only when you click “Next turn”.</div>}
    {reports.length > 0 && <div className="notice ok">Report v{reports[0]!.version} ({reports[0]!.status_label}) — <a {...linkProps(`/d/${id}/reports/${reports[0]!.version}`)}>open report</a></div>}
    <ErrorNotice error={err} />
    <DiscoveryActions key={d.version} d={d} onChanged={() => void refresh()} onBranch={() => setBranch({ type: 'discussion' })} />
    <BranchDialog id={id} origin={branch} turns={turns} onClose={() => { setBranch(null); if (location.search) history.replaceState(null, '', location.pathname); }} />
    <div className="tabs" role="tablist">{(['discussion', 'notebook', 'activity', 'files'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t[0]!.toUpperCase() + t.slice(1)}</button>)}</div>
    {wide && <div className="row" style={{ justifyContent: 'flex-end' }}><button className="link" aria-pressed={barHidden} onClick={() => { localStorage.setItem('dlx-nb-hidden', barHidden ? '' : '1'); setBarHidden(!barHidden); }}>{barHidden ? 'Show notebook sidebar' : 'Hide notebook sidebar'}</button></div>}
    <div className={`ws ${barHidden && wide ? 'nobar' : ''}`}>
      <section aria-label="Discussion" hidden={tab === 'activity' || tab === 'files' || (tab === 'notebook' && window.innerWidth < 1100)}>
        <details className="card"><summary>Brief (v{snap.brief.version})</summary><pre style={{ whiteSpace: 'pre-wrap' }}>{snap.brief.original_prompt || '(file-only brief)'}</pre>
          {snap.brief.objective && <p><strong>Objective:</strong> {snap.brief.objective}</p>}
          {snap.brief.attachments.map((a) => <div key={a.id}><a href={`/api/discussions/${id}/attachments/${a.id}/download`}>{a.name}</a> <small className="muted">{a.extraction === 'native' ? 'read by agent tools' : 'text'}</small></div>)}</details>
        {!revealed && <><h2>Independent initial analysis</h2><p className="muted">Both agents work separately on the same brief. Neither sees the other until both have finished; outputs are revealed together.</p>
          <div className="pair">{(['analyst', 'explorer'] as const).map((r) => { const t = initial.filter((x) => x.role === r).at(-1); return <div key={r} className={`card role-bar-${r}`}><RoleTag role={r} provider={PROVIDER_LABEL[r]} />
            {t?.status === 'running' ? <LiveProgress live={live[t.id] ?? []} /> : <p className="muted" aria-live="polite">{!t ? 'waiting' : t.status === 'complete' ? 'finished — waiting for reveal' : `${t.status}: ${t.error ?? ''}`}</p>}
            {t && <ToolActivity id={id} turn={t} live={live[t.id] ?? []} />}</div>; })}</div></>}
        {revealed && turns.some((t) => t.kind === 'initial') && <p className="muted" style={{ textAlign: 'center' }}>— revealed: both initial positions were committed before either was shared —</p>}
        {stream.map((s) => s.node)}
        <div ref={endRef} />
        {!['COMPLETED', 'FAILED'].includes(d.state) && <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }} aria-label="Message the agents">
          <label htmlFor="iv" className="sr-only">Your message</label>
          <textarea id="iv" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a comment, question or instruction — delivered at the next safe point" />
          <div className="row"><label htmlFor="tg" className="sr-only">Recipient</label><select id="tg" value={target} onChange={(e) => setTarget(e.target.value)} style={{ width: 'auto' }}>
            <option value="both">Both agents</option><option value="analyst">Analyst</option><option value="explorer">Explorer</option><option value="observer">Observer (documentation only)</option></select>
            <label htmlFor="tm" className="sr-only">Timing</label><select id="tm" value={timing} onChange={(e) => setTiming(e.target.value as 'next' | 'pause_first')} style={{ width: 'auto' }}><option value="next">Next turn</option><option value="pause_first">Pause first</option></select>
            <span style={{ flex: 1 }} /><button className="primary" disabled={busy || !text.trim()}>Send</button></div>
        </form>}
        {!['COMPLETED', 'FAILED', 'DRAFT'].includes(d.state) && <DirectionPanel key={`dir-${snap.brief.version}`} id={id} snap={snap} onDone={refresh} />}
        {cfg && !['COMPLETED', 'FAILED'].includes(d.state) && <RunSettings key={`cfg-${d.version}`} id={id} cfg={cfg} version={d.version} onDone={refresh} />}
      </section>
      {!(barHidden && wide) && observer}
      {tab === 'files' && <FilesPanel id={id} onJump={(tid) => { if (!tid) return; setTab('discussion'); setTimeout(() => { const el = document.getElementById(`turn-${tid}`); if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } }, 0); }} />}
      {tab === 'activity' && <section aria-label="Activity"><h2>Activity</h2>{turns.map((t) => <div key={t.id} className="card"><RoleTag role={t.role} /> <small>{t.kind} r{t.round} · {t.status}</small><ToolActivity id={id} turn={t} live={live[t.id] ?? []} /></div>)}</section>}
    </div>
    <Confirm open={confirm === 'interrupt'} title="Interrupt the running turn?" confirmLabel="Interrupt" danger onCancel={() => setConfirm(null)} onConfirm={() => { setConfirm(null); void act('interrupt'); }}>
      <p>The active agent process is stopped immediately. Partial output is kept and labelled. The provider may already have processed (and counted) the request.</p></Confirm>
    <Confirm open={confirm === 'end'} title="End the discussion?" confirmLabel="End and write report" danger onCancel={() => setConfirm(null)} onConfirm={() => { setConfirm(null); void act('end'); }}>
      <p>No new debate turns start. The current turn finishes, then the Observer writes the final report within the reserved time.</p></Confirm>
  </div>;
}

/** Structured review output as a readable list instead of raw JSON (the full table is on the report page). */
function ReviewSummary({ text }: { text: string }) {
  type Review = { findings?: Array<{ code?: string; severity?: string; description?: string }> };
  let r: Review | null;
  try { r = JSON.parse(text) as Review; } catch { r = null; }
  if (!r || !Array.isArray(r.findings)) return <div className="body"><Markdown text={text} /></div>;
  return <div className="body">{r.findings.length ? <ul>{r.findings.map((f, i) => <li key={i}><strong>{f.severity ?? '?'}</strong> — {f.description ?? f.code}</li>)}</ul> : <p className="muted">No findings.</p>}
    <small className="muted">Dispositions are listed on the report page.</small></div>;
}
