// Deterministic discussion state machine (PROTOCOL.md). The controller is the only writer of lifecycle
// state; every change is version-checked, transactional and journalled.
import { randomUUID } from 'node:crypto';
import { type Db, tx, now, AppError } from './db.ts';
import { appendEvent } from './events.ts';
import { indexDoc } from './search.ts';
import { PROFILES } from './prompts.ts';

export const STATES = ['DRAFT', 'PREFLIGHT', 'INITIAL', 'REVEAL', 'DEBATE', 'PAUSING', 'PAUSED', 'INTERRUPTING', 'FINALIZING', 'COMPLETED', 'BLOCKED', 'FAILED'] as const;
export type State = typeof STATES[number];
export type Action = 'start' | 'preflight_ok_independent' | 'preflight_ok_sequential' | 'reveal' | 'debate' | 'pause' | 'paused' | 'interrupt' | 'interrupted'
  | 'resume' | 'end' | 'complete' | 'block' | 'fail';

const RUNNING: State[] = ['INITIAL', 'REVEAL', 'DEBATE'];
/** Allowed source states per action and the target ('@resume' = state stored when pausing/blocking). */
const TABLE: Record<Action, { from: State[]; to: State | '@resume' }> = {
  start: { from: ['DRAFT'], to: 'PREFLIGHT' },
  preflight_ok_independent: { from: ['PREFLIGHT'], to: 'INITIAL' },
  preflight_ok_sequential: { from: ['PREFLIGHT'], to: 'DEBATE' },
  reveal: { from: ['INITIAL'], to: 'REVEAL' },
  debate: { from: ['REVEAL'], to: 'DEBATE' },
  pause: { from: RUNNING, to: 'PAUSING' },
  paused: { from: ['PAUSING'], to: 'PAUSED' },
  interrupt: { from: [...RUNNING, 'PAUSING', 'FINALIZING'], to: 'INTERRUPTING' },
  interrupted: { from: ['INTERRUPTING'], to: 'PAUSED' },
  resume: { from: ['PAUSED', 'BLOCKED'], to: '@resume' },
  end: { from: [...RUNNING, 'PAUSING', 'PAUSED', 'INTERRUPTING', 'BLOCKED'], to: 'FINALIZING' },
  complete: { from: ['FINALIZING'], to: 'COMPLETED' },
  block: { from: ['PREFLIGHT', ...RUNNING, 'PAUSING', 'PAUSED', 'FINALIZING'], to: 'BLOCKED' },
  fail: { from: ['PREFLIGHT', ...RUNNING, 'PAUSING', 'INTERRUPTING', 'FINALIZING'], to: 'FAILED' },
};

export interface DiscussionRow { id: string; title: string; profile: string; state: State; resume_state: State | null; version: number; epoch: number; parent_id: string | null; completed_rounds: number; next_role: string | null; active_ms: number; brief_version: number; config_version: number; manual_next: number; block_reason: string | null; archived_at: string | null; created_at: string; updated_at: string }

export function createDiscussion(db: Db, o: { title?: string; profile?: string; prompt: string; actor: string }): DiscussionRow {
  const id = randomUUID();
  if (o.profile !== undefined && !(PROFILES as readonly string[]).includes(o.profile)) throw new AppError(400, 'bad_profile', `unknown profile ${o.profile}`);
  return tx(db, () => {
    const t = now();
    db.prepare('INSERT INTO discussion (id, title, profile, state, created_at, updated_at, brief_version) VALUES (?, ?, ?, ?, ?, ?, 1)')
      .run(id, o.title ?? '', o.profile ?? 'auto', 'DRAFT', t, t);
    db.prepare('INSERT INTO brief (discussion_id, version, original_prompt, author, created_at) VALUES (?, 1, ?, ?, ?)').run(id, o.prompt, o.actor, t);
    indexDoc(db, id, 'brief', 'v1', 'Brief v1', o.prompt);
    appendEvent(db, id, 'discussion_created', o.actor, { brief_version: 1 });
    return getDiscussion(db, id);
  });
}

export function getDiscussion(db: Db, id: string): DiscussionRow {
  const r = db.prepare('SELECT * FROM discussion WHERE id = ?').get(id) as DiscussionRow | undefined;
  if (!r) throw new AppError(404, 'not_found', 'discussion not found');
  return r;
}

export function allowedActions(state: State): Action[] {
  return (Object.keys(TABLE) as Action[]).filter((a) => TABLE[a].from.includes(state));
}

/** Apply an action atomically. expectedVersion (optimistic concurrency) is mandatory for user-initiated actions. */
export function transition(db: Db, id: string, action: Action, o: { actor: string; expectedVersion?: number; reason?: string }): DiscussionRow {
  return tx(db, () => {
    const d = getDiscussion(db, id);
    if (o.expectedVersion !== undefined && o.expectedVersion !== d.version) {
      throw new AppError(409, 'version_conflict', `expected version ${o.expectedVersion}, current ${d.version}`);
    }
    const rule = TABLE[action];
    if (!rule.from.includes(d.state)) throw new AppError(409, 'invalid_transition', `${action} not allowed in ${d.state}`);
    let to: State;
    if (rule.to === '@resume') {
      if (!d.resume_state) throw new AppError(409, 'no_checkpoint', 'no state to resume');
      to = d.resume_state;
    } else to = rule.to;
    // Remember where to continue: pausing/interrupting/blocking keep the last running state.
    let resume: State | null = d.resume_state;
    if (['pause', 'interrupt', 'block'].includes(action) && [...RUNNING, 'PREFLIGHT', 'FINALIZING'].includes(d.state)) resume = d.state;
    if (action === 'resume' || to === 'COMPLETED' || to === 'FAILED' || to === 'FINALIZING') resume = null;
    db.prepare('UPDATE discussion SET state = ?, resume_state = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?')
      .run(to, resume, now(), id, d.version);
    appendEvent(db, id, 'state_changed', o.actor, { action, from: d.state, to, reason: o.reason ?? null });
    if (['FINALIZING', 'COMPLETED', 'BLOCKED', 'FAILED'].includes(to)) dropQueuedRefresh(db, id, to);
    if (to === 'COMPLETED' || to === 'FAILED') expireUndelivered(db, id, to);
    return getDiscussion(db, id);
  });
}

/** The run ended: instructions no agent claimed can no longer be delivered. They are marked "not_delivered" (with an
 *  event) instead of staying "queued" forever; a reopened discussion starts without them (the owner can send them again). */
function expireUndelivered(db: Db, id: string, to: State): void {
  const rows = db.prepare("SELECT DISTINCT i.id FROM intervention i JOIN delivery d ON d.intervention_id = i.id WHERE i.discussion_id = ? AND d.state = 'queued'").all(id) as Array<{ id: string }>;
  for (const r of rows) {
    db.prepare("UPDATE delivery SET state = 'not_delivered' WHERE intervention_id = ? AND state = 'queued'").run(r.id);
    const st = (db.prepare('SELECT state FROM delivery WHERE intervention_id = ?').all(r.id) as Array<{ state: string }>).map((x) => x.state);
    const status = st.some((x) => x === 'unknown') ? 'unknown' : st.some((x) => x === 'delivered') ? 'partially_delivered' : 'not_delivered';
    db.prepare('UPDATE intervention SET status = ? WHERE id = ?').run(status, r.id);
    appendEvent(db, id, 'intervention_not_delivered', 'controller', { intervention_id: r.id, reason: to === 'COMPLETED' ? 'discussion ended before a recipient took it' : 'discussion failed before a recipient took it' });
  }
}

/** A queued notebook refresh only runs in DEBATE/PAUSED; leaving those for good makes it obsolete (the final
 * reconciliation covers ending). Dropping it keeps it from waiting forever and from blocking other discussions. */
export function dropQueuedRefresh(db: Db, id: string, state: string): void {
  const jobs = db.prepare("SELECT id FROM job WHERE discussion_id = ? AND kind = 'notebook_refresh' AND state = 'queued'").all(id) as Array<{ id: string }>;
  for (const j of jobs) {
    db.prepare("UPDATE job SET state = 'failed', updated_at = ? WHERE id = ?").run(now(), j.id);
    appendEvent(db, id, 'job_failed', 'controller', { job_id: j.id, kind: 'notebook_refresh', reason: `discussion moved to ${state}; request a new refresh if still needed` });
  }
}

/**
 * One active debate at a time (V0.1): another discussion that is running, or that has a queued/running
 * background job (e.g. a manual notebook refresh while PAUSED), makes this one wait.
 */
export function busyGate(db: Db, id: string): void {
  const busy = db.prepare(`SELECT id FROM discussion WHERE id != ? AND archived_at IS NULL AND (state IN ('PREFLIGHT','INITIAL','REVEAL','DEBATE','PAUSING','INTERRUPTING','FINALIZING')
    OR id IN (SELECT discussion_id FROM job WHERE state IN ('queued','running'))) LIMIT 1`).get(id) as { id: string } | undefined;
  if (busy) throw new AppError(409, 'busy', 'another discussion is running; pause, end or wait for it first');
}
