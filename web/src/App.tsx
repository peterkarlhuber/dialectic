import { useEffect, useState, type ReactNode } from 'react';
import { get, post, del, setCsrf, type Discussion } from './api.ts';
import { usePath, match, linkProps, navigate } from './router.ts';
import { ErrorNotice, Loading } from './ui.tsx';
import { Setup } from './views/Setup.tsx';
import { Studio } from './views/Studio.tsx';
import { Configure } from './views/Configure.tsx';
import { Workspace } from './views/Workspace.tsx';
import { NotebookView } from './views/Notebook.tsx';
import { ReportView } from './views/Report.tsx';
import { Library } from './views/Library.tsx';
import { Settings } from './views/Settings.tsx';
import { StatusView } from './views/Status.tsx';

type Theme = 'light' | 'dark' | 'system';
export function applyTheme(t: Theme) { document.documentElement.dataset.theme = t; localStorage.setItem('dlx-theme', t); }

function Login({ onDone, setupRequired }: { onDone: () => void; setupRequired: boolean }) {
  const [pw, setPw] = useState(''); const [err, setErr] = useState<unknown>(); const [busy, setBusy] = useState(false);
  if (setupRequired) return <main id="main"><h1>Welcome to Levuvo Dialectic</h1>
    <div className="card"><p>No owner passphrase is set yet. On the server, run:</p><pre>npm run server -- set-password</pre>
      <p className="muted">The passphrase is read from standard input and never shown here. Then reload this page.</p></div></main>;
  return <main id="main"><h1>Sign in</h1>
    <form className="card" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(undefined);
      try { const r = await post<{ csrf: string }>('/api/session', { password: pw }); setCsrf(r.csrf); setPw(''); onDone(); } catch (x) { setErr(x); } finally { setBusy(false); } }}>
      <label htmlFor="pw">Owner passphrase</label>
      <input id="pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
      <ErrorNotice error={err} />
      <div className="row end"><button className="primary" disabled={busy || !pw}>Sign in</button></div>
    </form></main>;
}

function Nav({ open, onNavigate, onSignOut }: { open: boolean; onNavigate: () => void; onSignOut: () => void }) {
  const path = usePath();
  const [recent, setRecent] = useState<Discussion[]>([]);
  useEffect(() => { get<{ discussions: Discussion[] }>('/api/discussions').then((r) => setRecent(r.discussions.slice(0, 8)), () => {}); }, [path]);
  const L = ({ to, children }: { to: string; children: ReactNode }) => <a {...linkProps(to)} onClickCapture={onNavigate} aria-current={path === to ? 'page' : undefined}>{children}</a>;
  return <nav id="nav" className={`side ${open ? 'open' : ''}`} aria-label="Main">
    <L to="/">Studio</L><L to="/library">Library</L><L to="/setup">Setup</L><L to="/status">Status</L><L to="/settings">Settings</L>
    <h3 className="muted" style={{ fontSize: 13, marginTop: 24 }}>Recent</h3>
    <button className="link show-narrow" onClick={onSignOut} style={{ margin: '8px 10px' }}>Sign out</button>
    <div className="recent">{recent.length ? recent.map((d) => <L key={d.id} to={`/d/${d.id}`}>{d.title || 'Untitled'}</L>) : <small className="muted">No discussions yet</small>}</div>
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
  if ((m = match('/d/:id/config', path))) return <Configure id={m.id!} />;
  if ((m = match('/d/:id/notebook', path))) return <NotebookView id={m.id!} />;
  if ((m = match('/d/:id/reports/:v', path))) return <ReportView id={m.id!} version={Number(m.v)} />;
  if ((m = match('/d/:id', path))) return <Workspace id={m.id!} />;
  return <div><h1>Not found</h1><a {...linkProps('/')}>Back to Studio</a></div>;
}

/** Below 850 px the nav is an overlay; above it the menu button collapses/expands the side column (F-073). */
const narrow = () => window.innerWidth <= 850;

export function App() {
  const [state, setState] = useState<{ authenticated: boolean; setup_required: boolean } | null>(null);
  const [err, setErr] = useState<unknown>(); const [navOpen, setNavOpen] = useState(false); const [navHidden, setNavHidden] = useState(() => !!localStorage.getItem('dlx-nav-hidden'));
  const signOut = async () => { await del('/api/session').catch(() => {}); setCsrf(null); void check(); };
  const check = () => get<{ authenticated: boolean; csrf: string | null; setup_required: boolean }>('/api/session').then((s) => { setCsrf(s.csrf); setState(s); }, setErr);
  useEffect(() => { applyTheme((localStorage.getItem('dlx-theme') as Theme) ?? 'system'); void check(); }, []);
  useEffect(() => { if (state?.authenticated) get<{ preferences: { theme: Theme } }>('/api/preferences').then((p) => applyTheme(p.preferences.theme), () => {}); }, [state?.authenticated]);
  if (err) return <main><ErrorNotice error={err} /></main>;
  if (!state) return <main><Loading /></main>;
  if (!state.authenticated) return <><header className="top"><span className="brand">levuvo dialectic</span></header><Login onDone={check} setupRequired={state.setup_required} /></>;
  return <>
    <a className="skip" href="#main">Skip to content</a>
    <header className="top">
      <div className="row"><button className="menu-btn" aria-expanded={narrow() ? navOpen : !navHidden} aria-controls="nav" onClick={() => { if (narrow()) setNavOpen(!navOpen); else { localStorage.setItem('dlx-nav-hidden', navHidden ? '' : '1'); setNavHidden(!navHidden); } }}>☰<span className="sr-only">Menu</span></button>
        <a {...linkProps('/')} className="brand" style={{ color: 'inherit', textDecoration: 'none' }}>levuvo dialectic</a></div>
      <div className="row"><button onClick={() => navigate('/')} aria-label="New discussion">+<span className="hide-narrow"> New discussion</span></button>
        <button className="hide-narrow" onClick={signOut}>Sign out</button></div>
    </header>
    <div className={`shell ${navHidden ? 'navless' : ''}`}><Nav open={navOpen} onNavigate={() => setNavOpen(false)} onSignOut={signOut} /><main id="main" tabIndex={-1}><Routes /></main></div>
  </>;
}
