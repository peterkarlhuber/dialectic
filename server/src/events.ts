// Append-only, per-discussion sequenced event journal (PROTOCOL.md "Events persisted …").
// seq is monotonic per discussion and assigned inside the caller's transaction.
import { EventEmitter } from 'node:events';
import { type Db, tx, now } from './db.ts';

export interface StoredEvent { discussion_id: string; seq: number; turn_id: string | null; kind: string; actor: string; ts: string; payload: unknown; redacted: boolean }

/** In-process notifier for live SSE subscribers. Carries only (discussionId, seq); the DB stays authoritative. */
export const journalBus = new EventEmitter();
journalBus.setMaxListeners(1000);

export function appendEvent(db: Db, discussionId: string, kind: string, actor: string, payload: unknown, turnId: string | null = null, redacted = false): number {
  const seq = tx(db, () => {
    const r = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM event WHERE discussion_id = ?').get(discussionId) as { s: number };
    db.prepare('INSERT INTO event (discussion_id, seq, turn_id, kind, actor, ts, payload_json, redacted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(discussionId, r.s, turnId, kind, actor, now(), JSON.stringify(payload ?? null), redacted ? 1 : 0);
    return r.s;
  });
  // Notify after the statement; subscribers re-read committed rows (outer transactions commit before they read).
  queueMicrotask(() => journalBus.emit('event', discussionId, seq));
  return seq;
}

type Row = { discussion_id: string; seq: number; turn_id: string | null; kind: string; actor: string; ts: string; payload_json: string; redacted: number };
const toEvent = (r: Row): StoredEvent => ({ discussion_id: r.discussion_id, seq: r.seq, turn_id: r.turn_id, kind: r.kind, actor: r.actor, ts: r.ts, payload: JSON.parse(r.payload_json), redacted: r.redacted === 1 });

export function eventsAfter(db: Db, discussionId: string, afterSeq: number, limit = 500): StoredEvent[] {
  return (db.prepare('SELECT * FROM event WHERE discussion_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(discussionId, afterSeq, limit) as Row[]).map(toEvent);
}

export function seqBounds(db: Db, discussionId: string): { min: number; max: number } {
  const r = db.prepare('SELECT COALESCE(MIN(seq), 0) AS min, COALESCE(MAX(seq), 0) AS max FROM event WHERE discussion_id = ?').get(discussionId) as { min: number; max: number };
  return r;
}
