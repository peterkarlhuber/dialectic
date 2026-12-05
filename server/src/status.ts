// System status (F-083): setup/auth check results, quota/usage signals actually reported by
// the CLIs (never invented), discussions needing attention, recent errors, last restart recovery, storage and backups.
// Everything shown is sanitized; no credentials, tokens, environment values or raw filesystem paths are returned.
import { statfsSync, statSync, existsSync, readFileSync } from 'node:fs';
import { type Db, now } from './db.ts';
import { loadSetup } from './setup.ts';
import { connections } from './connections.ts';
import { listBackups } from './backup.ts';
import { MIGRATIONS } from './migrations.ts';
import { sanitize } from '../../poc/src/redact.ts';

const ERROR_KINDS = ['controller_error', 'turn_failed', 'turn_unknown', 'turn_cancelled', 'notebook_rejected', 'review_invalid', 'job_failed', 'limit_reached'];
const STARTED = Date.now();
/** Single source of the application version (package.json, audit A07). */
export const APP_VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export function recordRecovery(db: Db, r: { unknownTurns: number; reaped: number }): void {
  db.prepare("INSERT INTO preferences (key, json) VALUES ('last_recovery', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json").run(JSON.stringify({ at: now(), unknown_turns: r.unknownTurns, reaped_containers: r.reaped }));
}

export interface StatusOptions { dataDir?: string; backupRoot?: string; dbPath?: string }

export function systemStatus(db: Db, o: StatusOptions = {}) {
  const setup = loadSetup(db);
  const check = (id: string) => setup.checks.find((c) => c.id === id);
  const providerSignal = (provider: 'openai' | 'anthropic') => {
    const row = db.prepare(`SELECT t.ended_at, json_extract(t.metadata_json, '$.reason') AS reason, json_extract(t.metadata_json, '$.usage') AS usage
      FROM turn t JOIN agent_session s ON s.id = t.session_id WHERE s.provider = ? AND t.ended_at IS NOT NULL ORDER BY t.ended_at DESC LIMIT 1`).get(provider) as { ended_at: string; reason: string | null; usage: string | null } | undefined;
    const limited = db.prepare(`SELECT t.ended_at FROM turn t JOIN agent_session s ON s.id = t.session_id WHERE s.provider = ? AND json_extract(t.metadata_json, '$.reason') = 'quota' ORDER BY t.ended_at DESC LIMIT 1`).get(provider) as { ended_at: string } | undefined;
    const authFail = db.prepare(`SELECT t.ended_at FROM turn t JOIN agent_session s ON s.id = t.session_id WHERE s.provider = ? AND json_extract(t.metadata_json, '$.reason') = 'auth' ORDER BY t.ended_at DESC LIMIT 1`).get(provider) as { ended_at: string } | undefined;
    const a = check(provider === 'openai' ? 'codex_auth' : 'claude_auth');
    return {
      provider, cli: provider === 'openai' ? 'Codex CLI' : 'Claude Code CLI',
      auth: a ? { status: a.status, detail: a.detail, action: a.action, checked_at: setup.checked_at } : { status: 'unknown' as const, detail: 'setup checks not run yet', action: 'Run the setup checks.', checked_at: null },
      last_turn: row ? { at: row.ended_at, outcome: row.reason ?? 'none', usage: row.usage ? JSON.parse(row.usage) as unknown : null } : null,
      quota: { remaining: 'unknown', note: 'Neither CLI reports remaining subscription quota; only usage-limit errors are shown.', last_limit_at: limited?.ended_at ?? null },
      last_auth_failure_at: authFail?.ended_at ?? null,
    };
  };
  const attention = db.prepare(`SELECT id, title, state, block_reason, updated_at FROM discussion WHERE state IN ('BLOCKED','PAUSED','PAUSING','INTERRUPTING','FAILED','PREFLIGHT','INITIAL','REVEAL','DEBATE','FINALIZING') AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 20`)
    .all() as Array<{ id: string; title: string; state: string; block_reason: string | null; updated_at: string }>;
  const errors = (db.prepare(`SELECT e.discussion_id, d.title, e.kind, e.ts, e.payload_json FROM event e JOIN discussion d ON d.id = e.discussion_id WHERE e.kind IN (${ERROR_KINDS.map(() => '?').join(',')}) ORDER BY e.ts DESC, e.seq DESC LIMIT 20`)
    .all(...ERROR_KINDS) as Array<{ discussion_id: string; title: string; kind: string; ts: string; payload_json: string }>)
    .map((e) => { const p = JSON.parse(e.payload_json) as Record<string, unknown>; return { discussion_id: e.discussion_id, title: e.title, kind: e.kind, at: e.ts,
      message: sanitize(String(p.message ?? p.reason ?? p.error ?? (Array.isArray(p.errors) ? p.errors.join('; ') : '') ?? ''), 300) }; });
  const recovery = (db.prepare("SELECT json FROM preferences WHERE key = 'last_recovery'").get() as { json: string } | undefined);
  const schema = (db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get() as { v: number }).v;
  const blobs = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM file_blob').get() as { n: number; b: number };
  let disk: { free_bytes: number; total_bytes: number } | null = null;
  if (o.dataDir && existsSync(o.dataDir)) { try { const s = statfsSync(o.dataDir); disk = { free_bytes: s.bavail * s.bsize, total_bytes: s.blocks * s.bsize }; } catch { disk = null; } }
  const backups = o.backupRoot ? listBackups(o.backupRoot) : [];
  return {
    version: APP_VERSION,
    generated_at: now(),
    server: { uptime_s: Math.round((Date.now() - STARTED) / 1000), node: process.version, schema_version: schema, app_schema_version: MIGRATIONS.length },
    setup: { checked_at: setup.checked_at, ready: setup.ready, failing: setup.checks.filter((c) => c.status === 'fail' && !c.optional).map((c) => ({ id: c.id, label: c.label, detail: c.detail, action: c.action })),
      unknown: setup.checks.filter((c) => c.status === 'unknown').map((c) => ({ id: c.id, label: c.label, detail: c.detail, action: c.action })) },
    providers: [providerSignal('openai'), providerSignal('anthropic')],
    connections: connections(db).map((c) => ({ path: c.path, label: c.label, state: c.state, used_by: c.used_by, key_hint: c.key_hint })),
    attention: attention.map((d) => ({ ...d, block_reason: d.block_reason ? sanitize(d.block_reason, 500) : null })),
    recent_errors: errors,
    recovery: recovery ? JSON.parse(recovery.json) as { at: string; unknown_turns: number; reaped_containers: number } : null,
    storage: { database_bytes: o.dbPath && existsSync(o.dbPath) ? statSync(o.dbPath).size : null, files: blobs.n, file_bytes: blobs.b, disk,
      low_disk: disk ? disk.free_bytes < 2 * 1024 ** 3 : null },
    backups: { configured: !!o.backupRoot, count: backups.length, last: backups[0] ? { name: backups[0].name, created_at: backups[0].created_at } : null },
  };
}
