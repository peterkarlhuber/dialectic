// F-101 (AT-101): every UI text that goes through t('…'), a tmap({…}) label table, a [key, 'Label'] option list or
// <Loading what="…"> has a German entry with the same {placeholders}. Static check of the web sources, no browser needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DE } from '../web/src/i18n.de.ts';

const dir = 'web/src';
const files = [...readdirSync(dir).map((f) => join(dir, f)), ...readdirSync(join(dir, 'views')).map((f) => join(dir, 'views', f))].filter((f) => /\.tsx?$/.test(f) && !/i18n(\.de)?\.ts$/.test(f));
const unq = (s: string) => s.replace(/\\(['"\\])/g, '$1');
const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

function keysOf(src: string): string[] {
  const keys: string[] = [];
  for (const m of src.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) keys.push(unq(m[1]!));
  for (const m of src.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) keys.push(unq(m[1]!));
  for (const m of src.matchAll(/\btmap\(\{([\s\S]*?)\}\)/g)) for (const v of m[1]!.matchAll(/:\s*'((?:[^'\\]|\\.)*)'/g)) keys.push(unq(v[1]!));
  for (const m of src.matchAll(/\['[\w-]+',\s*'([A-Z](?=[^']*[a-z])(?:[^'\\]|\\.)*)'\]/g)) keys.push(unq(m[1]!)); // option lists: [key, 'Label']
  for (const m of src.matchAll(/<Loading what="([^"]+)"/g)) keys.push(m[1]!);
  return keys;
}

test('AT-101: every UI text key has a German translation with the same placeholders', () => {
  const missing: string[] = []; const badPh: string[] = []; let n = 0;
  for (const f of files) for (const k of keysOf(readFileSync(f, 'utf8'))) {
    n++;
    if (!(k in DE)) missing.push(`${f}: ${k}`);
    else if (ph(k) !== ph(DE[k]!)) badPh.push(`${k} → ${DE[k]}`);
  }
  assert.ok(n > 500, `scanner found only ${n} texts — the patterns no longer match the sources`);
  assert.deepEqual(missing, [], 'texts without a German entry');
  assert.deepEqual(badPh, [], 'German entries with different placeholders');
  for (const [k, v] of Object.entries(DE)) assert.ok(v.trim(), `empty German text for "${k}"`);
});

test('AT-101: t() falls back to English, fills placeholders, and formats per language', async () => {
  const store = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }, document: { documentElement: { lang: '' } } });
  const i = await import('../web/src/i18n.ts');
  assert.equal(i.getLang(), 'en'); assert.equal(i.t('Sign in'), 'Sign in'); assert.equal(i.t('Round {n}', { n: 3 }), 'Round 3');
  i.setLang('de');
  assert.equal(i.t('Sign in'), 'Anmelden'); assert.equal(i.t('Round {n}', { n: 3 }), 'Runde 3'); assert.equal(i.t('no such text'), 'no such text');
  assert.equal((globalThis as unknown as { document: { documentElement: { lang: string } } }).document.documentElement.lang, 'de'); assert.equal(store.get('dlx-ui-lang'), 'de');
  assert.match(i.fmtNum(1234.5, 1), /^1[.\u00a0\u202f ]234,5$/); // de-AT groups with a (narrow) space or a dot, depending on the ICU version
  assert.match(i.fmtDate('2026-12-06T12:00:00Z', { timeZone: 'UTC' }), /^6\.12\.2026$|^06\.12\.2026$/);
  const labels = i.tmap({ a: 'Paused' }); assert.equal(labels.a, 'Pausiert'); assert.equal((labels as Record<string, string>).zz, undefined);
  i.setLang('en'); assert.equal(labels.a, 'Paused'); assert.equal(i.fmtNum(1234.5, 1), '1,234.5');
});

test('live activity shows readable step names, not raw CLI event types (owner report 2026-12-06)', async () => {
  const { toolLabel } = await import('../web/src/activity.ts');
  const { setLang } = await import('../web/src/i18n.ts');
  const ev = (kind: string, data: Record<string, unknown>, provider_type = 'item.started:web_search') => ({ seq: 1, ts: '', actor: 'analyst', kind, provider_type, data });
  setLang('de');
  assert.equal(toolLabel(ev('tool_start', { tool: 'web_search', query: 'Wärmepumpe   Altbau JAZ' })), 'Websuche: Wärmepumpe Altbau JAZ');
  assert.equal(toolLabel(ev('tool_start', { tool: 'WebFetch', input: { url: 'https://example.org/a' } }, 'assistant')), 'Webseite öffnen: https://example.org/a');
  assert.equal(toolLabel(ev('tool_start', { tool: 'shell', command: 'python3 x.py' })), 'Befehl ausführen');
  assert.ok(!/item\.|assistant/.test(toolLabel(ev('tool_start', { tool: 'mcp:x/y' }))));
  assert.ok(toolLabel(ev('tool_start', { tool: 'web_search', query: 'q'.repeat(200) })).length <= 80);
  setLang('en');
  assert.equal(toolLabel(ev('tool_start', { tool: 'Bash', input: {} })), 'Run command');
});
