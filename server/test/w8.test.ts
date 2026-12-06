// V0.4 Connected Discovery (W8): AT-059..069 / T-LIBRARY, FakeRunner only (no provider calls).
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readdirSync, writeFileSync, mkdirSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Controller } from '../src/controller.ts';
import { FakeRunner, turnJson, type FakeScript } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks, listReports, latestNotebook } from '../src/observer.ts';
import { createWithBrief, getBrief } from '../src/brief.ts';
import { draftConfig, saveConfig, type SessionConfig } from '../src/config.ts';
import { transition, getDiscussion } from '../src/state.ts';
import { startGate, buildApp } from '../src/app.ts';
import { setOwnerPassword } from '../src/auth.ts';
import { AppError, type Db } from '../src/db.ts';
import { searchLibrary, setFavorite, setTags, saveLibraryView, getLibraryView, setArchived, deletePreview, deleteDiscussion, reopen, branchSnapshot, createBranch, getBranchInfo, discoveryMap } from '../src/library.ts';
import { createBackup, restoreBackup } from '../src/backup.ts';
import { reindexDiscussion } from '../src/search.ts';
import { tempDb, seedModels } from './helpers.ts';
import { scripted, FakeClock } from './scripts.ts';

interface Ctx { db: Db; c: Controller; runner: FakeRunner; clock: FakeClock; store: BlobStore; ws: Workspaces; base: string }
function env(script?: (clock: FakeClock) => FakeScript): Ctx {
  const { db } = tempDb(); seedModels(db);
  const base = mkdtempSync(join(tmpdir(), 'dlx-w8-'));
  const store = new BlobStore(join(base, 'blobs')); const clock = new FakeClock(); const ws = new Workspaces(join(base, 'work'));
  const runner = new FakeRunner(script ? script(clock) : scripted((req) => req.schema === 'turn'
    ? { result: { status: 'complete', reason: 'none', sessionRef: req.resumeRef ?? `00000000-0000-4000-8000-${String(runnerCalls(req)).padStart(12, '0')}`, structured: turnJson(`${req.role} discusses the Zebrafisch regeneration model`) } } : undefined, clock));
  const c = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: ws, hooks: observerHooks, clock, perTurnCapMs: 60_000, checkpointMs: 1_000_000 });
  return { db, c, runner, clock, store, ws, base };
}
let callN = 0; const runnerCalls = (_r: unknown) => ++callN;
function discussion(x: Ctx, prompt: string, o: { cfg?: (c: SessionConfig) => void; files?: Array<{ name: string; data: Buffer }> } = {}) {
  const d = createWithBrief(x.db, x.store, { prompt, language: 'en' }, (o.files ?? []).map((f) => ({ name: f.name, data: f.data })), 'owner');
  const cfg = draftConfig(x.db, 'quick'); cfg.observer_interval = 'final'; cfg.max_rounds = 2; cfg.final_review = false; o.cfg?.(cfg);
  saveConfig(x.db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  return d.id;
}
async function run(x: Ctx, id: string) { startGate(x.db, id); transition(x.db, id, 'start', { actor: 'owner' }); x.c.kick(id); await x.c.settled(); return getDiscussion(x.db, id); }
const ftsRows = (db: Db, id: string) => (db.prepare('SELECT COUNT(*) AS n FROM search_index WHERE discussion_id = ?').get(id) as { n: number }).n;
const code = (f: () => unknown) => { try { f(); return 'ok'; } catch (e) { return (e as AppError).code ?? (e as Error).message; } };

test('AT-059: FTS5 finds prompt, messages, notebook and report text; deletion removes index rows, workspaces and unreferenced files', async () => {
  const x = env();
  const id = discussion(x, 'Why do axolotls regenerate limbs?', { files: [{ name: 'notes.md', data: Buffer.from('# unique-attachment-bytes-59') }] });
  const other = discussion(x, 'Unrelated question about tea');
  assert.equal((await run(x, id)).state, 'COMPLETED');
  const kinds = (q: string) => searchLibrary(x.db, { q }).find((r) => r.id === id)?.hits?.map((h) => h.kind) ?? [];
  assert.ok(kinds('axolotl').includes('brief'), 'prompt (prefix match)');
  assert.ok(kinds('zebrafisch').includes('message'), 'committed messages, case-insensitive');
  assert.ok(searchLibrary(x.db, { q: 'H at' }).some((r) => r.id === id && r.hits!.some((h) => h.kind === 'knowledge')), 'notebook items');
  assert.ok(searchLibrary(x.db, { q: 'Findings' }).some((r) => r.id === id && r.hits!.some((h) => h.kind === 'report')), 'reports');
  assert.match(searchLibrary(x.db, { q: 'zebrafisch' })[0]!.hits![0]!.snippet, /\[\[Zebrafisch\]\]/);
  assert.deepEqual(searchLibrary(x.db, { q: 'tea' }).map((r) => r.id), [other]);
  assert.doesNotThrow(() => searchLibrary(x.db, { q: 'NEAR( " OR * ) AND -' }), 'user text never reaches FTS syntax');
  // Rebuilding from source records gives the same index (backfill path).
  const before = ftsRows(x.db, id); reindexDiscussion(x.db, id); assert.equal(ftsRows(x.db, id), before);
  const att = getBrief(x.db, id).attachments[0]!;
  assert.ok(existsSync(x.store.path(att.blob_hash)) && existsSync(x.ws.base(id)));
  const pv = deletePreview(x.db, id);
  assert.equal(code(() => deleteDiscussion(x.db, x.store, x.ws, id, 'f'.repeat(24), { held: false })), 'confirmation_required');
  const r = deleteDiscussion(x.db, x.store, x.ws, id, pv.confirm_token, { held: false });
  assert.ok(r.blobs_removed >= 1);
  assert.equal(ftsRows(x.db, id), 0, 'index cleaned');
  assert.equal(searchLibrary(x.db, { q: 'zebrafisch' }).length, 0);
  assert.ok(!existsSync(x.store.path(att.blob_hash)), 'unreferenced file removed');
  assert.ok(!existsSync(x.ws.base(id)), 'workspaces removed');
  assert.equal((x.db.prepare('SELECT COUNT(*) AS n FROM turn WHERE discussion_id = ?').get(id) as { n: number }).n, 0, 'rows cascade');
  assert.equal(searchLibrary(x.db, {}).length, 1);
});

test('AT-060/061: favorites, tags, filters and sort combine and persist; archive hides, restore returns without data loss', () => {
  const x = env();
  const a = discussion(x, 'Alpha topic'), b = discussion(x, 'Beta topic'), c = discussion(x, 'Gamma topic');
  x.db.prepare("UPDATE discussion SET profile = 'mathematics' WHERE id = ?").run(b);
  setFavorite(x.db, c, true);
  assert.deepEqual(setTags(x.db, a, ['  Biology ', 'biology', 'open', '', 'x'.repeat(41)]), ['Biology', 'open'], 'trimmed, case-insensitive dedupe, bounded');
  setTags(x.db, b, ['open']);
  assert.equal(searchLibrary(x.db, {})[0]!.id, c, 'favorites first');
  assert.deepEqual(searchLibrary(x.db, { sort: 'title' }).map((r) => r.title).slice(1), ['Alpha topic', 'Beta topic']);
  assert.deepEqual(searchLibrary(x.db, { tag: 'open', profile: 'mathematics' }).map((r) => r.id), [b], 'filters combine');
  assert.deepEqual(searchLibrary(x.db, { tag: 'open', q: 'alpha' }).map((r) => r.id), [a]);
  assert.deepEqual(searchLibrary(x.db, { favorite: true }).map((r) => r.id), [c]);
  assert.deepEqual(searchLibrary(x.db, { tag: 'Biology' })[0]!.tags, ['Biology', 'open']);
  saveLibraryView(x.db, { sort: 'title', tag: 'open', favorite: false });
  assert.deepEqual(getLibraryView(x.db), { sort: 'title', tag: 'open' }, 'view persisted');
  const turnsBefore = getDiscussion(x.db, a);
  const ar = setArchived(x.db, a, true, turnsBefore.version);
  assert.ok(ar.archived_at);
  assert.ok(!searchLibrary(x.db, {}).some((r) => r.id === a), 'excluded by default');
  assert.deepEqual(searchLibrary(x.db, { archived: true }).map((r) => r.id), [a]);
  assert.equal(code(() => setArchived(x.db, a, false, turnsBefore.version)), 'version_conflict');
  const rs = setArchived(x.db, a, false, ar.version);
  assert.equal(rs.archived_at, null);
  assert.deepEqual(searchLibrary(x.db, { tag: 'Biology' }).map((r) => r.id), [a], 'tags survive archive/restore');
  assert.equal(getBrief(x.db, a).original_prompt, 'Alpha topic');
});

test('AT-063: reopen needs explicit limits, keeps reports and rounds, runs a new epoch with new sessions and visible continuity', async () => {
  const x = env();
  const id = discussion(x, 'Reopen me');
  const d0 = await run(x, id);
  assert.equal(d0.state, 'COMPLETED'); assert.equal(d0.completed_rounds, 2);
  const reportsBefore = listReports(x.db, id);
  const sessionsBefore = x.db.prepare('SELECT id, epoch FROM agent_session WHERE discussion_id = ?').all(id) as Array<{ id: string; epoch: number }>;
  mkdirSync(x.ws.role(id, 1, 'analyst'), { recursive: true }); writeFileSync(join(x.ws.role(id, 1, 'analyst'), 'calc.py'), 'print(42)');
  assert.equal(code(() => reopen(x.db, id, { add_rounds: 1, add_minutes: 20, expected_version: d0.version - 1 })), 'version_conflict');
  const r = reopen(x.db, id, { add_rounds: 1, add_minutes: 20, expected_version: d0.version });
  assert.equal(r.state, 'PREFLIGHT'); assert.equal(r.epoch, 2); assert.equal(r.completed_rounds, 2);
  const n = x.runner.calls.length;
  x.c.kick(id); await x.c.settled();
  const d1 = getDiscussion(x.db, id);
  assert.equal(d1.state, 'COMPLETED', d1.block_reason ?? ''); assert.equal(d1.completed_rounds, 3, 'exactly the added round');
  const newCalls = x.runner.calls.slice(n).filter((c) => c.schema === 'turn');
  assert.deepEqual(newCalls.map((c) => c.role), ['analyst', 'explorer']);
  assert.ok(newCalls.every((c) => !c.resumeRef), 'new native sessions');
  assert.match(newCalls[0]!.prompt, /reopened this completed discussion/);
  const tPath = /(\/published\/_context\/analyst\/transcript\.md)/.exec(newCalls[0]!.prompt)?.[1];
  assert.ok(tPath, 'transcript provided');
  const transcript = readFileSync(join(x.ws.published(id, 2), '_context', 'analyst', 'transcript.md'), 'utf8');
  assert.equal((transcript.match(/Zebrafisch/g) ?? []).length, 4, 'all four earlier contributions carried over');
  assert.ok(existsSync(join(x.ws.role(id, 2, 'analyst'), 'calc.py')), 'workspace files copied into the new epoch');
  const sessionsAfter = x.db.prepare('SELECT id, epoch FROM agent_session WHERE discussion_id = ? AND epoch = 2').all(id) as Array<{ id: string }>;
  assert.ok(sessionsAfter.length >= 2 && sessionsAfter.every((s) => !sessionsBefore.some((b) => b.id === s.id)));
  const reportsAfter = listReports(x.db, id);
  for (const rb of reportsBefore) assert.ok(reportsAfter.some((ra) => ra.id === rb.id && ra.epoch === 1), 'previous reports preserved');
  assert.ok(reportsAfter[0]!.version > reportsBefore[0]!.version && reportsAfter[0]!.epoch === 2, 'new final report in the new epoch');
  assert.ok(x.db.prepare("SELECT 1 FROM event WHERE discussion_id = ? AND kind = 'reopened'").get(id));
  const dr = discussion(x, 'draft');
  assert.equal(code(() => reopen(x.db, dr, { add_rounds: 1, add_minutes: 10, expected_version: getDiscussion(x.db, dr).version })), 'invalid_state');
});

test('review fix H1: a reopened discussion with independent review finishes, findings of both epochs are kept apart', async () => {
  const x = env();
  const id = discussion(x, 'Reviewed twice', { cfg: (c) => { c.final_review = true; } });
  const d0 = await run(x, id);
  assert.equal(d0.state, 'COMPLETED', d0.block_reason ?? '');
  reopen(x.db, id, { add_rounds: 1, add_minutes: 10, expected_version: d0.version });
  x.c.kick(id); await x.c.settled();
  const d1 = getDiscussion(x.db, id);
  assert.equal(d1.state, 'COMPLETED', d1.block_reason ?? '');
  const f = x.db.prepare('SELECT id, disposition FROM review_finding WHERE discussion_id = ? ORDER BY created_at, id').all(id) as Array<{ id: string; disposition: string }>;
  assert.deepEqual(f.map((r) => r.id), ['RA1', 'RE1', 'E2-RA1', 'E2-RE1']);
  assert.ok(f.every((r) => r.disposition === 'applied'), 'each epoch disposed separately');
  assert.equal(listReports(x.db, id)[0]!.status, 'reviewed');
});

test('AT-064..067/068: branches from item and message with previewed context; immutable snapshot survives parent edits and deletion', async () => {
  const x = env();
  const parent = discussion(x, 'Parent research', { files: [{ name: 'data.csv', data: Buffer.from('a,b\n1,2\n') }] });
  assert.equal((await run(x, parent)).state, 'COMPLETED');
  const item = latestNotebook(x.db, parent).items[0]!;
  const msg = (x.db.prepare("SELECT id FROM turn WHERE discussion_id = ? AND role = 'explorer' AND status = 'complete' ORDER BY started_at LIMIT 1").get(parent) as { id: string }).id;
  const min = branchSnapshot(x.db, parent, { origin: { type: 'item', id: item.id }, context: 'minimal' });
  assert.deepEqual([min.items.length, min.messages.length, min.attachments.length, min.report], [1, 0, 0, null]);
  const comp = branchSnapshot(x.db, parent, { origin: { type: 'message', id: msg }, context: 'complete' });
  assert.equal(comp.messages.length, 4); assert.equal(comp.attachments.length, 1); assert.ok(comp.report);
  const cust = branchSnapshot(x.db, parent, { origin: { type: 'discussion' }, context: 'custom', include: { turn_ids: [msg], attachment_ids: [] } });
  assert.deepEqual([cust.messages.map((m) => m.id), cust.attachments.length], [[msg], 0]);
  const br = createBranch(x.db, x.store, parent, { origin: { type: 'item', id: item.id }, context: 'relevant', title: 'Follow the hypothesis' });
  const child = br.discussion;
  assert.equal(child.state, 'DRAFT'); assert.notEqual(child.id, parent); assert.equal(child.parent_id, parent); assert.equal(child.epoch, 1);
  assert.equal((x.db.prepare('SELECT COUNT(*) AS n FROM turn WHERE discussion_id = ?').get(child.id) as { n: number }).n, 0, 'fresh: no turns, sessions, notebook, reports');
  assert.equal(listReports(x.db, child.id).length, 0); assert.equal(latestNotebook(x.db, child.id).items.length, 0);
  const info = getBranchInfo(x.db, child.id)!;
  assert.equal(info.origin_revision, item.revision, 'origin revision retained'); assert.equal(info.snapshot_verified, true);
  const cb = getBrief(x.db, child.id);
  assert.deepEqual(cb.attachments.map((a) => a.name).sort(), ['branch-context.md', 'data.csv']);
  const ctxBlob = cb.attachments.find((a) => a.name === 'branch-context.md')!.blob_hash;
  const ctxText = x.store.get(ctxBlob).toString();
  assert.ok(ctxText.includes(item.title) && ctxText.includes('immutable snapshot'));
  // Parent changes later: the snapshot does not move.
  x.db.prepare("UPDATE discussion SET title = 'Parent renamed' WHERE id = ?").run(parent);
  x.db.prepare("UPDATE knowledge_revision SET body = 'mutated' WHERE discussion_id = ?").run(parent); // even a raw parent change
  const snap = getBranchInfo(x.db, child.id)!;
  assert.equal(snap.snapshot.parent.title, 'Parent research'); assert.equal(snap.snapshot.items[0]!.body, item.body);
  assert.equal(x.store.get(ctxBlob).toString(), ctxText);
  // Parent deletion: shows the child, never cascades; the child's copies survive GC.
  const pv = deletePreview(x.db, parent);
  assert.deepEqual(pv.children.map((c) => c.id), [child.id]);
  const csv = cb.attachments.find((a) => a.name === 'data.csv')!.blob_hash;
  deleteDiscussion(x.db, x.store, x.ws, parent, pv.confirm_token, { held: false });
  assert.equal(getDiscussion(x.db, child.id).parent_id, null);
  assert.equal(x.store.get(csv).toString(), 'a,b\n1,2\n', 'shared file kept (still referenced by the branch)');
  assert.ok(x.store.get(ctxBlob).length > 0);
  const after = getBranchInfo(x.db, child.id)!;
  assert.equal(after.parent_exists, false); assert.equal(after.snapshot_verified, true); assert.equal(after.parent_original_id, parent);
  const node = discoveryMap(x.db).nodes.find((n) => n.id === child.id)!;
  assert.deepEqual([node.parent_missing, node.parent_title, node.origin_type], [true, 'Parent research', 'item']);
  // A branch is a normal discussion: it can start and run.
  assert.equal((await run(x, child.id)).state, 'COMPLETED');
});

test('AT-069: backup is consistent under concurrent writes, excludes secrets; restore verifies into empty staging and refuses mismatches', async () => {
  const x = env();
  setOwnerPassword(x.db, 'correct horse battery staple');
  const id = discussion(x, 'Backup me', { files: [{ name: 'a.txt', data: Buffer.from('payload-69') }] });
  assert.equal((await run(x, id)).state, 'COMPLETED');
  const root = join(x.base, 'backups');
  // Concurrent writer on a second connection (another process in production): its uncommitted work is not in the backup.
  const other = new DatabaseSync(join(x.db.location()!));
  other.exec('BEGIN IMMEDIATE'); other.prepare("UPDATE discussion SET title = 'uncommitted' WHERE id = ?").run(id);
  const b = await createBackup(x.db, x.store, root, { held: false });
  other.exec('COMMIT'); other.close();
  assert.equal(b.manifest.schema_version, b.manifest.app_schema_version);
  assert.ok(b.manifest.blobs.length >= 1);
  const lock = { held: true };
  await assert.rejects(createBackup(x.db, x.store, root, lock), /already running/, 'serialized with file cleanup');
  // GC cannot run while a backup holds the lock.
  const att = getBrief(x.db, id).attachments[0]!.blob_hash;
  assert.equal(deleteDiscussion(x.db, x.store, x.ws, id, deletePreview(x.db, id).confirm_token, lock).blobs_removed, 0);
  assert.ok(existsSync(x.store.path(att)), 'file kept while the lock is held');
  const staging = join(x.base, 'staging');
  const r = restoreBackup(join(root, b.name), staging);
  assert.equal(r.ok, true); assert.equal(r.counts.discussion, 1, 'backup taken before the deletion');
  const rdb = new DatabaseSync(join(staging, 'dialectic.sqlite'));
  assert.equal((rdb.prepare('SELECT title FROM discussion').get() as { title: string }).title, 'Backup me', 'point-in-time copy');
  assert.equal(rdb.prepare("SELECT 1 FROM preferences WHERE key = 'owner_auth'").get(), undefined, 'owner credential excluded');
  assert.equal((rdb.prepare('SELECT COUNT(*) AS n FROM auth_session').get() as { n: number }).n, 0);
  assert.ok((rdb.prepare('SELECT COUNT(*) AS n FROM search_index').get() as { n: number }).n > 0, 'search index rebuilt');
  rdb.close();
  const restored = new BlobStore(join(staging, 'blobs'));
  for (const bl of b.manifest.blobs) assert.ok(restored.get(bl.hash).length === bl.bytes, 'hashes match');
  // Refusals.
  assert.equal(code(() => restoreBackup(join(root, b.name), staging)), 'staging_not_empty');
  const bad = join(x.base, 'bad'); mkdirSync(bad);
  const tampered = b.manifest.blobs[0]!.hash; const tp = join(root, b.name, 'blobs', tampered.slice(0, 2), tampered);
  chmodSync(tp, 0o600); writeFileSync(tp, 'tampered');
  assert.equal(code(() => restoreBackup(join(root, b.name), bad)), 'checksum_mismatch');
  assert.deepEqual(readdirSync(bad), [], 'partial restore removed');
  const b2 = await createBackup(x.db, x.store, root, { held: false });
  const mp = join(root, b2.name, 'manifest.json'); const m = JSON.parse(readFileSync(mp, 'utf8'));
  m.schema_version = 999; writeFileSync(mp, JSON.stringify(m));
  assert.equal(code(() => restoreBackup(join(root, b2.name), join(x.base, 's2'))), 'schema_too_new');
  m.schema_version = b2.manifest.schema_version; m.counts.discussion = 7; writeFileSync(mp, JSON.stringify(m));
  assert.equal(code(() => restoreBackup(join(root, b2.name), join(x.base, 's3'))), 'count_mismatch');
  assert.ok(!existsSync(join(x.base, 's3')));
});

test('T-LIBRARY API: library query, tags, favorite, delete with confirmation, reopen validation, branch preview, map, backup route', async () => {
  const x = env();
  setOwnerPassword(x.db, 'correct horse battery staple');
  const id = discussion(x, 'API library test');
  const app = buildApp(x.db, { allowedHosts: ['h.test'], allowedOrigins: ['https://h.test'], secureCookie: true }, { store: x.store, runnerEnv: undefined as never, controller: x.c, backupRoot: join(x.base, 'bk') });
  const login = await app.inject({ method: 'POST', url: '/api/session', headers: { host: 'h.test', origin: 'https://h.test' }, payload: { password: 'correct horse battery staple' } });
  const cookie = String(login.headers['set-cookie']).split(';')[0]!; const csrf = login.json().csrf as string;
  const H = { host: 'h.test', cookie }; const M = { ...H, origin: 'https://h.test', 'x-csrf-token': csrf };
  assert.equal((await app.inject({ url: '/api/discussions', headers: { host: 'h.test' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'PUT', url: `/api/discussions/${id}/tags`, headers: H, payload: { tags: ['x'] } })).statusCode, 403, 'CSRF on mutations');
  assert.equal((await app.inject({ method: 'PUT', url: `/api/discussions/${id}/tags`, headers: M, payload: { tags: ['lab', 'q1'] } })).json().tags.join(), 'lab,q1');
  assert.equal((await app.inject({ method: 'PUT', url: `/api/discussions/${id}/favorite`, headers: M, payload: { favorite: true } })).statusCode, 200);
  const lib = (await app.inject({ url: '/api/discussions?q=library&tag=lab&favorite=true&sort=title', headers: H })).json();
  assert.deepEqual(lib.discussions.map((d: { id: string }) => d.id), [id]);
  assert.equal((await app.inject({ url: '/api/discussions?sort=random', headers: H })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/library/view', headers: M, payload: { sort: 'created', tag: 'lab' } })).json().view.sort, 'created');
  assert.equal((await app.inject({ url: '/api/library/view', headers: H })).json().tags[0].name, 'lab');
  assert.equal((await app.inject({ method: 'POST', url: `/api/discussions/${id}/reopen`, headers: M, payload: { expected_version: 1, add_rounds: 0, add_minutes: 10 } })).statusCode, 400, 'explicit positive limits');
  const v = getDiscussion(x.db, id).version;
  assert.equal((await app.inject({ method: 'POST', url: `/api/discussions/${id}/reopen`, headers: M, payload: { expected_version: v, add_rounds: 1, add_minutes: 10 } })).json().error, 'invalid_state');
  const pv = (await app.inject({ method: 'POST', url: `/api/discussions/${id}/branches/preview`, headers: M, payload: { origin: { type: 'discussion' }, context: 'complete' } })).json();
  assert.match(pv.markdown, /immutable snapshot/);
  // F-066: the branch freezes exactly the previewed context; a parent change after the preview is refused, not silently used.
  const branch = (sha: string) => app.inject({ method: 'POST', url: `/api/discussions/${id}/branches`, headers: M, payload: { origin: { type: 'discussion' }, context: 'complete', expected_context_sha256: sha } });
  x.db.prepare('UPDATE discussion SET title = ? WHERE id = ?').run('API library test (renamed)', id);
  const stale = await branch(pv.context_sha256);
  assert.equal(stale.statusCode, 409); assert.equal(stale.json().error, 'context_changed');
  const pv2 = (await app.inject({ method: 'POST', url: `/api/discussions/${id}/branches/preview`, headers: M, payload: { origin: { type: 'discussion' }, context: 'complete' } })).json();
  const made = await branch(pv2.context_sha256);
  assert.equal(made.statusCode, 201, made.body);
  const ctxFile = x.db.prepare("SELECT blob_hash FROM attachment WHERE discussion_id = ? AND name = 'branch-context.md'").get(made.json().discussion.id) as { blob_hash: string };
  assert.equal(x.store.get(ctxFile.blob_hash).toString('utf8'), pv2.markdown, 'stored context is byte-identical to the preview');
  const bk = await app.inject({ method: 'POST', url: '/api/backup', headers: M });
  assert.equal(bk.statusCode, 201); assert.ok(!JSON.stringify(bk.json()).includes(x.base), 'no filesystem paths in DTO');
  assert.equal((await app.inject({ url: '/api/backups', headers: H })).json().backups.length, 1);
  assert.equal((await app.inject({ url: '/api/library/map', headers: H })).json().nodes.length, 2);
  const prev = (await app.inject({ url: `/api/discussions/${id}/delete-preview`, headers: H })).json();
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/discussions/${id}`, headers: M })).statusCode, 400, 'confirmation required');
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/discussions/${id}?confirm=${prev.confirm_token}`, headers: M })).statusCode, 200);
  assert.equal((await app.inject({ url: `/api/discussions/${id}`, headers: H })).statusCode, 404);
});

test('Owner 2026-12-06: agent-owned workspace files left after deletion are removed by a root helper of the runner image; never an error', async () => {
  const { removeLeftoverDirs } = await import('../src/library.ts');
  const base = mkdtempSync(join(tmpdir(), 'dlx-left-')); const d = join(base, 'disc'); mkdirSync(join(d, 'epoch-1'), { recursive: true }); writeFileSync(join(d, 'epoch-1', 'x.py'), 'print(1)');
  const calls: string[][] = [];
  assert.deepEqual(await removeLeftoverDirs([d], 'dialectic-runner:poc', async (a) => { calls.push(a); return { code: 0 }; }), []);
  assert.equal(calls.length, 1); const a = calls[0]!;
  assert.deepEqual(a.slice(0, 6), ['run', '--rm', '--user', '0', '--network', 'none']); assert.ok(a.includes('dialectic-runner:poc')); assert.ok(a.some((x) => x.includes(d)), 'only that directory is mounted');
  assert.ok(!existsSync(d));
  // helper unavailable → reported, not thrown
  assert.deepEqual(await removeLeftoverDirs([join(base, 'gone')], undefined), []);
});
