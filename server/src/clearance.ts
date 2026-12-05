// Production security clearance (audit A01, SECURITY.md "If auth requires accessible secrets and secure separation
// cannot be proven, block live release"). Real provider turns for discussions — start, resume, reopen, branches,
// Observer jobs, final synthesis, report revisions — require a persisted clearance that
//   1. was granted from a live P09 evidence record (credential isolation) with status PASS from a clean commit, and
//   2. whose recorded environment fingerprint (Docker host, runner image = CLI versions, policy files, seccomp,
//      runner code, network/proxy/volume/limit settings) equals the CURRENT environment.
// Any difference invalidates it until P09 is run again. Enforced at the single path to the provider (Controller.
// runAgentTurn); start/resume/reopen check it up front only to answer the owner immediately. The PoC harness runs
// outside the app, so the PoC itself never needs the clearance (no circular dependency).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type Db, now, AppError, tx } from './db.ts';
import { computeFingerprint, fingerprintDiff, type Fingerprint, type FingerprintInput } from '../../poc/src/fingerprint.ts';
import type { EvidenceRecord } from '../../poc/src/evidence.ts';

export interface ClearanceRecord {
  granted_at: string; granted_by: string;
  evidence: { gate: string; kind: string; status: string; run_id: string; commit: string; ended_at: string; sha256: string; checks: number; cli_versions: Record<string, string> };
  fingerprint: Fingerprint;
  /** Credential paths ("openai:subscription", …) whose isolation checks passed in this P09 run. Records made before
   *  sign-in methods existed covered exactly the two subscriptions. */
  credential_paths?: string[];
}
export interface ClearanceStatus {
  valid: boolean;
  state: 'cleared' | 'missing' | 'stale' | 'revoked' | 'unavailable';
  reason: string;
  checked_at: string;
  record: ClearanceRecord | null;
  differences: string[];
}

export interface ClearanceGuard {
  /** Recompute (cached briefly) and return the current status. */
  check(): Promise<ClearanceStatus>;
  /** Last computed status without new Docker calls (UI, synchronous gates). */
  last(): ClearanceStatus | null;
}

export class ClearanceRequired extends AppError {
  constructor(s: ClearanceStatus) { super(409, 'security_clearance_required', `Security clearance missing or invalid: ${s.reason}`); }
}

const ACTION_REVOKE = 'revoke', ACTION_GRANT = 'grant';

export function currentRecord(db: Db): { action: string; record: ClearanceRecord | null; created_at: string } | null {
  const r = db.prepare('SELECT action, json, created_at FROM security_clearance ORDER BY id DESC LIMIT 1').get() as { action: string; json: string; created_at: string } | undefined;
  return r ? { action: r.action, record: r.action === ACTION_GRANT ? JSON.parse(r.json) as ClearanceRecord : null, created_at: r.created_at } : null;
}

export function clearanceHistory(db: Db): Array<{ id: number; action: string; created_at: string; summary: string }> {
  return (db.prepare('SELECT id, action, json, created_at FROM security_clearance ORDER BY id DESC LIMIT 50').all() as Array<{ id: number; action: string; json: string; created_at: string }>)
    .map((r) => { const j = JSON.parse(r.json) as Partial<ClearanceRecord> & { reason?: string }; return { id: r.id, action: r.action, created_at: r.created_at, summary: j.evidence ? `${j.evidence.gate} ${j.evidence.kind} run ${j.evidence.run_id} @ ${j.evidence.commit.slice(0, 12)}` : j.reason ?? '' }; });
}

/** Pure evaluation (unit-testable): stored record vs current fingerprint. */
export function evaluate(db: Db, current: Fingerprint | null): ClearanceStatus {
  const at = now();
  const cur = currentRecord(db);
  if (!cur) return { valid: false, state: 'missing', reason: 'no security clearance yet — run the live PoC gate P09 on this server and import its evidence (OWNER_ACCEPTANCE_GUIDE.md)', checked_at: at, record: null, differences: [] };
  if (!cur.record) return { valid: false, state: 'revoked', reason: `clearance revoked at ${cur.created_at}`, checked_at: at, record: null, differences: [] };
  if (!current) return { valid: false, state: 'unavailable', reason: 'the current runner environment could not be determined (Docker unreachable?)', checked_at: at, record: cur.record, differences: [] };
  const diff = fingerprintDiff(cur.record.fingerprint, current);
  if (diff.length) return { valid: false, state: 'stale', reason: `environment changed since P09 passed: ${diff.join('; ')} — run P09 again and re-import`, checked_at: at, record: cur.record, differences: diff };
  return { valid: true, state: 'cleared', reason: `P09 live PASS (run ${cur.record.evidence.run_id}, commit ${cur.record.evidence.commit.slice(0, 12)}) matches this environment`, checked_at: at, record: cur.record, differences: [] };
}

/** Validate a P09 live evidence file and its fingerprint against the current environment, then persist the grant. */
export function grantFromEvidence(db: Db, evidencePath: string, current: Fingerprint, actor = 'owner'): ClearanceRecord {
  const raw = readFileSync(evidencePath);
  let rec: EvidenceRecord;
  try { rec = JSON.parse(raw.toString('utf8')) as EvidenceRecord; } catch { throw new AppError(400, 'bad_evidence', 'evidence file is not JSON'); }
  const problems: string[] = [];
  if (rec.gate !== 'P09') problems.push(`gate is ${rec.gate}, expected P09`);
  if (rec.kind !== 'live') problems.push(`kind is ${rec.kind}; only a LIVE run proves credential isolation (offline/sandbox evidence never counts)`);
  if (rec.status !== 'PASS') problems.push(`status is ${rec.status}, expected PASS`);
  if (!Array.isArray(rec.checks) || rec.checks.length === 0 || rec.checks.some((c) => c.status !== 'PASS')) problems.push('not every check passed');
  if (rec.dirty !== false || !/^[0-9a-f]{40}$/.test(rec.commit ?? '')) problems.push('evidence must come from a clean, committed checkout');
  if (!rec.fingerprint) problems.push('evidence has no environment fingerprint (re-run P09 with this version of the harness)');
  else { const d = fingerprintDiff(rec.fingerprint, current); if (d.length) problems.push(`evidence was produced in a different environment: ${d.join('; ')}`); }
  const paths = clearedPaths(rec.checks);
  if (!paths.length) problems.push('no credential path was tested');
  if (problems.length) throw new AppError(409, 'evidence_rejected', problems.join('; '));
  const record: ClearanceRecord = {
    granted_at: now(), granted_by: actor,
    evidence: { gate: rec.gate, kind: rec.kind, status: rec.status, run_id: rec.runId, commit: rec.commit, ended_at: rec.endedAt, sha256: createHash('sha256').update(raw).digest('hex'), checks: rec.checks.length, cli_versions: rec.cliVersions },
    fingerprint: rec.fingerprint!, credential_paths: paths,
  };
  tx(db, () => db.prepare('INSERT INTO security_clearance (action, json, created_at) VALUES (?, ?, ?)').run(ACTION_GRANT, JSON.stringify(record), record.granted_at));
  return record;
}

const OLD_NAME: Record<string, string> = { codex: 'openai:subscription', claude: 'anthropic:subscription' };
/** Paths whose every P09 check passed (names start with the path; older harness versions used "codex"/"claude"). */
export function clearedPaths(checks: Array<{ name: string; status: string }>): string[] {
  const by = new Map<string, boolean>();
  for (const c of checks) {
    const m = /^(openai:(?:subscription|api)|anthropic:(?:subscription|api)|codex|claude) /.exec(c.name); if (!m) continue;
    const k = OLD_NAME[m[1]!] ?? m[1]!; by.set(k, (by.get(k) ?? true) && c.status === 'PASS');
  }
  return [...by].filter(([, ok]) => ok).map(([k]) => k).sort();
}
export const pathsOf = (r: ClearanceRecord | null): string[] => r ? r.credential_paths ?? ['anthropic:subscription', 'openai:subscription'] : [];

export function revoke(db: Db, reason: string): void {
  db.prepare('INSERT INTO security_clearance (action, json, created_at) VALUES (?, ?, ?)').run(ACTION_REVOKE, JSON.stringify({ reason: reason.slice(0, 500) }), now());
}

/** Production guard: recomputes the fingerprint (Docker calls) at most every `ttlMs`. Fails closed. */
export class DockerClearanceGuard implements ClearanceGuard {
  private cache: { at: number; status: ClearanceStatus } | null = null;
  private inflight: Promise<ClearanceStatus> | null = null;
  private db: Db; private input: FingerprintInput; private ttlMs: number; private compute: typeof computeFingerprint;
  constructor(db: Db, input: FingerprintInput, ttlMs = 30_000, compute = computeFingerprint) { this.db = db; this.input = input; this.ttlMs = ttlMs; this.compute = compute; }
  last(): ClearanceStatus | null { return this.cache?.status ?? null; }
  invalidate(): void { this.cache = null; }
  async currentFingerprint(): Promise<Fingerprint | null> { try { return await this.compute(this.input); } catch { return null; } }
  check(): Promise<ClearanceStatus> {
    if (this.cache && Date.now() - this.cache.at < this.ttlMs) return Promise.resolve(evaluateCachedRecord(this.db, this.cache.status));
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      try {
        const fp = await this.currentFingerprint();
        const status = evaluate(this.db, fp);
        this.cache = { at: Date.now(), status };
        return status;
      } finally { this.inflight = null; }
    })();
    return this.inflight;
  }
}

/** A revoke/grant since the cached evaluation must take effect immediately. */
function evaluateCachedRecord(db: Db, cached: ClearanceStatus): ClearanceStatus {
  const cur = currentRecord(db);
  const sameRecord = cur?.record && cached.record && cur.record.granted_at === cached.record.granted_at;
  if (cached.valid && !sameRecord) return { ...cached, valid: false, state: cur?.record ? 'stale' : cur ? 'revoked' : 'missing', reason: 'clearance changed — re-checking required', record: cur?.record ?? null };
  return cached;
}

/** Fixed guards for tests and tools. TEST_CLEARANCE must never be wired into production startup. */
export const TEST_CLEARANCE: ClearanceGuard = {
  check: async () => TEST_CLEARANCE.last()!,
  last: () => ({ valid: true, state: 'cleared', reason: 'TEST FIXTURE — not a real clearance', checked_at: now(), record: null, differences: [] }),
};
export const DENY_CLEARANCE: ClearanceGuard = {
  check: async () => DENY_CLEARANCE.last()!,
  last: () => ({ valid: false, state: 'missing', reason: 'no clearance guard configured (fail closed)', checked_at: now(), record: null, differences: [] }),
};

/** Throw unless production provider calls are currently allowed — for one credential path when given: a sign-in
 *  method that P09 has not tested on this server stays blocked (no productive call over an unchecked path). */
export async function requireClearance(g: ClearanceGuard | undefined, path?: string): Promise<ClearanceStatus> {
  const s = await (g ?? DENY_CLEARANCE).check();
  if (!s.valid) throw new ClearanceRequired(s);
  if (path && s.record && !pathsOf(s.record).includes(path))
    throw new ClearanceRequired({ ...s, valid: false, reason: `the security check P09 has not tested the sign-in method ${path} on this server yet — store the credential, run P09 again and re-import its evidence` });
  return s;
}
