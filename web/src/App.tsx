import { useEffect, useState, type ReactNode } from 'react';
import { get, post, del, patch, setCsrf, type Discussion } from './api.ts';
import { Icon, type IconName } from './icons.tsx';
import { usePath, match, linkProps, navigate } from './router.ts';
import { ErrorNotice, Loading, STATE_LABEL } from './ui.tsx';
import { Setup } from './views/Setup.tsx';
import { Studio } from './views/Studio.tsx';
import { Configure } from './views/Configure.tsx';
import { Workspace } from './views/Workspace.tsx';
import { NotebookView } from './views/Notebook.tsx';
import { ReportView } from './views/Report.tsx';
import { Library } from './views/Library.tsx';
import { Settings } from './views/Settings.tsx';
import { StatusView } from './views/Status.tsx';
import { UsageView } from './views/Usage.tsx';
import { t, isDe, getLang, chooseLang, setLang, langPending, type Lang } from './i18n.ts';

type Theme = 'light' | 'dark' | 'system';
export function applyTheme(t: Theme) { document.documentElement.dataset.theme = t; localStorage.setItem('dlx-theme', t); }
/** F-101: switch the interface language and remember it on the server (signed in) and in this browser. */
export const switchLang = (l: Lang) => chooseLang(l, (x) => patch('/api/preferences', { ui_language: x }));
/** Compact EN/DE switch: shows the other language; the full name is the accessible label. */
export function LangSwitch({ className = 'quiet', signedOut }: { className?: string; signedOut?: boolean }) {
  const other: Lang = isDe() ? 'en' : 'de';
  return <button className={className} onClick={() => signedOut ? chooseLang(other) : switchLang(other)} lang={other} aria-label={other === 'de' ? 'Deutsche Oberfläche' : 'English interface'} title={other === 'de' ? 'Deutsche Oberfläche' : 'English interface'}><Icon name="globe" />{other.toUpperCase()}</button>;
}

function Login({ onDone, setupRequired }: { onDone: () => void; setupRequired: boolean }) {
  const [pw, setPw] = useState(''); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  return <main id="main" className="auth"><div className="panel">
    <div className="row between"><span className="brand"><BrandMark />Levuvo Dialectic</span><LangSwitch signedOut /></div>
    {setupRequired ? <><h1>{t('Welcome')}</h1><p>{t('No owner passphrase is set yet. On the server, run:')}</p><pre>npm run server -- set-password</pre>
      <p className="muted">{t('The passphrase is read from standard input and never shown here. Then reload this page.')}</p></>
      : <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(undefined);
        try { const r = await post<{ csrf: string }>('/api/session', { password: pw }); setCsrf(r.csrf); setPw(''); onDone(); } catch (x) { setErr(x); } finally { setBusy(false); } }}>
        <h1>{t('Sign in')}</h1><p className="muted" style={{ marginTop: 0 }}>{t('Private research workspace for one owner.')}</p>
        <label htmlFor="pw">{t('Owner passphrase')}</label>
        <input id="pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
        <ErrorNotice error={err} />
        <button className="primary" style={{ width: '100%', marginTop: 16 }} disabled={busy || !pw}>{t('Sign in')}</button>
      </form>}
  </div></main>;
}

export const BrandMark = () => <span className="brand-mark" aria-hidden="true"><i /><i /></span>;
const DOT: Record<string, string> = { DEBATE: 'live', INITIAL: 'live', REVEAL: 'live', PREFLIGHT: 'live', FINALIZING: 'live', PAUSING: 'warn', PAUSED: 'warn', INTERRUPTING: 'warn', BLOCKED: 'fail', FAILED: 'fail', COMPLETED: 'ok' };

function Sidebar({ onNavigate, onSignOut, onCollapse, theme, onTheme }: { onNavigate: () => void; onSignOut: () => void; onCollapse: () => void; theme: Theme; onTheme: () => void }) {
  const path = usePath();
  const [recent, setRecent] = useState<Discussion[]>([]);
  useEffect(() => { get<{ discussions: Discussion[] }>('/api/discussions').then((r) => setRecent(r.discussions.slice(0, 8)), () => {}); }, [path]);
  const L = ({ to, icon, children }: { to: string; icon: IconName; children: ReactNode }) => <a {...linkProps(to)} onClickCapture={onNavigate} aria-current={path === to ? 'page' : undefined}><Icon name={icon} />{children}</a>;
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  return <nav id="nav" className="sidebar" aria-label={t('Main')}>
    <div className="side-head"><a {...linkProps('/')} onClickCapture={onNavigate} className="brand"><BrandMark />Dialectic</a>
      <button className="ghost icon-btn side-collapse" onClick={onCollapse} aria-label={t('Hide sidebar')} title={t('Hide sidebar')}><Icon name="sidebar" /></button></div>
    <button className="side-new" onClick={() => { onNavigate(); navigate('/'); }}><Icon name="plus" />{t('New discussion')}</button>
    <div className="side-nav"><L to="/" icon="studio">{t('Studio')}</L><L to="/library" icon="library">{t('Library')}</L><L to="/usage" icon="usage">{t('Usage & Costs')}</L><L to="/setup" icon="setup">{t('Setup')}</L><L to="/status" icon="status">{t('Status')}</L><L to="/settings" icon="settings">{t('Settings')}</L></div>
    <h2 className="eyebrow side-section">{t('Recent')}</h2>
    <div className="recent">{recent.length ? recent.map((d) => <a key={d.id} {...linkProps(`/d/${d.id}`)} onClickCapture={onNavigate} aria-current={path.startsWith(`/d/${d.id}`) ? 'page' : undefined} title={d.title}>
      <span className={`dot ${DOT[d.state] ?? ''}`} aria-hidden="true" /><span className="t">{d.title || t('Untitled')}</span><span className="sr-only"> ({STATE_LABEL[d.state] ?? d.state})</span></a>)
      : <small className="muted" style={{ padding: '0 10px' }}>{t('No discussions yet')}</small>}</div>
    <div className="side-foot">
      <button className="quiet" onClick={onTheme} aria-label={dark ? t('Switch to light theme') : t('Switch to dark theme')}><Icon name={dark ? 'sun' : 'moon'} />{dark ? t('Light') : t('Dark')}</button>
      <LangSwitch />
      <span className="spacer" />
      <button className="quiet" onClick={onSignOut}><Icon name="logout" />{t('Sign out')}</button></div>
  </nav>;
}

function Routes() {
  const path = usePath();
  let m;
  if (path === '/' || path === '/new') return <Studio />;
  if (path === '/setup') return <Setup />;
  if (path === '/settings') return <Settings />;
  if (path === '/library') return <Library />;
  if (path === '/status') return <StatusView />;
  if (path === '/usage') return <UsageView />;
  if ((m = match('/d/:id/config', path))) return <Configure id={m.id!} />;
  if ((m = match('/d/:id/notebook', path))) return <NotebookView id={m.id!} />;
  if ((m = match('/d/:id/reports/:v', path))) return <ReportView id={m.id!} version={Number(m.v)} />;
  if ((m = match('/d/:id', path))) return <Workspace id={m.id!} />;
  return <div><h1>{t('Not found')}</h1><a {...linkProps('/')}>{t('Back to Studio')}</a></div>;
}

/** Below 860 px the sidebar is a drawer; above it, it can be hidden (remembered) and brought back from the top bar (F-073). */
const narrow = () => window.innerWidth <= 860;

export function App() {
  const [state, setState] = useState<{ authenticated: boolean; setup_required: boolean } | null>(null);
  const [err, setErr] = useState<unknown>(); const [drawer, setDrawer] = useState(false); const [collapsed, setCollapsed] = useState(() => !!localStorage.getItem('dlx-nav-hidden'));
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem('dlx-theme') as Theme) ?? 'system');
  const [, setLangState] = useState<Lang>(getLang);
  useEffect(() => { const h = () => setLangState(getLang()); window.addEventListener('dlx-lang', h); return () => window.removeEventListener('dlx-lang', h); }, []);
  const signOut = async () => { await del('/api/session').catch(() => {}); setCsrf(null); void check(); };
  const check = () => get<{ authenticated: boolean; csrf: string | null; setup_required: boolean }>('/api/session').then((s) => { setCsrf(s.csrf); setState(s); }, setErr);
  useEffect(() => { applyTheme(theme); void check(); }, []); // eslint-disable-line
  useEffect(() => { if (state?.authenticated) get<{ preferences: { theme: Theme; ui_language?: Lang } }>('/api/preferences').then((p) => { applyTheme(p.preferences.theme); setTheme(p.preferences.theme);
    if (langPending()) switchLang(getLang()); // chosen on the sign-in page: save it now
    else if (p.preferences.ui_language && p.preferences.ui_language !== getLang()) { setLang(p.preferences.ui_language); setLangState(p.preferences.ui_language); } }, () => {}); }, [state?.authenticated]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawer(false); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  if (err) return <main><ErrorNotice error={err} /></main>;
  if (!state) return <main><Loading /></main>;
  if (!state.authenticated) return <Login onDone={check} setupRequired={state.setup_required} />;
  const toggleTheme = () => { const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches); const t: Theme = dark ? 'light' : 'dark';
    applyTheme(t); setTheme(t); void patch('/api/preferences', { theme: t }).catch(() => {}); };
  const setColl = (v: boolean) => { localStorage.setItem('dlx-nav-hidden', v ? '1' : ''); setCollapsed(v); };
  return <>
    <a className="skip" href="#main">{t('Skip to content')}</a>
    <div className={`app ${collapsed ? 'collapsed' : ''} ${drawer ? 'drawer' : ''}`}>
      <Sidebar onNavigate={() => setDrawer(false)} onSignOut={signOut} onCollapse={() => setColl(true)} theme={theme} onTheme={toggleTheme} />
      <div className="scrim" onClick={() => setDrawer(false)} aria-hidden="true" />
      <div style={{ minWidth: 0 }}>
        <header className="topbar">
          <button className="ghost icon-btn menu-btn" aria-expanded={narrow() ? drawer : !collapsed} aria-controls="nav" onClick={() => { if (narrow()) setDrawer(!drawer); else setColl(false); }}><Icon name="menu" /><span className="sr-only">{t('Menu')}</span></button>
          <a {...linkProps('/')} className="brand"><BrandMark />Dialectic</a>
          <span className="spacer" />
          <button className="ghost icon-btn" onClick={() => navigate('/')} aria-label={t('New discussion')}><Icon name="plus" /></button>
        </header>
        <main id="main" tabIndex={-1}><Routes /></main>
      </div>
    </div>
  </>;
}
