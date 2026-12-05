// Saved defaults (F-017): explicit owner preferences reused for new discussions. A discussion's config is
// an immutable snapshot, so later preference changes never alter existing sessions.
import { type Db } from './db.ts';
import { validateJson } from './validate.ts';

export interface Preferences {
  theme: 'light' | 'dark' | 'system';
  discussion_language: string;      // 'auto' or a BCP-47-like tag; independent of the UI language
  default_preset: 'quick' | 'balanced' | 'deep';
  default_profile: string;
  mode: 'fixed' | 'adaptive' | 'manual';
  initial_mode: 'independent' | 'sequential';
  roles: {
    analyst: { model: string; effort: string };
    explorer: { model: string; effort: string };
    observer: { provider: 'openai' | 'anthropic'; model: string; effort: string; final_effort: string };
  };
  tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean };
  setup_completed: boolean;
  /** Owner decision OD-A02: may 'accepted' (not fully verifiable) model/effort pairs be used? */
  capability_policy: 'verified_only' | 'allow_accepted';
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'system', discussion_language: 'auto', default_preset: 'balanced', default_profile: 'auto', mode: 'adaptive', initial_mode: 'independent',
  roles: { analyst: { model: '', effort: '' }, explorer: { model: '', effort: '' }, observer: { provider: 'anthropic', model: '', effort: '', final_effort: '' } },
  tools: { web: false, read_inputs: true, python: true, write_artifacts: true },
  setup_completed: false,
  // Recommended default pending the owner's decision OD-A02 (OWNER_ACCEPTANCE_GUIDE.md): neither official CLI echoes the
  // reasoning effort, so 'verified_only' would make every pair unusable. 'accepted' pairs are labelled everywhere.
  capability_policy: 'allow_accepted',
};

const roleModel = { type: 'object', additionalProperties: false, properties: { model: { type: 'string', maxLength: 100 }, effort: { type: 'string', maxLength: 20 } } };
export const PREFERENCES_PATCH_SCHEMA = {
  type: 'object', additionalProperties: false, properties: {
    theme: { enum: ['light', 'dark', 'system'] },
    discussion_language: { type: 'string', pattern: '^(auto|[a-z]{2,3}(-[A-Za-z0-9]{2,8})?)$' },
    default_preset: { enum: ['quick', 'balanced', 'deep'] },
    default_profile: { enum: ['auto', 'research', 'mathematics', 'creativity', 'innovation', 'critical_review', 'free_exploration'] },
    mode: { enum: ['fixed', 'adaptive', 'manual'] },
    initial_mode: { enum: ['independent', 'sequential'] },
    roles: { type: 'object', additionalProperties: false, properties: {
      analyst: roleModel, explorer: roleModel,
      observer: { type: 'object', additionalProperties: false, properties: { provider: { enum: ['openai', 'anthropic'] }, model: { type: 'string', maxLength: 100 }, effort: { type: 'string', maxLength: 20 }, final_effort: { type: 'string', maxLength: 20 } } } } },
    tools: { type: 'object', additionalProperties: false, properties: { web: { type: 'boolean' }, read_inputs: { type: 'boolean' }, python: { type: 'boolean' }, write_artifacts: { type: 'boolean' } } },
    setup_completed: { type: 'boolean' },
    capability_policy: { enum: ['verified_only', 'allow_accepted'] },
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
