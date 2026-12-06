// Settings: preferences (F-017), role prompts with versions/preview/reset (F-006), status (F-071), models (F-005).
import { useState } from 'react';
import { get, put, post } from '../api.ts';
import { ErrorNotice, Loading, useLoad, ROLE_LABEL } from '../ui.tsx';
import { Checks, Defaults, Connections } from './Setup.tsx';
import { PROFILES } from './Studio.tsx';
import { t, fmtDateTime } from '../i18n.ts';

interface PromptV { role: string; version: number; text: string; sha256: string; is_default: boolean; created_at: string }

function Prompts() {
  const [role, setRole] = useState<'analyst' | 'explorer' | 'observer'>('analyst');
  const r = useLoad(() => get<{ current: PromptV; versions: Array<Omit<PromptV, 'text'>> }>(`/api/prompts/${role}`), [role]);
  const [text, setText] = useState<string | null>(null); const [preview, setPreview] = useState<string | null>(null); const [profile, setProfile] = useState('auto'); const [err, setErr] = useState<unknown>();
  if (r.error) return <ErrorNotice error={r.error} />;
  if (!r.data) return <Loading />;
  const cur = text ?? r.data.current.text;
  return <section><h2>{t('Role prompts')}</h2>
    <p className="muted">{t('The enforced policy section is always placed first and cannot be weakened by edits. Every discussion stores the prompt version and hash it used.')}</p>
    <div className="seg" role="tablist">{(['analyst', 'explorer', 'observer'] as const).map((x) => <button key={x} role="tab" aria-selected={role === x} onClick={() => { setRole(x); setText(null); setPreview(null); }}>{ROLE_LABEL[x]}</button>)}</div>
    <p><small className="muted">{t('Current: version {v}', { v: r.data.current.version })}{r.data.current.is_default ? ` (${t('default')})` : ''} · sha256 {r.data.current.sha256.slice(0, 12)}…</small></p>
    <label htmlFor="pt">{t('Editable role instructions')}</label><textarea id="pt" rows={10} value={cur} onChange={(e) => setText(e.target.value)} />
    <ErrorNotice error={err} />
    <div className="row"><select aria-label={t('Profile for preview')} style={{ width: 'auto' }} value={profile} onChange={(e) => setProfile(e.target.value)}>{PROFILES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select>
      <button onClick={() => get<{ text: string }>(`/api/prompts/${role}/preview?profile=${profile}`).then((p) => setPreview(p.text), setErr)}>{t('Preview full prompt (saved version)')}</button>
      <span style={{ flex: 1 }} />
      <button onClick={() => post(`/api/prompts/${role}/reset`).then(() => { setText(null); r.reload(); }, setErr)}>{t('Reset to default')}</button>
      <button className="primary" disabled={text === null || text === r.data.current.text} onClick={() => put(`/api/prompts/${role}`, { text: cur }).then(() => { setText(null); r.reload(); }, setErr)}>{t('Save as new version')}</button></div>
    {preview && <pre style={{ whiteSpace: 'pre-wrap' }} aria-label={t('Prompt preview')}>{preview}</pre>}
    <details><summary>{t('Version history ({n})', { n: r.data.versions.length })}</summary><ul className="plain">{r.data.versions.map((v) => <li key={v.version}>v{v.version} · {v.is_default ? t('default') : t('custom')} · {v.created_at ? fmtDateTime(v.created_at) : t('shipped')} · {v.sha256.slice(0, 12)}…</li>)}</ul></details>
  </section>;
}

function Backups() {
  const r = useLoad(() => get<{ available: boolean; backups: Array<{ name: string; created_at: string; schema_version: number; discussions: number; blobs: number }> }>('/api/backups'), []);
  const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false); const [done, setDone] = useState<string | null>(null);
  return <section><h2>{t('Backups')}</h2>
    <p className="muted">{t('A backup is a consistent snapshot of the database and all stored files with SHA-256 checksums and the schema version. It can be taken while discussions run. Your passphrase, login sessions and provider sign-ins are never included. Restore runs on the server into an empty staging folder and is verified before use (see the Backup and Restore Guide).')}</p>
    <ErrorNotice error={err ?? r.error} />
    {done && <div className="notice ok" role="status">{t('Backup {name} created.', { name: done })}</div>}
    <button className="primary" disabled={busy || r.data?.available === false} onClick={() => { setBusy(true); setErr(undefined); post<{ backup: { name: string } }>('/api/backup').then((b) => { setDone(b.backup.name); r.reload(); }, setErr).finally(() => setBusy(false)); }}>{t('Create backup now')}</button>
    {r.data?.available === false && <p className="muted">{t('Backups are not configured on this server.')}</p>}
    {r.data && r.data.backups.length > 0 && <ul className="plain">{r.data.backups.map((b) => <li key={b.name}><code>{b.name}</code> <small className="muted">· {fmtDateTime(b.created_at)} · {t('schema v{v}', { v: b.schema_version })} · {t('{n} discussion(s)', { n: b.discussions })} · {t('{n} file(s)', { n: b.blobs })}</small></li>)}</ul>}
  </section>;
}

export function Settings() {
  return <div><div className="page-head"><div><div className="eyebrow">{t('Settings')}</div><h1>{t('Settings')}</h1></div></div>
    <Connections /><Defaults /><Prompts /><Checks /><Backups />
    <section><h2>{t('Privacy')}</h2><p className="muted">{t('No telemetry. Subscription sign-ins stay in the official CLIs\' own storage on the server; API keys stay in their own server-side credential volumes. This app never shows a stored key again. Inputs you attach are sent only to the providers your agents use.')}</p></section>
  </div>;
}
