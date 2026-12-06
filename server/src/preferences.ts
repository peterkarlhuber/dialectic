// Saved defaults (F-017): explicit owner preferences reused for new discussions. A discussion's config is
// an immutable snapshot, so later preference changes never alter existing sessions.
import { type Db } from './db.ts';
import { validateJson } from './validate.ts';
import type { AuthMethod, ProviderId } from './models.ts';

export interface RolePref { provider: ProviderId; auth: AuthMethod; model: string; effort: string }

export interface Preferences {
  theme: 'light' | 'dark' | 'system';
  /** F-101: interface language only; never used for prompts, discussions or reports (F-004 is discussion_language). */
  ui_language: 'en' | 'de';
  discussion_language: string;      // 'auto' or a BCP-47-like tag; independent of the UI language
  default_preset: 'quick' | 'balanced' | 'deep';
  default_profile: string;
  mode: 'fixed' | 'adaptive' | 'manual';
  initial_mode: 'independent' | 'sequential';
  /** Personal defaults per role (2026-12-05): provider, sign-in method, model and effort are all free per role.
   *  Stored preferences from before keep working: missing fields take the defaults below (subscription). */
  roles: {
    analyst: RolePref;
    explorer: RolePref;
    observer: RolePref & { final_effort: string };
  };
  tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean };
  setup_completed: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'system', ui_language: 'en', discussion_language: 'auto', default_preset: 'balanced', default_profile: 'auto', mode: 'adaptive', initial_mode: 'independent',
  roles: { analyst: { provider: 'openai', auth: 'subscription', model: '', effort: '' }, explorer: { provider: 'anthropic', auth: 'subscription', model: '', effort: '' },
    observer: { provider: 'anthropic', auth: 'subscription', model: '', effort: '', final_effort: '' } },
  tools: { web: false, read_inputs: true, python: true, write_artifacts: true },
  setup_completed: false,
};

const roleProps = { provider: { enum: ['openai', 'anthropic'] }, auth: { enum: ['subscription', 'api'] }, model: { type: 'string', maxLength: 100 }, effort: { type: 'string', maxLength: 20 } };
const roleModel = { type: 'object', additionalProperties: false, properties: roleProps };
export const PREFERENCES_PATCH_SCHEMA = {
  type: 'object', additionalProperties: false, properties: {
    theme: { enum: ['light', 'dark', 'system'] },
    ui_language: { enum: ['en', 'de'] },
    discussion_language: { type: 'string', pattern: '^(auto|[a-z]{2,3}(-[A-Za-z0-9]{2,8})?)$' },
    default_preset: { enum: ['quick', 'balanced', 'deep'] },
    default_profile: { enum: ['auto', 'research', 'mathematics', 'creativity', 'innovation', 'critical_review', 'free_exploration'] },
    mode: { enum: ['fixed', 'adaptive', 'manual'] },
    initial_mode: { enum: ['independent', 'sequential'] },
    roles: { type: 'object', additionalProperties: false, properties: {
      analyst: roleModel, explorer: roleModel,
      observer: { type: 'object', additionalProperties: false, properties: { ...roleProps, final_effort: { type: 'string', maxLength: 20 } } } } },
    tools: { type: 'object', additionalProperties: false, properties: { web: { type: 'boolean' }, read_inputs: { type: 'boolean' }, python: { type: 'boolean' }, write_artifacts: { type: 'boolean' } } },
    setup_completed: { type: 'boolean' },
  },
} as const;

function merge<T>(base: T, patch: unknown): T {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) out[k] = merge((base as Record<string, unknown>)?.[k], v);
  return out as T;
}

export function getPreferences(db: Db): Preferences {
  const r = db.prepare("SELECT json FROM preferences WHERE key = 'user'").get() as { json: string } | undefined;
  return merge(DEFAULT_PREFERENCES, r ? JSON.parse(r.json) : {});
}

export function patchPreferences(db: Db, patch: unknown): Preferences {
  validateJson(PREFERENCES_PATCH_SCHEMA, patch, 'preferences');
  const next = merge(getPreferences(db), patch);
  db.prepare("INSERT INTO preferences (key, json) VALUES ('user', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json").run(JSON.stringify(next));
  return next;
}
