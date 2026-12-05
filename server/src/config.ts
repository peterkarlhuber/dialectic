// Session configuration (F-005, F-016 groundwork, UJ-05): presets → explicit config, validated against the
// session-config schema and budget rules. Stored as immutable versions with prompt hashes (DATA_MODEL config).
// Model and effort are passed unchanged to the official CLI, which decides support (owner decision 2026-12-05).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, tx, now, AppError } from './db.ts';
import { SPEC_DIR } from '../../poc/src/schema.ts';
import { validateBudget, plannedFinalTurns } from '../../poc/src/budget.ts';
import { specErrors } from './validate.ts';
import { CLI_EFFORTS, EFFORT_LABELS, MODEL_RE, AUTH_LABEL, type ProviderId, type AuthMethod, type CredentialPath } from './models.ts';
import { missingApiKeys } from './connections.ts';
import { getPrompt, ROLES, type Role } from './prompts.ts';
import { getPreferences } from './preferences.ts';
import { getDiscussion } from './state.ts';
import { appendEvent } from './events.ts';

/** auth: missing in configs saved before 2026-12-05 → read as 'subscription' (getConfig normalizes). */
export interface RoleCfg { provider: ProviderId; auth?: AuthMethod; model: string; effort: string; prompt_version: string }
export interface SessionConfig {
  profile: string; mode: 'fixed' | 'adaptive' | 'manual'; initial_mode: 'independent' | 'sequential';
  max_rounds: number; max_active_ms: number; final_reserve_ms: number; final_review: boolean;
  observer_interval: 1 | 2 | 3 | 5 | 'final';
  roles: { analyst: RoleCfg; explorer: RoleCfg; observer: RoleCfg & { final_effort: string } };
  tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean };
}
export interface StoredConfig { session: SessionConfig; preset: string | null; prompts: Record<Role, { version: number; sha256: string }> }

interface Preset { mode: string; max_rounds: number; max_active_minutes: number; final_reserve_minutes: number; analyst_effort: string; explorer_effort: string; observer_effort: string; final_effort: string; observer_interval: number | 'final'; final_review: boolean }
export const PRESETS = JSON.parse(readFileSync(join(SPEC_DIR, 'presets.json'), 'utf8')) as Record<'quick' | 'balanced' | 'deep', Preset>;

/** Independent final reviews exist since V0.3 (synthesis.ts); kept as a switch so a build without them can never pretend otherwise. */
export const REVIEW_AVAILABLE = true;

const label = (l: string, p: ProviderId) => EFFORT_LABELS[l]?.[p] ?? '';

/** Draft config from a preset and saved preferences. Model IDs come only from preferences (owner choice). */
export function draftConfig(db: Db, presetName: keyof typeof PRESETS, profile?: string): SessionConfig {
  const p = PRESETS[presetName]; if (!p) throw new AppError(400, 'bad_preset', 'unknown preset');
  const prefs = getPreferences(db);
  const pv = (r: Role) => String(getPrompt(db, r).version);
  const r = prefs.roles;
  const role = (k: 'analyst' | 'explorer' | 'observer', effortLabel: string) => ({ provider: r[k].provider, auth: r[k].auth, model: r[k].model,
    effort: r[k].effort || label(effortLabel, r[k].provider), prompt_version: pv(k) });
  return {
    profile: profile ?? prefs.default_profile, mode: prefs.mode, initial_mode: prefs.initial_mode,
    max_rounds: p.max_rounds, max_active_ms: p.max_active_minutes * 60_000, final_reserve_ms: p.final_reserve_minutes * 60_000,
    final_review: REVIEW_AVAILABLE && p.final_review,
    observer_interval: p.observer_interval as SessionConfig['observer_interval'],
    roles: {
      analyst: role('analyst', p.analyst_effort),
      explorer: role('explorer', p.explorer_effort),
      observer: { ...role('observer', p.observer_effort), final_effort: r.observer.final_effort || label(p.final_effort, r.observer.provider) },
    },
    tools: { ...prefs.tools },
  };
}

/** All reasons this config cannot start. Empty = startable. */
export function configErrors(db: Db, c: SessionConfig): string[] {
  const missing = ROLES.filter((r) => !c?.roles?.[r]?.model).map((r) => `${r}: no model selected — choose a model in Settings`);
  const errs = specErrors('session-config', c);
  if (errs.length) return [...missing, ...errs];
  errs.push(...validateBudget({ maxActiveMs: c.max_active_ms, finalReserveMs: c.final_reserve_ms, maxRounds: c.max_rounds }));
  if (c.final_review && !REVIEW_AVAILABLE) errs.push('final review is not available in this release (V0.3); set final_review to false — the report will be labelled "direct, not reviewed"');
  // Final reserve must plausibly cover the planned final turns (≥ 2 min each, explicit, owner-adjustable).
  const need = plannedFinalTurns(c.final_review) * 60_000; // at least 1 min per planned final turn (quick preset: 5 min for 4 turns)
  if (c.final_reserve_ms < need) errs.push(`final reserve must be at least ${need / 60_000} minutes for ${plannedFinalTurns(c.final_review)} final turn(s)`);
  const pairs: Array<[string, ProviderId, string, string]> = [
    ['analyst', c.roles.analyst.provider, c.roles.analyst.model, c.roles.analyst.effort],
    ['explorer', c.roles.explorer.provider, c.roles.explorer.model, c.roles.explorer.effort],
    ['observer', c.roles.observer.provider, c.roles.observer.model, c.roles.observer.effort],
    ['observer final', c.roles.observer.provider, c.roles.observer.model, c.roles.observer.final_effort],
  ];
  for (const [who, prov, model, effort] of pairs) {
    if (!MODEL_RE.test(model)) errs.push(`${who}: model id "${model}" contains unsupported characters`);
    if (!CLI_EFFORTS[prov].includes(effort)) errs.push(`${who}: effort "${effort}" is not accepted by the ${prov === 'openai' ? 'Codex' : 'Claude Code'} CLI (${CLI_EFFORTS[prov].join(', ')})`);
  }
  for (const r of ROLES) { try { getPrompt(db, r, Number(c.roles[r].prompt_version)); } catch { errs.push(`${r}: prompt version ${c.roles[r].prompt_version} does not exist`); } }
  // An API-key role needs a stored key; there is never a fallback to the subscription (or the other way round).
  for (const r of ROLES) if (missingApiKeys(db, [`${c.roles[r].provider}:${authOf(c.roles[r])}` as CredentialPath]).length)
    errs.push(`${r}: uses the ${AUTH_LABEL[`${c.roles[r].provider}:api` as CredentialPath]}, but none is stored — add it in Settings → Provider connections or choose the subscription`);
  return errs;
}

export function snapshot(db: Db, c: SessionConfig, preset: string | null): StoredConfig {
  const prompts = {} as StoredConfig['prompts'];
  for (const r of ROLES) { const p = getPrompt(db, r, Number(c.roles[r].prompt_version)); prompts[r] = { version: p.version, sha256: p.sha256 }; }
  return { session: c, preset, prompts };
}

/** Fields that may change after start (at a safe boundary, versioned + audited — F-032). */
export const RUNTIME_MUTABLE = new Set(['max_rounds', 'max_active_ms', 'final_reserve_ms', 'observer_interval', 'mode']);
export const ROLE_RUNTIME_MUTABLE = new Set(['model', 'effort', 'final_effort']);

export function saveConfig(db: Db, discussionId: string, c: SessionConfig, o: { actor: string; preset?: string | null; expectedVersion?: number }): { version: number; errors: string[] } {
  return tx(db, () => {
    const d = getDiscussion(db, discussionId);
    if (o.expectedVersion !== undefined && o.expectedVersion !== d.version) throw new AppError(409, 'version_conflict', `expected version ${o.expectedVersion}, current ${d.version}`);
    const schemaErrs = specErrors('session-config', c);
    if (schemaErrs.length) throw new AppError(400, 'validation', `config: ${schemaErrs.join('; ')}`);
    if (['COMPLETED', 'FAILED'].includes(d.state)) throw new AppError(409, 'invalid_state', `config cannot change in ${d.state}`);
    if (d.state !== 'DRAFT') {
      const prev = getConfig(db, discussionId);
      if (!prev) throw new AppError(409, 'no_config', 'no config to change');
      for (const k of Object.keys(c) as Array<keyof SessionConfig>) {
        if (k === 'roles') continue;
        if (JSON.stringify(c[k]) !== JSON.stringify(prev.session[k]) && !RUNTIME_MUTABLE.has(k)) throw new AppError(409, 'immutable_field', `${k} cannot change after start`);
      }
      // F-044: model/effort may change at a safe boundary (next turn); provider and prompt stay fixed.
      for (const r of ['analyst', 'explorer', 'observer'] as const) {
        const a = c.roles[r] as unknown as Record<string, unknown>, b = prev.session.roles[r] as unknown as Record<string, unknown>;
        for (const f of Object.keys({ ...a, ...b })) if (!ROLE_RUNTIME_MUTABLE.has(f) && JSON.stringify(a[f]) !== JSON.stringify(b[f])) throw new AppError(409, 'immutable_field', `roles.${r}.${f} cannot change after start`);
      }
      const ce = configErrors(db, c);
      if (ce.length && JSON.stringify(c.roles) !== JSON.stringify(prev.session.roles)) throw new AppError(409, 'config_invalid', ce.join('; '));
      const be = validateBudget({ maxActiveMs: c.max_active_ms, finalReserveMs: c.final_reserve_ms, maxRounds: c.max_rounds });
      if (be.length) throw new AppError(400, 'validation', be.join('; '));
      if (c.max_rounds < d.completed_rounds) throw new AppError(409, 'below_progress', 'round cap cannot be below completed rounds');
      if (c.max_active_ms < d.active_ms) throw new AppError(409, 'below_progress', 'time cap cannot be below time already used');
    }
    const v = d.config_version + 1;
    db.prepare('INSERT INTO config (discussion_id, version, json, actor, created_at) VALUES (?, ?, ?, ?, ?)').run(discussionId, v, JSON.stringify(snapshot(db, c, o.preset ?? null)), o.actor, now());
    db.prepare('UPDATE discussion SET config_version = ?, profile = ?, version = version + 1, updated_at = ? WHERE id = ?').run(v, c.profile, now(), discussionId);
    appendEvent(db, discussionId, 'config_changed', o.actor, { config_version: v, preset: o.preset ?? null, state: d.state });
    return { version: v, errors: configErrors(db, c) };
  });
}

export function getConfig(db: Db, discussionId: string, version?: number): StoredConfig | undefined {
  const r = (version === undefined
    ? db.prepare('SELECT json FROM config WHERE discussion_id = ? ORDER BY version DESC LIMIT 1').get(discussionId)
    : db.prepare('SELECT json FROM config WHERE discussion_id = ? AND version = ?').get(discussionId, version)) as { json: string } | undefined;
  if (!r) return undefined;
  const c = JSON.parse(r.json) as StoredConfig;
  for (const k of ['analyst', 'explorer', 'observer'] as const) c.session.roles[k].auth ??= 'subscription'; // configs saved before sign-in methods existed
  return c;
}

/** The sign-in method of a role (explicit; never derived from availability). */
export const authOf = (rc: RoleCfg): AuthMethod => rc.auth ?? 'subscription';
