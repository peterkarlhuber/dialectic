#!/usr/bin/env python3
"""Writes docs/screenshots/README.md from shots.json (after) and before/shots.json. Run after `npm run screenshots`."""
import json, os, collections
root = 'docs/screenshots'
after = json.load(open(f'{root}/shots.json'))
before = json.load(open(f'{root}/before/shots.json'))
key = lambda s: s['file'].rsplit('-', 2)[0]  # uj-07-workspace
STATION = {'UJ-01': 'Shell and sign-in', 'UJ-02': 'Setup and provider connections', 'UJ-03': 'Discovery Studio', 'UJ-04': 'Brief', 'UJ-05': 'Configuration and agents',
  'UJ-06': 'Independent initial analysis', 'UJ-07': 'Research workspace', 'UJ-08': 'Living notebook and parallel Observer', 'UJ-09': 'Interventions', 'UJ-10': 'Report', 'UJ-11': 'Library, map and branches', 'Usage': 'Usage & Costs (rc.3, rc.4/rc.5 corrections)'}
by = collections.OrderedDict()
for s in sorted(after, key=lambda s: s['file']): by.setdefault(key(s), []).append(s)
bfiles = {s['file'] for s in before}
L = ['# Screenshot gallery — Levuvo Dialectic 1.0.0-rc.7', '',
  '> **Sample data · FakeRunner.** Every image is a real browser screenshot (Chromium via Playwright, device scale 2) of the running app, taken by',
  '> `npm run screenshots` (`ui-test/gallery.ts`). The agents are the **test-only FakeRunner** with realistic scientific sample content',
  '> (`server/test/demo-data.ts`); **no provider was called**, and each image carries a visible "Sample data · FakeRunner (no real provider)" label.',
  '> Model ids shown are the official ids configured for the sample roles; they were not executed. The API-key hints `…x7Qa`/`…k2Pz` are sample data (no key exists). Token counts and costs are FakeRunner sample usage in the CLI reporting shape, not real consumption; the earlier sample discussion was moved three days back to show the daily chart, and one of its Codex calls deliberately reports no usage to show how a missing intermediate measurement is displayed (rc.4).',
  '> These are not mockups and not evidence of a real provider pass.', '',
  'Variants: desktop 1440×900 and mobile 390×844, each in light and dark. `before/` holds the same stations before the redesign (desktop light, mobile dark).', '',
  '## Before / after', '', '| Station | Before (desktop, light) | After (desktop, light) |', '|---|---|---|']
for k, shots in by.items():
    b = f'{k}-desktop-light.jpg'
    if b in bfiles: L.append(f'| {shots[0]["station"]} · {shots[0]["caption"]} | ![before](before/{b}) | ![after]({b}) |')
L += ['', '| Station | Before (mobile, dark) | After (mobile, dark) |', '|---|---|---|']
for k, shots in by.items():
    b = f'{k}-mobile-dark.jpg'
    if b in bfiles: L.append(f'| {shots[0]["station"]} · {shots[0]["caption"]} | <img src="before/{b}" width="240"> | <img src="{b}" width="240"> |')
cur = None
for k, shots in by.items():
    st = shots[0]['station']
    if st != cur: L += ['', f'## {st} · {STATION.get(st, "")}']; cur = st
    L += ['', f'### {shots[0]["caption"]}', '', '| Desktop light | Desktop dark |', '|---|---|', f'| ![]({k}-desktop-light.jpg) | ![]({k}-desktop-dark.jpg) |', '',
      '| Mobile light | Mobile dark |', '|---|---|', f'| <img src="{k}-mobile-light.jpg" width="300"> | <img src="{k}-mobile-dark.jpg" width="300"> |']
# F-101: German interface (npm run screenshots:de → de/), desktop and mobile in light theme.
if os.path.exists(f'{root}/de/shots.json'):
    de = collections.OrderedDict()
    for s in sorted(json.load(open(f'{root}/de/shots.json')), key=lambda s: s['file']): de.setdefault(key(s), []).append(s)
    L += ['', '## German interface (F-101)', '', 'Same sample data with the interface switched to German (`npm run screenshots:de`, light theme). '
          'Only the interface is translated; the discussion language stays the one chosen for each discussion.', '',
          '| Station | Desktop light | Mobile light |', '|---|---|---|']
    for k, shots in de.items():
        L.append(f'| {shots[0]["station"]} · {shots[0]["caption"]} | ![](de/{k}-desktop-light.jpg) | <img src="de/{k}-mobile-light.jpg" width="240"> |')
open(f'{root}/README.md', 'w').write('\n'.join(L) + '\n')
print(len(by), 'motifs')
