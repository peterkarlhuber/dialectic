// Server entry point. Binds to loopback only (Tailscale Serve terminates TLS and proxies to it; DEPLOYMENT.md).
// Usage:
//   node server/src/main.ts                 start the server
//   node server/src/main.ts set-password    read a new owner passphrase from stdin (revokes all sessions)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from './db.ts';
import { buildApp, type AppConfig } from './app.ts';
import { setOwnerPassword } from './auth.ts';
import { BlobStore } from './files.ts';
import type { RunnerEnv } from './setup.ts';
import { REPO } from '../../poc/src/live.ts';
import { Controller } from './controller.ts';
import { DockerRunner } from './providers.ts';
import { Workspaces } from './workspace.ts';
import { observerHooks } from './observer.ts';
import { ensureIndexed } from './search.ts';
import { createBackup, restoreBackup } from './backup.ts';
import { recordRecovery } from './status.ts';

export function runnerEnv(env: NodeJS.ProcessEnv, dataDir: string): RunnerEnv {
  return {
    image: env.DIALECTIC_RUNNER_IMAGE ?? 'dialectic-runner:poc',
    seccompProfile: env.DIALECTIC_SECCOMP_PROFILE ?? join(REPO, 'poc', 'docker', 'seccomp-bwrap.json'),
    network: env.DIALECTIC_RUNNER_NETWORK ?? 'dialectic-egress',
    proxyUrl: env.DIALECTIC_EGRESS_PROXY ?? 'http://dialectic-egress-proxy:3128',
    authVolume: { openai: env.DIALECTIC_CODEX_AUTH_VOLUME ?? 'dialectic-auth-codex', anthropic: env.DIALECTIC_CLAUDE_AUTH_VOLUME ?? 'dialectic-auth-claude' },
    workRoot: env.DIALECTIC_WORK_ROOT ?? join(dataDir, 'work'),
  };
}

export interface ServerEnv extends AppConfig { dataDir: string; port: number; bind: string }

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function loadEnv(env: NodeJS.ProcessEnv = process.env): ServerEnv {
  const port = Number(env.DLX_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DLX_PORT must be a TCP port');
  const bind = env.DLX_BIND ?? '127.0.0.1';
  // Public exposure is forbidden; only loopback or an explicitly given private/Tailscale address is accepted.
  if (!/^(127\.\d+\.\d+\.\d+|::1|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(bind))
    throw new Error(`DLX_BIND=${bind} is not a loopback/private address; public binding is not allowed`);
  const allowedHosts = list(env.DLX_ALLOWED_HOSTS);
  if (allowedHosts.length === 0) allowedHosts.push(`127.0.0.1:${port}`, `localhost:${port}`);
  const allowedOrigins = list(env.DLX_ALLOWED_ORIGINS);
  if (allowedOrigins.length === 0) allowedOrigins.push(`http://127.0.0.1:${port}`, `http://localhost:${port}`);
  return {
    dataDir: env.DLX_DATA_DIR ?? join(process.cwd(), 'data'),
    port, bind, allowedHosts, allowedOrigins,
    secureCookie: env.DLX_SECURE_COOKIE !== 'false',
    tailscaleLogin: env.DLX_TAILSCALE_LOGIN || undefined,
  };
}

async function readStdin(): Promise<string> {
  let s = '';
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) s += c;
  return s.replace(/\r?\n$/, '');
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const env = loadEnv();
  if (argv[0] === 'restore') {
    // Offline: never touches the live data directory; writes only into an empty staging directory and verifies it.
    if (argv.length !== 3) throw new Error('usage: restore <backup-directory> <empty-staging-directory>');
    const r = restoreBackup(argv[1]!, argv[2]!);
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    return;
  }
  mkdirSync(join(env.dataDir, 'backups'), { recursive: true, mode: 0o700 });
  const db = openDb(join(env.dataDir, 'dialectic.sqlite'), { backupDir: join(env.dataDir, 'backups') });
  if (argv[0] === 'set-password') {
    setOwnerPassword(db, await readStdin());
    db.close();
    process.stdout.write('owner passphrase set; all sessions revoked\n');
    return;
  }
  const backupRoot = process.env.DLX_BACKUP_DIR ?? join(env.dataDir, 'backups');
  if (argv[0] === 'backup') {
    const b = await createBackup(db, new BlobStore(join(env.dataDir, 'blobs')), backupRoot, { held: false });
    db.close();
    process.stdout.write(`backup ${b.name}: ${b.manifest.counts.discussion} discussion(s), ${b.manifest.blobs.length} file(s), schema v${b.manifest.schema_version}\n`);
    return;
  }
  if (argv.length) throw new Error(`unknown command: ${argv.join(' ')}`);
  const rEnv = runnerEnv(process.env, env.dataDir);
  const store = new BlobStore(join(env.dataDir, 'blobs'));
  const controller = new Controller({ db, store, runner: new DockerRunner(rEnv, env.dataDir), workspaces: new Workspaces(rEnv.workRoot), hooks: observerHooks,
    perTurnCapMs: Number(process.env.DIALECTIC_TURN_CAP_MS ?? 20 * 60_000) });
  const n = ensureIndexed(db);
  if (n) process.stdout.write(`search index built for ${n} discussion(s)\n`);
  const rec = controller.recover();
  recordRecovery(db, rec);
  if (rec.unknownTurns || rec.reaped) process.stdout.write(`recovery: ${rec.unknownTurns} turn(s) marked UNKNOWN, ${rec.reaped} runner container(s) removed\n`);
  const app = buildApp(db, env, { store, runnerEnv: rEnv, controller, webRoot: process.env.DLX_WEB_ROOT ?? join(REPO, 'dist', 'web'), backupRoot, gcLock: { held: false }, dataDir: env.dataDir, dbPath: join(env.dataDir, 'dialectic.sqlite') });
  await app.listen({ port: env.port, host: env.bind });
  process.stdout.write(`dialectic listening on ${env.bind}:${env.port}\n`);
  const stop = async () => { await app.close(); db.close(); process.exit(0); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}

if (import.meta.main) main().catch((e: Error) => { process.stderr.write(`error: ${e.message}\n`); process.exit(1); });
