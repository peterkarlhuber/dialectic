#!/usr/bin/env node
// Levuvo Dialectic — Phase 0 PoC harness.
//   npm run poc -- doctor                 environment + image + auth-volume checks (no provider call)
//   npm run poc -- mock-test              offline deterministic tests (fixtures, mocks) → evidence
//   npm run poc -- sandbox-test           Docker isolation checks, no provider account needed → evidence
//   npm run poc -- net-up | net-down      internal runner network + egress proxy container
//   DIALECTIC_LIVE=1 npm run poc -- live-test --gate P02,P03 --i-authorize-live-calls
//   DIALECTIC_LIVE=1 npm run poc -- live-test --all --i-authorize-live-calls
//   npm run poc -- report                 regenerate evidence/poc/REPORT.md
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { GATES, LIVE, type GateRun, type Check } from './gates.ts';
import { defaultLiveConfig, assertLiveAuthorized, docker, reapContainers, REPO } from './live.ts';
import { forbiddenPresent } from './runner.ts';
import { toRecord, writeRecord, renderReport, hostInfo } from './evidence.ts';
import { runSandboxChecks } from './sandbox-check.ts';
import { computeFingerprint } from './fingerprint.ts';

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (n: string) => argv.includes(n);
const opt = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const runId = new Date().toISOString().replace(/[:.]/g, '-');

function cliVersions(image: string): Record<string, string> {
  const r = docker(['run', '--rm', '--network', 'none', image, 'sh', '-c', 'codex --version 2>/dev/null; claude --version 2>/dev/null; python3 --version; bwrap --version']);
  const lines = r.out.trim().split('\n');
  return { codex: lines[0] ?? 'unavailable', claude: lines[1] ?? 'unavailable', python: lines[2] ?? '', bwrap: lines[3] ?? '' };
}

function doctor(): number {
  const cfg = defaultLiveConfig(runId);
  const rows: Array<[string, string, string]> = [];
  const add = (name: string, okv: boolean | 'warn', detail: string) => rows.push([okv === true ? 'OK' : okv === 'warn' ? 'WARN' : 'FAIL', name, detail]);
  const [maj, min] = process.versions.node.split('.').map(Number) as [number, number];
  add('node >= 22.18 (type stripping, node:sqlite)', maj > 22 || (maj === 22 && min >= 18), process.version);
  const h = hostInfo();
  add('docker daemon reachable', !!h.docker, h.docker ?? 'not reachable');
  add('host architecture', 'warn', `${h.arch} (record; ARM64/AMD64 claims only after tests on that arch)`);
  const img = docker(['image', 'inspect', cfg.image, '--format', '{{.Architecture}}']);
  add(`runner image ${cfg.image}`, img.code === 0, img.code === 0 ? `arch ${img.out.trim()}` : 'missing — build: docker build -t dialectic-runner:poc -f poc/docker/Dockerfile.runner poc/docker');
  if (img.code === 0) { const v = cliVersions(cfg.image); add('CLI versions in image', /0\.174\.0/.test(v.codex) && /2\.1\.337/.test(v.claude), JSON.stringify(v)); }
  for (const p of ['codex', 'claude'] as const) {
    const vol = docker(['volume', 'inspect', cfg.authVolume[p]]);
    add(`auth volume ${cfg.authVolume[p]}`, vol.code === 0 ? true : 'warn', vol.code === 0 ? 'present (content not read)' : 'missing — see poc/README.md "Owner login"');
  }
  const net = docker(['network', 'inspect', cfg.network, '--format', '{{.Internal}}']);
  add(`runner network ${cfg.network} (internal)`, net.code === 0 && net.out.trim() === 'true' ? true : 'warn', net.code === 0 ? `internal=${net.out.trim()}` : 'missing — npm run poc -- net-up');
  const bad = forbiddenPresent(process.env);
  add('no API-billing variables in environment', bad.length === 0, bad.length ? `present: ${bad.join(', ')} — unset before live tests` : 'none');
  add('live authorization', process.env.DIALECTIC_LIVE === '1' ? 'warn' : true, process.env.DIALECTIC_LIVE === '1' ? 'DIALECTIC_LIVE=1 set' : 'not set (live tests disabled)');
  for (const r of rows) console.log(`${r[0].padEnd(5)} ${r[1].padEnd(46)} ${r[2]}`);
  return rows.some((r) => r[0] === 'FAIL') ? 1 : 0;
}

function mockTest(): number {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', '--test-reporter=tap', ...readdirSync(join(REPO, 'poc', 'test')).filter((f) => f.endsWith('.test.ts')).map((f) => join(REPO, 'poc', 'test', f))], { cwd: REPO, encoding: 'utf8' });
  process.stdout.write(r.stdout); process.stderr.write(r.stderr);
  const byGate = new Map<string, Check[]>();
  for (const m of r.stdout.matchAll(/^\s*(ok|not ok) \d+ - (P\d\d)[: ]\s*(.+?)(?: # .*)?$/gm)) {
    const arr = byGate.get(m[2]!) ?? [];
    arr.push({ name: m[3]!, status: m[1] === 'ok' ? 'PASS' : 'FAIL', expected: 'offline test passes', actual: m[1]! });
    byGate.set(m[2]!, arr);
  }
  const dir = join(REPO, 'evidence', 'poc', `offline-${runId}`);
  const started = new Date().toISOString();
  for (const [gate, checks] of byGate) {
    const run: GateRun = { checks, turns: [], artifacts: [], notes: [] };
    writeRecord(dir, toRecord(gate, 'offline', runId, run, started, { note: 'offline: fixtures/mocks only, no provider call' },
      ['Offline evidence uses fixtures and mock processes only; it never counts as a real provider pass.']));
  }
  console.log(`\noffline evidence written to ${dir.replace(REPO + '/', '')} for gates: ${[...byGate.keys()].sort().join(', ')}`);
  return r.status ?? 1;
}

function sandboxTest(): number {
  const cfg = defaultLiveConfig(runId);
  const srt = docker(['image', 'inspect', 'dialectic-runner:srt-test']).code === 0 ? 'dialectic-runner:srt-test' : undefined;
  const started = new Date().toISOString();
  const checks = runSandboxChecks(cfg.image, srt);
  for (const c of checks) console.log(`${c.status.padEnd(7)} ${c.name}${c.status === 'FAIL' ? `\n        actual: ${c.actual.replace(/\s+/g, ' ').slice(0, 400)}` : ''}`);
  const run: GateRun = { checks, turns: [], artifacts: [], notes: [] };
  const rec = toRecord('P09', 'sandbox', runId, run, started, cliVersions(cfg.image),
    ['No provider session ran: proves the OS-level sandbox/container policy, not the behaviour of live agent tools (live P09 required).',
      'Executed in the development environment, not on the owner target host.']);
  const p = writeRecord(join(REPO, 'evidence', 'poc', `sandbox-${runId}`), rec);
  console.log(`\nP09 sandbox evidence: ${rec.status} → ${p.replace(REPO + '/', '')}`);
  return rec.status === 'PASS' ? 0 : 1;
}

// On the server the operation file (~/docker/dialectic/docker-compose.yml, set by scripts/dialectic.sh) owns the proxy and
// networks; in development/CI the repository's deploy/compose.infra.yaml defines the same service (A04).
const OPS_FILE = process.env.DIALECTIC_COMPOSE_FILE || '';
const INFRA = ['compose', '-f', OPS_FILE || join(REPO, 'deploy', 'compose.infra.yaml')];

/** Docker resources named like ours but NOT owned by the "dialectic" Compose project (never deleted automatically, A04). */
export function foreignInfra(): string[] {
  const out: string[] = [];
  const c = docker(['container', 'inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', 'dialectic-egress-proxy']);
  if (c.code === 0 && c.out.trim() !== 'dialectic') out.push('container dialectic-egress-proxy');
  for (const n of ['dialectic-egress', 'dialectic-outbound']) {
    const r = docker(['network', 'inspect', '--format', '{{index .Labels "com.docker.compose.project"}}', n]);
    if (r.code === 0 && r.out.trim() !== 'dialectic') out.push(`network ${n}`);
  }
  return out;
}

function netUp(): number {
  // Single owner (A04): the Compose project "dialectic" (operation file or deploy/compose.infra.yaml) creates the runner network and the
  // egress proxy for the PoC AND production; repeated runs are idempotent and never remove foreign resources.
  const foreign = foreignInfra();
  if (foreign.length) {
    console.error(`refusing: ${foreign.join(', ')} exist but are not managed by the "dialectic" Compose project (e.g. created by an older \`net-up\`).\n` +
      'Inspect them; if they are leftovers of Dialectic, remove them yourself (docker rm -f dialectic-egress-proxy; docker network rm dialectic-egress dialectic-outbound) and run net-up again.');
    return 1;
  }
  // With the operation file, a running proxy is left alone: the harness's Compose version may hash the service differently
  // from the host's, and recreating it would cut running turns. `docker compose up -d` in the operation dir applies changes.
  const r = spawnSync('docker', [...INFRA, 'up', '-d', '--wait', ...(OPS_FILE ? ['--no-recreate'] : []), 'egress-proxy'], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) return r.status ?? 1;
  console.log('egress proxy up on dialectic-egress as http://dialectic-egress-proxy:3128 (public :443 only, private/link-local/CGNAT refused)');
  return 0;
}

function netDown(): number {
  // Removes only resources of the Compose project (proxy + networks); volumes (auth, data) are never touched.
  // With the operation file only the proxy is removed (the app and the networks it uses stay).
  const r = spawnSync('docker', [...INFRA, ...(OPS_FILE ? ['rm', '-s', '-f', 'egress-proxy'] : ['down'])], { stdio: 'inherit', env: process.env });
  return r.status ?? 1;
}

async function liveTest(): Promise<number> {
  assertLiveAuthorized(flag('--i-authorize-live-calls'));
  const ids = flag('--all') ? GATES.map((g) => g.id) : (opt('--gate') ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (ids.length === 0) { console.error('specify --gate P02[,P03…] or --all'); return 2; }
  const cfg = defaultLiveConfig(runId);
  const reaped = reapContainers();
  if (reaped.length) console.log(`reaped ${reaped.length} leftover runner container(s)`);
  // Billing preflight: Codex must be signed in with ChatGPT (not an API key) before any paid-capable call.
  if (ids.some((g) => !['P01', 'P11', 'P13'].includes(g))) {
    const st = docker(['run', '--rm', '--network', 'none', '--mount', `type=volume,src=${cfg.authVolume.codex},dst=/auth`, '-e', 'CODEX_HOME=/auth/codex', cfg.image, 'codex', 'login', 'status']);
    if (st.code !== 0 || !/chatgpt/i.test(st.out + st.err)) { console.error(`refusing live run: codex is not signed in with ChatGPT (${(st.out + st.err).trim().replace(/[\w.+-]+@[\w.-]+/g, '[email]')})`); return 1; }
  }
  const versions = cliVersions(cfg.image);
  // Binds this evidence to the exact environment (host, image, policy, runner code) — required for the app's security clearance.
  const fingerprint = await computeFingerprint(cfg);
  const shared: GateRun = { checks: [], turns: [], artifacts: [], notes: [] };
  let worst = 0;
  for (const id of ids) {
    const fn = LIVE[id]; if (!fn) { console.error(`unknown gate ${id}`); return 2; }
    const started = new Date().toISOString();
    const run: GateRun = { checks: [], turns: id === 'P07' ? shared.turns : [], artifacts: [], notes: [] };
    console.log(`\n=== ${id} — ${GATES.find((g) => g.id === id)?.title}`);
    try { await fn(cfg, run); } catch (e) { run.checks.push({ name: 'gate execution', status: 'FAIL', expected: 'no exception', actual: (e as Error).message }); }
    if (id !== 'P07') shared.turns.push(...run.turns);
    const rec = toRecord(id, 'live', runId, id === 'P07' ? { ...run, turns: [] } : run, started, versions,
      [`Executed on ${process.arch}; claims for other architectures require a separate run.`], fingerprint);
    writeRecord(cfg.evidenceDir, rec);
    for (const c of rec.checks) console.log(`  ${c.status.padEnd(7)} ${c.name} — ${c.actual.replace(/\n/g, ' ').slice(0, 160)}`);
    console.log(`  → ${id}: ${rec.status}`);
    if (rec.status !== 'PASS') worst = 1;
  }
  console.log(`\nlive evidence: ${cfg.evidenceDir.replace(REPO + '/', '')} (review before committing; raw event files are sanitized but may contain your prompts/answers)`);
  return worst;
}

function report(): number {
  const p = join(REPO, 'evidence', 'poc', 'REPORT.md');
  mkdirSync(join(REPO, 'evidence', 'poc'), { recursive: true });
  writeFileSync(p, renderReport());
  console.log(`wrote ${p.replace(REPO + '/', '')}`);
  return 0;
}

const main = async (): Promise<number> => {
  switch (cmd) {
    case 'doctor': return doctor();
    case 'mock-test': return mockTest();
    case 'sandbox-test': return sandboxTest();
    case 'net-up': return netUp();
    case 'net-down': return netDown();
    case 'live-test': return liveTest();
    case 'report': return report();
    default:
      console.log('usage: npm run poc -- <doctor|mock-test|sandbox-test|net-up|net-down|live-test|report>');
      return cmd ? 2 : 0;
  }
};
main().then((c) => process.exit(c), (e) => { console.error(`error: ${(e as Error).message}`); process.exit(1); });
