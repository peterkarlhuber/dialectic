// SQLite store (ADR-0003): built-in node:sqlite, WAL, foreign keys, busy timeout, versioned migrations.
// One writer (the controller process); all multi-statement changes go through tx().
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './migrations.ts';

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
  migrate(db);
  return db;
}

export function migrate(db: Db): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const row = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get() as { v: number };
  let v = row.v;
  if (v > MIGRATIONS.length) throw new Error(`database schema v${v} is newer than this application (v${MIGRATIONS.length})`);
  for (; v < MIGRATIONS.length; v++) {
    tx(db, () => {
      db.exec(MIGRATIONS[v]!);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(v + 1, new Date().toISOString());
    });
  }
  return v;
}

const depth = new WeakMap<Db, number>();
/** Run fn in one IMMEDIATE transaction (nested calls join the outer one). Rolls back on any throw. */
export function tx<T>(db: Db, fn: () => T): T {
  if ((depth.get(db) ?? 0) > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth.set(db, 1);
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth.set(db, 0);
  }
}

export const now = (): string => new Date().toISOString();

/** Domain error carrying the REST status it maps to (ARCHITECTURE.md REST contract). */
export class AppError extends Error {
  status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503;
  code: string;
  constructor(status: AppError['status'], code: string, message: string) { super(message); this.status = status; this.code = code; }
}
