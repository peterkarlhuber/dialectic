// Screenshot gallery (docs/screenshots): REAL browser screenshots of the running app with the TEST-ONLY FakeRunner and
// realistic sample data (server/test/demo-data.ts). No provider is called. Every image carries a visible
// "Sample data · FakeRunner" label. Usage: node ui-test/gallery.ts <outDir> [--variants desktop-light,mobile-dark]
//   npm run screenshots   → docs/screenshots (all 4 variants)
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startUiServer } from '../server/test/ui-server.ts';
import { demoScript } from '../server/test/demo-data.ts';
import { createWithBrief } from '../server/src/brief.ts';
import { draftConfig, saveConfig, type SessionConfig } from '../server/src/config.ts';
import { startGate } from '../server/src/app.ts';
import { transition, getDiscussion } from '../server/src/state.ts';
import { setFavorite, setTags, createBranch, setArchived } from '../server/src/library.ts';
import { enqueue } from '../server/src/interventions.ts';
import { patchPreferences } from '../server/src/preferences.ts';
import { latestNotebook } from '../server/src/observer.ts';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
let chromium: Any;
try { chromium = require('playwright').chromium; } catch { chromium = require('/opt/node-tools/node_modules/playwright').chromium; }

const out = process.argv[2] ?? 'docs/screenshots';
const vArg = process.argv.indexOf('--variants');
const ALL = ['desktop-light', 'desktop-dark', 'mobile-light', 'mobile-dark'] as const;
type Variant = typeof ALL[number];
const variants = (vArg > 0 ? process.argv[vArg + 1]!.split(',') : [...ALL]) as Variant[];
// F-101: `--lang de` photographs the German interface (npm run screenshots:de → docs/screenshots/de).
const lang = process.argv.includes('--lang') && process.argv[process.argv.indexOf('--lang') + 1] === 'de' ? 'de' : 'en';
const L = (en: string, de: string) => lang === 'de' ? de : en;
mkdirSync(out, { recursive: true });
export const shots: Array<{ file: string; station: string; caption: string; variant: Variant }> = [];

const LABEL = `(() => { const add = () => { if (document.getElementById('dlx-sample-label')) return; const d = document.createElement('div'); d.id = 'dlx-sample-label';
  d.textContent = 'Sample data · FakeRunner (no real provider)'; d.setAttribute('aria-hidden', 'true');
  d.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:99999;font:600 11px/1.2 system-ui,sans-serif;padding:4px 8px;border-radius:6px;background:rgba(120,53,15,.92);color:#fff;pointer-events:none';
  document.body.appendChild(d); }; if (document.body) add(); else document.addEventListener('DOMContentLoaded', add); })()`;

const ROLE_MODELS = { analyst: { provider: 'openai', auth: 'subscription', model: 'gpt-6.2-sol', effort: 'high' }, explorer: { provider: 'anthropic', auth: 'subscription', model: 'opus', effort: 'high' },
  observer: { provider: 'anthropic', auth: 'subscription', model: 'sonnet', effort: 'medium', final_effort: 'high' } };

async function main() {
  const srv = await startUiServer(0, 0, { script: demoScript({ agentDelayMs: 40, observerDelayMs: 40 }) });
  const { db, controller: c, store } = srv;
  patchPreferences(db, { roles: ROLE_MODELS, ui_language: lang } as Any);
  // Sample: API keys are "stored" (only the 4-character hints exist in the database; no key anywhere).
  db.prepare("INSERT INTO preferences (key, json) VALUES ('connections', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json").run(JSON.stringify({ 'anthropic:api': { hint: '…x7Qa', configured_at: new Date().toISOString() },
    'openai:api': { hint: '…k2Pz', configured_at: new Date().toISOString() } }));
  const runner = srv.runner as Any;

  const make = (prompt: string, o: { profile?: string; objective?: string; title?: string; cfg?: (c: SessionConfig) => void }) => {
    const d = createWithBrief(db, store, { prompt, profile: o.profile ?? 'mathematics', language: 'de', objective: o.objective, title: o.title }, [], 'owner');
    const cfg = draftConfig(db, 'balanced', o.profile ?? 'mathematics'); cfg.observer_interval = 1; cfg.final_review = true; cfg.max_rounds = 3; cfg.mode = 'fixed'; o.cfg?.(cfg);
    saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'balanced' });
    return d.id;
  };
  const run = async (id: string) => { startGate(db, id); transition(db, id, 'start', { actor: 'owner' }); c.kick(id); await c.settled(); };

  // Library content: one completed reviewed discussion (the main example), a branch, drafts and an archived one.
  const MAIN_PROMPT = 'Warum liefert n² + n + 41 für n = 0 bis 39 nur Primzahlen – und gibt es ein Polynom, das ausschließlich Primzahlen liefert?';
  // Usage & Costs sample (rc.3): an earlier discussion three days ago with the Analyst on the OpenAI API key (estimated cost),
  // then the main discussion with the Explorer on the Anthropic API key (cost reported by Claude Code) — FakeRunner usage in CLI shape.
  const early = make('Welche Annahmen stecken in der Aussage „Benchmarks messen Intelligenz"? Prüfe kritisch.', { profile: 'critical_review', title: 'Was messen KI-Benchmarks wirklich?',
    cfg: (c) => { Object.assign(c.roles.analyst, { provider: 'openai', auth: 'api', model: 'gpt-6.2-sol', effort: 'high' }); c.final_review = false; c.max_rounds = 2; } });
  await run(early);
  for (const t of ['turn', 'usage_record']) db.prepare(`UPDATE ${t} SET started_at = strftime('%Y-%m-%dT%H:%M:%fZ', started_at, '-3 days'), ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', ended_at, '-3 days') WHERE discussion_id = ?`).run(early);
  const d1 = make(MAIN_PROMPT, { objective: 'Beweis oder Widerlegung, mit Erklärung der Primkette', title: 'Primzahlen aus n² + n + 41',
    cfg: (c) => { Object.assign(c.roles.explorer, { auth: 'api' }); } });
  await run(d1);
  setFavorite(db, d1, true); setTags(db, d1, ['Zahlentheorie', 'Beweis']);
  setTags(db, early, ['Methodik']); setArchived(db, early, true, getDiscussion(db, early).version);
  make('Entwirf drei unkonventionelle Experimente, um die Wirkung von Pausen auf kreatives Problemlösen zu testen.', { profile: 'creativity', title: 'Pausen und kreatives Problemlösen' });
  const draft = make('Lässt sich das Collatz-Problem für Startwerte der Form 2^k − 1 vereinfachen?', { title: 'Collatz für Mersenne-Startwerte' });
  const k = latestNotebook(db, d1).items.find((i) => i.type === 'next_step')?.id ?? 'K1';
  const br = createBranch(db, store, d1, { origin: { type: 'item', id: k }, context: 'relevant', title: 'Längere Primketten bei Polynomen höheren Grades', prompt: 'Gibt es Polynome höheren Grades mit noch längeren Primketten als n² + n + 41?' }).discussion.id;
  setTags(db, br, ['Zahlentheorie']);

  // Live discussion for the in-progress moments (slow fake turns so the states can be photographed).
  runner.script = demoScript({ agentDelayMs: 7000, observerDelayMs: 12_000 });

  const browser = await chromium.launch();
  const pages = new Map<Variant, Any>();
  for (const v of variants) {
    const mobile = v.startsWith('mobile');
    const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile,
      colorScheme: v.endsWith('dark') ? 'dark' : 'light', reducedMotion: 'reduce', locale: 'de-AT', timezoneId: 'Europe/Vienna' });
    await ctx.addInitScript(LABEL);
    await ctx.addInitScript(`localStorage.setItem('dlx-ui-lang', '${lang}')`);
    pages.set(v, await ctx.newPage());
  }
  const all = async (f: (p: Any, v: Variant) => Promise<void>) => { await Promise.all([...pages].map(([v, p]) => f(p, v))); };
  const shot = async (station: string, name: string, caption: string, prep?: (p: Any, v: Variant) => Promise<void>) => {
    await all(async (p, v) => {
      if (prep) await prep(p, v);
      await p.waitForTimeout(350);
      const file = `${station.toLowerCase()}-${name}-${v}.jpg`;
      await p.screenshot({ path: join(out, file), type: 'jpeg', quality: 86 });
      shots.push({ file, station, caption, variant: v });
    });
  };
  const go = (path: string, wait?: string) => async (p: Any) => { await p.goto(srv.url + path); if (wait) await p.waitForSelector(wait, { timeout: 20_000 }); };

  await shot('UJ-01', 'sign-in', 'Sign-in (private, single owner)', go('/', '#pw'));
  await all(async (p) => { await p.fill('#pw', 'ui test passphrase 123'); await p.press('#pw', 'Enter'); await p.waitForSelector('#prompt'); });
  await shot('UJ-01', 'shell', 'Application shell with navigation and recent discussions', go('/library', 'main'));
  await shot('UJ-02', 'setup', 'Smart Setup', go('/setup', 'main'));
  await shot('UJ-03', 'studio', 'Discovery Studio with a typed question', async (p) => { await go('/', '#prompt')(p); await p.fill('#prompt', MAIN_PROMPT); });
  await shot('UJ-04', 'brief', 'Discussion brief: original prompt, objective and direction', async (p) => { await go(`/d/${d1}`, 'main')(p); const b = p.locator(`button[role="tab"]:has-text("${L('Direction', 'Richtung')}"), summary:has-text("${L(`Direction', 'Richtung`)}"), button:has-text("${L('Direction', 'Richtung')}")`).first(); if (await b.count()) await b.click().catch(() => {}); });
  await shot('UJ-05', 'configuration', 'Agent and session configuration (draft)', go(`/d/${draft}/config`, 'main'));
  await shot('UJ-05', 'agents-swapped', 'Swap Analyst ↔ Explorer: the Analyst now uses Anthropic, the Explorer OpenAI', async (p) => {
    await go(`/d/${draft}/config`, 'section.agent')(p); await p.click(`button:has-text("${L('Swap Analyst', 'Analyst ↔ Explorer tauschen')}")`); await p.locator('.agents').scrollIntoViewIfNeeded(); });
  await shot('UJ-05', 'mixed-auth', 'Mixed sign-in: Explorer on the Anthropic API key (billed per use, shown before start), others on subscriptions', async (p) => {
    await go(`/d/${draft}/config`, 'section.agent')(p); await p.click(`section.agent.explorer button:has-text("${L('API key', 'API-Schlüssel')}")`);
    await p.locator(`[aria-label="${L('Billing', 'Abrechnung')}"]`).scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, 120)); });
  await shot('UJ-02', 'connections', 'Provider connections: subscription and API-key paths per provider (key shown only as a hint)', async (p) => { await go('/settings', '#connections')(p); await p.locator('#connections').scrollIntoViewIfNeeded(); });
  await shot('UJ-07', 'workspace', 'Research workspace: debate stream after the reveal', async (p) => { await go(`/d/${d1}`, 'article.msg')(p); await p.locator('article.msg').nth(2).scrollIntoViewIfNeeded(); });
  await shot('UJ-07', 'files', 'Files published by the agents (versioned)', async (p) => { await go(`/d/${d1}`, 'article.msg')(p); await p.click(`button[role="tab"]:has-text("${L('Files', 'Dateien')}")`); await p.waitForTimeout(300); });
  await shot('UJ-08', 'notebook', 'Living Knowledge Notebook', go(`/d/${d1}/notebook`, 'main h2'));
  await shot('UJ-10', 'report', 'Reviewed final report', go(`/d/${d1}/reports/2`, 'main h1, main h2'));
  await shot('UJ-11', 'library', 'Connected Discovery Library', go('/library', 'main'));
  await shot('UJ-11', 'map', 'Discovery map: branches and their parents', async (p) => { await go('/library', 'main')(p); await p.click(`button[role="tab"]:has-text("${L('Map', 'Karte')}")`); await p.waitForTimeout(300); });
  // rc.3 Usage & Costs
  const allTime = async (p: Any) => { await go('/usage', 'h1')(p); await p.click(`[role="radio"]:has-text("${L('All time', 'Gesamt')}")`); await p.waitForSelector('.tile'); await p.waitForTimeout(300); };
  await shot('Usage', 'overview', 'Usage & Costs: API cost, calls, tokens, discussions and active time; tokens per day', allTime);
  await shot('Usage', 'breakdown', 'Breakdown by model and subscription vs API', async (p) => { await allTime(p); await p.click(`[role="tab"]:has-text("${L('Model', 'Modell')}")`); await p.locator('#bd-title').scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -80)); });
  await shot('Usage', 'call-log', 'Call log with reported, estimated and subscription calls; CSV export', async (p) => { await allTime(p); await p.locator('#led-title').scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -60)); });
  await shot('Usage', 'discussion', 'Usage summary of a discussion (quiet, collapsed by default; opened here)', async (p) => {
    await go(`/d/${d1}`, 'details.usage-line')(p); await p.click('details.usage-line > summary'); await p.locator('details.usage-line').scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -120)); });
  await shot('Usage', 'report', 'Usage of a final report version (only calls up to that version)', async (p) => {
    await go(`/d/${d1}/reports/2`, 'details.usage-line')(p); await p.click('details.usage-line > summary'); await p.locator('details.usage-line').scrollIntoViewIfNeeded(); await p.evaluate(() => window.scrollBy(0, -160)); });
  await shot('UJ-11', 'branch', 'Branch with a previewed, frozen context', async (p) => {
    await go(`/d/${d1}/notebook`, 'main h2')(p); await p.locator(`button:has-text("${L('Branch from this', 'Davon abzweigen')}")`).first().click();
    await p.click(`dialog[open] button:has-text("${L('Preview context', 'Kontext anzeigen')}")`); await p.waitForSelector(`dialog[open] [aria-label="${L('Context preview', 'Kontextvorschau')}"]`);
  });

  // Live moments: start the branch discussion and photograph its states.
  const live = br;
  const cfgLive = draftConfig(db, 'balanced', 'mathematics'); cfgLive.observer_interval = 1; cfgLive.final_review = true; cfgLive.max_rounds = 4; cfgLive.mode = 'fixed';
  // Both debaters on Anthropic with different models and sign-in methods; Observer on OpenAI (all combinations are allowed).
  Object.assign(cfgLive.roles.analyst, { provider: 'anthropic', auth: 'subscription', model: 'opus', effort: 'high' });
  Object.assign(cfgLive.roles.explorer, { provider: 'anthropic', auth: 'api', model: 'sonnet', effort: 'high' });
  Object.assign(cfgLive.roles.observer, { provider: 'openai', auth: 'subscription', model: 'gpt-6.1-terra', effort: 'medium', final_effort: 'high' });
  saveConfig(db, live, cfgLive, { actor: 'owner', preset: 'balanced' });
  startGate(db, live); transition(db, live, 'start', { actor: 'owner' }); c.kick(live);
  await all(go(`/d/${live}`, 'main'));
  await new Promise((r) => setTimeout(r, 2000));
  await shot('UJ-06', 'initial', 'Independent initial analysis (positions hidden until both are committed)', async (p) => { await p.locator('.pair').scrollIntoViewIfNeeded().catch(() => {}); });
  // Wait until the Observer runs in the background while a debate turn runs at the same time.
  const deadline = Date.now() + 60_000;
  for (;;) {
    const obs = db.prepare("SELECT 1 FROM job WHERE discussion_id = ? AND kind = 'notebook_refresh' AND state = 'running'").get(live);
    const deb = db.prepare("SELECT 1 FROM turn WHERE discussion_id = ? AND role IN ('analyst','explorer') AND status = 'running'").get(live);
    if (obs && deb) break;
    if (Date.now() > deadline) throw new Error('observer never ran in parallel');
    await new Promise((r) => setTimeout(r, 200));
  }
  await new Promise((r) => setTimeout(r, 1500));
  await shot('UJ-08', 'observer-parallel', 'Observer updates the notebook in the background while the debate continues (F-031)', async (p, v) => { if (v.startsWith('mobile')) await p.click(`button[role="tab"]:has-text("${L('Notebook', 'Notizbuch')}")`).catch(() => {}); });
  // Pause, then queue an owner instruction for the Analyst.
  transition(db, live, 'pause', { actor: 'owner' }); c.kick(live);
  await new Promise((r) => setTimeout(r, 13_000));
  enqueue(db, { discussionId: live, target: 'analyst', text: 'Bitte prüfe zuerst das Polynom von Dress–Landreau mit 57 Primwerten und nenne die Quelle.', idempotencyKey: 'gallery-iv-0001', actor: 'owner' });
  await shot('UJ-09', 'intervention', 'Paused discussion with a queued instruction to the Analyst', async (p) => {
    await go(`/d/${live}`, 'main')(p); await p.click(`button[role="tab"]:has-text("${L('Discussion', 'Diskussion')}")`).catch(() => {});
    const ta = p.locator('form textarea').last(); if (await ta.count()) { await ta.fill('Explorer: Welche Rolle spielt die Diskriminante bei längeren Ketten?'); await ta.scrollIntoViewIfNeeded(); }
  });
  await shot('UJ-07', 'long-discussion', 'Long discussion while scrolling: tab bar with controls and the composer stay reachable (mobile)', async (p) => {
    await go(`/d/${live}`, 'article.msg')(p); await p.click(`button[role="tab"]:has-text("${L('Discussion', 'Diskussion')}")`).catch(() => {}); await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight * 0.45)); });
  await browser.close();
  transition(db, live, 'end', { actor: 'owner' }); c.kick(live);
  await c.settled().catch(() => {});
  await srv.app.close();
  writeFileSync(join(out, 'shots.json'), JSON.stringify(shots, null, 1));
  process.stdout.write(`${shots.length} screenshots → ${out}\n`);
}

await main();
process.exit(0);
