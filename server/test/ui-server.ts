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
import { FakeRunner, type FakeScript } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { observerHooks } from '../src/observer.ts';
import { REPO } from '../../poc/src/live.ts';
import { seedModels, testRunnerEnv } from './helpers.ts';
import { scripted } from './scripts.ts';
import { withDemoUsage } from './demo-data.ts';

export async function startUiServer(port = 0, delayMs = 300, o: { script?: FakeScript } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dlx-ui-'));
  const db = openDb(join(dir, 'db.sqlite'));
  setOwnerPassword(db, 'ui test passphrase 123');
  seedModels(db);
  const store = new BlobStore(join(dir, 'blobs'));
  const base = scripted();
  const runner = new FakeRunner(o.script ?? withDemoUsage((req, n) => {
    if (req.role === 'explorer' && req.workspace) { mkdirSync(req.workspace, { recursive: true }); writeFileSync(join(req.workspace, 'check.py'), `print(${n})\n`); }
    const r = base(req, n);
    // F-075 probe: untrusted agent Markdown with script/handler/javascript: payloads must render inert.
    const st = (r?.result as { structured?: { message_markdown?: string } } | undefined)?.structured;
    if (req.role === 'analyst' && st?.message_markdown) st.message_markdown += '\n\nXSS-PROBE <img src=x onerror="window.__xss=1"> <script>window.__xss=2</script> [click](javascript:window.__xss=3) <a href="javascript:window.__xss=4">raw</a> <svg><script>window.__xss=5</script></svg>';
    return { ...r, delayMs };
  }));
  const controller = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(dir, 'work')), hooks: observerHooks, perTurnCapMs: 60_000 });
  const host = `127.0.0.1`;
  const cfg = { allowedHosts: [] as string[], allowedOrigins: [] as string[], secureCookie: false };
  const app = buildApp(db, cfg, { store, runnerEnv: testRunnerEnv(dir), controller, webRoot: join(REPO, 'dist', 'web'), backupRoot: join(dir, 'backups') });
  await app.listen({ port, host });
  const p = (app.server.address() as { port: number }).port;
  cfg.allowedHosts.push(`${host}:${p}`); cfg.allowedOrigins.push(`http://${host}:${p}`); // same array objects the app checks
  return { app, port: p, db, controller, store, runner, url: `http://${host}:${p}` };
}

if (import.meta.main) {
  const s = await startUiServer(Number(process.env.PORT ?? 8790));
  process.stdout.write(`TEST UI server (fake runner, synthetic data) on ${s.url} — passphrase: "ui test passphrase 123"\n`);
}
