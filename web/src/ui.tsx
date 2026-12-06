import { useEffect, useRef, useState, type ReactNode } from 'react';
import { renderMarkdown } from './markdown.ts';
import { ApiError } from './api.ts';
import { RoleMark } from './icons.tsx';
import { t, tmap, fmtNum } from './i18n.ts';

export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={`md ${className ?? ''}`} dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />;
}

export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof ApiError ? `${error.message}` : error instanceof Error ? error.message : String(error);
  return <div className="notice error" role="alert">{t(msg)}</div>;
}

export function Loading({ what = 'Loading' }: { what?: string }) { return <p className="muted" role="status" aria-live="polite">{t(what)}…</p>; }
export function Empty({ children }: { children: ReactNode }) { return <p className="muted">{children}</p>; }

export const ROLE_LABEL: Record<string, string> = tmap({ analyst: 'Analyst', explorer: 'Explorer', observer: 'Observer', owner: 'You', controller: 'System', system: 'System' });
export function RoleTag({ role, provider }: { role: string; provider?: string }) {
  return <span className="row" style={{ gap: 8, display: 'inline-flex' }}><RoleMark role={role} size={24} /><strong className={`role-name role-${role}`}>{ROLE_LABEL[role] ?? role}</strong>{provider ? <small className="muted">{provider}</small> : null}</span>;
}

/** "OpenAI · gpt-6.2-sol · high" — provider and model belong to the role's configuration, never to the role itself. */
export const PROVIDER_NAME: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic' };
export const AUTH_NAME: Record<string, string> = tmap({ 'openai:subscription': 'ChatGPT subscription', 'openai:api': 'OpenAI API key', 'anthropic:subscription': 'Claude subscription', 'anthropic:api': 'Anthropic API key' });
export const agentLine = (r?: { provider: string; model: string; effort?: string; auth?: string }) => !r ? '' : [PROVIDER_NAME[r.provider] ?? r.provider, r.model || t('CLI default model'), r.effort].filter(Boolean).join(' · ') + ((r.auth ?? 'subscription') === 'api' ? ' · API' : '');

/** Async loader with error + reload. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: unknown; reload: () => void; loading: boolean } {
  const [data, setData] = useState<T>(); const [error, setError] = useState<unknown>(); const [n, setN] = useState(0); const [loading, setLoading] = useState(true);
  useEffect(() => { let live = true; setLoading(true); fn().then((d) => { if (live) { setData(d); setError(undefined); } }, (e) => { if (live) setError(e); }).finally(() => { if (live) setLoading(false); }); return () => { live = false; }; // eslint-disable-line
  }, [...deps, n]);
  return { data, error, reload: () => setN((x) => x + 1), loading };
}

/** Confirmation dialog with focus restoration. */
export function Confirm({ open, title, children, confirmLabel, danger, onConfirm, onCancel }: { open: boolean; title: string; children: ReactNode; confirmLabel: string; danger?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null); const prev = useRef<Element | null>(null);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) { prev.current = document.activeElement; d.showModal(); }
    if (!open && d.open) { d.close(); (prev.current as HTMLElement | null)?.focus?.(); }
  }, [open]);
  return <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onCancel(); }} aria-labelledby="dlg-title">
    <h2 id="dlg-title">{title}</h2>{children}
    <div className="row end"><button onClick={onCancel}>{t('Cancel')}</button><button className={danger ? 'danger' : 'primary'} onClick={onConfirm} autoFocus>{confirmLabel}</button></div>
  </dialog>;
}

export const fmtMs = (ms: number) => { const m = Math.floor(ms / 60_000); const s = Math.floor((ms % 60_000) / 1000); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min ${s} s`; };
export const fmtBytes = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${fmtNum(n / 1024, 1)} KB` : n < 1073741824 ? `${fmtNum(n / 1048576, 1)} MB` : `${fmtNum(n / 1073741824, 1)} GB`;
export const STATE_LABEL: Record<string, string> = tmap({ DRAFT: 'Draft', PREFLIGHT: 'Preflight', INITIAL: 'Independent initial analysis', REVEAL: 'Reveal', DEBATE: 'Debate', PAUSING: 'Pausing after current turn', PAUSED: 'Paused',
  INTERRUPTING: 'Interrupting', FINALIZING: 'Final synthesis', COMPLETED: 'Completed', BLOCKED: 'Blocked', FAILED: 'Failed' });
