// rc.3 small fixes (KNOWN_LIMITATIONS review): a brief edited before the start is not announced again as a revised
// direction in the first debate turn; a revision during the debate still is. Offline (FakeRunner).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller } from '../src/controller.ts';
import { FakeRunner } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks } from '../src/observer.ts';
import { createWithBrief, reviseBrief } from '../src/brief.ts';
import { draftConfig, saveConfig } from '../src/config.ts';
import { startGate } from '../src/app.ts';
import { transition, getDiscussion } from '../src/state.ts';
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { tempDb, seedModels } from './helpers.ts';
import { scripted } from './scripts.ts';

const NOTICE = /The owner revised the direction/;

test('brief edited before start: no needless "direction revised" notice in the first debate turn', async () => {
  const { db } = tempDb(); seedModels(db);
  const base = mkdtempSync(join(tmpdir(), 'dlx-rc3-')); const store = new BlobStore(join(base, 'blobs'));
  const runner = new FakeRunner(scripted());
  const c = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(base, 'work')), hooks: observerHooks, perTurnCapMs: 60_000 });
  const d = createWithBrief(db, store, { prompt: 'Is n^2+n+41 always prime?', language: 'en' }, [], 'owner');
  reviseBrief(db, store, d.id, { objective: 'proof or counterexample', expected_version: getDiscussion(db, d.id).version }, [], 'owner');
  const cfg = draftConfig(db, 'quick'); cfg.observer_interval = 'final'; cfg.final_review = false; cfg.max_rounds = 3; cfg.mode = 'fixed';
  saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  startGate(db, d.id); transition(db, d.id, 'start', { actor: 'owner' }); c.kick(d.id); await c.settled();
  const debate = runner.calls.filter((x) => x.role !== 'observer' && x.schema === 'turn' && !/independent initial/i.test(x.prompt));
  assert.ok(debate.length >= 2, 'debate turns ran');
  for (const x of debate) assert.doesNotMatch(x.prompt, NOTICE, `${x.role}: brief v2 was already part of the initial position`);
});
