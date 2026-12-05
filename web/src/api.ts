// Same-origin API client: session cookie (HttpOnly) + CSRF header on every mutation.
let csrf: string | null = null;
export function setCsrf(t: string | null) { csrf = t; }

export class ApiError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

async function handle<T>(r: Response): Promise<T> {
  const ct = r.headers.get('content-type') ?? '';
  const body = ct.includes('application/json') ? await r.json() : await r.text();
  if (!r.ok) {
    const b = body as { error?: string; message?: string };
    throw new ApiError(r.status, b?.error ?? 'http_' + r.status, b?.message ?? b?.error ?? r.statusText);
  }
  return body as T;
}

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== 'GET' && csrf) headers['x-csrf-token'] = csrf;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  return handle<T>(await fetch(url, { method, headers, body: payload, credentials: 'same-origin' }));
}

export const get = <T,>(u: string) => api<T>('GET', u);
export const post = <T,>(u: string, b?: unknown) => api<T>('POST', u, b ?? {});
export const put = <T,>(u: string, b: unknown) => api<T>('PUT', u, b);
export const patch = <T,>(u: string, b: unknown) => api<T>('PATCH', u, b);
export const del = <T,>(u: string, b?: unknown) => api<T>('DELETE', u, b);

export function idempotencyKey(): string { return 'k' + crypto.randomUUID().replace(/-/g, ''); }

// ---- shared DTO types (subset of server responses)
export type Role = 'analyst' | 'explorer' | 'observer';
export interface Discussion { id: string; title: string; profile: string; state: string; version: number; epoch: number; completed_rounds: number; next_role: string | null; active_ms: number;
  brief_version: number; config_version: number; archived_at: string | null; created_at: string; updated_at: string; block_reason: string | null; manual_next: number; parent_id: string | null }
export interface Attachment { id: string; name: string; mime: string; bytes: number; blob_hash: string; extraction: string; brief_version: number }
export interface Brief { version: number; original_prompt: string; objective: string | null; language: string | null; constraints: string | null; attachments: Attachment[] }
export interface SessionConfig { profile: string; mode: 'fixed' | 'adaptive' | 'manual'; initial_mode: 'independent' | 'sequential'; max_rounds: number; max_active_ms: number; final_reserve_ms: number;
  final_review: boolean; observer_interval: 1 | 2 | 3 | 5 | 'final';
  roles: { analyst: RoleCfg; explorer: RoleCfg; observer: RoleCfg & { final_effort: string } }; tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean } }
export type Provider = 'openai' | 'anthropic';
export type Auth = 'subscription' | 'api';
export interface RoleCfg { provider: Provider; auth?: Auth; model: string; effort: string; prompt_version: string }
export interface Intervention { id: string; target: string; text: string; timing: string; status: string; created_at: string; kind?: string; revision?: number; revises_id?: string | null;
  ref?: { item_id: string; revision: number; action: string; title: string } | null }
export interface Snapshot { discussion: Discussion; brief: Brief; config: { session: SessionConfig; preset: string | null } | null; config_errors: string[]; interventions: Intervention[]; allowed_actions: string[]; awaiting_next: boolean; revealed: boolean; cursor: number }
export interface Turn { id: string; epoch: number; round: number; role: Role; kind: string; status: string; started_at: string; ended_at: string | null; output: string | null; error: string | null; active_ms: number; metadata: Record<string, unknown> | null;
  /** F-013: native session resumed, rebuilt from the recorded transcript in a new session, or the first turn. */
  continuity?: 'native_resume' | 'reconstructed' | 'new' | null }
export interface JournalEvent { seq: number; ts: string; actor: string; turnId: string | null; payload: Record<string, unknown>; redacted: number; kind: string }
