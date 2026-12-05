// Server-Sent Events with replay (ARCHITECTURE.md SSE): monotonic id per discussion, replay after
// Last-Event-ID, reset when the cursor is outside the retained range, heartbeat without id.
// The DB is authoritative: live notifications only trigger a re-read after the client's cursor,
// so duplicates and out-of-order notifications cannot produce duplicate or missing frames.
import type { ServerResponse } from 'node:http';
import type { Db } from './db.ts';
import { eventsAfter, seqBounds, journalBus } from './events.ts';

export function parseCursor(lastEventId: string | string[] | undefined): number | 'invalid' {
  if (lastEventId === undefined) return 0;
  const v = Array.isArray(lastEventId) ? lastEventId[0] : lastEventId;
  if (!v || !/^\d{1,15}$/.test(v)) return 'invalid';
  return Number(v);
}

export function openEventStream(db: Db, discussionId: string, res: ServerResponse, lastEventId: string | string[] | undefined, heartbeatMs = 15_000, stillAuthorized: () => boolean = () => true): () => void {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' });
  let cursor = 0;
  const parsed = parseCursor(lastEventId);
  const { min, max } = seqBounds(db, discussionId);
  if (parsed === 'invalid' || parsed > max || (parsed > 0 && min > 0 && parsed < min - 1)) {
    // Client must refetch the authoritative snapshot; then reconnect with the snapshot's cursor.
    res.write(`event: reset\ndata: ${JSON.stringify({ reason: parsed === 'invalid' ? 'invalid_cursor' : 'cursor_out_of_range', latest_seq: max })}\n\n`);
    res.end();
    return () => {};
  }
  cursor = parsed;
  let flushing = false, closed = false;
  const flush = () => {
    if (flushing || closed) return;
    flushing = true;
    try {
      for (;;) {
        const batch = eventsAfter(db, discussionId, cursor, 200);
        for (const e of batch) {
          res.write(`id: ${e.seq}\nevent: ${e.kind}\ndata: ${JSON.stringify({ seq: e.seq, ts: e.ts, actor: e.actor, turnId: e.turn_id, payload: e.payload, redacted: e.redacted })}\n\n`);
          cursor = e.seq;
        }
        if (batch.length < 200) break;
      }
    } finally { flushing = false; }
  };
  const onEvent = (id: string) => { if (id === discussionId) flush(); };
  journalBus.on('event', onEvent);
  // The session is re-checked on every heartbeat: logout, expiry or a password change ends the stream.
  const hb = setInterval(() => {
    let ok = false; try { ok = stillAuthorized(); } catch { ok = false; }
    if (!ok) { res.write('event: reset\ndata: {"reason":"unauthenticated"}\n\n'); close(); res.end(); return; }
    res.write(': heartbeat\n\n');
  }, heartbeatMs);
  hb.unref();
  const close = () => { if (closed) return; closed = true; clearInterval(hb); journalBus.off('event', onEvent); };
  res.on('close', close);
  flush();
  return close;
}
