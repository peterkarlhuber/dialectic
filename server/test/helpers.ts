import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
export function tempDbPath(): string { return join(mkdtempSync(join(tmpdir(), 'dlx-db-')), 'dialectic.sqlite'); }
export function tempDb() { const p = tempDbPath(); return { db: openDb(p), path: p }; }
import { dirname } from 'node:path';
import { BlobStore } from '../src/files.ts';
import type { Exec, RunnerEnv } from '../src/setup.ts';
export function testRunnerEnv(base: string): RunnerEnv {
  return { image: 'dialectic-runner:test', seccompProfile: join(base, 'seccomp.json'), network: 'dialectic-egress', proxyUrl: 'http://proxy:3128',
    authVolume: { openai: 'vol-codex', anthropic: 'vol-claude' }, workRoot: join(base, 'work') };
}
export function testDeps(dbPath: string, exec?: Exec) {
  const base = dirname(dbPath);
  return { store: new BlobStore(join(base, 'blobs')), runnerEnv: testRunnerEnv(base), exec };
}
import type { Db } from '../src/db.ts';
import { recordCapability } from '../src/capabilities.ts';
import { patchPreferences } from '../src/preferences.ts';
/** Test-only: mark fake model pairs as verified (production verification needs a real call). */
export function seedVerified(db: Db): void {
  for (const [provider, model, effort] of [['openai', 'test-gpt', 'medium'], ['openai', 'test-gpt', 'high'], ['openai', 'test-gpt', 'xhigh'], ['anthropic', 'test-claude', 'low'], ['anthropic', 'test-claude', 'medium'], ['anthropic', 'test-claude', 'high']] as const)
    recordCapability(db, { provider, model, effort, status: 'verified', cli_version: 'test', detail: 'TEST FIXTURE — not a real verification' });
  patchPreferences(db, { roles: { analyst: { model: 'test-gpt' }, explorer: { model: 'test-claude' }, observer: { provider: 'anthropic', model: 'test-claude' } } });
}
