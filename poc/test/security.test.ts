import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, connect as netConnect, type AddressInfo } from 'node:net';
import { request } from 'node:http';
import { redact, sanitizeValue } from '../src/redact.ts';
import { isPublicAddress, createEgressProxy, hostAllowed } from '../src/egress-proxy.ts';

test('P09: redaction removes keys, bearer tokens, JWTs and token fields', () => {
  const s = redact('Authorization: Bearer abc.def ghi sk-ant-api03-AAAAAAAAAAAA sk-proj-BBBBBBBBBBBBBBBBBBBB eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123 "refresh_token":"xyz" ANTHROPIC_API_KEY=foo'); // secret-scan: allow-fake
  for (const leak of ['abc.def', 'sk-ant-api03', 'BBBBBBBBBBBB', 'eyJhbGciOiJIUzI1NiJ9', 'xyz', '=foo']) assert.ok(!s.includes(leak), leak);
  assert.deepEqual(sanitizeValue({ accessToken: 'a', nested: { refresh_token: 'b' } }), { accessToken: '[REDACTED]', nested: { refresh_token: '[REDACTED]' } });
});

test('P09: egress address policy refuses private, loopback, link-local, CGNAT/Tailscale, metadata, ULA', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.100.100.100',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '2001:db8::1', 'not-an-ip']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ['1.1.1.1', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
  assert.equal(hostAllowed('api.openai.com', ['openai.com']), true);
  assert.equal(hostAllowed('evilopenai.com', ['openai.com']), false);
});

function connectVia(proxyPort: number, target: string): Promise<string> {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: target });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); return resolve(`status ${res.statusCode}`); }
      socket.write('ping'); socket.once('data', (d) => { socket.destroy(); resolve(`tunnel ${d.toString()}`); });
    });
    req.on('error', (e) => resolve(`error ${e.message}`));
    req.end();
  });
}

test('P09: egress proxy denies loopback/private targets and non-443 ports; plain HTTP refused', async () => {
  const proxy = createEgressProxy({ resolve: async () => ['127.0.0.1'] }).listen(0);
  await new Promise((r) => proxy.once('listening', r));
  const port = (proxy.address() as AddressInfo).port;
  assert.equal(await connectVia(port, 'localhost:443'), 'status 403');
  assert.equal(await connectVia(port, '169.254.169.254:443'), 'status 403');
  assert.equal(await connectVia(port, 'example.com:22'), 'status 403');
  const plain = await new Promise<number>((r) => request({ host: '127.0.0.1', port, path: 'http://example.com/' }, (res) => { res.resume(); r(res.statusCode!); }).end());
  assert.equal(plain, 405);
  proxy.close();
});

test('P09: egress proxy tunnels to a vetted address (DNS resolved once, connect by IP)', async () => {
  const echo = createServer((s) => s.on('data', (d) => s.write('pong:' + d.toString()))).listen(0, '127.0.0.1');
  await new Promise((r) => echo.once('listening', r));
  const ePort = (echo.address() as AddressInfo).port;
  const resolved: string[] = [];
  const proxy = createEgressProxy({ ports: [ePort], isAllowedAddress: () => true, resolve: async (h) => { resolved.push(h); return ['127.0.0.1']; } }).listen(0);
  await new Promise((r) => proxy.once('listening', r));
  const port = (proxy.address() as AddressInfo).port;
  assert.equal(await connectVia(port, `public.example:${ePort}`), 'tunnel pong:ping');
  assert.deepEqual(resolved, ['public.example']);
  proxy.close(); echo.close();
  void netConnect;
});

test('P09: egress proxy survives a client that resets the connection', async () => {
  const proxy = createEgressProxy({ resolve: async () => { await new Promise((r) => setTimeout(r, 50)); return ['127.0.0.1']; } }).listen(0);
  await new Promise((r) => proxy.once('listening', r));
  const port = (proxy.address() as AddressInfo).port;
  const s = netConnect(port, '127.0.0.1', () => { s.write('CONNECT x.example:443 HTTP/1.1\r\nHost: x.example:443\r\n\r\n'); setTimeout(() => s.resetAndDestroy(), 10); });
  s.on('error', () => {});
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await connectVia(port, '10.0.0.1:443'), 'status 403'); // still serving
  proxy.close();
});

test('P01/no API billing: both runner policies force subscription login natively (no API billing fallback)', async () => {
  const { readFileSync } = await import('node:fs');
  const toml = readFileSync(new URL('../config/codex.dialectic.config.toml', import.meta.url), 'utf8');
  assert.match(toml, /^forced_login_method = "chatgpt"/m); // verified offline: an API-key auth.json makes `codex exec` exit 1 ("ChatGPT login is required")
  const claude = JSON.parse(readFileSync(new URL('../config/claude.settings.json', import.meta.url), 'utf8'));
  assert.equal(claude.forceLoginMethod, 'claudeai');
});

test('deploy: operation compose file and infra file define the same egress proxy, without build or repo paths', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = join(import.meta.dirname, '..', '..', 'deploy');
  const block = (f: string) => { const s = readFileSync(join(dir, f), 'utf8'); const a = s.indexOf('  # --- egress-proxy'); const b = s.indexOf('  # --- end egress-proxy ---'); assert.ok(a >= 0 && b > a, f); return s.slice(a, b); };
  assert.equal(block('docker-compose.yml'), block('compose.infra.yaml'));
  for (const f of ['docker-compose.yml', 'compose.infra.yaml']) {
    const s = readFileSync(join(dir, f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    assert.doesNotMatch(s, /^\s+build:/m, `${f}: images only`);
    assert.doesNotMatch(s, /\.\.\//, `${f}: no path into the repository`);
    assert.doesNotMatch(s, /^\s+published:|ports:/m, `${f}: no published port`);
  }
});
