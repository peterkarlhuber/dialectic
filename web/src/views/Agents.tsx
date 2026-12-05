// Agent cards (UJ-05, Part B of the 2026-12-05 owner decision): each ROLE independently picks provider (OpenAI or
// Anthropic), sign-in method (subscription or API key), model and effort. Values go unchanged to the official CLI.
// API billing is always shown before start; there is never an automatic switch between subscription and API.
import { get } from '../api.ts';
import type { Provider, Auth } from '../api.ts';
import { useLoad, AUTH_NAME, PROVIDER_NAME, ROLE_LABEL } from '../ui.tsx';
import { linkProps } from '../router.ts';
import { Icon, RoleMark } from '../icons.tsx';

export type AgentRole = 'analyst' | 'explorer' | 'observer';
export interface AgentValue { provider: Provider; auth?: Auth; model: string; effort: string; final_effort?: string }
export interface Connection { path: string; provider: Provider; method: Auth; label: string; state: 'connected' | 'not_connected' | 'unknown'; detail: string; action: string | null;
  key_hint: string | null; configured_at: string | null; billing: string; used_by: string[]; checked_at: string | null }
interface Models { efforts: Record<Provider, string[]>; suggestions: Record<Provider, string[]> }

const ROLE_BLURB: Record<AgentRole, string> = { analyst: 'Rigorous, checks every step', explorer: 'Creative, opens new directions', observer: 'Notebook and final report' };

export function useAgentMeta() {
  const models = useLoad(() => get<Models>('/api/models'), []);
  const conns = useLoad(() => get<{ connections: Connection[] }>('/api/connections'), []);
  return { models: models.data, connections: conns.data?.connections ?? [], reloadConnections: conns.reload };
}

export function AgentCard({ role, value, onChange, meta, allowDefault }: { role: AgentRole; value: AgentValue; onChange: (v: AgentValue) => void;
  meta: ReturnType<typeof useAgentMeta>; allowDefault?: boolean }) {
  const auth = value.auth ?? 'subscription';
  const efforts = meta.models?.efforts[value.provider] ?? [];
  const path = `${value.provider}:${auth}`;
  const conn = meta.connections.find((c) => c.path === path);
  const pickEffort = (p: Provider, cur: string) => allowDefault ? '' : (meta.models?.efforts[p] ?? []).includes(cur) ? cur : (meta.models?.efforts[p] ?? []).includes('high') ? 'high' : (meta.models?.efforts[p]?.[0] ?? cur);
  const setProvider = (p: Provider) => p !== value.provider && onChange({ ...value, provider: p, model: '', effort: pickEffort(p, value.effort), ...(value.final_effort !== undefined ? { final_effort: pickEffort(p, value.final_effort) } : {}) });
  const id = `${role}-agent`;
  return <section className={`agent ${role}`} aria-labelledby={`${id}-h`}>
    <div className="agent-head"><RoleMark role={role} size={34} /><div><h3 id={`${id}-h`} className={`role-name role-${role}`} style={{ margin: 0 }}>{ROLE_LABEL[role]}</h3><small className="muted">{ROLE_BLURB[role]}</small></div></div>
    <label id={`${id}-p`}>Provider</label>
    <div className="seg" role="group" aria-labelledby={`${id}-p`}>{(['openai', 'anthropic'] as const).map((p) => <button type="button" key={p} aria-pressed={value.provider === p} onClick={() => setProvider(p)}>{PROVIDER_NAME[p]}</button>)}</div>
    <label id={`${id}-a`}>Sign-in</label>
    <div className="seg" role="group" aria-labelledby={`${id}-a`}>{(['subscription', 'api'] as const).map((a) => <button type="button" key={a} aria-pressed={auth === a} onClick={() => onChange({ ...value, auth: a })}>{a === 'subscription' ? 'Subscription' : 'API key'}</button>)}</div>
    <label htmlFor={`${id}-m`}>Model</label>
    <input id={`${id}-m`} list={`${id}-ml`} value={value.model} onChange={(e) => onChange({ ...value, model: e.target.value.trim() })} placeholder={allowDefault ? 'CLI default' : 'official model id'} autoComplete="off" spellCheck={false} />
    <datalist id={`${id}-ml`}>{(meta.models?.suggestions[value.provider] ?? []).map((m) => <option key={m} value={m} />)}</datalist>
    <div className={role === 'observer' ? 'grid2' : ''}>
      <div><label htmlFor={`${id}-e`}>Effort</label>
        <select id={`${id}-e`} value={value.effort} onChange={(e) => onChange({ ...value, effort: e.target.value })}>{allowDefault && <option value="">preset default</option>}{efforts.map((m) => <option key={m}>{m}</option>)}</select></div>
      {role === 'observer' && value.final_effort !== undefined && <div><label htmlFor={`${id}-fe`}>Report effort</label>
        <select id={`${id}-fe`} value={value.final_effort} onChange={(e) => onChange({ ...value, final_effort: e.target.value })}>{allowDefault && <option value="">preset default</option>}{efforts.map((m) => <option key={m}>{m}</option>)}</select></div>}
    </div>
    <div className={`bill ${auth === 'api' ? 'api' : ''}`}>
      <Icon name={auth === 'api' ? 'key' : 'check'} size={15} />
      <span>{auth === 'api' ? <><strong>Billed per use</strong> to your {PROVIDER_NAME[value.provider]} API account. </> : <>Uses your {AUTH_NAME[path]} (usage limits apply). </>}
        {conn && (conn.state === 'connected' ? <span className="muted">{auth === 'api' ? `Key ${conn.key_hint ?? 'stored'} ready.` : 'Signed in.'}</span>
          : <span>{auth === 'api' && !conn.key_hint ? <>No key stored — <a {...linkProps('/settings#connections')}>add it</a>.</> : <>Not verified — <a {...linkProps('/setup')}>check setup</a>.</>}</span>)}</span>
    </div>
  </section>;
}

/** Billing summary shown before start: which roles use which sign-in path. */
export function BillingSummary({ roles }: { roles: Record<AgentRole, AgentValue> }) {
  const by = new Map<string, AgentRole[]>();
  for (const r of ['analyst', 'explorer', 'observer'] as const) { const k = `${roles[r].provider}:${roles[r].auth ?? 'subscription'}`; by.set(k, [...(by.get(k) ?? []), r]); }
  const api = [...by].filter(([k]) => k.endsWith(':api'));
  return <div className={api.length ? 'notice warn' : 'notice'} role="note" aria-label="Billing">
    {[...by].map(([k, rs]) => <div key={k}><strong>{AUTH_NAME[k]}</strong>: {rs.map((r) => ROLE_LABEL[r]).join(', ')}{k.endsWith(':api') ? ' — billed per use by ' + PROVIDER_NAME[k.split(':')[0]!] : ' — included in the subscription'}</div>)}
    <small className="muted">Dialectic never switches between subscription and API billing and never retries a paid call automatically.</small>
  </div>;
}
