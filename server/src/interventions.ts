// Durable per-recipient intervention queue (F-032, F-038; PROTOCOL.md "Interventions").
// Committed before acknowledgement, idempotent by client key, delivered at the next safe boundary.
// A delivery whose turn ended ambiguously becomes UNKNOWN and is never re-sent automatically.
import { randomUUID } from 'node:crypto';
import { type Db, tx, now, AppError } from './db.ts';
import { appendEvent } from './events.ts';
import { getDiscussion } from './state.ts';
import { itemRevision } from './knowledge.ts';

export type Target = 'both' | 'analyst' | 'explorer' | 'observer';
export type Role = 'analyst' | 'explorer' | 'observer';
export interface Intervention { id: string; discussion_id: string; target: Target; text: string; timing: 'next' | 'pause_first'; status: string; idempotency_key: string; created_at: string;
  kind?: string; ref_json?: string | null; revision?: number; revises_id?: string | null }
export const NOTEBOOK_ACTIONS = ['deepen', 'challenge', 'verify', 'revisit', 'experiment'] as const;
export interface NotebookRef { item_id: string; revision: number; action: typeof NOTEBOOK_ACTIONS[number] }

const MAX_TEXT = 32_000;
const recipients = (t: Target): Role[] => (t === 'both' ? ['analyst', 'explorer'] : [t]);
const ACCEPTING = ['DRAFT', 'PREFLIGHT', 'INITIAL', 'REVEAL', 'DEBATE', 'PAUSING', 'PAUSED', 'INTERRUPTING', 'BLOCKED'];

export function enqueue(db: Db, o: { discussionId: string; target: Target; text: string; idempotencyKey: string; timing?: 'next' | 'pause_first'; actor: string;
  notebookRef?: NotebookRef; revisesId?: string }): { intervention: Intervention; created: boolean } {
  if (!o.text.trim()) throw new AppError(400, 'empty', 'intervention text is empty');
  if (o.text.length > MAX_TEXT) throw new AppError(413, 'too_large', 'intervention text too long');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(o.idempotencyKey)) throw new AppError(400, 'bad_key', 'invalid idempotency key');
  if (!['both', 'analyst', 'explorer', 'observer'].includes(o.target)) throw new AppError(400, 'bad_target', 'invalid target');
  return tx(db, () => {
    const d = getDiscussion(db, o.discussionId);
    const existing = db.prepare('SELECT * FROM intervention WHERE discussion_id = ? AND idempotency_key = ?').get(o.discussionId, o.idempotencyKey) as Intervention | undefined;
    if (existing) {
      if (existing.text !== o.text || existing.target !== o.target || (existing.revises_id ?? undefined) !== o.revisesId) throw new AppError(409, 'idempotency_mismatch', 'key reused with different content');
      return { intervention: existing, created: false };
    }
    if (!ACCEPTING.includes(d.state)) throw new AppError(409, 'not_accepting', `discussion is ${d.state}`);
    // F-035: a notebook intervention carries an immutable snapshot of the chosen item revision.
    let kind = 'message'; let ref: Record<string, unknown> | null = null;
    if (o.notebookRef) {
      if (!NOTEBOOK_ACTIONS.includes(o.notebookRef.action)) throw new AppError(400, 'bad_action', 'invalid notebook action');
      const it = itemRevision(db, o.discussionId, o.notebookRef.item_id, o.notebookRef.revision);
      kind = 'notebook';
      ref = { item_id: it.id, revision: it.revision, action: o.notebookRef.action, type: it.type, title: it.title, body: it.body, lifecycle: it.lifecycle, evidence_status: it.evidence_status, notebook_version: it.notebook_version };
    }
    // F-039 / F-040: a revision supersedes a still-queued instruction (edit, nothing was sent) or follows up a delivered one.
    let revision = 1; let supersedes = false;
    if (o.revisesId) {
      const prev = db.prepare('SELECT * FROM intervention WHERE id = ? AND discussion_id = ?').get(o.revisesId, o.discussionId) as Intervention | undefined;
      if (!prev) throw new AppError(404, 'not_found', 'revised intervention not found');
      if (prev.status === 'withdrawn' || prev.status === 'superseded') throw new AppError(409, 'not_revisable', `intervention is ${prev.status}`);
      const states = (db.prepare('SELECT state FROM delivery WHERE intervention_id = ?').all(prev.id) as Array<{ state: string }>).map((x) => x.state);
      if (states.some((x) => x === 'claimed' || x === 'unknown')) throw new AppError(409, 'already_claimed', 'the instruction is being delivered right now (or its delivery is uncertain); revise it after the turn');
      if (db.prepare("SELECT 1 FROM intervention WHERE revises_id = ? AND status NOT IN ('withdrawn','superseded')").get(prev.id)) throw new AppError(409, 'already_revised', 'revise the latest revision');
      revision = (prev.revision ?? 1) + 1;
      supersedes = states.every((x) => x === 'queued');
      if (supersedes) {
        db.prepare("UPDATE delivery SET state = 'withdrawn' WHERE intervention_id = ?").run(prev.id);
        db.prepare("UPDATE intervention SET status = 'superseded' WHERE id = ?").run(prev.id);
        appendEvent(db, o.discussionId, 'intervention_superseded', o.actor, { intervention_id: prev.id, by_revision: revision });
      }
    }
    const id = randomUUID(); const t = now();
    db.prepare('INSERT INTO intervention (id, discussion_id, revision, target, kind, text, ref_json, timing, status, idempotency_key, revises_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, o.discussionId, revision, o.target, kind, o.text, ref ? JSON.stringify(ref) : null, o.timing ?? 'next', 'queued', o.idempotencyKey, o.revisesId ?? null, t);
    for (const r of recipients(o.target)) db.prepare("INSERT INTO delivery (intervention_id, role, state) VALUES (?, ?, 'queued')").run(id, r);
    appendEvent(db, o.discussionId, 'intervention_queued', o.actor, { intervention_id: id, target: o.target, timing: o.timing ?? 'next', kind, revision, revises_id: o.revisesId ?? null, edit: supersedes,
      item: ref ? { id: ref.item_id, revision: ref.revision, action: ref.action } : undefined });
    return { intervention: db.prepare('SELECT * FROM intervention WHERE id = ?').get(id) as unknown as Intervention, created: true };
  });
}

/** Claim every queued instruction for a role at a safe boundary, in creation order. */
export function claimForTurn(db: Db, discussionId: string, role: Role, turnId: string): Intervention[] {
  return tx(db, () => {
    const rows = db.prepare(`SELECT i.* FROM delivery d JOIN intervention i ON i.id = d.intervention_id
      WHERE i.discussion_id = ? AND d.role = ? AND d.state = 'queued' ORDER BY i.created_at, i.rowid`).all(discussionId, role) as unknown as Intervention[];
    const t = now();
    for (const r of rows) {
      db.prepare("UPDATE delivery SET state = 'claimed', turn_id = ?, claimed_at = ? WHERE intervention_id = ? AND role = ? AND state = 'queued'").run(turnId, t, r.id, role);
      appendEvent(db, discussionId, 'intervention_claimed', 'controller', { intervention_id: r.id, role }, turnId);
    }
    return rows;
  });
}

/** Instructions delivered to one agent alone in the given turns (PROTOCOL: targeted requests are public to the debate after reveal). */
export function targetedDelivered(db: Db, turnIds: string[]): Intervention[] {
  if (!turnIds.length) return [];
  return db.prepare(`SELECT i.* FROM delivery d JOIN intervention i ON i.id = d.intervention_id
    WHERE d.state = 'delivered' AND i.target IN ('analyst','explorer') AND d.turn_id IN (${turnIds.map(() => '?').join(',')}) ORDER BY i.created_at, i.rowid`).all(...turnIds) as unknown as Intervention[];
}

/** Turn committed successfully: its claimed deliveries are delivered. */
export function markDelivered(db: Db, discussionId: string, turnId: string): number {
  return tx(db, () => {
    const rows = db.prepare("SELECT intervention_id, role FROM delivery WHERE turn_id = ? AND state = 'claimed'").all(turnId) as Array<{ intervention_id: string; role: string }>;
    for (const r of rows) {
      db.prepare("UPDATE delivery SET state = 'delivered', delivered_at = ? WHERE intervention_id = ? AND role = ?").run(now(), r.intervention_id, r.role);
      appendEvent(db, discussionId, 'intervention_delivered', 'controller', r, turnId);
    }
    refreshStatus(db, rows.map((r) => r.intervention_id));
    return rows.length;
  });
}

/** Turn ended ambiguously (crash/unknown submission): never re-queue automatically; the owner decides. */
export function markUnknown(db: Db, discussionId: string, turnId: string): number {
  return tx(db, () => {
    const rows = db.prepare("SELECT intervention_id, role FROM delivery WHERE turn_id = ? AND state = 'claimed'").all(turnId) as Array<{ intervention_id: string; role: string }>;
    for (const r of rows) {
      db.prepare("UPDATE delivery SET state = 'unknown' WHERE intervention_id = ? AND role = ?").run(r.intervention_id, r.role);
      appendEvent(db, discussionId, 'intervention_unknown', 'controller', r, turnId);
    }
    refreshStatus(db, rows.map((r) => r.intervention_id));
    return rows.length;
  });
}

/** The Observer's notebook update was rejected after its turn committed: the documentation instructions it was given are
 *  not in the notebook, so they go back to the queue for the next update instead of counting as delivered (rc.4). */
export function requeueRejected(db: Db, discussionId: string, turnId: string): number {
  return tx(db, () => {
    const rows = db.prepare("SELECT intervention_id, role FROM delivery WHERE turn_id = ? AND role = 'observer' AND state = 'delivered'").all(turnId) as Array<{ intervention_id: string; role: string }>;
    for (const r of rows) {
      db.prepare("UPDATE delivery SET state = 'queued', turn_id = NULL, claimed_at = NULL, delivered_at = NULL WHERE intervention_id = ? AND role = ?").run(r.intervention_id, r.role);
      appendEvent(db, discussionId, 'intervention_requeued', 'controller', { ...r, reason: 'notebook update rejected' }, turnId);
    }
    refreshStatus(db, rows.map((r) => r.intervention_id));
    return rows.length;
  });
}

/** Turn failed BEFORE submission (known not sent): return claims to the queue. */
export function releaseClaims(db: Db, discussionId: string, turnId: string): number {
  return tx(db, () => {
    const r = db.prepare("UPDATE delivery SET state = 'queued', turn_id = NULL, claimed_at = NULL WHERE turn_id = ? AND state = 'claimed'").run(turnId);
    if (Number(r.changes) > 0) appendEvent(db, discussionId, 'intervention_released', 'controller', { turn_id: turnId, count: Number(r.changes) }, turnId);
    return Number(r.changes);
  });
}

/** Withdraw only while no recipient has claimed it (race-safe inside one transaction). */
export function withdraw(db: Db, discussionId: string, interventionId: string, actor: string): void {
  tx(db, () => {
    const states = db.prepare('SELECT d.state FROM delivery d JOIN intervention i ON i.id = d.intervention_id WHERE i.id = ? AND i.discussion_id = ?')
      .all(interventionId, discussionId) as Array<{ state: string }>;
    if (states.length === 0) throw new AppError(404, 'not_found', 'intervention not found');
    if (states.some((s) => s.state !== 'queued')) throw new AppError(409, 'already_claimed', 'intervention already claimed or delivered');
    db.prepare("UPDATE delivery SET state = 'withdrawn' WHERE intervention_id = ?").run(interventionId);
    db.prepare("UPDATE intervention SET status = 'withdrawn' WHERE id = ?").run(interventionId);
    appendEvent(db, discussionId, 'intervention_withdrawn', actor, { intervention_id: interventionId });
  });
}

/** Startup recovery: claims of turns that never committed become UNKNOWN (no blind resubmission). */
export function recoverClaims(db: Db, openTurnIds: (discussionId: string) => Set<string>): number {
  return tx(db, () => {
    const rows = db.prepare("SELECT d.turn_id, i.discussion_id FROM delivery d JOIN intervention i ON i.id = d.intervention_id WHERE d.state = 'claimed' GROUP BY d.turn_id, i.discussion_id").all() as Array<{ turn_id: string; discussion_id: string }>;
    let n = 0;
    for (const r of rows) if (!openTurnIds(r.discussion_id).has(r.turn_id)) n += markUnknown(db, r.discussion_id, r.turn_id);
    return n;
  });
}

function refreshStatus(db: Db, ids: string[]): void {
  for (const id of new Set(ids)) {
    const st = (db.prepare('SELECT state FROM delivery WHERE intervention_id = ?').all(id) as Array<{ state: string }>).map((x) => x.state);
    const status = st.every((s) => s === 'delivered') ? 'delivered' : st.some((s) => s === 'unknown') ? 'unknown' : st.some((s) => s === 'delivered') ? 'partially_delivered' : 'queued';
    db.prepare('UPDATE intervention SET status = ? WHERE id = ?').run(status, id);
  }
}
