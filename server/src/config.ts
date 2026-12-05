// Session configuration (F-005, F-016 groundwork, UJ-05): presets → explicit config, validated against the
// session-config schema, budget rules and the VERIFIED capability table. Stored as immutable versions with
// prompt hashes and the capability snapshot used (DATA_MODEL config). No silent defaults or substitution.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, tx, now, AppError } from './db.ts';
import { SPEC_DIR } from '../../poc/src/schema.ts';
import { validateBudget, plannedFinalTurns } from '../../poc/src/budget.ts';
import { specErrors } from './validate.ts';
import { getCapability, EFFORT_LABELS, type ProviderId } from './capabilities.ts';
import { getPrompt, ROLES, type Role } from './prompts.ts';
import { getPreferences } from './preferences.ts';
import { getDiscussion } from './state.ts';
import { appendEvent } from './events.ts';

export interface RoleCfg { provider: ProviderId; model: string; effort: string; prompt_version: string }
export interface SessionConfig {
  profile: string; mode: 'fixed' | 'adaptive' | 'manual'; initial_mode: 'independent' | 'sequential';
  max_rounds: number; max_active_ms: number; final_reserve_ms: number; final_review: boolean;
  observer_interval: 1 | 2 | 3 | 5 | 'final';
  roles: { analyst: RoleCfg; explorer: RoleCfg; observer: RoleCfg & { final_effort: string } };
  tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean };
}
export interface StoredConfig { session: SessionConfig; preset: string | null; prompts: Record<Role, { version: number; sha256: string }>; capabilities: Record<string, { status: string; cli_version: string | null; checked_at: string } | null> }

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
  const obsProvider = prefs.roles.observer.provider;
  return {
    profile: profile ?? prefs.default_profile, mode: prefs.mode, initial_mode: prefs.initial_mode,
    max_rounds: p.max_rounds, max_active_ms: p.max_active_minutes * 60_000, final_reserve_ms: p.final_reserve_minutes * 60_000,
    final_review: REVIEW_AVAILABLE && p.final_review,
    observer_interval: p.observer_interval as SessionConfig['observer_interval'],
    roles: {
      analyst: { provider: 'openai', model: prefs.roles.analyst.model, effort: prefs.roles.analyst.effort || label(p.analyst_effort, 'openai'), prompt_version: pv('analyst') },
      explorer: { provider: 'anthropic', model: prefs.roles.explorer.model, effort: prefs.roles.explorer.effort || label(p.explorer_effort, 'anthropic'), prompt_version: pv('explorer') },
      observer: { provider: obsProvider, model: prefs.roles.observer.model, effort: prefs.roles.observer.effort || label(p.observer_effort, obsProvider),
        final_effort: prefs.roles.observer.final_effort || label(p.final_effort, obsProvider), prompt_version: pv('observer') },
    },
    tools: { ...prefs.tools },
  };
}

/** All reasons this config cannot start. Empty = startable. */
export function configErrors(db: Db, c: SessionConfig): string[] {
  const missing = ROLES.filter((r) => !c?.roles?.[r]?.model).map((r) => `${r}: no model selected — choose a verified model in Settings`);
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
    const cap = getCapability(db, prov, model, effort);
    if (!cap || cap.status !== 'verified') errs.push(`${who}: ${prov} model "${model}" with effort "${effort}" is not a verified capability on this server${cap ? ` (status ${cap.status})` : ''}`);
  }
  // Tool permissions must be technically enforceable per provider (no pretend switches).
  for (const r of ROLES) {
    if (c.roles[r].provider === 'openai' && (!c.tools.python || !c.tools.write_artifacts))
      errs.push(`${r}: disabling Python or file writing is not enforceable for Codex in this release (its shell runs in a no-network sandbox); keep them enabled or use Claude for this role`);
  }
  for (const r of ROLES) { try { getPrompt(db, r, Number(c.roles[r].prompt_version)); } catch { errs.push(`${r}: prompt version ${c.roles[r].prompt_version} does not exist`); } }
  return errs;
}

export function snapshot(db: Db, c: SessionConfig, preset: string | null): StoredConfig {
  const prompts = {} as StoredConfig['prompts'];
  for (const r of ROLES) { const p = getPrompt(db, r, Number(c.roles[r].prompt_version)); prompts[r] = { version: p.version, sha256: p.sha256 }; }
  const capabilities: StoredConfig['capabilities'] = {};
  for (const r of ROLES) {
    const efforts = r === 'observer' ? [c.roles.observer.effort, c.roles.observer.final_effort] : [c.roles[r].effort];
    for (const e of efforts) {
      const cap = getCapability(db, c.roles[r].provider, c.roles[r].model, e);
      capabilities[`${c.roles[r].provider}/${c.roles[r].model}/${e}`] = cap ? { status: cap.status, cli_version: cap.cli_version, checked_at: cap.checked_at } : null;
    }
  }
  return { session: c, preset, prompts, capabilities };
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
      // F-044: model/effort may change at a safe boundary (next turn); provider and prompt stay fixed; the pair must be verified.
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
  return r ? JSON.parse(r.json) : undefined;
}
