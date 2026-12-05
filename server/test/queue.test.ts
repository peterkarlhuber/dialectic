import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, AppError } from '../src/db.ts';
import { createDiscussion } from '../src/state.ts';
import { enqueue, claimForTurn, markDelivered, markUnknown, releaseClaims, withdraw, recoverClaims } from '../src/interventions.ts';
import { tempDb } from './helpers.ts';

const mk = () => { const { db, path } = tempDb(); const d = createDiscussion(db, { prompt: 'brief', actor: 'owner' }); return { db, path, id: d.id }; };
const err = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return e instanceof AppError ? `${e.status}:${e.code}` : String(e); } };

test('T-QUEUE: same idempotency key → same intervention, no duplicate; different content → 409', () => {
  const { db, id } = mk();
  const a = enqueue(db, { discussionId: id, target: 'both', text: 'Check n=40', idempotencyKey: 'key-00000001', actor: 'owner' });
  const b = enqueue(db, { discussionId: id, target: 'both', text: 'Check n=40', idempotencyKey: 'key-00000001', actor: 'owner' });
  assert.equal(a.created, true); assert.equal(b.created, false); assert.equal(a.intervention.id, b.intervention.id);
  assert.equal(err(() => enqueue(db, { discussionId: id, target: 'both', text: 'other', idempotencyKey: 'key-00000001', actor: 'owner' })), '409:idempotency_mismatch');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM delivery').get() as { n: number }).n, 2);
});

test('T-QUEUE: per-recipient ordering, exact original text, targeted delivery', () => {
  const { db, id } = mk();
  const texts = ['first  (exact spacing)\n', 'second', 'third'];
  enqueue(db, { discussionId: id, target: 'analyst', text: texts[0]!, idempotencyKey: 'k-00000001', actor: 'o' });
  enqueue(db, { discussionId: id, target: 'both', text: texts[1]!, idempotencyKey: 'k-00000002', actor: 'o' });
  enqueue(db, { discussionId: id, target: 'explorer', text: texts[2]!, idempotencyKey: 'k-00000003', actor: 'o' });
  assert.deepEqual(claimForTurn(db, id, 'analyst', 't1').map((i) => i.text), [texts[0], texts[1]]);
  assert.deepEqual(claimForTurn(db, id, 'explorer', 't2').map((i) => i.text), [texts[1], texts[2]]);
  assert.deepEqual(claimForTurn(db, id, 'analyst', 't3'), []);
});

test('T-QUEUE: crash before submission releases claims; after submission becomes UNKNOWN, never re-queued', () => {
  const { db, id } = mk();
  enqueue(db, { discussionId: id, target: 'analyst', text: 'x', idempotencyKey: 'k-00000001', actor: 'o' });
  claimForTurn(db, id, 'analyst', 'turnA');
  assert.equal(releaseClaims(db, id, 'turnA'), 1);              // known not submitted
  assert.equal(claimForTurn(db, id, 'analyst', 'turnB').length, 1);
  assert.equal(markUnknown(db, id, 'turnB'), 1);                 // ambiguous provider submission
  assert.equal(claimForTurn(db, id, 'analyst', 'turnC').length, 0);
  assert.equal((db.prepare('SELECT status FROM intervention').get() as { status: string }).status, 'unknown');
});

test('T-QUEUE: queue state survives restart; startup recovery marks orphaned claims UNKNOWN', () => {
  const { db, path, id } = mk();
  enqueue(db, { discussionId: id, target: 'both', text: 'x', idempotencyKey: 'k-00000001', actor: 'o' });
  claimForTurn(db, id, 'analyst', 'turnA');
  db.close();
  const db2 = openDb(path);
  assert.equal(recoverClaims(db2, () => new Set()), 1);
  assert.equal(claimForTurn(db2, id, 'explorer', 'turnE').length, 1); // other recipient unaffected
  markDelivered(db2, id, 'turnE');
  const states = db2.prepare('SELECT role, state FROM delivery ORDER BY role').all() as Array<{ role: string; state: string }>;
  assert.deepEqual(states.map((s) => `${s.role}:${s.state}`), ['analyst:unknown', 'explorer:delivered']);
});

test('T-QUEUE: withdraw only before claim; race with claim handled transactionally', () => {
  const { db, id } = mk();
  const a = enqueue(db, { discussionId: id, target: 'both', text: 'x', idempotencyKey: 'k-00000001', actor: 'o' }).intervention;
  const b = enqueue(db, { discussionId: id, target: 'both', text: 'y', idempotencyKey: 'k-00000002', actor: 'o' }).intervention;
  withdraw(db, id, a.id, 'owner');
  claimForTurn(db, id, 'analyst', 't1');
  assert.equal(err(() => withdraw(db, id, b.id, 'owner')), '409:already_claimed');
  assert.equal(claimForTurn(db, id, 'explorer', 't2').map((i) => i.text).join(), 'y');
});

test('T-QUEUE: input validation (empty, oversize, bad key, bad target, closed discussion)', () => {
  const { db, id } = mk();
  const base = { discussionId: id, target: 'both' as const, text: 'x', idempotencyKey: 'k-00000001', actor: 'o' };
  assert.equal(err(() => enqueue(db, { ...base, text: '   ' })), '400:empty');
  assert.equal(err(() => enqueue(db, { ...base, text: 'x'.repeat(40_000) })), '413:too_large');
  assert.equal(err(() => enqueue(db, { ...base, idempotencyKey: 'a b' })), '400:bad_key');
  assert.equal(err(() => enqueue(db, { ...base, target: 'everyone' as never })), '400:bad_target');
  db.prepare("UPDATE discussion SET state = 'COMPLETED' WHERE id = ?").run(id);
  assert.equal(err(() => enqueue(db, base)), '409:not_accepting');
});
