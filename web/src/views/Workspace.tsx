// Research workspace (UJ-07/UJ-09, F-014, F-032, F-041, F-042, F-081/082): isolated initial view before reveal,
// chronological stream after, actual tool events, composer with queue + withdraw, controls, observer sidebar.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { get, post, idempotencyKey, type Snapshot, type Turn, type Intervention } from '../api.ts';
import { linkProps, navigate } from '../router.ts';
import { ErrorNotice, Loading, Markdown, RoleTag, Confirm, fmtMs, STATE_LABEL, ROLE_LABEL, agentLine } from '../ui.tsx';
import { Icon, RoleMark } from '../icons.tsx';
import { FilesPanel, DirectionPanel, RunSettings, InterventionCard } from './WorkspacePanels.tsx';
import { UsageSummary, type DiscussionUsage } from './Usage.tsx';
import { DiscoveryActions, BranchDialog, type BranchOrigin } from './Discovery.tsx';
import { t, locale } from '../i18n.ts';
import { toolLabel, type AgentEvent } from '../activity.ts';

interface NotebookResp { notebook: { version: number; through_seq: number; overview: string; items: Array<{ id: string; type: string; title: string; lifecycle: string; evidence_status: string }> }; status: string; observer_job: { state: string; trigger: string; since: string } | null }
type Conn = 'connecting' | 'live' | 'reconnecting' | 'offline';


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
  // Fetched history and live stream merged by seq: a list fetched while the turn was still young must not hide the
  // steps that arrived later (owner 2026-12-06: "63 steps" but an empty tool list).
  const shown = events ? [...new Map([...events, ...live].map((e) => [e.seq, e])).values()].sort((a, b) => a.seq - b.seq) : live;
  const tools = shown.filter((e) => ['tool_start', 'tool_end', 'source', 'artifact', 'plan', 'error', 'reasoning_summary'].includes(e.kind));
  return <details className="tools" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) get<{ events: AgentEvent[] }>(`/api/discussions/${id}/turns/${turn.id}/events`).then((r) => setEvents(r.events), () => {}); }}>
    <summary>{t('Tool activity')}{tools.length ? ` (${tools.length})` : ''}</summary>
    {events && !tools.length && <p>{t('No tool events were reported by the CLI for this turn.')}</p>}
    {tools.map((e) => <div key={e.seq}><small>{toolLabel(e)}</small>
      {e.text && <pre>{e.text}</pre>}{e.data && <pre>{JSON.stringify(e.data, null, 1).slice(0, 4000)}</pre>}</div>)}
  </details>;
}

/** F-014: while a turn runs, show the latest complete interim message / reasoning summary / tool step the CLI reported
 * (provisional; the committed answer replaces it). Token deltas are not shown: structured turns stream raw JSON. */
function LiveProgress({ live }: { live: AgentEvent[] }) {
  const last = [...live].reverse().find((e) => (e.kind === 'message_final' || e.kind === 'reasoning_summary') && e.text);
  const tool = [...live].reverse().find((e) => e.kind === 'tool_start');
  return <div aria-live="polite"><p className="working"><span className="pulse" aria-hidden="true">●</span>{t('Working…')}{live.length ? ` ${t('{n} step(s)', { n: live.length })}` : ''}{tool ? ` · ${toolLabel(tool)}` : ''}</p>
    {last && <div className="body provisional"><small className="chip">{t('provisional')}</small><Markdown text={last.text!.slice(-4000)} /></div>}</div>;
}

const KIND_LABEL = (x: Turn) => x.kind === 'initial' ? t('Initial position') : x.kind === 'notebook' ? t('Notebook update') : x.kind === 'final' ? t('Final synthesis (draft)') : x.kind === 'review' ? t('Independent review of the draft report')
  : x.kind === 'revision' ? t('Revised final report') : x.kind === 'report_revision' ? t('Report revision (your request, {id})', { id: x.id.slice(0, 8) }) : t('Round {n}', { n: x.round });

function TurnCard({ id, t: tr, live, agent, onBranch }: { id: string; t: Turn; live: AgentEvent[]; agent: string; onBranch?: (o: BranchOrigin) => void }) {
  const meta = tr.metadata as { recommendation?: string; metadata_invalid?: boolean; new_insights?: string[]; unresolved_issues?: string[] } | null;
  const label = KIND_LABEL(tr);
  const system = ['notebook', 'final', 'revision', 'report_revision'].includes(tr.kind);
  return <article className={`msg ${system ? 'system-msg' : ''}`} aria-label={`${tr.role} ${label}`} id={`turn-${tr.id}`} tabIndex={-1}>
    <RoleMark role={tr.role} size={32} />
    <div className="msg-main">
      <header><strong className={`role-name role-${tr.role}`}>{ROLE_LABEL[tr.role] ?? tr.role}</strong><span className="meta">{label} · {agent}</span>
        {tr.status !== 'complete' && <span className={`chip ${tr.status === 'running' ? '' : 'warn'}`}>{tr.status === 'running' ? t('working…') : t(tr.status)}</span>}
        {tr.continuity === 'reconstructed' && <span className="chip warn" title={t('The native agent session could not be resumed (or the model changed). This turn ran in a new session whose context was rebuilt from the recorded transcript; provider-side memory of earlier turns was not available.')}>{t('context rebuilt')}</span>}
        {meta?.metadata_invalid && <span className="chip warn" title={t('Structured metadata missing or invalid; defaulted to continue')}>{t('metadata invalid')}</span>}</header>
      {system ? <p className="muted" style={{ margin: 0 }}>{tr.status === 'complete' ? (tr.kind === 'notebook' ? t('Notebook updated.') : t('Report version created — open it from the report link above.')) : tr.error}</p>
        : tr.kind === 'review' && tr.output ? <ReviewSummary text={tr.output} />
        : tr.output ? <div className="body"><Markdown text={tr.output} /></div> : tr.status === 'running' ? <LiveProgress live={live} /> : <p className="muted">{tr.error ?? t('No output.')}</p>}
      {tr.status !== 'complete' && tr.output && <p className="muted"><small>{t('This output is {status} and labelled as such everywhere.', { status: t(tr.status) })}</small></p>}
      <div className="msg-foot">
        {meta?.recommendation && <span className="chip" title={t('The agent\'s recommendation for the discussion')}>{t('recommends {r}', { r: t(meta.recommendation) })}</span>}
        <small className="muted" style={{ padding: '0 8px' }}>{tr.ended_at ? new Date(tr.ended_at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : t('running')} · {fmtMs(tr.active_ms)}</small>
        <ToolActivity id={id} turn={tr} live={live} />
        {onBranch && tr.status === 'complete' && ['initial', 'debate'].includes(tr.kind) && tr.role !== 'observer' && <button className="quiet" onClick={() => onBranch({ type: 'message', id: tr.id, label: `${tr.role} ${label}` })}><Icon name="branch" size={14} />{t('Branch from here')}</button>}</div>
    </div>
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
      const [s, tt, n, r] = await Promise.all([get<Snapshot>(`/api/discussions/${id}`), get<{ turns: Turn[] }>(`/api/discussions/${id}/turns`),
        get<NotebookResp>(`/api/discussions/${id}/notebook`), get<{ reports: Array<{ version: number; status_label: string }> }>(`/api/discussions/${id}/reports`)]);
      setSnap(s); setTurns(tt.turns); setNb(n); setReports(r.reports); setErr(undefined); return s;
    } catch (e) { setErr(e); return null; }
  }, [id]);
  useEffect(() => { setCursor(undefined); void refresh().then((s) => s && setCursor(s.cursor)); }, [id, refresh]);
  // After a page reload the live stream starts at the current cursor: load the steps a running turn already reported,
  // so the step count and the latest activity do not start from zero again (merged with streamed events by seq).
  const seeded = useRef(new Set<string>());
  useEffect(() => {
    for (const x of turns) {
      if (x.status !== 'running' || seeded.current.has(x.id)) continue;
      seeded.current.add(x.id);
      get<{ events: AgentEvent[] }>(`/api/discussions/${id}/turns/${x.id}/events`).then((r) => setLive((l) => {
        const bySeq = new Map([...r.events, ...(l[x.id] ?? [])].map((e) => [e.seq, e]));
        return { ...l, [x.id]: [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-200) };
      }), () => seeded.current.delete(x.id));
    }
  }, [id, turns]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const conn = useDiscussionStream(id, cursor, (kind, data) => {
    if (kind === 'reset') { void refresh().then((s) => s && setCursor(s.cursor)); return; }
    if (kind === 'agent_event' && typeof data.turnId === 'string') { const ev = { seq: data.seq as number, ts: data.ts as string, actor: data.actor as string, ...(data.payload as object) } as AgentEvent; setLive((l) => ({ ...l, [data.turnId as string]: [...(l[data.turnId as string] ?? []), ev].slice(-200) })); return; }
    clearTimeout(timer.current); timer.current = setTimeout(() => void refresh(), 150);
  });
  const [farDown, setFarDown] = useState(false); // long discussions: offer a quick way back to the top (owner 2026-12-06)
  useEffect(() => { const onScroll = () => { atBottom.current = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80; setFarDown(window.scrollY > 1200); }; window.addEventListener('scroll', onScroll, { passive: true }); return () => window.removeEventListener('scroll', onScroll); }, []);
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
  const debateTurns = turns.filter((x) => x.role !== 'observer' || ['final', 'revision', 'report_revision'].includes(x.kind));
  const initial = turns.filter((x) => x.kind === 'initial');
  const agentOf = (role: string) => { const r = cfg?.roles[role as 'analyst']; return r ? agentLine(r) : ''; };
  const stream: Array<{ at: string; node: ReactNode }> = [
    ...debateTurns.filter((x) => revealed || x.kind !== 'initial').map((x) => ({ at: x.started_at, node: <TurnCard key={x.id} id={id} t={x} live={live[x.id] ?? []} agent={agentOf(x.role)} onBranch={setBranch} /> })),
    ...snap.interventions.filter((i: Intervention) => i.status !== 'superseded').map((i: Intervention) => ({ at: i.created_at, node: <InterventionCard key={i.id} id={id} i={i} onChange={() => void refresh()} onError={setErr} /> })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const can = (a: string) => snap.allowed_actions.includes(a);
  // Mirrors the server rule (controller needsAck): submitted, non-complete attempts need explicit acknowledgement.
  const needsAck = turns.some((x) => { if (x.kind === 'notebook') return false; const m = (x.metadata ?? {}) as { acknowledged?: number; submitted?: number };
    return !m.acknowledged && (x.status === 'unknown' || (['failed', 'cancelled', 'partial'].includes(x.status) && m.submitted === 1)); });
  const wide = window.innerWidth > 1100; // F-074: the sidebar can be collapsed on wide screens; below 1100 px it is a tab
  const obsRunning = nb?.observer_job?.state === 'running';
  const observer = <aside className={`observer ${tab === 'notebook' ? 'show' : ''}`} aria-label={t('Observer notebook')}>
    <div className="obs">
      <div className="row between"><RoleTag role="observer" /><a {...linkProps(`/d/${id}/notebook`)} style={{ fontSize: 13.5 }}>{t('Open notebook')}</a></div>
      <p style={{ margin: '8px 0 0' }}><small className="muted">{nb?.notebook.version ? t('Version {v} · through event #{n}', { v: nb.notebook.version, n: nb.notebook.through_seq }) : t('No notebook version yet')}</small>
        {nb && nb.status !== 'current' && <> <span className={nb.status === 'updating' || nb.status === 'queued' ? 'chip' : 'chip warn'}>{t(nb.status)}</span></>}</p>
      {nb?.observer_job && <p className="observer-activity" role="status"><span className={obsRunning ? 'pulse' : ''} aria-hidden="true">●</span><span>{obsRunning
        ? t('Updating the notebook in the background — the debate continues.') : t('Notebook update queued; it starts as soon as the Observer is free.')}</span></p>}
      {nb?.notebook.overview && <div className="md" style={{ marginTop: 12 }}><Markdown text={nb.notebook.overview} /></div>}
      {(nb?.notebook.items.length ?? 0) > 0 && <ul className="obs-items">{nb!.notebook.items.slice(-6).map((i) => <li key={i.id}><small className="muted">{t(i.type.replace('_', ' '))} · {t(i.evidence_status)}</small>{i.title}</li>)}</ul>}
      {['DEBATE', 'PAUSED'].includes(d.state) && <button className="quiet" onClick={() => post(`/api/discussions/${id}/notebook/refresh`).then(refresh, setErr)}><Icon name="refresh" size={14} />{t('Refresh now')}</button>}
    </div></aside>;
  const roundsPct = cfg ? Math.min(100, (d.completed_rounds / cfg.max_rounds) * 100) : 0;
  const timePct = cfg ? Math.min(100, (d.active_ms / cfg.max_active_ms) * 100) : 0;
  const stateDot = ['DEBATE', 'INITIAL', 'REVEAL', 'PREFLIGHT', 'FINALIZING'].includes(d.state) ? 'live' : ['BLOCKED', 'FAILED'].includes(d.state) ? 'fail' : d.state === 'COMPLETED' ? 'ok' : 'warn';

  return <div>
    <div className="ws-head">
      <div style={{ minWidth: 0, flex: '1 1 420px' }}>
        <h1>{d.title || t('Untitled discussion')}</h1>
        <div className="statusbar" role="status" aria-live="polite">
          <span className="state"><span className={`dot ${stateDot}`} aria-hidden="true" />{STATE_LABEL[d.state] ?? d.state}</span>
          <span>{cfg ? t('Round {n} of {m}', { n: Math.max(d.completed_rounds, 1), m: cfg.max_rounds }) : t('Round {n}', { n: Math.max(d.completed_rounds, 1) })} <span className="meter" aria-hidden="true"><i style={{ width: `${roundsPct}%` }} /></span></span>
          <span>{cfg ? t('{a} of {b}', { a: fmtMs(d.active_ms), b: fmtMs(cfg.max_active_ms) }) : fmtMs(d.active_ms)} <span className="meter" aria-hidden="true"><i style={{ width: `${timePct}%` }} /></span></span>
          {conn === 'reconnecting' || conn === 'offline' ? <span className="chip warn">{t(conn)}</span> : null}
        </div>
      </div>
      <div className="controls">
        {can('pause') && <button disabled={busy} onClick={() => act('pause')}><Icon name="pause" size={16} />{t('Pause')}</button>}
        {can('resume') && <button className="primary" disabled={busy} onClick={() => act('resume', needsAck ? { acknowledge_unknown: true } : {})}><Icon name="play" size={16} />{needsAck ? t('Acknowledge and resume') : t('Resume')}</button>}
        {snap.awaiting_next && <button className="primary" disabled={busy} onClick={() => act('next')}><Icon name="next" size={16} />{t('Next turn')}</button>}
        {can('interrupt') && <button disabled={busy} onClick={() => setConfirm('interrupt')}>{t('Interrupt')}</button>}
        {can('end') && <button className="danger" disabled={busy} onClick={() => setConfirm('end')}><Icon name="stop" size={14} />{t('End')}</button>}
      </div>
    </div>
    {cfg && <div className="agent-strip" aria-label={t('Agents')}>{(['analyst', 'explorer', 'observer'] as const).map((r) => <span key={r}><RoleMark role={r} size={20} /><b className={`role-${r}`}>{ROLE_LABEL[r]}</b>{agentOf(r)}</span>)}</div>}
    <UsageLine id={id} finished={turns.filter((x) => x.status !== 'running').length} />
    {d.state === 'BLOCKED' && <div className="notice warn" role="alert"><strong>{t('Blocked:')}</strong> {d.block_reason ? t(d.block_reason) : t('see events')}
      {needsAck && <p style={{ margin: '6px 0 0' }}><small>{t('A provider call was already sent and did not complete (outcome unknown, timed out, cancelled or partial); the provider may have processed it. “Acknowledge and resume” allows one new attempt; it is never repeated automatically.')}</small></p>}</div>}
    {snap.awaiting_next && <div className="banner">{t('Manual mode: the next turn ({role}) starts only when you click “Next turn”.', { role: ROLE_LABEL[d.next_role ?? ''] ?? d.next_role ?? '' })}</div>}
    {reports.length > 0 && <div className="notice ok row between"><span><Icon name="report" size={16} /> {t('Report')} v{reports[0]!.version} ({t(reports[0]!.status_label)})</span><a {...linkProps(`/d/${id}/reports/${reports[0]!.version}`)}>{t('Open report')}</a></div>}
    <ErrorNotice error={err} />
    <DiscoveryActions key={d.version} d={d} onChanged={() => void refresh()} onBranch={() => setBranch({ type: 'discussion' })} />
    <BranchDialog id={id} origin={branch} turns={turns} onClose={() => { setBranch(null); if (location.search) history.replaceState(null, '', location.pathname); }} />
    <div className="tabs"><div role="tablist" aria-label={t('Workspace view')} className="tablist">{(['discussion', 'notebook', 'activity', 'files'] as const).map((x) => <button key={x} role="tab" aria-selected={tab === x} onClick={(e) => { setTab(x); const bar = (e.currentTarget as HTMLElement).closest('.tabs'); if (!wide && bar && bar.getBoundingClientRect().top < 70) setTimeout(() => window.scrollTo({ top: window.scrollY + (bar.parentElement?.querySelector('.ws')?.getBoundingClientRect().top ?? 0) - 120 }), 0); }}
      hidden={x === 'notebook' && wide}>{{ discussion: t('Discussion'), notebook: t('Notebook'), activity: t('Activity'), files: t('Files') }[x]}{x === 'notebook' && obsRunning ? ' •' : ''}</button>)}</div>
      {/* rc.3 mobile: the tab bar stays reachable while scrolling a long discussion, with the essential controls beside it. */}
      {!wide && <div className="ws-mini" role="group" aria-label={t('Discussion controls')}>
        {can('pause') && <button disabled={busy} onClick={() => act('pause')} aria-label={t('Pause')}><Icon name="pause" size={14} /></button>}
        {can('resume') && <button className="primary" disabled={busy} onClick={() => act('resume', needsAck ? { acknowledge_unknown: true } : {})} aria-label={needsAck ? t('Acknowledge and resume') : t('Resume')}><Icon name="play" size={14} /></button>}
        {snap.awaiting_next && <button className="primary" disabled={busy} onClick={() => act('next')} aria-label={t('Next turn')}><Icon name="next" size={14} /></button>}
        {!['COMPLETED', 'FAILED'].includes(d.state) && <button onClick={() => { setTab('discussion'); setTimeout(() => { endRef.current?.scrollIntoView({ block: 'end' }); (document.getElementById('iv') as HTMLTextAreaElement | null)?.focus({ preventScroll: true }); }, 0); }} aria-label={t('Write a message')}><Icon name="send" size={14} /></button>}
      </div>}
      {wide && <><span className="spacer" /><button className="quiet" aria-pressed={barHidden} onClick={() => { localStorage.setItem('dlx-nb-hidden', barHidden ? '' : '1'); setBarHidden(!barHidden); }}><Icon name="sidebar" size={14} />{barHidden ? t('Show notebook') : t('Hide notebook')}</button></>}</div>
    <div className={`ws ${barHidden && wide ? 'nobar' : ''}`}>
      <section aria-label={t('Discussion')} hidden={tab === 'activity' || tab === 'files' || (tab === 'notebook' && window.innerWidth < 1100)}>
        <details className="card"><summary>{t('Brief · version {v}', { v: snap.brief.version })}</summary><div style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{snap.brief.original_prompt || t('(file-only brief)')}</div>
          {snap.brief.objective && <p><strong>{t('Objective:')}</strong> {snap.brief.objective}</p>}
          {snap.brief.attachments.map((a) => <div key={a.id}><a href={`/api/discussions/${id}/attachments/${a.id}/download`}>{a.name}</a> <small className="muted">{a.extraction === 'native' ? t('read by agent tools') : t('text')}</small></div>)}</details>
        {!revealed && <><h2>{t('Independent initial analysis')}</h2><p className="muted">{t('Both agents work separately on the same brief. Neither sees the other until both have finished; the positions are revealed together.')}</p>
          <div className="pair">{(['analyst', 'explorer'] as const).map((r) => { const it = initial.filter((x) => x.role === r).at(-1); return <div key={r} className={`lane ${r}`}>
            <div className="row" style={{ gap: 10 }}><RoleMark role={r} size={30} /><div><strong className={`role-name role-${r}`}>{ROLE_LABEL[r]}</strong><br /><small className="muted">{agentOf(r)}</small></div></div>
            {it?.status === 'running' ? <div style={{ marginTop: 12 }}><LiveProgress live={live[it.id] ?? []} /></div> : <p className="seal" aria-live="polite"><Icon name={it?.status === 'complete' ? 'check' : 'clock'} size={16} />{!it ? t('Waiting to start') : it.status === 'complete' ? t('Position committed — sealed until both are done') : `${t(it.status)}: ${it.error ?? ''}`}</p>}
            {it && <ToolActivity id={id} turn={it} live={live[it.id] ?? []} />}</div>; })}</div></>}
        {revealed && turns.some((x) => x.kind === 'initial') && <div className="reveal-line">{t('Revealed together · both initial positions were committed before either was shared')}</div>}
        {stream.map((s) => s.node)}
        <div ref={endRef} />
        {farDown && <button type="button" className="to-top" onClick={() => { window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); (document.querySelector('main h1') as HTMLElement | null)?.focus?.(); }}><Icon name="back" size={16} />{t('Back to top')}</button>}
        {!['COMPLETED', 'FAILED'].includes(d.state) && <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }} aria-label={t('Message the agents')}>
          <div className="composer-box">
            <label htmlFor="iv" className="sr-only">{t('Your message')}</label>
            <textarea id="iv" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Add a comment, question or instruction…')}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }} />
            <div className="composer-tools">
              <label htmlFor="tg" className="sr-only">{t('Send to')}</label><select id="tg" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="both">{t('Both agents')}</option><option value="analyst">{ROLE_LABEL.analyst}</option><option value="explorer">{ROLE_LABEL.explorer}</option><option value="observer">{t('Observer (notes only)')}</option></select>
              <label htmlFor="tm" className="sr-only">{t('Timing')}</label><select id="tm" value={timing} onChange={(e) => setTiming(e.target.value as 'next' | 'pause_first')}><option value="next">{t('Next turn')}</option><option value="pause_first">{t('Pause first')}</option></select>
              <span className="spacer" /><button className="primary" disabled={busy || !text.trim()} aria-label={t('Send')}><Icon name="send" size={16} /><span className="hide-narrow">{t('Send')}</span></button></div>
          </div>
          <div className="composer-hint">{t('Delivered at the next safe point — a running turn is never changed. Queued messages can be edited or withdrawn until delivered.')}</div>
        </form>}
        {!['COMPLETED', 'FAILED', 'DRAFT'].includes(d.state) && <DirectionPanel key={`dir-${snap.brief.version}`} id={id} snap={snap} onDone={refresh} />}
        {cfg && !['COMPLETED', 'FAILED'].includes(d.state) && <RunSettings key={`cfg-${d.version}`} id={id} cfg={cfg} version={d.version} onDone={refresh} />}
      </section>
      {!(barHidden && wide) && observer}
      {tab === 'files' && <FilesPanel id={id} onJump={(tid) => { if (!tid) return; setTab('discussion'); setTimeout(() => { const el = document.getElementById(`turn-${tid}`); if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } }, 0); }} />}
      {tab === 'activity' && <section aria-label={t('Activity')}><h2>{t('Activity')}</h2><ul className="plain">{turns.map((x) => <li key={x.id}><div className="row"><RoleTag role={x.role} /><small className="muted">{KIND_LABEL(x)} · {t(x.status)}</small></div><ToolActivity id={id} turn={x} live={live[x.id] ?? []} /></li>)}</ul></section>}
    </div>
    <Confirm open={confirm === 'interrupt'} title={t('Interrupt the running turn?')} confirmLabel={t('Interrupt')} danger onCancel={() => setConfirm(null)} onConfirm={() => { setConfirm(null); void act('interrupt'); }}>
      <p>{t('The active agent process is stopped immediately. Partial output is kept and labelled. The provider may already have processed (and counted) the request.')}</p></Confirm>
    <Confirm open={confirm === 'end'} title={t('End the discussion?')} confirmLabel={t('End and write report')} danger onCancel={() => setConfirm(null)} onConfirm={() => { setConfirm(null); void act('end'); }}>
      <p>{t('No new debate turns start. The current turn finishes, then the Observer writes the final report within the reserved time.')}</p></Confirm>
  </div>;
}

/** F-099: quiet usage summary; reloads only when another call has finished. */
function UsageLine({ id, finished }: { id: string; finished: number }) {
  const [u, setU] = useState<DiscussionUsage | null>(null);
  useEffect(() => { let live = true; get<{ usage: DiscussionUsage }>(`/api/discussions/${id}/usage`).then((r) => { if (live) setU(r.usage); }, () => {}); return () => { live = false; }; }, [id, finished]);
  if (!u || (!u.recorded && !u.unrecorded_calls)) return null;
  return <UsageSummary u={u} title={t('Usage')} />;
}

/** Structured review output as a readable list instead of raw JSON (the full table is on the report page). */
function ReviewSummary({ text }: { text: string }) {
  type Review = { findings?: Array<{ code?: string; severity?: string; description?: string }> };
  let r: Review | null;
  try { r = JSON.parse(text) as Review; } catch { r = null; }
  if (!r || !Array.isArray(r.findings)) return <div className="body"><Markdown text={text} /></div>;
  return <div className="body">{r.findings.length ? <ul>{r.findings.map((f, i) => <li key={i}><strong>{f.severity ? t(f.severity) : '?'}</strong> — {f.description ?? f.code}</li>)}</ul> : <p className="muted">{t('No findings.')}</p>}
    <small className="muted">{t('Dispositions are listed on the report page.')}</small></div>;
}
