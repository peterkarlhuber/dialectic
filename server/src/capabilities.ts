// Capability table (F-005, F-071, audit A02): only (provider, model, effort) pairs proven by a real call on this
// server may be configured. Candidates start as 'unknown'; nothing is assumed from documentation.
//   verified    — model AND effort confirmed from provider-reported machine-readable output
//   accepted    — real call completed with the explicit flags, no contrary evidence, but at least one property
//                 cannot be confirmed with official CLI means (see evidence); usable only under the owner's
//                 capability policy (preferences.capability_policy, owner decision OD-A02)
//   unsupported — rejected by the CLI/provider, or a different model was observed (substitution refused)
//   unknown     — not (successfully) probed yet
import { type Db, now, AppError } from './db.ts';
import type { ModelEvidence } from '../../poc/src/model-evidence.ts';

export type ProviderId = 'openai' | 'anthropic';
export type CapStatus = 'verified' | 'accepted' | 'unsupported' | 'unknown';
export type CapabilityPolicy = 'verified_only' | 'allow_accepted';
export interface Capability { provider: ProviderId; model: string; effort: string; status: CapStatus; cli_version: string | null; checked_at: string; detail: string | null; evidence_json?: string | null }
export interface CapabilityView extends Omit<Capability, 'evidence_json'> { evidence: ModelEvidence | null; usable: boolean }

/** Whether a capability may be used to start/continue discussions under the owner's policy. */
export function usable(status: string | undefined, policy: CapabilityPolicy): boolean {
  return status === 'verified' || (status === 'accepted' && policy === 'allow_accepted');
}

/** CLI effort values accepted by the pinned CLIs' argument parsers (not a claim that a model supports them). */
export const CLI_EFFORTS: Record<ProviderId, string[]> = {
  openai: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  anthropic: ['low', 'medium', 'high', 'xhigh', 'max'],
};
/** Display labels used by presets → CLI value per provider. Mapping only; the pair must still be verified. */
export const EFFORT_LABELS: Record<string, Record<ProviderId, string>> = {
  Low: { openai: 'low', anthropic: 'low' },
  Medium: { openai: 'medium', anthropic: 'medium' },
  High: { openai: 'high', anthropic: 'high' },
  'Extra High': { openai: 'xhigh', anthropic: 'xhigh' },
};

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]{0,99}$/;

export function checkCandidate(provider: string, model: string, effort: string): asserts provider is ProviderId {
  if (provider !== 'openai' && provider !== 'anthropic') throw new AppError(400, 'bad_provider', 'provider must be openai or anthropic');
  if (!MODEL_RE.test(model)) throw new AppError(400, 'bad_model', 'model id contains unsupported characters');
  if (!CLI_EFFORTS[provider].includes(effort)) throw new AppError(400, 'bad_effort', `effort must be one of ${CLI_EFFORTS[provider].join(', ')}`);
}

export function listCapabilities(db: Db, policy: CapabilityPolicy = 'verified_only'): CapabilityView[] {
  return (db.prepare('SELECT * FROM capability ORDER BY provider, model, effort').all() as unknown as Capability[])
    .map(({ evidence_json, ...c }) => ({ ...c, evidence: evidence_json ? JSON.parse(evidence_json) as ModelEvidence : null, usable: usable(c.status, policy) }));
}

export function addCandidate(db: Db, provider: string, model: string, effort: string): Capability {
  checkCandidate(provider, model, effort);
  db.prepare("INSERT INTO capability (provider, model, effort, status, checked_at) VALUES (?, ?, ?, 'unknown', ?) ON CONFLICT DO NOTHING").run(provider, model, effort, now());
  return getCapability(db, provider, model, effort)!;
}

export function getCapability(db: Db, provider: string, model: string, effort: string): Capability | undefined {
  return db.prepare('SELECT * FROM capability WHERE provider = ? AND model = ? AND effort = ?').get(provider, model, effort) as Capability | undefined;
}

export function recordCapability(db: Db, c: Omit<Capability, 'checked_at'>): void {
  checkCandidate(c.provider, c.model, c.effort);
  db.prepare(`INSERT INTO capability (provider, model, effort, status, cli_version, checked_at, detail, evidence_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, model, effort) DO UPDATE SET status = excluded.status, cli_version = excluded.cli_version, checked_at = excluded.checked_at, detail = excluded.detail, evidence_json = excluded.evidence_json`)
    .run(c.provider, c.model, c.effort, c.status, c.cli_version, now(), c.detail, c.evidence_json ?? null);
}

export function removeCandidate(db: Db, provider: string, model: string, effort: string): void {
  db.prepare('DELETE FROM capability WHERE provider = ? AND model = ? AND effort = ?').run(provider, model, effort);
}

export const isUsable = (db: Db, provider: string, model: string, effort: string, policy: CapabilityPolicy): boolean => usable(getCapability(db, provider, model, effort)?.status, policy);
