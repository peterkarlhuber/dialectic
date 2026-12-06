// W3/W4 routes: manual next, turns, notebook (versions, refresh), reports, exports.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Db } from './db.ts';
import { getDiscussion } from './state.ts';
import type { Controller } from './controller.ts';
import { latestNotebook, listReports, getReport } from './observer.ts';
import { createExport, getExport, STATUS_LABEL, EXPORT_FORMATS, type ExportFormat } from './exports.ts';
import type { BlobStore } from './files.ts';
import { getConfig } from './config.ts';
import { discussionUsage } from './usage.ts';
import { listFindings, requestReportRevision } from './synthesis.ts';
import type { PackageOptions } from './docexport.ts';
import type { Profile } from './prompts.ts';
import { CATEGORY_LABELS, itemViews, searchItems, itemHistory, setPin, listSources, listArtifacts, getArtifact, TEXT_PREVIEW, INLINE_IMAGE } from './knowledge.ts';

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: UUID } } } as const;
const verQuery = { type: 'object', additionalProperties: false, properties: { version: { type: 'string', pattern: '^\\d{1,6}$' } } } as const;

export function registerRunRoutes(app: FastifyInstance, db: Db, store: BlobStore, c: Controller): void {
  app.post('/api/discussions/:id/next', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['expected_version'], properties: { expected_version: { type: 'integer', minimum: 1 } } } } },
    async (req: FastifyRequest<{ Params: { id: string }; Body: { expected_version: number } }>) => {
      const d = c.authorizeNext(req.params.id, req.body.expected_version); c.kick(d.id); return { discussion: d };
    });

  app.get('/api/discussions/:id/turns', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    getDiscussion(db, req.params.id);
    // F-013: how the agent's context was carried into this turn (native session resumed / rebuilt from the transcript / new).
    const rows = db.prepare(`SELECT id, epoch, round, role, kind, status, started_at, ended_at, output, metadata_json, error, active_ms,
      (SELECT json_extract(e.payload_json, '$.continuity') FROM event e WHERE e.discussion_id = turn.discussion_id AND e.turn_id = turn.id AND e.kind = 'turn_started') AS continuity
      FROM turn WHERE discussion_id = ? ORDER BY started_at, rowid`).all(req.params.id) as Array<Record<string, unknown>>;
    return { turns: rows.map(({ metadata_json, ...r }) => ({ ...r, metadata: metadata_json ? JSON.parse(String(metadata_json)) : null })) };
  });

  app.get('/api/discussions/:id/turns/:tid/events', { schema: { params: { type: 'object', required: ['id', 'tid'], properties: { id: { type: 'string', pattern: UUID }, tid: { type: 'string', pattern: UUID } } } } },
    async (req: FastifyRequest<{ Params: { id: string; tid: string } }>) => {
      getDiscussion(db, req.params.id);
      const rows = db.prepare("SELECT seq, ts, actor, kind, payload_json FROM event WHERE discussion_id = ? AND turn_id = ? AND kind = 'agent_event' ORDER BY seq LIMIT 2000").all(req.params.id, req.params.tid) as Array<{ seq: number; ts: string; actor: string; kind: string; payload_json: string }>;
      return { events: rows.map((r) => ({ seq: r.seq, ts: r.ts, actor: r.actor, ...JSON.parse(r.payload_json) })) };
    });

  app.get('/api/discussions/:id/notebook', { schema: { params: idParam, querystring: verQuery } }, async (req: FastifyRequest<{ Params: { id: string }; Querystring: { version?: string } }>) => {
    getDiscussion(db, req.params.id);
    const nb = latestNotebook(db, req.params.id, req.query.version ? Number(req.query.version) : undefined);
    const versions = db.prepare('SELECT version, through_seq, created_at FROM notebook_version WHERE discussion_id = ? ORDER BY version DESC').all(req.params.id);
    const last = db.prepare("SELECT kind, payload_json FROM event WHERE discussion_id = ? AND kind IN ('notebook_version','notebook_stale','notebook_rejected') ORDER BY seq DESC LIMIT 1").get(req.params.id) as { kind: string; payload_json: string } | undefined;
    // F-031: the Observer works in the background; show whether a job is running (updating) or waiting (queued).
    const job = db.prepare("SELECT state, payload_json, updated_at FROM job WHERE discussion_id = ? AND kind = 'notebook_refresh' AND state IN ('queued','running') ORDER BY state = 'running' DESC, created_at LIMIT 1").get(req.params.id) as { state: string; payload_json: string | null; updated_at: string } | undefined;
    const observer_job = job ? { state: job.state, trigger: (JSON.parse(job.payload_json ?? '{}') as { trigger?: string }).trigger ?? 'manual refresh by owner', since: job.updated_at } : null;
    return { notebook: nb, versions, observer_job, status: job ? (job.state === 'running' ? 'updating' : 'queued') : last?.kind === 'notebook_stale' ? 'stale' : last?.kind === 'notebook_rejected' ? 'error' : 'current', last_status: last ? { kind: last.kind, ...JSON.parse(last.payload_json) } : null };
  });

  // F-021/F-022/F-024/F-029: items with profile categories, disagreement flag and pins; search and filters within a version.
  app.get('/api/discussions/:id/notebook/items', { schema: { params: idParam, querystring: { type: 'object', additionalProperties: false, properties: {
    version: { type: 'string', pattern: '^\\d{1,6}$' }, q: { type: 'string', maxLength: 200 }, type: { type: 'string', maxLength: 40 }, lifecycle: { type: 'string', maxLength: 40 }, pinned: { enum: ['true', 'false'] } } } } },
  async (req: FastifyRequest<{ Params: { id: string }; Querystring: { version?: string; q?: string; type?: string; lifecycle?: string; pinned?: string } }>) => {
    const d = getDiscussion(db, req.params.id);
    const profile = (getConfig(db, d.id)?.session.profile ?? d.profile) as Profile;
    const nb = latestNotebook(db, d.id, req.query.version ? Number(req.query.version) : undefined);
    const items = searchItems(itemViews(db, d.id, profile, nb), req.query.q ?? '', { type: req.query.type, lifecycle: req.query.lifecycle, pinned: req.query.pinned === 'true' });
    return { version: nb.version, through_seq: nb.through_seq, profile, categories: (CATEGORY_LABELS[profile] ?? CATEGORY_LABELS.auto).order, items };
  });

  const itemParams = { type: 'object', required: ['id', 'item'], properties: { id: { type: 'string', pattern: UUID }, item: { type: 'string', pattern: '^K[0-9]{1,6}$' } } } as const;
  app.get('/api/discussions/:id/notebook/items/:item/history', { schema: { params: itemParams } }, async (req: FastifyRequest<{ Params: { id: string; item: string } }>) =>
    ({ item: itemHistory(db, req.params.id, req.params.item) }));
  app.put('/api/discussions/:id/notebook/items/:item/pin', { schema: { params: itemParams } }, async (req: FastifyRequest<{ Params: { id: string; item: string } }>) => {
    setPin(db, req.params.id, req.params.item, true, 'owner'); return { pinned: true };
  });
  app.delete('/api/discussions/:id/notebook/items/:item/pin', { schema: { params: itemParams } }, async (req: FastifyRequest<{ Params: { id: string; item: string } }>) => {
    setPin(db, req.params.id, req.params.item, false, 'owner'); return { pinned: false };
  });

  // F-023 sources, F-077/F-078 artifacts (session-scoped, safe preview/download, link to the originating turn).
  app.get('/api/discussions/:id/sources', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    getDiscussion(db, req.params.id); return { sources: listSources(db, req.params.id) };
  });
  app.get('/api/discussions/:id/artifacts', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    getDiscussion(db, req.params.id); return { artifacts: listArtifacts(db, req.params.id) };
  });
  const artParams = { type: 'object', required: ['id', 'aid'], properties: { id: { type: 'string', pattern: UUID }, aid: { type: 'string', pattern: '^A[0-9]{1,7}$' } } } as const;
  app.get('/api/discussions/:id/artifacts/:aid/preview', { schema: { params: artParams } }, async (req: FastifyRequest<{ Params: { id: string; aid: string } }>) => {
    const a = getArtifact(db, req.params.id, req.params.aid);
    if (!TEXT_PREVIEW.has(a.mime)) return { artifact: a, preview: INLINE_IMAGE.has(a.mime) ? { kind: 'image' } : { kind: 'none' } };
    const b = store.get(a.blob_hash);
    const limit = 256 * 1024;
    return { artifact: a, preview: { kind: 'text', text: b.subarray(0, limit).toString('utf8'), truncated: b.length > limit } };
  });
  app.get('/api/discussions/:id/artifacts/:aid/download', { schema: { params: artParams, querystring: { type: 'object', additionalProperties: false, properties: { inline: { enum: ['1'] } } } } },
    async (req: FastifyRequest<{ Params: { id: string; aid: string }; Querystring: { inline?: '1' } }>, reply) => {
      const a = getArtifact(db, req.params.id, req.params.aid);
      const inline = req.query.inline === '1' && INLINE_IMAGE.has(a.mime); // only raster images inline; everything else downloads
      const safe = (a.name.split('/').pop() ?? 'file').replace(/[^\w.-]+/g, '_').slice(0, 120) || 'file';
      reply.header('content-type', inline ? a.mime : 'application/octet-stream');
      reply.header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${safe}"`);
      return reply.send(store.get(a.blob_hash));
    });

  app.post('/api/discussions/:id/notebook/refresh', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const r = c.requestNotebookRefresh(req.params.id); c.kick(req.params.id); return reply.code(202).send(r);
  });

  app.get('/api/discussions/:id/reports', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    getDiscussion(db, req.params.id);
    return { reports: listReports(db, req.params.id).map((r) => ({ ...r, status_label: STATUS_LABEL[r.status] ?? r.status })) };
  });
  app.get('/api/discussions/:id/reports/:version', { schema: { params: { type: 'object', required: ['id', 'version'], properties: { id: { type: 'string', pattern: UUID }, version: { type: 'string', pattern: '^\\d{1,6}$' } } } } },
    async (req: FastifyRequest<{ Params: { id: string; version: string } }>) => {
      const r = getReport(db, req.params.id, Number(req.params.version));
      // F-098: usage as of this version (calls finished before the version was created; later extensions excluded).
      return { report: { ...r, meta: JSON.parse(r.meta_json), meta_json: undefined, status_label: STATUS_LABEL[r.status] ?? r.status }, usage: discussionUsage(db, req.params.id, r.created_at) };
    });

  app.get('/api/export-formats', async () => ({ formats: EXPORT_FORMATS }));
  const incl = { type: 'boolean' } as const;
  app.post('/api/discussions/:id/exports', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['format'], properties: { format: { enum: EXPORT_FORMATS }, report_version: { type: 'integer', minimum: 1 },
    include: { type: 'object', additionalProperties: false, properties: { transcript: incl, notebook: incl, sources: incl, reviews: incl, artifacts: incl, inputs: incl } } } } } },
    async (req: FastifyRequest<{ Params: { id: string }; Body: { format: ExportFormat; report_version?: number; include?: PackageOptions } }>, reply) =>
      reply.code(201).send({ export: await createExport(db, store, req.params.id, { format: req.body.format, reportVersion: req.body.report_version, include: req.body.include }) }));

  // F-047/F-050: structured review findings and dispositions; F-054: owner-requested targeted revision (new immutable version).
  app.get('/api/discussions/:id/reviews', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    getDiscussion(db, req.params.id); return { findings: listFindings(db, req.params.id) };
  });
  // Path params are strings (no type coercion): an integer schema here rejected every real request (found in the 1.0.0-rc.1 audit).
  app.post('/api/discussions/:id/reports/:version/revise', { schema: { params: { type: 'object', required: ['id', 'version'], properties: { id: { type: 'string', pattern: UUID }, version: { type: 'string', pattern: '^[1-9][0-9]{0,5}$' } } },
    body: { type: 'object', additionalProperties: false, required: ['reason', 'instructions', 'idempotency_key'], properties: { reason: { type: 'string', minLength: 1, maxLength: 500 }, instructions: { type: 'string', minLength: 1, maxLength: 20_000 }, idempotency_key: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$' } } } } },
    async (req: FastifyRequest<{ Params: { id: string; version: string }; Body: { reason: string; instructions: string; idempotency_key: string } }>, reply) => {
      const r = requestReportRevision(db, req.params.id, { reportVersion: Number(req.params.version), reason: req.body.reason, instructions: req.body.instructions, idempotencyKey: req.body.idempotency_key });
      c.kick(req.params.id);
      return reply.code(r.created ? 202 : 200).send(r);
    });
  app.get('/api/discussions/:id/exports/:eid/download', { schema: { params: { type: 'object', required: ['id', 'eid'], properties: { id: { type: 'string', pattern: UUID }, eid: { type: 'string', pattern: UUID } } } } },
    async (req: FastifyRequest<{ Params: { id: string; eid: string } }>, reply) => {
      const e = getExport(db, req.params.id, req.params.eid);
      reply.header('content-type', 'application/octet-stream');
      reply.header('content-disposition', `attachment; filename="${e.filename}"`);
      reply.header('x-sha256', e.blob_hash);
      return reply.send(store.get(e.blob_hash));
    });
}
