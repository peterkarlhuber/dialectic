// W1 API tests (TST-SEC-AUTH, TST-API-*): authentication, CSRF, Host/Origin allowlists, Tailscale
// identity binding, discussion routes, optimistic concurrency, interventions and SSE through the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildApp, type AppConfig } from '../src/app.ts';
import { setOwnerPassword } from '../src/auth.ts';
import { appendEvent } from '../src/events.ts';
import { tempDb, testDeps, seedVerified } from './helpers.ts';
import { TEST_CLEARANCE, type ClearanceGuard } from '../src/clearance.ts';

const HOST = 'dialectic.test';
const ORIGIN = 'https://dialectic.test';
const PW = 'correct horse battery staple';
const cfg = (o: Partial<AppConfig> = {}): AppConfig => ({ allowedHosts: [HOST], allowedOrigins: [ORIGIN], secureCookie: true, ...o });

function setup(o: Partial<AppConfig> = {}, password = true, clearance?: ClearanceGuard) {
  const { db, path } = tempDb();
  if (password) setOwnerPassword(db, PW);
  return { db, app: buildApp(db, cfg(o), { ...testDeps(path), clearance }) };
}

async function login(app: ReturnType<typeof buildApp>) {
  const r = await app.inject({ method: 'POST', url: '/api/session', headers: { host: HOST, origin: ORIGIN }, payload: { password: PW } });
  assert.equal(r.statusCode, 200, r.body);
  const cookie = String(r.headers['set-cookie']).split(';')[0]!;
  return { cookie, csrf: (r.json() as { csrf: string }).csrf, setCookie: String(r.headers['set-cookie']) };
}

function client(app: ReturnType<typeof buildApp>, s: { cookie: string; csrf: string }) {
  return (method: 'GET' | 'POST' | 'DELETE' | 'PUT' | 'PATCH', url: string, payload?: unknown, extra: Record<string, string> = {}) =>
    app.inject({ method, url, payload: payload as object | undefined, headers: { host: HOST, origin: ORIGIN, cookie: s.cookie, 'x-csrf-token': s.csrf, ...extra } });
}

test('health and session status are public; setup_required before a password exists', async () => {
  const { app } = setup({}, false);
  assert.equal((await app.inject({ url: '/api/health', headers: { host: HOST } })).statusCode, 200);
  const s = await app.inject({ url: '/api/session', headers: { host: HOST } });
  assert.deepEqual(s.json(), { authenticated: false, csrf: null, setup_required: true });
  const l = await app.inject({ method: 'POST', url: '/api/session', headers: { host: HOST, origin: ORIGIN }, payload: { password: PW } });
  assert.equal(l.statusCode, 401);
});

test('weak owner password is rejected', () => {
  const { db } = tempDb();
  assert.throws(() => setOwnerPassword(db, 'short'), /at least 12/);
});

test('login sets a hardened cookie; wrong password 401; security headers present', async () => {
  const { app } = setup();
  const bad = await app.inject({ method: 'POST', url: '/api/session', headers: { host: HOST, origin: ORIGIN }, payload: { password: 'wrong password!!' } });
  assert.equal(bad.statusCode, 401);
  assert.equal(bad.headers['set-cookie'], undefined);
  const { setCookie } = await login(app);
  for (const flag of ['HttpOnly', 'SameSite=Strict', 'Secure', 'Path=/']) assert.ok(setCookie.includes(flag), flag);
  const h = await app.inject({ url: '/api/health', headers: { host: HOST } });
  assert.match(String(h.headers['content-security-policy']), /frame-ancestors 'none'/);
  assert.equal(h.headers['x-content-type-options'], 'nosniff');
  assert.equal(h.headers['cache-control'], 'no-store');
});

test('login is rate limited (5 attempts per window)', async () => {
  const { app } = setup();
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await app.inject({ method: 'POST', url: '/api/session', headers: { host: HOST, origin: ORIGIN }, payload: { password: 'nope nope nope' } })).statusCode);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429, 429]);
});

test('protected routes require a session; logout revokes it', async () => {
  const { app } = setup();
  assert.equal((await app.inject({ url: '/api/discussions', headers: { host: HOST } })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/discussions', headers: { host: HOST, cookie: 'dlx_session=forged' } })).statusCode, 401);
  const s = await login(app);
  const c = client(app, s);
  assert.equal((await c('GET', '/api/discussions')).statusCode, 200);
  const st = await app.inject({ url: '/api/session', headers: { host: HOST, cookie: s.cookie } });
  assert.deepEqual(st.json(), { authenticated: true, csrf: s.csrf, setup_required: false });
  assert.equal((await c('DELETE', '/api/session')).statusCode, 200);
  assert.equal((await c('GET', '/api/discussions')).statusCode, 401);
});

test('password change revokes existing sessions', async () => {
  const { app, db } = setup();
  const s = await login(app);
  setOwnerPassword(db, 'another long passphrase');
  assert.equal((await client(app, s)('GET', '/api/discussions')).statusCode, 401);
});

test('Host allowlist blocks DNS-rebinding hosts', async () => {
  const { app } = setup();
  const r = await app.inject({ url: '/api/session', headers: { host: 'evil.example' } });
  assert.equal(r.statusCode, 403);
  assert.equal(r.json().error, 'host_not_allowed');
});

test('mutations require allowed Origin and matching CSRF token', async () => {
  const { app } = setup();
  const s = await login(app);
  const body = { prompt: 'x' };
  const base = { host: HOST, cookie: s.cookie };
  const noOrigin = await app.inject({ method: 'POST', url: '/api/discussions', headers: { ...base, 'x-csrf-token': s.csrf }, payload: body });
  assert.equal(noOrigin.json().error, 'origin_not_allowed');
  const evil = await app.inject({ method: 'POST', url: '/api/discussions', headers: { ...base, origin: 'https://evil.example', 'x-csrf-token': s.csrf }, payload: body });
  assert.equal(evil.json().error, 'origin_not_allowed');
  const noCsrf = await app.inject({ method: 'POST', url: '/api/discussions', headers: { ...base, origin: ORIGIN }, payload: body });
  assert.equal(noCsrf.statusCode, 403); assert.equal(noCsrf.json().error, 'csrf');
  const wrong = await app.inject({ method: 'POST', url: '/api/discussions', headers: { ...base, origin: ORIGIN, 'x-csrf-token': s.csrf + 'x' }, payload: body });
  assert.equal(wrong.json().error, 'csrf');
  const loginNoOrigin = await app.inject({ method: 'POST', url: '/api/session', headers: { host: HOST }, payload: { password: PW } });
  assert.equal(loginNoOrigin.statusCode, 403);
});

test('Tailscale identity binding: required header, must match, loopback ingress only', async () => {
  const { app } = setup({ tailscaleLogin: 'peter@example.com' });
  assert.equal((await app.inject({ url: '/api/session', headers: { host: HOST } })).json().error, 'identity_not_allowed');
  assert.equal((await app.inject({ url: '/api/session', headers: { host: HOST, 'tailscale-user-login': 'mallory@example.com' } })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/session', headers: { host: HOST, 'tailscale-user-login': 'peter@example.com' } })).statusCode, 200);
  const remote = await app.inject({ url: '/api/session', remoteAddress: '100.64.0.9', headers: { host: HOST, 'tailscale-user-login': 'peter@example.com' } });
  assert.equal(remote.statusCode, 403);
});

test('discussions: blank prompt rejected, exact prompt preserved, list/search/snapshot, 404', async () => {
  const { app } = setup();
  const c = client(app, await login(app));
  assert.equal((await c('POST', '/api/discussions', { prompt: ' \n\t ' })).json().error, 'blank_prompt');
  assert.equal((await c('POST', '/api/discussions', { prompt: 'x', extra: 1 })).statusCode, 400);
  const prompt = '  Ist 0,999… = 1?\n\n*Bitte* ausführlich – 🙂  ';
  const r = await c('POST', '/api/discussions', { prompt, title: '100% sicher_?' });
  assert.equal(r.statusCode, 201);
  const id = r.json().discussion.id as string;
  await c('POST', '/api/discussions', { prompt: 'other', title: 'Anderes Thema' });
  const list = (await c('GET', '/api/discussions')).json().discussions;
  assert.equal(list.length, 2);
  assert.equal((await c('GET', '/api/discussions?archived=true')).json().discussions.length, 0);
  assert.equal((await c('GET', '/api/discussions?archived=false')).json().discussions.length, 2);
  assert.equal((await c('GET', '/api/discussions?archived=1')).statusCode, 400);
  const found = (await c('GET', '/api/discussions?q=' + encodeURIComponent('100%'))).json().discussions;
  assert.deepEqual(found.map((d: { id: string }) => d.id), [id]);
  assert.equal((await c('GET', '/api/discussions?q=' + encodeURIComponent('_%'))).json().discussions.length, 0, 'LIKE wildcards are escaped');
  const snap = (await c('GET', `/api/discussions/${id}`)).json();
  assert.equal(snap.brief.original_prompt, prompt);
  assert.equal(snap.discussion.state, 'DRAFT');
  assert.deepEqual(snap.allowed_actions, ['start']);
  assert.equal(typeof snap.cursor, 'number');
  assert.equal((await c('GET', '/api/discussions/00000000-0000-4000-8000-000000000000')).statusCode, 404);
  assert.equal((await c('GET', '/api/discussions/not-a-uuid')).statusCode, 400);
});

test('actions use optimistic concurrency: stale version 409, illegal transition rejected', async () => {
  const { app, db } = setup({}, true, TEST_CLEARANCE);
  const c = client(app, await login(app));
  let d = (await c('POST', '/api/discussions', { prompt: 'p' })).json().discussion;
  const noCfg = await c('POST', `/api/discussions/${d.id}/start`, { expected_version: d.version });
  assert.equal(noCfg.statusCode, 409); assert.equal(noCfg.json().error, 'config_invalid');
  seedVerified(db);
  const draft = (await c('GET', '/api/config/draft?preset=quick')).json();
  assert.deepEqual(draft.errors, []);
  const put = await c('PUT', `/api/discussions/${d.id}/config`, { config: draft.config, preset: 'quick', expected_version: d.version });
  assert.equal(put.statusCode, 200, put.body);
  d = put.json().discussion;
  const bad = await c('POST', `/api/discussions/${d.id}/pause`, { expected_version: d.version });
  assert.ok(bad.statusCode >= 400 && bad.statusCode < 500 && bad.statusCode !== 401, String(bad.statusCode));
  const ok = await c('POST', `/api/discussions/${d.id}/start`, { expected_version: d.version });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().discussion.state, 'PREFLIGHT');
  const stale = await c('POST', `/api/discussions/${d.id}/end`, { expected_version: d.version });
  assert.equal(stale.statusCode, 409);
  assert.equal((await c('POST', `/api/discussions/${d.id}/preflight_ok_independent`, { expected_version: 2 })).statusCode, 400, 'internal actions are not exposed');
  // second discussion cannot start while the first is active (V0.1: one active debate)
  const d2 = (await c('POST', '/api/discussions', { prompt: 'q' })).json().discussion;
  const put2 = (await c('PUT', `/api/discussions/${d2.id}/config`, { config: draft.config, expected_version: d2.version })).json();
  const busy = await c('POST', `/api/discussions/${d2.id}/start`, { expected_version: put2.discussion.version });
  assert.equal(busy.json().error, 'busy');
});

test('interventions: idempotent create (201 then 200), list with deliveries, withdraw', async () => {
  const { app } = setup();
  const c = client(app, await login(app));
  const d = (await c('POST', '/api/discussions', { prompt: 'p' })).json().discussion;
  const body = { text: 'Bitte Gegenbeispiele prüfen', target: 'both', idempotency_key: 'key-00000001' };
  const a = await c('POST', `/api/discussions/${d.id}/interventions`, body);
  const b = await c('POST', `/api/discussions/${d.id}/interventions`, body);
  assert.equal(a.statusCode, 201); assert.equal(b.statusCode, 200);
  assert.equal(a.json().intervention.id, b.json().intervention.id);
  const list = (await c('GET', `/api/discussions/${d.id}/interventions`)).json().interventions;
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0].deliveries).sort(), ['analyst', 'explorer']);
  assert.equal((await c('DELETE', `/api/discussions/${d.id}/interventions/${a.json().intervention.id}`)).statusCode, 200);
  assert.equal((await c('GET', `/api/discussions/${d.id}/interventions`)).json().interventions[0].status, 'withdrawn');
  assert.equal((await c('POST', `/api/discussions/${d.id}/interventions`, { ...body, idempotency_key: 'bad key' })).statusCode, 400);
});

test('oversized body is rejected with 413', async () => {
  const { app } = setup();
  const c = client(app, await login(app));
  const r = await c('POST', '/api/discussions', { prompt: 'x'.repeat(1_100_000) });
  assert.equal(r.statusCode, 413);
});

test('SSE through the app: auth enforced, replay after Last-Event-ID, live events', async () => {
  const { app, db } = setup();
  const s = await login(app);
  const c = client(app, s);
  const d = (await c('POST', '/api/discussions', { prompt: 'p' })).json().discussion;
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  try {
    const get = (headers: Record<string, string>, until: (body: string) => boolean) => new Promise<{ status: number; body: string }>((resolve) => {
      const req = request({ host: '127.0.0.1', port, path: `/api/discussions/${d.id}/events`, headers: { host: HOST, ...headers } }, (res) => {
        let body = ''; res.setEncoding('utf8');
        res.on('data', (x: string) => { body += x; if (until(body)) { req.destroy(); resolve({ status: res.statusCode!, body }); } });
        res.on('end', () => resolve({ status: res.statusCode!, body }));
      });
      req.on('error', () => {});
      setTimeout(() => { req.destroy(); resolve({ status: -1, body: '' }); }, 3000).unref();
      req.end();
    });
    assert.equal((await get({}, () => false)).status, 401);
    const first = await get({ cookie: s.cookie, 'last-event-id': '0' }, (b) => b.includes('id: 1\n'));
    assert.equal(first.status, 200);
    const seq = appendEvent(db, d.id, 'test.ping', 'system', { n: 1 });
    const replay = await get({ cookie: s.cookie, 'last-event-id': String(seq - 1) }, (b) => b.includes(`id: ${seq}\n`));
    assert.ok(replay.body.includes('event: test.ping'));
    assert.ok(!replay.body.includes(`id: ${seq - 1}\n`), 'no frames at or before cursor');
    const live = get({ cookie: s.cookie, 'last-event-id': String(seq) }, (b) => b.includes(`id: ${seq + 1}\n`));
    setTimeout(() => appendEvent(db, d.id, 'test.live', 'system', {}), 100);
    assert.ok((await live).body.includes('event: test.live'));
    const reset = await get({ cookie: s.cookie, 'last-event-id': 'abc' }, (b) => b.includes('event: reset'));
    assert.ok(reset.body.includes('invalid_cursor'));
  } finally { await app.close(); }
});

test('server env: loopback default, public bind refused, defaults for hosts/origins', async () => {
  const { loadEnv } = await import('../src/main.ts');
  const e = loadEnv({});
  assert.equal(e.bind, '127.0.0.1'); assert.equal(e.port, 8787); assert.equal(e.secureCookie, true);
  assert.deepEqual(e.allowedHosts, ['127.0.0.1:8787', 'localhost:8787']);
  assert.throws(() => loadEnv({ DLX_BIND: '0.0.0.0' }), /public binding/);
  assert.throws(() => loadEnv({ DLX_BIND: '8.8.8.8' }), /public binding/);
  assert.throws(() => loadEnv({ DLX_PORT: '99999' }), /TCP port/);
  assert.equal(loadEnv({ DLX_BIND: '100.101.102.103' }).bind, '100.101.102.103');
  assert.equal(loadEnv({ DLX_TAILSCALE_LOGIN: 'a@b.c' }).tailscaleLogin, 'a@b.c');
});

test('review #1: encoded, case-variant or dot-segment paths cannot reach /api without a session', async () => {
  const { app } = setup();
  for (const url of ['/%61pi/preferences', '/%61pi/discussions', '/%2561pi/discussions', '/API/discussions', '/Api/preferences', '//api/discussions', '/api%2Fdiscussions', '/x/../api/discussions', '/%2e%2e/api/discussions']) {
    for (const method of ['GET', 'HEAD'] as const) {
      const r = await app.inject({ method, url, headers: { host: HOST } });
      assert.ok(r.statusCode === 401 || r.statusCode === 404, `${method} ${url} → ${r.statusCode}`);
      if (method === 'GET') assert.ok(!r.body.includes('"discussions"') && !r.body.includes('"theme"'), `${url} leaked data`);
    }
  }
  const post = await app.inject({ method: 'POST', url: '/%61pi/discussions', headers: { host: HOST, origin: ORIGIN }, payload: { prompt: 'x' } });
  assert.ok([401, 403, 404, 405].includes(post.statusCode));
});

test('review #7: loopback health probe works with identity binding and a ts.net-only host list; remote probes do not', async () => {
  const { app } = setup({ tailscaleLogin: 'peter@example.com', allowedHosts: ['box.tail1234.ts.net'] });
  assert.equal((await app.inject({ url: '/api/health', headers: { host: '127.0.0.1:8787' } })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/health', remoteAddress: '100.64.0.9', headers: { host: '127.0.0.1:8787' } })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/session', headers: { host: '127.0.0.1:8787' } })).statusCode, 403);
});

test('review #12: login limiter is keyed per tailnet identity with a global ceiling', async () => {
  const { app } = setup();
  const tryAs = async (who: string) => (await app.inject({ method: 'POST', url: '/api/session', headers: { host: HOST, origin: ORIGIN, 'tailscale-user-login': who }, payload: { password: 'nope nope nope' } })).statusCode;
  for (let i = 0; i < 5; i++) await tryAs('mallory@example.com');
  assert.equal(await tryAs('mallory@example.com'), 429);
  assert.equal(await tryAs('peter@example.com'), 401, 'another identity is not locked out');
  const r = await app.inject({ method: 'POST', url: '/api/session', headers: { host: HOST, origin: ORIGIN, 'tailscale-user-login': 'peter@example.com' }, payload: { password: PW } });
  assert.equal(r.statusCode, 200);
});
