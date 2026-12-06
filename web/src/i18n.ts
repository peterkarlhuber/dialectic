// UI language (F-101): English (default) or German. Only the interface is translated; the discussion and report
// language (F-004) is chosen separately and is never derived from this setting.
// Keys are the English texts themselves, so English needs no table and a missing German entry falls back to English
// (ui-test/i18n.test.ts fails the build if a literal t('…') key has no German entry). Placeholders: {name}.
import { DE } from './i18n.de.ts';

export type Lang = 'en' | 'de';
export const LANGS: Array<[Lang, string]> = [['en', 'English'], ['de', 'Deutsch']];
const KEY = 'dlx-ui-lang';

let lang: Lang = readStored();
function readStored(): Lang { try { return localStorage.getItem(KEY) === 'de' ? 'de' : 'en'; } catch { return 'en'; } }

export const getLang = (): Lang => lang;
export const isDe = (): boolean => lang === 'de';
/** Sets the module language, the document language (screen readers, hyphenation) and the local copy. */
export function setLang(l: Lang) {
  lang = l === 'de' ? 'de' : 'en';
  document.documentElement.lang = lang;
  try { localStorage.setItem(KEY, lang); } catch { /* storage unavailable: session only */ }
}
if (typeof document !== 'undefined') document.documentElement.lang = lang;

/** Translate an English UI text; {name} placeholders are filled from vars. */
export function t(en: string, vars?: Record<string, string | number>): string {
  const s = lang === 'de' ? DE[en] ?? en : en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => k in vars ? String(vars[k]) : m) : s;
}

// ---- locale-aware formatting (German: 1.234,5 · 06.12.2026, 05:22)
export const locale = (): string => lang === 'de' ? 'de-AT' : 'en-US';
export const fmtNum = (n: number, digits?: number) => n.toLocaleString(locale(), digits === undefined ? undefined : { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const fmtDateTime = (iso: string | number | Date, o?: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString(locale(), o);
export const fmtDate = (iso: string | number | Date, o?: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleDateString(locale(), o);

/** A fixed label table whose values are English UI texts: reading a value returns its translation. */
export function tmap<T extends Record<string, string>>(o: T): T {
  return new Proxy(o, { get: (x, k) => typeof k === 'string' && Object.hasOwn(x, k) ? t(x[k]!) : undefined });
}

/** Owner choice from the switcher: applies at once (every view re-renders) and is saved with the preferences. A choice
 *  that could not be saved yet (sign-in page, offline) is marked pending and wins over the stored preference later. */
const PENDING = 'dlx-ui-lang-pending';
export function chooseLang(l: Lang, save?: (l: Lang) => Promise<unknown>) {
  setLang(l); window.dispatchEvent(new Event('dlx-lang'));
  const mark = (v: boolean) => { try { if (v) localStorage.setItem(PENDING, '1'); else localStorage.removeItem(PENDING); } catch { /* ignore */ } };
  if (save) save(l).then(() => mark(false), () => mark(true)); else mark(true);
}
export const langPending = (): boolean => { try { return localStorage.getItem(PENDING) === '1'; } catch { return false; } };
