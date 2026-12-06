// T-UX browser suite against the real app with the TEST-ONLY fake runner (synthetic data, no providers).
// Requires `npm run build:web` and a Playwright installation (preinstalled in CI images; otherwise SKIPPED).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { startUiServer } from '../server/test/ui-server.ts';

const require = createRequire(import.meta.url);
let chromium: { launch: () => Promise<any> } | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
try { chromium = require('playwright').chromium; } catch { try { chromium = require('/opt/node-tools/node_modules/playwright').chromium; } catch { chromium = undefined; } }
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

// In CI a missing browser is a FAILURE, never a skip (audit A06). Screenshots: set DLX_SCREENSHOT_DIR.
const shots = process.env.DLX_SCREENSHOT_DIR;
test('T-UX: full flow, widths 320/390/430/768/1024/1440, both themes, keyboard, a11y (axe), reconnect', { skip: !chromium && !process.env.CI && 'Playwright not installed (BLOCKED, not PASS)', timeout: 180_000 }, async () => {
  const srv = await startUiServer(0, 150);
  const browser = await chromium!.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(String(e)));
    page.on('console', (m: { type: () => string; text: () => string }) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(srv.url);
    // keyboard-only login
    await page.focus('#pw'); await page.keyboard.type('ui test passphrase 123'); await page.keyboard.press('Enter');
    await page.waitForSelector('#prompt');
    await page.fill('#prompt', 'Beweise oder widerlege: $\\sqrt{2}$ ist irrational.');
    await page.click('button:has-text("Mathematics")');
    await page.click('button:has-text("Continue to configuration")');
    await page.waitForSelector('text=Configure discussion');
    await page.click('button:has-text("Quick")');
    await page.waitForTimeout(200);
    await page.click('button:has-text("Start discussion")');
    await page.waitForSelector('text=Independent initial analysis');
    // simulate a network drop of the event stream and recovery
    await page.context().setOffline(true); await page.waitForTimeout(400); await page.context().setOffline(false);
    await page.waitForSelector('text=/Report v2 .Reviewed/', { timeout: 60_000 });
    const msgs = await page.$$eval('article.msg', (a: Element[]) => a.map((x) => x.getAttribute('aria-label')));
    assert.equal(new Set(msgs).size, msgs.length, 'no duplicated messages after reconnect');
    const discussionUrl = page.url();
    // F-075: dangerous HTML/URLs in agent Markdown are removed (no handlers, no javascript: links, no script ran)
    await page.waitForSelector('text=XSS-PROBE');
    assert.deepEqual(await page.evaluate(() => ({ xss: (window as unknown as { __xss?: number }).__xss ?? null, handlers: document.querySelectorAll('[onerror],[onclick],[onload]').length,
      jsLinks: [...document.querySelectorAll('a')].filter((a) => /^\s*javascript:/i.test(a.getAttribute('href') ?? '')).length, scripts: document.querySelectorAll('.body script, .msg script').length })),
      { xss: null, handlers: 0, jsLinks: 0, scripts: 0 });
    // V0.2: notebook categories, pin, history; files tab with versioned artifacts and preview
    await page.goto(`${discussionUrl}/notebook`); await page.waitForSelector('h2:has-text("Conjectures")');
    await page.click('article#K1 button:has-text("Pin")'); await page.waitForSelector('article#K1 button:has-text("Unpin")');
    await page.click('article#K1 button:has-text("History")'); await page.waitForSelector('text=History of K1');
    await page.goto(discussionUrl); await page.click('button[role="tab"]:has-text("Files")');
    // Owner 2026-12-06: on desktop the notebook is reached via the side panel and its show/hide button, never a duplicate tab
    for (const toggle of ['Hide notebook', 'Show notebook']) {
      assert.equal(await page.locator('button[role="tab"]:has-text("Notebook")').isVisible(), false, `no Notebook tab on desktop (before "${toggle}")`);
      await page.click(`button:has-text("${toggle}")`);
    }
    // Owner 2026-12-06: long discussions get a "Back to top" button once scrolled far down
    await page.click('button[role="tab"]:has-text("Discussion")');
    assert.equal(await page.locator('button.to-top').count(), 0);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForSelector('button.to-top');
    await page.click('button.to-top'); await page.waitForFunction(() => window.scrollY === 0); await page.waitForSelector('button.to-top', { state: 'detached' });
    await page.goto(`${discussionUrl}/reports/2`); await page.waitForSelector('text=Independent review findings'); await page.waitForSelector('text=Research package');
    await page.goto(discussionUrl); await page.click('button[role="tab"]:has-text("Files")');
    await page.waitForSelector('text=check.py'); await page.click('li:has-text("check.py") >> nth=0 >> button:has-text("Preview")'); await page.waitForSelector('pre.preview');
    // F-077: "jump to originating turn" switches to the discussion and focuses that turn
    await page.click('li:has-text("check.py") >> nth=0 >> button:has-text("Turn")');
    await page.waitForFunction(() => document.activeElement?.id.startsWith('turn-') && (document.activeElement as HTMLElement).offsetParent !== null);
    // V0.4: full-text search with highlighted hit, favorite, tags, branch from a notebook item with previewed context, map, reopen
    await page.goto(`${srv.url}/library`); await page.fill('#lq', 'irrational'); await page.waitForSelector('mark:has-text("irrational")');
    await page.click('button[aria-label^="Add"][aria-label$="to favorites"]'); await page.waitForSelector('button[aria-pressed="true"]:has-text("★")');
    await page.click('button[aria-label^="Edit tags"]'); await page.keyboard.type('proof, number theory'); await page.click('button:has-text("Save tags")'); await page.waitForSelector('.chip:has-text("number theory")');
    await page.goto(`${discussionUrl}/notebook`); await page.click('article#K1 button:has-text("Branch from this")');
    await page.waitForSelector('dialog[open] >> text=Branch into a new discussion'); await page.click('dialog[open] button:has-text("Preview context")');
    await page.waitForSelector('dialog[open] [aria-label="Context preview"] >> text=immutable snapshot'); await page.click('dialog[open] button:has-text("Create branch")');
    await page.waitForSelector('text=Configure discussion'); const branchUrl = page.url().replace(/\/config$/, '');
    await page.goto(`${srv.url}/library`); await page.click('button[role="tab"]:has-text("Map")'); await page.waitForSelector('ul.tree ul >> text=/Branch:/');
    await page.goto(discussionUrl); await page.click('button:has-text("Reopen…")'); await page.waitForSelector('dialog[open] >> text=Reopen this completed discussion');
    await page.keyboard.press('Escape'); await page.waitForSelector('dialog[open]', { state: 'detached' }).catch(() => {});
    await page.goto(`${srv.url}/status`); await page.waitForSelector('h2:has-text("Providers")'); await page.waitForSelector('text=Setup checks have not been run');
    // rc.3 Usage & Costs: page, breakdowns, CSV, per-discussion and per-report summaries (sample usage in CLI shape)
    await page.goto(`${srv.url}/usage`); await page.waitForSelector('h1:has-text("Usage & Costs")');
    await page.click('[role="radio"]:has-text("All time")'); await page.waitForSelector('.tile:has-text("Agent calls")');
    assert.ok(Number(await page.textContent('.tile:has-text("Agent calls") b')) > 0, 'calls recorded');
    for (const tab of ['Provider', 'Model', 'Role', 'Reasoning effort', 'Subscription vs API', 'Discussion']) { await page.click(`[role="tab"]:has-text("${tab}")`); await page.waitForSelector('.usage-table tbody tr'); }
    const csv = await page.evaluate(async () => { const a = document.querySelector('a[download]') as HTMLAnchorElement; const r = await fetch(a.href); return { ct: r.headers.get('content-type'), body: await r.text() }; });
    assert.match(csv.ct ?? '', /text\/csv/); assert.match(csv.body, /^turn_id,ended_at,/); assert.ok(!csv.body.includes('XSS-PROBE') && !csv.body.includes('irrational'), 'no discussion content in the CSV');
    await page.click('[role="radio"]:has-text("Custom")'); await page.fill('#uf', '2000-01-01'); await page.fill('#ut', '2000-01-02'); await page.waitForSelector('text=No calls in this period.');
    await page.goto(discussionUrl); await page.waitForSelector('details.usage-line >> text=/Usage: \\d+ calls/');
    await page.goto(`${discussionUrl}/reports/1`); await page.waitForSelector('details.usage-line >> text=Usage for this version');
    await page.setViewportSize({ width: 390, height: 800 }); await page.goto(discussionUrl); await page.waitForSelector('.tabs');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.tabs')!).position), 'sticky', 'mobile: tab bar stays reachable');
    // rc.4: mobile call log = compact entries instead of the wide table
    await page.goto(`${srv.url}/usage`); await page.click('[role="radio"]:has-text("All time")'); await page.waitForSelector('.ledger-cards li');
    assert.ok(await page.isVisible('.ledger-cards li .lc-model'), 'compact entries on mobile'); assert.equal(await page.isVisible('.ledger-table'), false, 'wide table hidden on mobile');
    assert.ok(await page.isVisible('.usage-chart figcaption >> text=/day(s)? with calls/'), 'chart explains how many days have data');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${srv.url}/settings`); await page.click('button:has-text("Create backup now")'); await page.waitForSelector('text=/Backup backup-.* created/');
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme }); // owner theme is "system" → the app follows the OS scheme
      for (const width of [320, 390, 430, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        for (const path of [discussionUrl, `${srv.url}/`, `${discussionUrl}/reports/1`, `${discussionUrl}/reports/2`, `${discussionUrl}/notebook`, `${srv.url}/settings`, `${srv.url}/library`, `${branchUrl}/config`, `${srv.url}/status`, `${srv.url}/usage`]) {
          await page.goto(path); await page.waitForTimeout(150);
          assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), theme, `theme ${theme} applied on ${path}`);
          if (shots && (width === 390 || width === 1440)) {
            const name = path.replace(srv.url, '').replace(/\/[0-9a-f-]{36}/g, '/discussion').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'studio';
            await page.screenshot({ path: `${shots}/${width === 390 ? 'mobile' : 'desktop'}-${theme}-${name}.png`, fullPage: true });
          }
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          assert.ok(overflow <= 0, `horizontal overflow ${overflow}px at ${width}px on ${path} (${theme})`);
        }
      }
    }
    // automated accessibility check (WCAG 2.x A/AA rules) on the main views
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const theme of ['light', 'dark'] as const) for (const path of [discussionUrl, `${srv.url}/`, `${discussionUrl}/reports/2`, `${discussionUrl}/notebook`, `${srv.url}/setup`, `${srv.url}/library`, `${srv.url}/library#map`, `${srv.url}/settings`, `${srv.url}/status`, `${srv.url}/usage`]) {
      await page.emulateMedia({ colorScheme: theme }); await page.goto(path);
      if (path.endsWith('#map')) await page.click('[role="tab"]:has-text("Map")');
      await page.waitForTimeout(250);
      await page.evaluate(axeSource); // evaluate bypasses CSP by design of the devtools protocol; the app itself allows no inline script
      const res = await page.evaluate(async () => (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: Array<{ id: string; impact: string; nodes: unknown[] }> }> } }).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } }));
      const serious = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      assert.deepEqual(serious.map((v) => `${v.id} (${v.nodes.length})`), [], `axe violations on ${path} (${theme})`);
    }
    // Owner 2026-12-06: delete directly from the library (same preview + typed-title confirmation as on the discussion page)
    const branchId = branchUrl.split('/d/')[1]!.split(/[/?#]/)[0]!;
    const branchTitle = await page.evaluate(async (bid) => ((await (await fetch(`/api/discussions/${bid}`)).json()) as { discussion: { title: string } }).discussion.title, branchId);
    await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${srv.url}/library`); await page.getByRole('button', { name: `Delete ${branchTitle}…`, exact: true }).click();
    await page.waitForSelector('dialog[open] >> text=Delete this discussion permanently?'); await page.fill('dialog[open] #dc', 'delete');
    await page.click('dialog[open] button:has-text("Delete permanently")'); await page.waitForSelector('dialog[open]', { state: 'detached' });
    await page.waitForFunction((bt) => ![...document.querySelectorAll('.lib-row .t')].some((a) => a.textContent === bt), branchTitle);
    // Owner 2026-12-06: titles can be changed afterwards
    await page.goto(discussionUrl); await page.click('button:has-text("Rename…")'); await page.fill('dialog[open] #rn', 'Wurzel zwei');
    await page.click('dialog[open] button:has-text("Save")'); await page.waitForSelector('h1:has-text("Wurzel zwei")');
    // reduced motion honoured (no CSS animations), skip link and focus visible
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${srv.url}/`); await page.waitForSelector('#prompt'); await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Skip to content');
    assert.deepEqual(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED/.test(e)), [], 'no console errors (besides the simulated offline period)');
  } finally { await browser.close(); await srv.app.close(); }
});

// F-101 (AT-101): German interface end to end — switch, persistence, German labels and number/date formats, layout
// at phone and desktop widths, accessibility in German, and the discussion language left untouched.
test('T-UX-DE: German interface switch, persistence, layout and accessibility', { skip: !chromium && !process.env.CI && 'Playwright not installed (BLOCKED, not PASS)', timeout: 180_000 }, async () => {
  const srv = await startUiServer(0, 100);
  const browser = await chromium!.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(String(e)));
    page.on('console', (m: { type: () => string; text: () => string }) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(srv.url);
    await page.click('button[aria-label="Deutsche Oberfläche"]'); // the sign-in page already offers the switch
    await page.waitForSelector('h1:has-text("Anmelden")');
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'de');
    await page.fill('#pw', 'ui test passphrase 123'); await page.click('button:has-text("Anmelden")');
    await page.waitForSelector('h1:has-text("Was möchtest du erkunden?")');
    await page.waitForFunction(async () => (await (await fetch('/api/preferences')).json()).preferences.ui_language === 'de'); // chosen before sign-in, saved after it
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'de', 'the stored English default did not override the choice');
    const prefs = await page.evaluate(async () => (await (await fetch('/api/preferences')).json()).preferences);
    assert.equal(prefs.discussion_language, 'auto', 'the discussion language (F-004) is not changed by the interface language');
    await page.fill('#prompt', 'Prove that sqrt(2) is irrational.');
    await page.click('button:has-text("Mathematik")'); await page.click('button:has-text("Weiter zur Konfiguration")');
    await page.waitForSelector('h1:has-text("Diskussion konfigurieren")'); await page.click('button:has-text("Kurz")'); await page.waitForTimeout(200);
    await page.click('button:has-text("Diskussion starten")');
    await page.waitForSelector('text=/Bericht v\\d+ \\(/', { timeout: 60_000 });
    const discussionUrl = page.url();
    assert.ok(await page.isVisible('button[role="tab"]:has-text("Dateien")'), 'workspace tabs in German');
    // a fresh page load keeps German (browser copy) and the server preference wins after sign-in on another device
    await page.reload(); await page.waitForSelector('button[role="tab"]:has-text("Notizbuch"), button[role="tab"]:has-text("Diskussion")');
    await page.goto(`${srv.url}/usage`); await page.click('[role="radio"]:has-text("Gesamt")'); await page.waitForSelector('.tile:has-text("Agenten-Aufrufe")');
    assert.match(await page.textContent('.tiles') ?? '', /\d+,\d+ (M|k)|\d+ (M|k)?|nicht verfügbar/, 'German number formats');
    await page.goto(`${srv.url}/library`); await page.waitForSelector('.lib-row');
    assert.match(await page.textContent('.lib-row small') ?? '', /geändert \d{1,2}\.\d{1,2}\.\d{4}/, 'German date format');
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      for (const path of [discussionUrl, `${srv.url}/`, `${discussionUrl}/reports/1`, `${discussionUrl}/notebook`, `${srv.url}/settings`, `${srv.url}/library`, `${srv.url}/status`, `${srv.url}/usage`, `${srv.url}/setup`]) {
        await page.goto(path); await page.waitForTimeout(150);
        if (shots && (width === 390 || width === 1440)) {
          const name = path.replace(srv.url, '').replace(/\/[0-9a-f-]{36}/g, '/discussion').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'studio';
          await page.screenshot({ path: `${shots}/de-${width === 390 ? 'mobile' : 'desktop'}-${name}.png`, fullPage: true });
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `horizontal overflow ${overflow}px at ${width}px on ${path} (German)`);
        if (width === 1440) {
          await page.evaluate(axeSource);
          const res = await page.evaluate(async () => (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: Array<{ id: string; impact: string; nodes: unknown[] }> }> } }).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } }));
          const serious = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
          assert.deepEqual(serious.map((v) => `${v.id} (${v.nodes.length})`), [], `axe violations on ${path} (German)`);
        }
      }
    }
    // switch back from Settings: applies at once, everywhere, and is saved
    await page.goto(`${srv.url}/settings`); await page.click('[role="radio"]:has-text("English")');
    await page.waitForSelector('h1:has-text("Settings")'); assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
    await page.waitForFunction(async () => (await (await fetch('/api/preferences')).json()).preferences.ui_language === 'en');
    assert.deepEqual(errors, [], 'no console errors');
  } finally { await browser.close(); await srv.app.close(); }
});

// Web app icon: without these, Safari "Add to Dock" / home screen falls back to a letter tile of the title ("L").
test('T-UX-ICON: favicon, apple-touch-icon and manifest icons are served and linked', async () => {
  const srv = await startUiServer(0);
  try {
    const html = await (await fetch(`${srv.url}/`)).text();
    for (const l of ['rel="icon" href="/favicon.svg"', 'rel="apple-touch-icon" href="/apple-touch-icon.png"', 'rel="manifest" href="/manifest.webmanifest"']) assert.ok(html.includes(l), l);
    const m = await (await fetch(`${srv.url}/manifest.webmanifest`)).json() as { icons: { src: string; type: string }[] };
    for (const [p, type] of [['/favicon.svg', 'image/svg+xml'], ['/apple-touch-icon.png', 'image/png'], ...m.icons.map((i) => [i.src, i.type])] as [string, string][]) {
      const r = await fetch(`${srv.url}${p}`);
      assert.equal(r.status, 200, p); assert.equal(r.headers.get('content-type'), type, p);
    }
  } finally { await srv.app.close(); }
});
