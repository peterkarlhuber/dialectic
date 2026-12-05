// W2 routes: setup status/checks, preferences, capability table, prompts, brief + attachments, config.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import { type Db, AppError } from './db.ts';
import { getDiscussion } from './state.ts';
import { getPreferences, patchPreferences, PREFERENCES_PATCH_SCHEMA } from './preferences.ts';
import { CLI_EFFORTS, MODEL_SUGGESTIONS, type ProviderId } from './models.ts';
import { connections, setApiKey, removeApiKey } from './connections.ts';
import { getPrompt, listPromptVersions, savePrompt, resetPrompt, composePrompt, ROLES, PROFILES, type Role, type Profile } from './prompts.ts';
import { createWithBrief, getBrief, reviseBrief, getAttachment, type UploadedFile, type BriefInput } from './brief.ts';
import { draftConfig, configErrors, saveConfig, getConfig, PRESETS, REVIEW_AVAILABLE, type SessionConfig } from './config.ts';
import { runSetupChecks, saveSetup, loadSetup, type RunnerEnv, type Exec } from './setup.ts';
import { LIMITS, type BlobStore } from './files.ts';
import type { ClearanceGuard } from './clearance.ts';

export interface SetupDeps { store: BlobStore; runnerEnv: RunnerEnv; exec?: Exec; clearance?: ClearanceGuard }

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: UUID } } } as const;
const roleParam = { type: 'object', required: ['role'], properties: { role: { enum: ROLES } } } as const;
const BRIEF_FIELDS = ['prompt', 'title', 'profile', 'objective', 'language', 'constraints'] as const;
const briefProps = {
  prompt: { type: 'string', maxLength: 200_000 }, title: { type: 'string', maxLength: 200 }, profile: { enum: PROFILES },
  objective: { type: 'string', maxLength: 20_000 }, language: { type: 'string', maxLength: 35 }, constraints: { type: 'string', maxLength: 20_000 },
} as const;

/** Read a multipart request into fields + buffered files (bounded by plugin limits). */
async function readMultipart(req: FastifyRequest): Promise<{ fields: Record<string, string>; files: UploadedFile[] }> {
  const fields: Record<string, string> = {}; const files: UploadedFile[] = [];
  for await (const part of req.parts()) {
    if (part.type === 'file') files.push({ name: part.filename, data: await part.toBuffer() });
    // Multipart encoding turns every line break into CRLF (HTML spec); undo it so a typed prompt is stored exactly as typed.
    else if (typeof part.value === 'string') fields[part.fieldname] = part.value.replace(/\r\n/g, '\n');
  }
  return { fields, files };
}

export function registerSetupRoutes(app: FastifyInstance, db: Db, deps: SetupDeps): void {
  app.register(multipart, { limits: { fileSize: LIMITS.maxFileBytes, files: LIMITS.maxFiles, fields: 20, fieldSize: 200_000, parts: 40, headerPairs: 200 } });

  // ---- setup (F-070/F-071/F-072)
  app.get('/api/setup/status', async () => loadSetup(db));
  app.post('/api/setup/check', async () => saveSetup(db, await runSetupChecks(deps.runnerEnv, deps.exec, deps.clearance)));

  // ---- provider connections (2026-12-05): status of the four credential paths; API keys in, never out
  const provParam = { type: 'object', required: ['provider'], properties: { provider: { enum: ['openai', 'anthropic'] } } } as const;
  app.get('/api/connections', async () => ({ connections: connections(db) }));
  app.put('/api/connections/:provider/api', { schema: { params: provParam, body: { type: 'object', additionalProperties: false, required: ['key'], properties: { key: { type: 'string', minLength: 10, maxLength: 400 } } } } },
    async (req: FastifyRequest<{ Params: { provider: ProviderId }; Body: { key: string } }>) => {
      const r = await setApiKey(db, deps.runnerEnv, req.params.provider, req.body.key, deps.exec);
      saveSetup(db, await runSetupChecks(deps.runnerEnv, deps.exec, deps.clearance)); // status reflects the stored key at once
      return { stored: true, key_hint: r.hint, connections: connections(db) };
    });
  app.delete('/api/connections/:provider/api', { schema: { params: provParam } }, async (req: FastifyRequest<{ Params: { provider: ProviderId } }>) => {
    await removeApiKey(db, deps.runnerEnv, req.params.provider, deps.exec);
    saveSetup(db, await runSetupChecks(deps.runnerEnv, deps.exec, deps.clearance));
    return { removed: true, connections: connections(db) };
  });

  // ---- preferences (F-017)
  app.get('/api/preferences', async () => ({ preferences: getPreferences(db) }));
  app.patch('/api/preferences', { schema: { body: PREFERENCES_PATCH_SCHEMA } }, async (req) => ({ preferences: patchPreferences(db, req.body) }));

  // ---- models and effort (F-005): passed unchanged to the official CLIs; no own verification
  app.get('/api/models', async () => ({ efforts: CLI_EFFORTS, suggestions: MODEL_SUGGESTIONS, providers: ['openai', 'anthropic'], auth_methods: ['subscription', 'api'] }));

  // ---- prompts (F-006)
  app.get('/api/prompts/:role', { schema: { params: roleParam } }, async (req: FastifyRequest<{ Params: { role: Role } }>) =>
    ({ current: getPrompt(db, req.params.role), versions: listPromptVersions(db, req.params.role) }));
  app.get('/api/prompts/:role/preview', { schema: { params: roleParam, querystring: { type: 'object', additionalProperties: false, properties: { profile: { enum: PROFILES }, version: { type: 'string', pattern: '^\\d{1,6}$' } } } } },
    async (req: FastifyRequest<{ Params: { role: Role }; Querystring: { profile?: Profile; version?: string } }>) => {
      const p = getPrompt(db, req.params.role, req.query.version === undefined ? undefined : Number(req.query.version));
      return { version: p.version, text: composePrompt(p.text, req.query.profile ?? 'auto', req.params.role) };
    });
  app.put('/api/prompts/:role', { schema: { params: roleParam, body: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', maxLength: 20_000 } } } } },
    async (req: FastifyRequest<{ Params: { role: Role }; Body: { text: string } }>) => ({ current: savePrompt(db, req.params.role, req.body.text, 'owner') }));
  app.post('/api/prompts/:role/reset', { schema: { params: roleParam } }, async (req: FastifyRequest<{ Params: { role: Role } }>) => ({ current: resetPrompt(db, req.params.role, 'owner') }));

  // ---- discussions with brief + files (F-001/F-002/F-004). JSON or multipart.
  app.post('/api/discussions', async (req, reply) => {
    let b: Record<string, unknown>; let files: UploadedFile[] = [];
    if (req.isMultipart()) { const m = await readMultipart(req); b = m.fields; files = m.files; }
    else b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b !== 'object' || b === null || Array.isArray(b)) throw new AppError(400, 'validation', 'body must be an object');
    for (const k of Object.keys(b)) if (!(BRIEF_FIELDS as readonly string[]).includes(k)) throw new AppError(400, 'validation', `unknown field ${k}`);
    for (const k of BRIEF_FIELDS) {
      const v = b[k]; if (v === undefined) continue;
      if (typeof v !== 'string') throw new AppError(400, 'validation', `${k} must be a string`);
      const p = briefProps[k] as { maxLength?: number; enum?: readonly string[] };
      if (p.maxLength && v.length > p.maxLength) throw new AppError(400, 'validation', `${k} too long`);
      if (p.enum && !p.enum.includes(v)) throw new AppError(400, 'validation', `${k} invalid`);
    }
    if (b.prompt === undefined && files.length === 0) throw new AppError(400, 'validation', 'prompt or files required');
    const d = createWithBrief(db, deps.store, { ...(b as unknown as BriefInput), prompt: (b.prompt as string | undefined) ?? '' }, files, 'owner');
    return reply.code(201).send({ discussion: d, brief: getBrief(db, d.id) });
  });

  app.patch('/api/discussions/:id', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['expected_version'], properties: { title: { type: 'string', minLength: 1, maxLength: 200 }, expected_version: { type: 'integer', minimum: 1 } } } } },
    async (req: FastifyRequest<{ Params: { id: string }; Body: { title?: string; expected_version: number } }>) => {
      const d = getDiscussion(db, req.params.id);
      if (d.version !== req.body.expected_version) throw new AppError(409, 'version_conflict', 'discussion changed');
      if (req.body.title !== undefined) db.prepare('UPDATE discussion SET title = ?, version = version + 1, updated_at = ? WHERE id = ?').run(req.body.title.trim(), new Date().toISOString(), d.id);
      return { discussion: getDiscussion(db, d.id) };
    });

  app.get('/api/discussions/:id/brief', { schema: { params: idParam, querystring: { type: 'object', additionalProperties: false, properties: { version: { type: 'string', pattern: '^\\d{1,6}$' } } } } },
    async (req: FastifyRequest<{ Params: { id: string }; Querystring: { version?: string } }>) => ({ brief: getBrief(db, req.params.id, req.query.version ? Number(req.query.version) : undefined) }));

  app.patch('/api/discussions/:id/brief', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['expected_version'], properties: {
    objective: { type: ['string', 'null'], maxLength: 20_000 }, language: { type: ['string', 'null'], maxLength: 35 }, constraints: { type: ['string', 'null'], maxLength: 20_000 }, expected_version: { type: 'integer', minimum: 1 } } } } },
  async (req: FastifyRequest<{ Params: { id: string }; Body: { objective?: string | null; language?: string | null; constraints?: string | null; expected_version: number } }>) =>
    ({ brief: reviseBrief(db, deps.store, req.params.id, req.body, [], 'owner'), discussion: getDiscussion(db, req.params.id) }));

  app.post('/api/discussions/:id/attachments', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    if (!req.isMultipart()) throw new AppError(400, 'validation', 'multipart/form-data required');
    const { fields, files } = await readMultipart(req);
    const ev = Number(fields.expected_version);
    if (!Number.isInteger(ev) || ev < 1) throw new AppError(400, 'validation', 'expected_version required');
    if (!files.length) throw new AppError(400, 'validation', 'no files');
    return reply.code(201).send({ brief: reviseBrief(db, deps.store, req.params.id, { expected_version: ev }, files, 'owner'), discussion: getDiscussion(db, req.params.id) });
  });

  app.get('/api/discussions/:id/attachments/:aid/download', { schema: { params: { type: 'object', required: ['id', 'aid'], properties: { id: { type: 'string', pattern: UUID }, aid: { type: 'string', pattern: UUID } } } } },
    async (req: FastifyRequest<{ Params: { id: string; aid: string } }>, reply) => {
      const a = getAttachment(db, req.params.id, req.params.aid);
      const data = deps.store.get(a.blob_hash);
      // Never rendered inline: forced download, opaque type, sandboxing CSP.
      reply.header('content-type', 'application/octet-stream');
      reply.header('content-disposition', `attachment; filename="${a.name.replace(/[^A-Za-z0-9._-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(a.name)}`);
      reply.header('x-sha256', a.blob_hash);
      return reply.send(data);
    });

  // ---- configuration (UJ-05, F-005)
  app.get('/api/presets', async () => ({ presets: PRESETS, review_available: REVIEW_AVAILABLE }));
  app.get('/api/config/draft', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { preset: { enum: Object.keys(PRESETS) }, profile: { enum: PROFILES } } } } },
    async (req: FastifyRequest<{ Querystring: { preset?: keyof typeof PRESETS; profile?: string } }>) => {
      const c = draftConfig(db, req.query.preset ?? getPreferences(db).default_preset, req.query.profile);
      return { config: c, errors: configErrors(db, c) };
    });
  app.get('/api/discussions/:id/config', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    getDiscussion(db, req.params.id);
    const c = getConfig(db, req.params.id);
    return { config: c ?? null, errors: c ? configErrors(db, c.session) : ['no configuration saved'] };
  });
  app.put('/api/discussions/:id/config', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['config', 'expected_version'], properties: {
    config: { type: 'object' }, preset: { enum: [...Object.keys(PRESETS), null] }, expected_version: { type: 'integer', minimum: 1 } } } } },
  async (req: FastifyRequest<{ Params: { id: string }; Body: { config: SessionConfig; preset?: string | null; expected_version: number } }>) => {
    const r = saveConfig(db, req.params.id, req.body.config, { actor: 'owner', preset: req.body.preset ?? null, expectedVersion: req.body.expected_version });
    return { config_version: r.version, errors: r.errors, discussion: getDiscussion(db, req.params.id) };
  });
}
