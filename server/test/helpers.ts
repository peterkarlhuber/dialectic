import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
export function tempDbPath(): string { return join(mkdtempSync(join(tmpdir(), 'dlx-db-')), 'dialectic.sqlite'); }
export function tempDb() { const p = tempDbPath(); return { db: openDb(p), path: p }; }
