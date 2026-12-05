// Fastify application: authenticated REST + SSE (ARCHITECTURE.md REST contract), W1 subset.
// Security layers per request: Host allowlist (DNS rebinding) → optional Tailscale identity binding
// (only via loopback ingress) → session cookie → Origin + CSRF token on every mutation.
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { type Db, AppError, tx } from './db.ts';
import { createDiscussion, getDiscussion, transition, allowedActions, type Action } from './state.ts';
import { seqBounds } from './events.ts';
import { openEventStream } from './sse.ts';
import { enqueue, withdraw, type Target } from './interventions.ts';
import { checkSession, createSession, deleteSession, verifyPassword, ownerConfigured, parseCookies, safeEqual, LoginLimiter } from './auth.ts';

export interface AppConfig {
  allowedHosts: string[];          // e.g. ["dialectic.tailnet-name.ts.net", "127.0.0.1:8787"]
  allowedOrigins: string[];        // e.g. ["https://dialectic.tailnet-name.ts.net"]
  secureCookie: boolean;           // true behind Tailscale Serve (HTTPS)
  tailscaleLogin?: string;         // if set: require Tailscale-User-Login == this, via loopback only
}

const COOKIE = 'dlx_session';
const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const PUBLIC = new Set(['GET /api/health', 'GET /api/session', 'POST /api/session']);
const USER_ACTIONS: Record<string, Action> = { start: 'start', pause: 'pause', interrupt: 'interrupt', resume: 'resume', end: 'end' };
const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

declare module 'fastify' { interface FastifyRequest { session?: { csrf: string } } }

export function buildApp(db: Db, cfg: AppConfig): FastifyInstance {
  // removeAdditional:false → unknown fields are rejected (400), never silently dropped; no type coercion of bodies.
  const app = Fastify({ logger: false, bodyLimit: 1_048_576, trustProxy: false, ajv: { customOptions: { removeAdditional: false, coerceTypes: false, allErrors: false } } });
  const limiter = new LoginLimiter();
  const fail = (reply: FastifyReply, status: number, code: string) => reply.code(status).send({ error: code });
  const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

  app.addHook('onSend', async (_req, reply) => {
    reply.header('content-security-policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cache-control', 'no-store');
  });

  app.addHook('onRequest', async (req, reply) => {
    if (!cfg.allowedHosts.includes(String(req.headers.host ?? ''))) return fail(reply, 403, 'host_not_allowed');
    if (cfg.tailscaleLogin) {
      const who = req.headers['tailscale-user-login'];
      if (!isLoopback(req.ip) || typeof who !== 'string' || !safeEqual(who, cfg.tailscaleLogin)) return fail(reply, 403, 'identity_not_allowed');
    }
    const route = `${req.method} ${req.url.split('?')[0]}`;
    if (MUTATING.has(req.method)) {
      const origin = req.headers.origin;
      if (typeof origin !== 'string' || !cfg.allowedOrigins.includes(origin)) return fail(reply, 403, 'origin_not_allowed');
    }
    if (PUBLIC.has(route)) return;
    const s = checkSession(db, parseCookies(req.headers.cookie)[COOKIE]);
    if (!s) return fail(reply, 401, 'unauthenticated');
    req.session = s;
    if (MUTATING.has(req.method)) {
      const t = req.headers['x-csrf-token'];
      if (typeof t !== 'string' || !safeEqual(t, s.csrf)) return fail(reply, 403, 'csrf');
    }
  });

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown }, _req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: err.code, message: err.message });
    if (err.validation) return reply.code(400).send({ error: 'validation', message: err.message });
    if (err.statusCode === 413) return reply.code(413).send({ error: 'too_large' });
    return reply.code(500).send({ error: 'internal' }); // no internals/paths leaked
  });

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/session', async (req) => {
    const s = checkSession(db, parseCookies(req.headers.cookie)[COOKIE]);
    return { authenticated: !!s, csrf: s?.csrf ?? null, setup_required: !ownerConfigured(db) };
  });

  app.post('/api/session', { schema: { body: { type: 'object', additionalProperties: false, required: ['password'], properties: { password: { type: 'string', minLength: 1, maxLength: 1024 } } } } },
    async (req: FastifyRequest<{ Body: { password: string } }>, reply) => {
      if (!limiter.allow(req.ip)) return fail(reply, 429, 'too_many_attempts');
      if (!ownerConfigured(db) || !verifyPassword(db, req.body.password)) return fail(reply, 401, 'invalid_credentials');
      const s = createSession(db);
      reply.header('set-cookie', `${COOKIE}=${s.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${7 * 24 * 3600}${cfg.secureCookie ? '; Secure' : ''}`);
      return { csrf: s.csrf, expires_at: s.expiresAt };
    });

  app.delete('/api/session', async (req, reply) => {
    deleteSession(db, parseCookies(req.headers.cookie)[COOKIE]);
    reply.header('set-cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${cfg.secureCookie ? '; Secure' : ''}`);
    return { ok: true };
  });

  app.get('/api/discussions', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { q: { type: 'string', maxLength: 200 }, archived: { enum: ['true', 'false'] } } } } },
    async (req: FastifyRequest<{ Querystring: { q?: string; archived?: 'true' | 'false' } }>) => {
      const q = `%${(req.query.q ?? '').replace(/[%_\\]/g, (c) => '\\' + c)}%`;
      const rows = db.prepare(`SELECT id, title, profile, state, version, created_at, updated_at, archived_at FROM discussion
        WHERE title LIKE ? ESCAPE '\\' AND ((? = 1) = (archived_at IS NOT NULL)) ORDER BY updated_at DESC LIMIT 200`).all(q, req.query.archived === 'true' ? 1 : 0);
      return { discussions: rows };
    });

  app.post('/api/discussions', { schema: { body: { type: 'object', additionalProperties: false, required: ['prompt'], properties: {
    prompt: { type: 'string', maxLength: 200_000 }, title: { type: 'string', maxLength: 200 },
    profile: { enum: ['auto', 'research', 'mathematics', 'creativity', 'innovation', 'critical_review', 'free_exploration'] } } } } },
  async (req: FastifyRequest<{ Body: { prompt: string; title?: string; profile?: string } }>, reply) => {
    // F-001: arbitrary non-blank text, preserved exactly. (File-only briefs arrive with attachments in W2.)
    if (!req.body.prompt.trim()) throw new AppError(400, 'blank_prompt', 'prompt is blank and no files were attached');
    const d = createDiscussion(db, { prompt: req.body.prompt, title: req.body.title, profile: req.body.profile, actor: 'owner' });
    return reply.code(201).send({ discussion: d });
  });

  const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: UUID } } } as const;

  app.get('/api/discussions/:id', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    // Snapshot and cursor from the same transaction (SSE contract).
    return tx(db, () => {
      const d = getDiscussion(db, req.params.id);
      const brief = db.prepare('SELECT version, original_prompt, objective, language, constraints, author, created_at FROM brief WHERE discussion_id = ? ORDER BY version DESC LIMIT 1').get(d.id);
      const interventions = db.prepare('SELECT id, target, text, timing, status, created_at FROM intervention WHERE discussion_id = ? ORDER BY created_at, rowid').all(d.id);
      return { discussion: d, brief, interventions, allowed_actions: allowedActions(d.state).filter((a) => Object.values(USER_ACTIONS).includes(a)), cursor: seqBounds(db, d.id).max };
    });
  });

  app.post('/api/discussions/:id/:action', { schema: {
    params: { type: 'object', required: ['id', 'action'], properties: { id: { type: 'string', pattern: UUID }, action: { enum: Object.keys(USER_ACTIONS) } } },
    body: { type: 'object', additionalProperties: false, required: ['expected_version'], properties: { expected_version: { type: 'integer', minimum: 1 } } } } },
  async (req: FastifyRequest<{ Params: { id: string; action: string }; Body: { expected_version: number } }>) => {
    const d = transition(db, req.params.id, USER_ACTIONS[req.params.action]!, { actor: 'owner', expectedVersion: req.body.expected_version });
    return { discussion: d };
  });

  app.get('/api/discussions/:id/interventions', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    getDiscussion(db, req.params.id);
    return { interventions: db.prepare(`SELECT i.id, i.target, i.text, i.timing, i.status, i.created_at,
      json_group_object(d.role, d.state) AS deliveries FROM intervention i JOIN delivery d ON d.intervention_id = i.id
      WHERE i.discussion_id = ? GROUP BY i.id ORDER BY i.created_at, i.rowid`).all(req.params.id).map((r) => ({ ...r, deliveries: JSON.parse(String((r as { deliveries: string }).deliveries)) })) };
  });

  app.post('/api/discussions/:id/interventions', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['text', 'target', 'idempotency_key'], properties: {
    text: { type: 'string', maxLength: 32_000 }, target: { enum: ['both', 'analyst', 'explorer', 'observer'] },
    timing: { enum: ['next', 'pause_first'] }, idempotency_key: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$' } } } } },
  async (req: FastifyRequest<{ Params: { id: string }; Body: { text: string; target: Target; timing?: 'next' | 'pause_first'; idempotency_key: string } }>, reply) => {
    const r = enqueue(db, { discussionId: req.params.id, target: req.body.target, text: req.body.text, timing: req.body.timing, idempotencyKey: req.body.idempotency_key, actor: 'owner' });
    return reply.code(r.created ? 201 : 200).send({ intervention: r.intervention, created: r.created });
  });

  app.delete('/api/discussions/:id/interventions/:iid', { schema: { params: { type: 'object', required: ['id', 'iid'], properties: { id: { type: 'string', pattern: UUID }, iid: { type: 'string', pattern: UUID } } } } },
    async (req: FastifyRequest<{ Params: { id: string; iid: string } }>) => {
      withdraw(db, req.params.id, req.params.iid, 'owner');
      return { ok: true };
    });

  app.get('/api/discussions/:id/events', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    getDiscussion(db, req.params.id); // 404 before switching to a stream
    reply.hijack();
    openEventStream(db, req.params.id, reply.raw, req.headers['last-event-id']);
  });

  return app;
}
