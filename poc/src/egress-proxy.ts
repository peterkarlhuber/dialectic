// Minimal egress proxy for runner containers (ADR-0002).
// Runner containers sit on an internal Docker network whose only route out is this proxy.
// Policy: HTTP CONNECT to port 443 only; the hostname is resolved HERE and every resolved address
// must be public unicast (no loopback/private/link-local/CGNAT incl. Tailscale 100.64/10, metadata,
// multicast, reserved); we then connect to the vetted IP itself, which defeats DNS rebinding.
// Optional hostname allowlist (suffix match). Plain-HTTP proxying is refused.
import { createServer, type Server } from 'node:http';
import { connect, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

function v4(ip: string): number[] | null {
  const p = ip.split('.').map(Number);
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null;
}

export function isPublicAddress(ip: string): boolean {
  const fam = isIP(ip);
  if (fam === 4) {
    const [a, b, c] = v4(ip)!;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b! >= 64 && b! <= 127) return false;       // CGNAT / Tailscale
    if (a === 169 && b === 254) return false;                   // link-local, cloud metadata
    if (a === 172 && b! >= 16 && b! <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    if (a! >= 224) return false;                                // multicast + reserved + broadcast
    return true;
  }
  if (fam === 6) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return false;
    const m = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return isPublicAddress(m[1]!);
    if (/^(fc|fd)/.test(s)) return false;                       // ULA
    if (/^fe[89ab]/.test(s)) return false;                      // link-local
    if (/^ff/.test(s)) return false;                            // multicast
    if (/^2001:db8:/.test(s) || /^64:ff9b:/.test(s) || /^100::/.test(s)) return false;
    if (/^2002:/.test(s) || /^2001:0*:/.test(s) || /^2001::/.test(s)) return false;  // 6to4 / Teredo embed IPv4
    return /^[23]/.test(s);                                     // global unicast only
  }
  return false;
}

export interface ProxyOptions {
  allowHosts?: string[];                        // undefined = any public host; else suffix allowlist
  resolve?: (host: string) => Promise<string[]>;
  isAllowedAddress?: (ip: string) => boolean;   // test hook
  ports?: number[];                             // default [443]
  denyAddresses?: string[];                     // e.g. the host's own public IPs (EGRESS_DENY_IPS)
  maxConnections?: number;                      // default 64
  idleTimeoutMs?: number;                       // default 120000
  log?: (entry: Record<string, unknown>) => void;
}

export function hostAllowed(host: string, allow?: string[]): boolean {
  if (!allow) return true;
  const h = host.toLowerCase().replace(/\.$/, '');
  return allow.some((a) => { const x = a.toLowerCase(); return h === x || h.endsWith('.' + x); });
}

export function createEgressProxy(o: ProxyOptions = {}): Server {
  const resolve = o.resolve ?? (async (h: string) => (await lookup(h, { all: true, verbatim: true })).map((r) => r.address));
  const deny = new Set(o.denyAddresses ?? []);
  const base = o.isAllowedAddress ?? isPublicAddress;
  const okAddr = (ip: string) => !deny.has(ip) && base(ip);
  let open = 0;
  const log = o.log ?? (() => {});
  const server = createServer((req, res) => {
    log({ decision: 'deny', reason: 'plain-http', method: req.method });
    res.writeHead(405, { 'content-type': 'text/plain' }).end('only CONNECT to :443 is allowed\n');
  });
  server.on('clientError', (_e, sock) => { sock.destroy(); });
  server.on('connect', async (req, clientSocket, head) => {
    // Register before any await: a client reset must never crash the proxy (found in container test).
    let upstreamRef: { destroy: () => void } | undefined;
    clientSocket.on('error', () => upstreamRef?.destroy());
    clientSocket.on('close', () => { open--; upstreamRef?.destroy(); });
    open++;
    (clientSocket as import('node:net').Socket).setTimeout?.(o.idleTimeoutMs ?? 120_000, () => clientSocket.destroy());
    if (open > (o.maxConnections ?? 64)) { log({ decision: 'deny', reason: 'too-many-connections' }); clientSocket.destroy(); return; }
    const deny = (code: number, reason: string, host?: string) => {
      log({ decision: 'deny', reason, host });
      if (clientSocket.destroyed) return;
      clientSocket.end(`HTTP/1.1 ${code} Forbidden\r\nContent-Type: text/plain\r\n\r\n${reason}\n`);
    };
    const target = req.url ?? '';
    const m = target.match(/^\[?([^\]]+?)\]?:(\d+)$/);
    if (!m) return deny(400, 'bad-target');
    const host = m[1]!, port = Number(m[2]);
    if (!(o.ports ?? [443]).includes(port)) return deny(403, 'port-not-allowed', host);
    if (!hostAllowed(host, o.allowHosts)) return deny(403, 'host-not-allowlisted', host);
    let addrs: string[];
    try { addrs = isIP(host) ? [host] : await resolve(host); } catch { return deny(502, 'dns-failure', host); }
    if (addrs.length === 0 || !addrs.every(okAddr)) return deny(403, 'non-public-address', host);
    if (clientSocket.destroyed) return;
    const upstream = connect({ host: addrs[0]!, port });
    upstreamRef = upstream;
    let established = false;
    upstream.once('connect', () => {
      established = true;
      log({ decision: 'allow', host, ip: addrs[0] });
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(clientSocket); clientSocket.pipe(upstream);
    });
    upstream.setTimeout(o.idleTimeoutMs ?? 120_000, () => upstream.destroy());
    upstream.on('error', () => { if (established) clientSocket.destroy(); else deny(502, 'upstream-error', host); });
    upstream.on('close', () => { if (established) clientSocket.destroy(); });
  });
  return server;
}

// `node poc/src/egress-proxy.ts [port]` — run standalone (inside the proxy container).
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 3128);
  const allow = process.env.EGRESS_ALLOW_HOSTS ? process.env.EGRESS_ALLOW_HOSTS.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  const denyIps = process.env.EGRESS_DENY_IPS ? process.env.EGRESS_DENY_IPS.split(',').map((s) => s.trim()).filter(Boolean) : [];
  createEgressProxy({ allowHosts: allow, denyAddresses: denyIps, log: (e) => console.log(JSON.stringify({ ts: new Date().toISOString(), ...e })) })
    .listen(port, '0.0.0.0', () => console.log(JSON.stringify({ listening: port, allowHosts: allow ?? 'any-public' })));
}
