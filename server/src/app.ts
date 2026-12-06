// Fastify application: authenticated REST + SSE (ARCHITECTURE.md REST contract), W1 subset.
// Security layers per request: Host allowlist (DNS rebinding) → optional Tailscale identity binding
// (only via loopback ingress) → session cookie → Origin + CSRF token on every mutation.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { type Db, AppError, tx } from './db.ts';
import { createDiscussion, getDiscussion, transition, allowedActions, busyGate, type Action } from './state.ts';
import { seqBounds } from './events.ts';
import { openEventStream } from './sse.ts';
import { NOTEBOOK_ACTIONS, type NotebookRef, enqueue, withdraw, type Target } from './interventions.ts';
import type { Controller } from './controller.ts';
import { registerUsageRoutes } from './routes-usage.ts';
import { registerRunRoutes } from './routes-run.ts';
import { registerSetupRoutes, type SetupDeps } from './routes-setup.ts';
import { registerLibraryRoutes } from './routes-library.ts';
import { systemStatus } from './status.ts';
import { configErrors, getConfig } from './config.ts';
import { getBrief } from './brief.ts';
import { requireClearance, clearanceHistory } from './clearance.ts';
import { checkSession, sessionStillValid, createSession, deleteSession, verifyPassword, ownerConfigured, parseCookies, safeEqual, LoginLimiter } from './auth.ts';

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

export interface AppDeps extends SetupDeps { controller?: Controller; webRoot?: string; backupRoot?: string; gcLock?: { held: boolean }; dataDir?: string; dbPath?: string }

declare module 'fastify' { interface FastifyRequest { session?: { csrf: string } } }

/** True when the percent-decoded, slash-collapsed, case-folded path is /api or below (or cannot be decoded). */
export function isApiPath(url: string): boolean {
  let p = url.split('?')[0] ?? '';
  for (let i = 0; i < 3; i++) { try { const d = decodeURIComponent(p); if (d === p) break; p = d; } catch { return true; } }
  p = p.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
  const parts: string[] = [];
  for (const seg of p.split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg); }
  return parts[0] === 'api';
}

export function buildApp(db: Db, cfg: AppConfig, deps: AppDeps): FastifyInstance {
  // removeAdditional:false → unknown fields are rejected (400), never silently dropped; no type coercion of bodies.
  const app = Fastify({ logger: false, bodyLimit: 1_048_576, trustProxy: false, ajv: { customOptions: { removeAdditional: false, coerceTypes: false, allErrors: false } } });
  const limiter = new LoginLimiter();
  const globalLimiter = new LoginLimiter(30, 60_000);
  const fail = (reply: FastifyReply, status: number, code: string) => reply.code(status).send({ error: code });
  const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

  app.addHook('onSend', async (_req, reply) => {
    reply.header('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cache-control', 'no-store');
  });

  app.addHook('onRequest', async (req, reply) => {
    // Authorization is decided on the matched route AND on the decoded, normalized path, never on the raw URL
    // (e.g. /%61pi/... is routed to /api/... by the router). Anything that could reach /api needs a session.
    const matched = req.routeOptions.url; // route pattern, undefined when no route matched
    const apiLike = isApiPath(req.url) || (typeof matched === 'string' && matched.toLowerCase().startsWith('/api'));
    const publicRoute = typeof matched === 'string' && PUBLIC.has(`${req.method === 'HEAD' ? 'GET' : req.method} ${matched}`);
    // Liveness probe from the container itself: no data, exempt from host/identity binding (deploy healthcheck).
    if (matched === '/api/health' && (req.method === 'GET' || req.method === 'HEAD') && isLoopback(req.ip) && req.headers['tailscale-user-login'] === undefined) return;
    if (!cfg.allowedHosts.includes(String(req.headers.host ?? ''))) return fail(reply, 403, 'host_not_allowed');
    if (cfg.tailscaleLogin) {
      const who = req.headers['tailscale-user-login'];
      if (!isLoopback(req.ip) || typeof who !== 'string' || !safeEqual(who, cfg.tailscaleLogin)) return fail(reply, 403, 'identity_not_allowed');
    }
    if (MUTATING.has(req.method)) {
      const origin = req.headers.origin;
      if (typeof origin !== 'string' || !cfg.allowedOrigins.includes(origin)) return fail(reply, 403, 'origin_not_allowed');
    }
    if (publicRoute) return;
    if (!apiLike) { if (req.method !== 'GET' && req.method !== 'HEAD') return fail(reply, 405, 'method_not_allowed'); return; } // static UI assets: public, no data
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

  registerSetupRoutes(app, db, deps);
  if (deps.webRoot && existsSync(join(deps.webRoot, 'index.html'))) {
    const root = deps.webRoot;
    app.register(fastifyStatic, { root, prefix: '/', wildcard: false, index: false, dotfiles: 'deny', cacheControl: false });
    const index = readFileSync(join(root, 'index.html'));
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !isApiPath(req.url) && !/\.[a-z0-9]+$/i.test(req.url.split('?')[0]!)) return reply.type('text/html; charset=utf-8').send(index);
      return reply.code(404).send({ error: 'not_found' });
    });
  }
  if (deps.controller) registerRunRoutes(app, db, deps.store, deps.controller);
  registerUsageRoutes(app, db);
  app.get('/api/status', async () => systemStatus(db, { dataDir: deps.dataDir, backupRoot: deps.backupRoot, dbPath: deps.dbPath }));
  registerLibraryRoutes(app, db, { store: deps.store, controller: deps.controller, backupRoot: deps.backupRoot, gcLock: deps.gcLock ?? { held: false }, runnerEnv: deps.runnerEnv });

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/setup/clearance', async () => {
    const g = deps.controller?.clearance ?? deps.clearance;
    return { clearance: g ? await g.check() : null, history: clearanceHistory(db) };
  });

  app.get('/api/session', async (req) => {
    const s = checkSession(db, parseCookies(req.headers.cookie)[COOKIE]);
    return { authenticated: !!s, csrf: s?.csrf ?? null, setup_required: !ownerConfigured(db) };
  });

  app.post('/api/session', { schema: { body: { type: 'object', additionalProperties: false, required: ['password'], properties: { password: { type: 'string', minLength: 1, maxLength: 1024 } } } } },
    async (req: FastifyRequest<{ Body: { password: string } }>, reply) => {
      // Behind Tailscale Serve every request comes from loopback: key per tailnet identity so one device cannot lock out the owner;
      // a global ceiling still bounds guessing across identities.
      const who = req.headers['tailscale-user-login'];
      const key = isLoopback(req.ip) && typeof who === 'string' && who ? `ts:${who}` : `ip:${req.ip}`;
      if (!globalLimiter.allow('all') || !limiter.allow(key)) return fail(reply, 429, 'too_many_attempts');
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

  const idParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: UUID } } } as const;

  app.get('/api/discussions/:id', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    // Snapshot and cursor from the same transaction (SSE contract).
    return tx(db, () => {
      const d = getDiscussion(db, req.params.id);
      const brief = getBrief(db, d.id);
      const config = getConfig(db, d.id) ?? null;
      const interventions = (db.prepare('SELECT id, target, kind, text, ref_json, revision, revises_id, timing, status, created_at FROM intervention WHERE discussion_id = ? ORDER BY created_at, rowid').all(d.id) as Array<Record<string, unknown>>)
        .map(({ ref_json, ...r }) => ({ ...r, ref: ref_json ? JSON.parse(String(ref_json)) : null }));
      return { discussion: d, brief, config, config_errors: config ? configErrors(db, config.session) : ['no configuration saved'], interventions, allowed_actions: allowedActions(d.state).filter((a) => Object.values(USER_ACTIONS).includes(a)), awaiting_next: config?.session.mode === 'manual' && d.state === 'DEBATE' && d.manual_next === 0,
        revealed: config?.session.initial_mode === 'sequential' || !!db.prepare("SELECT 1 FROM event WHERE discussion_id = ? AND kind = 'reveal' ").get(d.id), cursor: seqBounds(db, d.id).max };
    });
  });

  app.post('/api/discussions/:id/:action', { schema: {
    params: { type: 'object', required: ['id', 'action'], properties: { id: { type: 'string', pattern: UUID }, action: { enum: Object.keys(USER_ACTIONS) } } },
    body: { type: 'object', additionalProperties: false, required: ['expected_version'], properties: { expected_version: { type: 'integer', minimum: 1 }, acknowledge_unknown: { type: 'boolean' } } } } },
  async (req: FastifyRequest<{ Params: { id: string; action: string }; Body: { expected_version: number; acknowledge_unknown?: boolean } }>) => {
    const action = USER_ACTIONS[req.params.action]!;
    // A01: actions that lead to new provider turns need a valid production security clearance (checked again per turn).
    if (action === 'start') startGate(db, req.params.id); // owner-fixable brief/config problems are reported first
    if (action === 'start' || action === 'resume') await requireClearance(deps.controller?.clearance ?? deps.clearance);
    tx(db, () => {
      if (action === 'start') startGate(db, req.params.id);
      if (action === 'resume') { busyGate(db, req.params.id); deps.controller?.acknowledgeUnknown(req.params.id, req.body.acknowledge_unknown === true); }
      const r = transition(db, req.params.id, action, { actor: 'owner', expectedVersion: req.body.expected_version });
      if (action === 'resume') db.prepare('UPDATE discussion SET block_reason = NULL WHERE id = ?').run(req.params.id);
      return r;
    });
    deps.controller?.kick(req.params.id);
    return { discussion: getDiscussion(db, req.params.id) };
  });

  app.get('/api/discussions/:id/interventions', { schema: { params: idParam } }, async (req: FastifyRequest<{ Params: { id: string } }>) => {
    getDiscussion(db, req.params.id);
    return { interventions: db.prepare(`SELECT i.id, i.target, i.kind, i.text, i.ref_json, i.revision, i.revises_id, i.timing, i.status, i.created_at,
      json_group_object(d.role, d.state) AS deliveries FROM intervention i JOIN delivery d ON d.intervention_id = i.id
      WHERE i.discussion_id = ? GROUP BY i.id ORDER BY i.created_at, i.rowid`).all(req.params.id).map(({ ref_json, ...r }) => ({ ...r, ref: ref_json ? JSON.parse(String(ref_json)) : null, deliveries: JSON.parse(String((r as { deliveries: string }).deliveries)) })) };
  });

  app.post('/api/discussions/:id/interventions', { schema: { params: idParam, body: { type: 'object', additionalProperties: false, required: ['text', 'target', 'idempotency_key'], properties: {
    text: { type: 'string', maxLength: 32_000 }, target: { enum: ['both', 'analyst', 'explorer', 'observer'] },
    timing: { enum: ['next', 'pause_first'] }, idempotency_key: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$' },
    revises_id: { type: 'string', pattern: UUID },
    notebook_ref: { type: 'object', additionalProperties: false, required: ['item_id', 'revision', 'action'], properties: { item_id: { type: 'string', pattern: '^K[0-9]{1,6}$' }, revision: { type: 'integer', minimum: 1 }, action: { enum: [...NOTEBOOK_ACTIONS] } } } } } } },
  async (req: FastifyRequest<{ Params: { id: string }; Body: { text: string; target: Target; timing?: 'next' | 'pause_first'; idempotency_key: string; revises_id?: string; notebook_ref?: NotebookRef } }>, reply) => {
    const r = enqueue(db, { discussionId: req.params.id, target: req.body.target, text: req.body.text, timing: req.body.timing, idempotencyKey: req.body.idempotency_key, actor: 'owner',
      revisesId: req.body.revises_id, notebookRef: req.body.notebook_ref });
    deps.controller?.kick(req.params.id);
    return reply.code(r.created ? 201 : 200).send({ intervention: r.intervention, created: r.created });
  });

  app.delete('/api/discussions/:id/interventions/:iid', { schema: { params: { type: 'object', required: ['id', 'iid'], properties: { id: { type: 'string', pattern: UUID }, iid: { type: 'string', pattern: UUID } } } } },
    async (req: FastifyRequest<{ Params: { id: string; iid: string } }>) => {
      withdraw(db, req.params.id, req.params.iid, 'owner');
      return { ok: true };
    });

  app.get('/api/discussions/:id/events', { schema: { params: idParam, querystring: { type: 'object', additionalProperties: false, properties: { after: { type: 'string', pattern: '^\\d{1,15}$' } } } } },
    async (req: FastifyRequest<{ Params: { id: string }; Querystring: { after?: string } }>, reply) => {
    getDiscussion(db, req.params.id); // 404 before switching to a stream
    reply.hijack();
    // EventSource cannot set headers on the first connection: ?after= carries the snapshot cursor; Last-Event-ID wins on reconnect.
    const token = parseCookies(req.headers.cookie)[COOKIE];
    openEventStream(db, req.params.id, reply.raw, req.headers['last-event-id'] ?? req.query.after, 15_000, () => sessionStillValid(db, token));
  });

  return app;
}

/** Preconditions for leaving DRAFT: valid brief, valid config, one active debate (V0.1). */
export function startGate(db: Db, id: string): void {
  const brief = getBrief(db, id);
  if (!brief.original_prompt.trim() && brief.attachments.length === 0) throw new AppError(409, 'blank_brief', 'the brief has neither text nor files');
  const c = getConfig(db, id);
  if (!c) throw new AppError(409, 'config_invalid', 'no configuration saved');
  const errs = configErrors(db, c.session);
  if (errs.length) throw new AppError(409, 'config_invalid', errs.join('; '));
  busyGate(db, id);
}

