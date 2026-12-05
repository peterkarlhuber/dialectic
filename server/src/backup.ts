// F-069 consistent backup and verified restore (SECURITY.md: backups private and integrity-checked, secrets excluded).
// Backup = VACUUM INTO snapshot of SQLite (one consistent read transaction) + every content-addressed blob the
// snapshot references (blobs are immutable; garbage collection is held off while copying) + a manifest with
// SHA-256 checksums, schema version and row counts. Owner credential and login sessions are removed from the copy;
// provider auth lives in separate Docker volumes and is never part of the data directory.
// Restore only ever writes into an EMPTY staging directory, verifies everything and refuses on any mismatch.
// The manifest checksums are not signed: they detect corruption and accidental changes, not a deliberate forgery by
// someone who can rewrite the backup directory (keep backups on private, encrypted storage).
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync, statSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { copyFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { type Db, AppError } from './db.ts';
import { MIGRATIONS } from './migrations.ts';
import type { BlobStore } from './files.ts';
import { reindexDiscussion } from './search.ts';

export const BACKUP_FORMAT = 'levuvo-dialectic-backup/1';
const COUNTED = ['discussion', 'brief', 'turn', 'event', 'knowledge_revision', 'report', 'attachment', 'artifact', 'file_blob', 'branch', 'manifest'] as const;
export interface BackupManifest {
  format: typeof BACKUP_FORMAT; created_at: string; schema_version: number; app_schema_version: number;
  database: { file: 'dialectic.sqlite'; sha256: string; bytes: number };
  blobs: Array<{ hash: string; bytes: number }>; counts: Record<string, number>;
  excluded: string[];
}

const sha256FileAsync = (p: string) => new Promise<string>((resolve, reject) => {
  const h = createHash('sha256'); createReadStream(p).on('error', reject).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex')));
});
const sha256File = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const counts = (db: DatabaseSync) => Object.fromEntries(COUNTED.map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]));
const schemaVersion = (db: DatabaseSync) => (db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get() as { v: number }).v;
export const BACKUP_NAME = /^backup-\d{8}T\d{6}Z-[0-9a-f]{8}$/;

/** Create a backup directory under backupRoot. Returns its name and manifest. Concurrent writes are allowed. */
export async function createBackup(db: Db, store: BlobStore, backupRoot: string, gcLock: { held: boolean }): Promise<{ name: string; manifest: BackupManifest }> {
  mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
  const name = `backup-${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomUUID().slice(0, 8)}`;
  const tmp = join(backupRoot, `.tmp-${name}`); const dir = join(backupRoot, name);
  if (gcLock.held) throw new AppError(409, 'busy', 'a backup or file cleanup is already running');
  gcLock.held = true;
  try {
    mkdirSync(join(tmp, 'blobs'), { recursive: true, mode: 0o700 });
    const dbFile = join(tmp, 'dialectic.sqlite');
    db.prepare('VACUUM INTO ?').run(dbFile); // consistent point-in-time copy, safe under concurrent writes
    const snap = new DatabaseSync(dbFile);
    let blobs: Array<{ hash: string; bytes: number }>; let c: Record<string, number>; let sv: number;
    try {
      snap.exec("DELETE FROM auth_session; DELETE FROM preferences WHERE key = 'owner_auth';");
      snap.exec('VACUUM'); // drop freed pages that could still hold the removed credential
      blobs = snap.prepare('SELECT hash, bytes FROM file_blob ORDER BY hash').all() as Array<{ hash: string; bytes: number }>;
      c = counts(snap); sv = schemaVersion(snap);
    } finally { snap.close(); }
    for (const b of blobs) {
      const src = store.path(b.hash);
      if (!existsSync(src)) throw new AppError(409, 'blob_missing', `stored file ${b.hash.slice(0, 12)}… is missing; backup aborted`);
      const dst = join(tmp, 'blobs', b.hash.slice(0, 2)); mkdirSync(dst, { recursive: true, mode: 0o700 });
      await copyFile(src, join(dst, b.hash)); // async: the server keeps serving while files are copied (GC stays held off)
      if (await sha256FileAsync(join(dst, b.hash)) !== b.hash) throw new AppError(409, 'blob_corrupt', `stored file ${b.hash.slice(0, 12)}… failed its checksum; backup aborted`);
    }
    const manifest: BackupManifest = { format: BACKUP_FORMAT, created_at: new Date().toISOString(), schema_version: sv, app_schema_version: MIGRATIONS.length,
      database: { file: 'dialectic.sqlite', sha256: sha256File(dbFile), bytes: statSync(dbFile).size }, blobs, counts: c,
      excluded: ['owner passphrase hash (set a new one after restore: npm run server -- set-password)', 'login sessions', 'provider authentication (separate Docker volumes)', 'runner workspaces (scratch; reconstructed)'] };
    writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    chmodSync(dbFile, 0o600);
    renameSync(tmp, dir); // a backup directory only ever appears complete
    return { name, manifest };
  } catch (e) { rmSync(tmp, { recursive: true, force: true }); throw e; }
  finally { gcLock.held = false; }
}

export function listBackups(backupRoot: string): Array<{ name: string; created_at: string; schema_version: number; discussions: number; blobs: number }> {
  if (!existsSync(backupRoot)) return [];
  return readdirSync(backupRoot).filter((n) => BACKUP_NAME.test(n)).sort().reverse().flatMap((name) => {
    try { const m = JSON.parse(readFileSync(join(backupRoot, name, 'manifest.json'), 'utf8')) as BackupManifest; return [{ name, created_at: m.created_at, schema_version: m.schema_version, discussions: m.counts.discussion ?? 0, blobs: m.blobs.length }]; }
    catch { return []; }
  });
}

export interface RestoreResult { ok: true; staging: string; schema_version: number; counts: Record<string, number>; blobs: number; notes: string[] }

/** Restore a backup into an empty staging data directory and verify it. Throws (and removes partial output) on any mismatch. */
export function restoreBackup(backupDir: string, stagingDir: string): RestoreResult {
  if (existsSync(stagingDir) && readdirSync(stagingDir).length > 0) throw new AppError(409, 'staging_not_empty', 'restore target must be an empty or non-existent directory');
  const mPath = join(backupDir, 'manifest.json');
  if (!existsSync(mPath)) throw new AppError(400, 'not_a_backup', 'manifest.json not found');
  const m = JSON.parse(readFileSync(mPath, 'utf8')) as BackupManifest;
  if (m.database?.file !== 'dialectic.sqlite') throw new AppError(400, 'manifest_invalid', 'unexpected database file name in manifest');
  if (m.format !== BACKUP_FORMAT) throw new AppError(400, 'unsupported_backup', `unknown backup format ${String(m.format)}`);
  if (m.schema_version > MIGRATIONS.length) throw new AppError(409, 'schema_too_new', `backup schema v${m.schema_version} is newer than this application (v${MIGRATIONS.length})`);
  const created = !existsSync(stagingDir);
  mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  try {
    const srcDb = join(backupDir, m.database.file);
    if (!existsSync(srcDb) || sha256File(srcDb) !== m.database.sha256) throw new AppError(409, 'checksum_mismatch', 'database checksum does not match the manifest');
    const dbFile = join(stagingDir, 'dialectic.sqlite');
    copyFileSync(srcDb, dbFile); chmodSync(dbFile, 0o600);
    if (sha256File(dbFile) !== m.database.sha256) throw new AppError(409, 'checksum_mismatch', 'database copy checksum mismatch');
    const blobRoot = join(stagingDir, 'blobs'); mkdirSync(blobRoot, { recursive: true, mode: 0o700 });
    for (const b of m.blobs) {
      if (!/^[0-9a-f]{64}$/.test(b.hash)) throw new AppError(409, 'manifest_invalid', 'invalid blob hash in manifest');
      const src = join(backupDir, 'blobs', b.hash.slice(0, 2), b.hash);
      if (!existsSync(src)) throw new AppError(409, 'blob_missing', `blob ${b.hash.slice(0, 12)}… missing from backup`);
      const d = join(blobRoot, b.hash.slice(0, 2)); mkdirSync(d, { recursive: true, mode: 0o700 });
      copyFileSync(src, join(d, b.hash));
      if (sha256File(join(d, b.hash)) !== b.hash) throw new AppError(409, 'checksum_mismatch', `blob ${b.hash.slice(0, 12)}… failed its checksum`);
      chmodSync(join(d, b.hash), 0o400);
    }
    const db = new DatabaseSync(dbFile);
    let c: Record<string, number>; let sv: number;
    try {
      const ic = db.prepare('PRAGMA integrity_check').get() as Record<string, string>;
      if (Object.values(ic)[0] !== 'ok') throw new AppError(409, 'integrity_failed', 'SQLite integrity check failed');
      const fk = db.prepare('PRAGMA foreign_key_check').all();
      if (fk.length) throw new AppError(409, 'integrity_failed', `${fk.length} broken reference(s) in the database`);
      sv = schemaVersion(db);
      if (sv !== m.schema_version) throw new AppError(409, 'schema_mismatch', `database schema v${sv} does not match manifest v${m.schema_version}`);
      c = counts(db);
      for (const k of Object.keys(m.counts)) if (c[k] !== m.counts[k]) throw new AppError(409, 'count_mismatch', `${k}: ${c[k]} rows, manifest says ${m.counts[k]}`);
      const rows = db.prepare('SELECT hash FROM file_blob').all() as Array<{ hash: string }>;
      const listed = new Set(m.blobs.map((b) => b.hash));
      for (const r of rows) if (!listed.has(r.hash)) throw new AppError(409, 'blob_missing', `database references blob ${r.hash.slice(0, 12)}… not in the backup`);
      if (sv >= 8) { db.exec('DELETE FROM search_index'); for (const { id } of db.prepare('SELECT id FROM discussion').all() as Array<{ id: string }>) reindexDiscussion(db as Db, id); }
    } finally { db.close(); }
    return { ok: true, staging: stagingDir, schema_version: sv, counts: c, blobs: m.blobs.length,
      notes: ['Verified: checksums, SQLite integrity, schema version, row counts, blob references. Search index rebuilt.',
        'Next: stop the service, move the staging directory into place as the data directory, set a new owner passphrase, start the service (BACKUP_RESTORE_GUIDE.md).'] };
  } catch (e) {
    if (created) rmSync(stagingDir, { recursive: true, force: true });
    else for (const n of readdirSync(stagingDir)) rmSync(join(stagingDir, n), { recursive: true, force: true });
    throw e;
  }
}
