// V0.4 Connected Discovery routes: library (FTS, filters, saved view), favorites/tags, archive/restore,
// confirmed deletion, reopen, branches with context preview, discovery map, backups.
import { requireClearance } from './clearance.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from './db.ts';
import type { BlobStore } from './files.ts';
import type { Controller } from './controller.ts';
import { searchLibrary, setFavorite, setTags, listTags, getLibraryView, saveLibraryView, setArchived, deletePreview, deleteDiscussion, removeLeftoverDirs, reopen,
  branchSnapshot, snapshotMarkdown, contextSha256, createBranch, getBranchInfo, discoveryMap, type LibraryQuery, type BranchRequest } from './library.ts';
import { createBackup, listBackups } from './backup.ts';
import { getDiscussion } from './state.ts';
import { PROFILES } from './prompts.ts';

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: UUID } } } as const;
const versionBody = { type: 'object', additionalProperties: false, required: ['expected_version'], properties: { expected_version: { type: 'integer', minimum: 1 } } } as const;
const STATES = ['DRAFT', 'PREFLIGHT', 'INITIAL', 'REVEAL', 'DEBATE', 'PAUSING', 'PAUSED', 'INTERRUPTING', 'BLOCKED', 'FINALIZING', 'COMPLETED', 'FAILED'];
const libraryProps = { q: { type: 'string', maxLength: 200 }, tag: { type: 'string', maxLength: 40 }, favorite: { enum: ['true', 'false'] }, profile: { enum: [...PROFILES] },
  state: { enum: STATES }, archived: { enum: ['true', 'false'] }, sort: { enum: ['updated', 'created', 'title'] } } as const;
const { q: _q, ...viewProps } = libraryProps;
type LibQS = { q?: string; tag?: string; favorite?: string; profile?: string; state?: string; archived?: string; sort?: LibraryQuery['sort'] };
const toQuery = (q: LibQS): LibraryQuery => ({ q: q.q, tag: q.tag, favorite: q.favorite === 'true', profile: q.profile, state: q.state, archived: q.archived === 'true', sort: q.sort });

const branchBody = { type: 'object', additionalProperties: false, required: ['origin', 'context'], properties: {
  origin: { type: 'object', additionalProperties: false, required: ['type'], properties: { type: { enum: ['discussion', 'item', 'message'] }, id: { type: 'string', maxLength: 64, pattern: `^(K[0-9]{1,6}|${UUID.slice(1, -1)})$` }, revision: { type: 'integer', minimum: 1 } } },
  context: { enum: ['minimal', 'relevant', 'complete', 'custom'] },
  include: { type: 'object', additionalProperties: false, properties: {
    item_ids: { type: 'array', maxItems: 500, items: { type: 'string', pattern: '^K[0-9]{1,6}$' } }, turn_ids: { type: 'array', maxItems: 500, items: { type: 'string', pattern: UUID } },
    attachment_ids: { type: 'array', maxItems: 50, items: { type: 'string', pattern: UUID } }, report: { type: 'boolean' } } },
  prompt: { type: 'string', maxLength: 32_000 }, title: { type: 'string', maxLength: 200 }, expected_context_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } } } as const;

export interface LibraryDeps { store: BlobStore; controller?: Controller; backupRoot?: string; gcLock: { held: boolean }; runnerEnv?: { image: string } }

export function registerLibraryRoutes(app: FastifyInstance, db: Db, deps: LibraryDeps): void {
  app.get('/api/discussions', { schema: { querystring: { type: 'object', additionalProperties: false, properties: libraryProps } } },
    async (req: FastifyRequest<{ Querystring: LibQS }>) => ({ discussions: searchLibrary(db, toQuery(req.query)) }));

  app.get('/api/library/view', async () => ({ view: getLibraryView(db), tags: listTags(db) }));
  app.put('/api/library/view', { schema: { body: { type: 'object', additionalProperties: false, properties: viewProps } } },
    async (req: FastifyRequest<{ Body: LibQS }>) => ({ view: saveLibraryView(db, toQuery(req.body)) }));
  app.get('/api/library/map', async () => discoveryMap(db));

  app.put('/api/discussions/:id/favorite', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['favorite'], properties: { favorite: { type: 'boolean' } } } } },
    async (req: FastifyRequest<{ Params: { id: string }; Body: { favorite: boolean } }>) => { setFavorite(db, req.params.id, req.body.favorite); return { favorite: req.body.favorite }; });
  app.put('/api/discussions/:id/tags', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['tags'], properties: { tags: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 40 } } } } } },
    async (req: FastifyRequest<{ Params: { id: string }; Body: { tags: string[] } }>) => ({ tags: setTags(db, req.params.id, req.body.tags) }));

  app.post('/api/discussions/:id/archive', { schema: { params: idParam, body: versionBody } },
    async (req: FastifyRequest<{ Params: { id: string }; Body: { expected_version: number } }>) => ({ discussion: setArchived(db, req.params.id, true, req.body.expected_version) }));
  app.post('/api/discussions/:id/restore', { schema: { params: idParam, body: versionBody } },
    async (req: FastifyRequest<{ Params: { id: string }; Body: { expected_version: number } }>) => ({ discussion: setArchived(db, req.params.id, false, req.body.expected_version) }));

  app.get('/api/discussions/:id/delete-preview', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => deletePreview(db, req.params.id));
  app.delete('/api/discussions/:id', { schema: { params: idParam, querystring: { type: 'object', additionalProperties: false, required: ['confirm'], properties: { confirm: { type: 'string', pattern: '^[0-9a-f]{24}$' } } } } },
    async (req: FastifyRequest<{ Params: { id: string }; Querystring: { confirm: string } }>) => {
      const { leftover_dirs, ...r } = deleteDiscussion(db, deps.store, deps.controller?.ws, req.params.id, req.query.confirm, deps.gcLock);
      const left = leftover_dirs.length ? await removeLeftoverDirs(leftover_dirs, deps.runnerEnv?.image) : [];
      if (left.length) req.log.warn({ dirs: left }, 'discussion deleted, but some workspace files could not be removed');
      return { ...r, workspace_files_left: left.length > 0 };
    });

  app.post('/api/discussions/:id/reopen', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['expected_version', 'add_rounds', 'add_minutes'], properties: {
    expected_version: { type: 'integer', minimum: 1 }, add_rounds: { type: 'integer', minimum: 1, maximum: 20 }, add_minutes: { type: 'integer', minimum: 5, maximum: 600 } } } } },
  async (req: FastifyRequest<{ Params: { id: string }; Body: { expected_version: number; add_rounds: number; add_minutes: number } }>) => {
    await requireClearance(deps.controller?.clearance); // A01: reopening starts new provider turns immediately
    const d = reopen(db, req.params.id, req.body); deps.controller?.kick(d.id); return { discussion: d };
  });

  app.post('/api/discussions/:id/branches/preview', { schema: { params: idParam, body: branchBody } },
    async (req: FastifyRequest<{ Params: { id: string }; Body: BranchRequest }>) => { const s = branchSnapshot(db, req.params.id, req.body); const markdown = snapshotMarkdown(s); return { snapshot: s, markdown, context_sha256: contextSha256(markdown) }; });
  app.post('/api/discussions/:id/branches', { schema: { params: idParam, body: branchBody } },
    async (req: FastifyRequest<{ Params: { id: string }; Body: BranchRequest }>, reply) => reply.code(201).send(createBranch(db, deps.store, req.params.id, req.body)));
  app.get('/api/discussions/:id/branch', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    getDiscussion(db, req.params.id);
    const children = db.prepare('SELECT b.child_id AS id, d.title, d.state, b.origin_type, b.origin_id, b.context_preset, b.created_at FROM branch b JOIN discussion d ON d.id = b.child_id WHERE b.parent_id = ? ORDER BY b.created_at').all(req.params.id);
    return { branch: getBranchInfo(db, req.params.id), children };
  });

  app.get('/api/backups', async () => ({ backups: deps.backupRoot ? listBackups(deps.backupRoot) : [], available: !!deps.backupRoot }));
  app.post('/api/backup', async (_req, reply) => {
    if (!deps.backupRoot) return reply.code(503).send({ error: 'backup_unavailable' });
    const b = await createBackup(db, deps.store, deps.backupRoot, deps.gcLock);
    return reply.code(201).send({ backup: { name: b.name, created_at: b.manifest.created_at, schema_version: b.manifest.schema_version, discussions: b.manifest.counts.discussion, blobs: b.manifest.blobs.length, excluded: b.manifest.excluded } });
  });
}
