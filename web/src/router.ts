import { useEffect, useState } from 'react';

export function navigate(to: string, replace = false) {
  if (replace) history.replaceState(null, '', to); else history.pushState(null, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
  const h = to.split('#')[1]; if (h) setTimeout(() => document.getElementById(h)?.scrollIntoView({ block: 'start' }), 300);
}

export function usePath(): string {
  const [p, setP] = useState(location.pathname);
  useEffect(() => { const h = () => setP(location.pathname); window.addEventListener('popstate', h); return () => window.removeEventListener('popstate', h); }, []);
  return p;
}

export function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean), b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.startsWith(':')) out[a[i]!.slice(1)] = decodeURIComponent(b[i]!);
    else if (a[i] !== b[i]) return null;
  }
  return out;
}

/** Internal link that uses client-side navigation. */
export function linkProps(to: string) {
  return { href: to, onClick: (e: { preventDefault: () => void; metaKey?: boolean; ctrlKey?: boolean }) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate(to); } };
}
