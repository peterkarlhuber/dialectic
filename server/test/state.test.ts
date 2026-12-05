import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, AppError } from '../src/db.ts';
import { createDiscussion, transition, getDiscussion, allowedActions, STATES, type Action } from '../src/state.ts';
import { eventsAfter } from '../src/events.ts';
import { tempDb } from './helpers.ts';

const mk = () => { const { db, path } = tempDb(); const d = createDiscussion(db, { prompt: 'Is P = NP?', actor: 'owner' }); return { db, path, id: d.id }; };
const code = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return e instanceof AppError ? `${e.status}:${e.code}` : String(e); } };

test('T-STATE: happy path DRAFT→…→COMPLETED, each change journalled and versioned', () => {
  const { db, id } = mk();
  const seq: Action[] = ['start', 'preflight_ok_independent', 'reveal', 'debate', 'end', 'complete'];
  let v = 1;
  for (const a of seq) { const d = transition(db, id, a, { actor: 'controller', expectedVersion: v }); v = d.version; }
  assert.equal(getDiscussion(db, id).state, 'COMPLETED');
  assert.equal(eventsAfter(db, id, 0).filter((e) => e.kind === 'state_changed').length, seq.length);
});

test('T-STATE: every invalid action in every state is rejected with 409 and changes nothing', () => {
  const all: Action[] = ['start', 'preflight_ok_independent', 'preflight_ok_sequential', 'reveal', 'debate', 'pause', 'paused', 'interrupt', 'interrupted', 'resume', 'end', 'complete', 'block', 'fail'];
  for (const s of STATES) {
    const ok = new Set(allowedActions(s));
    for (const a of all) {
      if (ok.has(a)) continue;
      const { db, id } = mk();
      db.prepare('UPDATE discussion SET state = ? WHERE id = ?').run(s, id);
      const before = getDiscussion(db, id);
      assert.equal(code(() => transition(db, id, a, { actor: 'x' })), '409:invalid_transition', `${a} in ${s}`);
      assert.deepEqual(getDiscussion(db, id), before);
    }
  }
});

test('T-STATE: stale expected version → 409 (simultaneous pause/end from two tabs)', () => {
  const { db, id } = mk();
  ['start', 'preflight_ok_independent', 'reveal', 'debate'].forEach((a) => transition(db, id, a as Action, { actor: 'c' }));
  const v = getDiscussion(db, id).version;
  transition(db, id, 'pause', { actor: 'tab1', expectedVersion: v });
  assert.equal(code(() => transition(db, id, 'end', { actor: 'tab2', expectedVersion: v })), '409:version_conflict');
  assert.equal(getDiscussion(db, id).state, 'PAUSING');
});

test('T-STATE: pause/interrupt/block resume to the exact checkpoint state; end clears it', () => {
  const { db, id } = mk();
  ['start', 'preflight_ok_independent'].forEach((a) => transition(db, id, a as Action, { actor: 'c' }));
  transition(db, id, 'interrupt', { actor: 'owner' }); transition(db, id, 'interrupted', { actor: 'c' });
  assert.equal(transition(db, id, 'resume', { actor: 'owner' }).state, 'INITIAL');
  transition(db, id, 'reveal', { actor: 'c' }); transition(db, id, 'debate', { actor: 'c' });
  transition(db, id, 'block', { actor: 'c', reason: 'quota' });
  assert.equal(transition(db, id, 'resume', { actor: 'owner' }).state, 'DEBATE');
  transition(db, id, 'pause', { actor: 'owner' }); transition(db, id, 'paused', { actor: 'c' });
  const f = transition(db, id, 'end', { actor: 'owner' });
  assert.equal(f.state, 'FINALIZING'); assert.equal(f.resume_state, null);
  assert.equal(code(() => transition(db, id, 'resume', { actor: 'owner' })), '409:invalid_transition');
});

test('T-STATE: completed is terminal; no work after explicit end+complete', () => {
  const { db, id } = mk();
  ['start', 'preflight_ok_sequential', 'end', 'complete'].forEach((a) => transition(db, id, a as Action, { actor: 'c' }));
  for (const a of ['start', 'resume', 'pause', 'end', 'block', 'fail'] as Action[]) assert.equal(code(() => transition(db, id, a, { actor: 'x' })), '409:invalid_transition');
});

test('T-STATE: state and journal survive process restart (reopen database file)', () => {
  const { db, path, id } = mk();
  ['start', 'preflight_ok_independent'].forEach((a) => transition(db, id, a as Action, { actor: 'c' }));
  db.close();
  const db2 = openDb(path);
  assert.equal(getDiscussion(db2, id).state, 'INITIAL');
  assert.equal(eventsAfter(db2, id, 0).length, 3);
});

test('T-STATE: a failing step inside a transaction leaves no partial state or event', () => {
  const { db, id } = mk();
  const before = eventsAfter(db, id, 0).length;
  assert.throws(() => transition(db, id, 'reveal', { actor: 'c' }));
  assert.equal(eventsAfter(db, id, 0).length, before);
});

test('existing database is backed up before pending migrations run', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { MIGRATIONS } = await import('../src/migrations.ts');
  const { migrate } = await import('../src/db.ts');
  const dir = mkdtempSync(join(tmpdir(), 'dlx-mig-'));
  const raw = new DatabaseSync(join(dir, 'db.sqlite'));
  raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  raw.exec(MIGRATIONS[0]!); raw.prepare('INSERT INTO schema_migrations VALUES (1, ?)').run(new Date().toISOString());
  migrate(raw, dir);
  const backups = readdirSync(dir).filter((f) => f.startsWith('pre-migrate-v1-'));
  assert.equal(backups.length, 1);
  const b = new DatabaseSync(join(dir, backups[0]!));
  assert.equal((b.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v, 1);
  migrate(raw, dir); // no pending migrations → no new backup
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('pre-migrate')).length, 1);
});
