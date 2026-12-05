// TEST-ONLY UI server: real app + FakeRunner (no provider calls). Used by the browser tests (T-UX) and for UI
// development. Never a production entry point; every discussion it runs is synthetic.
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { buildApp } from '../src/app.ts';
import { setOwnerPassword } from '../src/auth.ts';
import { BlobStore } from '../src/files.ts';
import { Controller } from '../src/controller.ts';
import { FakeRunner } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { observerHooks } from '../src/observer.ts';
import { REPO } from '../../poc/src/live.ts';
import { seedVerified, testRunnerEnv } from './helpers.ts';
import { scripted } from './scripts.ts';

export async function startUiServer(port = 0, delayMs = 300) {
  const dir = mkdtempSync(join(tmpdir(), 'dlx-ui-'));
  const db = openDb(join(dir, 'db.sqlite'));
  setOwnerPassword(db, 'ui test passphrase 123');
  seedVerified(db);
  const store = new BlobStore(join(dir, 'blobs'));
  const base = scripted();
  const runner = new FakeRunner((req, n) => {
    if (req.role === 'explorer' && req.workspace) { mkdirSync(req.workspace, { recursive: true }); writeFileSync(join(req.workspace, 'check.py'), `print(${n})\n`); }
    return { ...base(req, n), delayMs };
  });
  const controller = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(dir, 'work')), hooks: observerHooks, perTurnCapMs: 60_000 });
  const host = `127.0.0.1`;
  const cfg = { allowedHosts: [] as string[], allowedOrigins: [] as string[], secureCookie: false };
  const app = buildApp(db, cfg, { store, runnerEnv: testRunnerEnv(dir), controller, webRoot: join(REPO, 'dist', 'web'), backupRoot: join(dir, 'backups') });
  await app.listen({ port, host });
  const p = (app.server.address() as { port: number }).port;
  cfg.allowedHosts.push(`${host}:${p}`); cfg.allowedOrigins.push(`http://${host}:${p}`); // same array objects the app checks
  return { app, port: p, db, controller, url: `http://${host}:${p}` };
}

if (import.meta.main) {
  const s = await startUiServer(Number(process.env.PORT ?? 8790));
  process.stdout.write(`TEST UI server (fake runner, synthetic data) on ${s.url} — passphrase: "ui test passphrase 123"\n`);
}
