import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDiscussion } from '../src/state.ts';
import { appendEvent, journalBus } from '../src/events.ts';
import { openEventStream } from '../src/sse.ts';
import { tempDb } from './helpers.ts';
import type { Db } from '../src/db.ts';

function serve(db: Db, id: string): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => openEventStream(db, id, res, req.headers['last-event-id'], 50));
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: (server.address() as AddressInfo).port })));
}

/** Read SSE frames until `until` returns true or timeout; returns parsed frames. */
function read(port: number, lastId: string | undefined, until: (f: Array<{ id?: string; event?: string }>) => boolean, ms = 2000): Promise<Array<{ id?: string; event?: string; data?: string }>> {
  return new Promise((resolve) => {
    const frames: Array<{ id?: string; event?: string; data?: string }> = [];
    const req = request({ host: '127.0.0.1', port, headers: lastId ? { 'last-event-id': lastId } : {} }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        buf += c; let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          if (block.startsWith(':')) continue;
          const f: Record<string, string> = {};
          for (const line of block.split('\n')) { const k = line.slice(0, line.indexOf(':')); f[k] = line.slice(line.indexOf(':') + 2); }
          frames.push(f);
        }
        if (until(frames)) { req.destroy(); resolve(frames); }
      });
      res.on('end', () => resolve(frames));
    });
    req.on('error', () => resolve(frames));
    setTimeout(() => { req.destroy(); resolve(frames); }, ms).unref();
    req.end();
  });
}

test('T-REPLAY: reconnect with Last-Event-ID replays only missed events, no duplicates', async () => {
  const { db } = tempDb();
  const { id } = createDiscussion(db, { prompt: 'p', actor: 'o' });
  for (let i = 0; i < 4; i++) appendEvent(db, id, 'turn_delta', 'analyst', { i });
  const { server, port } = await serve(db, id);
  const first = await read(port, undefined, (f) => f.length >= 5);
  assert.deepEqual(first.map((f) => f.id), ['1', '2', '3', '4', '5']);
  appendEvent(db, id, 'turn_final', 'analyst', { done: true }); // while "offline"
  const second = await read(port, '3', (f) => f.length >= 3);
  assert.deepEqual(second.map((f) => f.id), ['4', '5', '6']);
  server.close();
});

test('T-REPLAY: live events arrive in order; duplicate/out-of-order notifications do not duplicate frames', async () => {
  const { db } = tempDb();
  const { id } = createDiscussion(db, { prompt: 'p', actor: 'o' });
  const { server, port } = await serve(db, id);
  const pending = read(port, '1', (f) => f.length >= 3);
  await new Promise((r) => setTimeout(r, 100));
  appendEvent(db, id, 'a', 'x', 1); appendEvent(db, id, 'b', 'x', 2);
  journalBus.emit('event', id, 2); journalBus.emit('event', id, 1); // spurious, reordered notifications
  appendEvent(db, id, 'c', 'x', 3);
  const frames = await pending;
  assert.deepEqual(frames.map((f) => `${f.id}:${f.event}`), ['2:a', '3:b', '4:c']);
  server.close();
});

test('T-REPLAY: invalid or out-of-range cursor yields a reset event (client refetches snapshot)', async () => {
  const { db } = tempDb();
  const { id } = createDiscussion(db, { prompt: 'p', actor: 'o' });
  const { server, port } = await serve(db, id);
  for (const bad of ['abc', '999']) {
    const f = await read(port, bad, (x) => x.length >= 1);
    assert.equal(f[0]!.event, 'reset');
  }
  server.close();
});

test('T-REPLAY: committed content identical after reload (payload round-trip, unicode)', async () => {
  const { db } = tempDb();
  const { id } = createDiscussion(db, { prompt: 'p', actor: 'o' });
  const payload = { text: 'Grüße — ∑ n² ≠ 🧠', nested: { a: [1, 2] } };
  appendEvent(db, id, 'turn_final', 'explorer', payload);
  const { server, port } = await serve(db, id);
  const f = await read(port, '1', (x) => x.length >= 1);
  assert.deepEqual(JSON.parse(f[0]!.data!).payload, payload);
  server.close();
});

test('review #9: the stream ends at the next heartbeat once the session is no longer valid', async () => {
  const { db } = tempDb();
  const d = createDiscussion(db, { prompt: 'p', actor: 'owner' });
  let valid = true;
  const server = createServer((req, res) => openEventStream(db, d.id, res, '0', 30, () => valid));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  try {
    const p = read(port, '0', (f) => f.some((x) => x.event === 'reset'), 3000);
    setTimeout(() => { valid = false; }, 100);
    const frames = await p;
    const reset = frames.find((x) => x.event === 'reset');
    assert.ok(reset, 'reset frame sent'); assert.match(reset!.data!, /unauthenticated/);
  } finally { server.close(); }
});
