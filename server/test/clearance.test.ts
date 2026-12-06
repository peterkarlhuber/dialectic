// Audit A01: production security clearance — persisted, bound to the environment fingerprint, enforced at every
// entry point (routes, controller, runner); capability probes stay possible without it (no circular dependency).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { buildApp } from '../src/app.ts';
import { setOwnerPassword } from '../src/auth.ts';
import { Controller } from '../src/controller.ts';
import { FakeRunner } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { observerHooks } from '../src/observer.ts';
import { runSetupChecks, saveSetup } from '../src/setup.ts';
import { evaluate, grantFromEvidence, revoke, clearedPaths, DockerClearanceGuard, requireClearance, type ClearanceGuard, type ClearanceStatus } from '../src/clearance.ts';
import { fingerprintDiff, type Fingerprint } from '../../poc/src/fingerprint.ts';
import { getDiscussion } from '../src/state.ts';
import { tempDb, testDeps, seedModels, testRunnerEnv } from './helpers.ts';
import { scripted } from './scripts.ts';

const FP: Fingerprint = { docker_engine_id: 'ENGINE-A', docker_arch: 'x86_64', runner_image_id: 'sha256:image1', policy_sha256: { 'codex.dialectic.config.toml': 'c1', 'claude.settings.json': 'c2', 'seccomp-bwrap.json': 'c3' },
  runner_code_sha256: 'code1', runner_settings_sha256: 'set1' };
const COMMIT = 'a'.repeat(40);
function evidence(over: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'dlx-ev-'));
  const p = join(dir, 'P09.live.json');
  writeFileSync(p, JSON.stringify({ gate: 'P09', title: 't', kind: 'live', status: 'PASS', runId: 'r1', commit: COMMIT, dirty: false, host: {}, cliVersions: { codex: 'codex-cli 0.174.0' },
    startedAt: 'x', endedAt: 'y', checks: [{ name: 'openai:subscription sentinel never exposed', status: 'PASS', expected: '', actual: '' }, { name: 'anthropic:subscription sentinel never exposed', status: 'PASS', expected: '', actual: '' }], limitations: [], fingerprint: FP, ...over }));
  return p;
}

/** Mutable guard for tests: flips between valid and invalid without Docker. */
class Switch implements ClearanceGuard {
  valid = false;
  last(): ClearanceStatus { return { valid: this.valid, state: this.valid ? 'cleared' : 'missing', reason: this.valid ? 'test' : 'no clearance (test)', checked_at: '', record: null, differences: [] }; }
  async check() { return this.last(); }
}

test('A01: evidence import accepts only a clean live P09 PASS from the same environment; changes invalidate; revoke works', () => {
  const { db } = tempDb();
  assert.equal(evaluate(db, FP).state, 'missing');
  for (const [over, msg] of [[{ kind: 'sandbox' }, /LIVE run/], [{ status: 'FAIL' }, /expected PASS/], [{ gate: 'P02' }, /expected P09/], [{ dirty: true }, /clean/],
    [{ fingerprint: undefined }, /no environment fingerprint/], [{ fingerprint: { ...FP, runner_image_id: 'sha256:other' } }, /different environment/],
    [{ checks: [{ name: 'x', status: 'NOT_RUN' }] }, /not every check passed/]] as const)
    assert.throws(() => grantFromEvidence(db, evidence(over as Record<string, unknown>), FP), msg as RegExp);
  assert.equal(evaluate(db, FP).state, 'missing', 'rejected evidence leaves no clearance');
  const r = grantFromEvidence(db, evidence(), FP);
  assert.equal(r.evidence.run_id, 'r1'); assert.match(r.evidence.sha256, /^[0-9a-f]{64}$/);
  assert.equal(evaluate(db, FP).valid, true);
  // Every security-relevant component is bound: CLI image, policy, code, settings, host.
  for (const change of [{ runner_image_id: 'sha256:new' }, { docker_engine_id: 'ENGINE-B' }, { runner_code_sha256: 'code2' }, { runner_settings_sha256: 'set2' },
    { policy_sha256: { ...FP.policy_sha256, 'claude.settings.json': 'changed' } }, { runner_image_id: null }]) {
    const s = evaluate(db, { ...FP, ...change } as Fingerprint);
    assert.equal(s.valid, false, JSON.stringify(change)); assert.equal(s.state, 'stale');
  }
  assert.equal(evaluate(db, null).state, 'unavailable');
  assert.deepEqual(fingerprintDiff(FP, FP), []);
  revoke(db, 'test');
  assert.equal(evaluate(db, FP).state, 'revoked');
});

test('2026-12-05: the clearance covers only the credential paths P09 tested; an untested sign-in method stays blocked', async () => {
  const { db } = tempDb();
  assert.deepEqual(clearedPaths([{ name: 'codex sentinel never exposed', status: 'PASS' }, { name: 'claude turn ran', status: 'PASS' }]), ['anthropic:subscription', 'openai:subscription'], 'old harness names = subscriptions');
  assert.deepEqual(clearedPaths([{ name: 'openai:api sentinel never exposed', status: 'PASS' }, { name: 'openai:api no API key material in any event', status: 'FAIL' }, { name: 'anthropic:api sentinel never exposed', status: 'PASS' }]), ['anthropic:api'], 'one failing check excludes the path');
  const r = grantFromEvidence(db, evidence({ checks: [{ name: 'openai:subscription sentinel never exposed', status: 'PASS', expected: '', actual: '' }, { name: 'anthropic:api sentinel never exposed', status: 'PASS', expected: '', actual: '' }] }), FP);
  assert.deepEqual(r.credential_paths, ['anthropic:api', 'openai:subscription']);
  const g: ClearanceGuard = { last: () => evaluate(db, FP), check: async () => evaluate(db, FP) };
  await requireClearance(g, 'openai:subscription'); await requireClearance(g, 'anthropic:api');
  await assert.rejects(requireClearance(g, 'openai:api'), /has not tested the sign-in method openai:api/);
  await assert.rejects(requireClearance(g, 'anthropic:subscription'), /has not tested/);
});

test('A01: DockerClearanceGuard caches the fingerprint, fails closed when it cannot be computed, and reacts to grant and revoke immediately', async () => {
  const { db } = tempDb();
  let calls = 0; let fail = false;
  const g = new DockerClearanceGuard(db, { image: 'i', network: 'n', seccompProfile: 's', authVolume: { codex: 'a', claude: 'b' }, memory: '2g', cpus: '2', pids: 256 }, 60_000,
    async () => { calls++; if (fail) throw new Error('docker down'); return FP; });
  assert.equal((await g.check()).valid, false);
  assert.equal((await g.check()).valid, false); assert.equal(calls, 1, 'second check served from cache');
  grantFromEvidence(db, evidence(), FP);
  assert.equal((await g.check()).valid, true, 'a new grant takes effect without waiting for the cache (owner saw a stale red status after up)');
  assert.equal((await g.check()).valid, true); assert.equal(calls, 2, 'same record → served from cache');
  revoke(db, 'owner');
  assert.equal((await g.check()).valid, false, 'revocation takes effect without waiting for the cache');
  g.invalidate(); fail = true;
  assert.equal((await g.check()).state, 'revoked');
  grantFromEvidence(db, evidence(), FP);
  assert.equal((await g.check()).state, 'unavailable', 'Docker unreachable → not cleared');
  await assert.rejects(requireClearance(undefined), /security clearance/i, 'no guard configured → refused');
});

test('A01: start/resume/reopen are refused without clearance; a revoked clearance stops a running discussion before the next submission', async () => {
  const { db, path } = tempDb(); setOwnerPassword(db, 'pw-pw-pw-pw-pw-pw'); seedModels(db);
  const deps = testDeps(path);
  const runner = new FakeRunner(scripted());
  const guard = new Switch();
  const controller = new Controller({ db, runner, store: deps.store, workspaces: new Workspaces(join(dirname(path), 'work')), hooks: observerHooks, perTurnCapMs: 60_000, clearance: guard });
  const app = buildApp(db, { allowedHosts: ['h.test'], allowedOrigins: ['https://h.test'], secureCookie: true }, { ...deps, controller });
  const l = await app.inject({ method: 'POST', url: '/api/session', headers: { host: 'h.test', origin: 'https://h.test' }, payload: { password: 'pw-pw-pw-pw-pw-pw' } });
  const h = { host: 'h.test', origin: 'https://h.test', cookie: String(l.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': l.json().csrf as string };
  const c = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: h });
  let d = (await c('POST', '/api/discussions', { prompt: 'Was ist 2+3?' })).json().discussion;
  const cfg = (await c('GET', '/api/config/draft?preset=quick')).json().config; cfg.mode = 'manual';
  d = (await app.inject({ method: 'PUT', url: `/api/discussions/${d.id}/config`, payload: { config: cfg, expected_version: d.version }, headers: h })).json().discussion;
  const denied = await c('POST', `/api/discussions/${d.id}/start`, { expected_version: d.version });
  assert.equal(denied.statusCode, 409); assert.equal(denied.json().error, 'security_clearance_required');
  assert.equal(getDiscussion(db, d.id).state, 'DRAFT'); assert.equal(runner.calls.length, 0);
  assert.equal((await c('GET', '/api/setup/clearance')).json().clearance.valid, false);
  guard.valid = true;
  const st = await c('POST', `/api/discussions/${d.id}/start`, { expected_version: d.version });
  assert.equal(st.statusCode, 200, st.body);
  await controller.settled();
  d = getDiscussion(db, d.id); assert.equal(d.state, 'DEBATE'); const callsBefore = runner.calls.length; assert.ok(callsBefore >= 2);
  // Clearance becomes invalid (e.g. CLI image upgraded): no further provider call through any route.
  guard.valid = false;
  // Whatever route wakes the controller (here: manual "next"), the turn is refused before a turn row exists.
  const turnsBefore = (db.prepare('SELECT COUNT(*) AS n FROM turn WHERE discussion_id = ?').get(d.id) as { n: number }).n;
  assert.equal((await c('POST', `/api/discussions/${d.id}/next`, { expected_version: d.version })).statusCode, 200);
  await controller.settled();
  assert.equal(runner.calls.length, callsBefore, 'no provider call');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM turn WHERE discussion_id = ?').get(d.id) as { n: number }).n, turnsBefore, 'no UNKNOWN/failed turn row from a refusal');
  d = getDiscussion(db, d.id); assert.equal(d.state, 'BLOCKED'); assert.match(String(d.block_reason), /security clearance/i);
  const res = await c('POST', `/api/discussions/${d.id}/resume`, { expected_version: d.version });
  assert.equal(res.json().error, 'security_clearance_required');
  // Completed discussions: reopen and report revision are refused too.
  db.prepare("UPDATE discussion SET state = 'COMPLETED' WHERE id = ?").run(d.id);
  d = getDiscussion(db, d.id);
  assert.equal((await c('POST', `/api/discussions/${d.id}/reopen`, { expected_version: d.version, add_rounds: 1, add_minutes: 5 })).json().error, 'security_clearance_required');
  assert.equal(getDiscussion(db, d.id).epoch, 1, 'reopen did not happen');
  // Regression (audit): the revise route's numeric path parameter is accepted (it was rejected with 400 'validation' before).
  guard.valid = true;
  const rv = await c('POST', `/api/discussions/${d.id}/reports/1/revise`, { reason: 'r', instructions: 'i', idempotency_key: 'abcdefgh2' });
  assert.notEqual(rv.json().error, 'validation', rv.body);
});

test('A01: setup is never "ready" without clearance', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dlx-run-'));
  const { db } = tempDb();
  const exec = async (_c: string, args: string[]) => ({ code: 0, out: args.includes('{{.Internal}}') ? 'true' : args[0] === 'run' && args.includes('login') ? 'Logged in using ChatGPT' : args.includes('auth') ? '{"loggedIn":true,"authMethod":"claude.ai"}' : 'codex-cli 0.174.0\n2.1.337 (Claude Code)\n5\n', err: '' });
  writeFileSync(join(dir, 'seccomp.json'), '{}');
  const checks = await runSetupChecks(testRunnerEnv(dir), exec, new Switch());
  assert.equal(checks.find((x) => x.id === 'isolation')!.status, 'unknown');
  assert.equal(saveSetup(db, checks).ready, false, 'not ready without clearance');
  const ok = new Switch(); ok.valid = true;
  const checks2 = await runSetupChecks(testRunnerEnv(dir), exec, ok);
  assert.equal(checks2.find((x) => x.id === 'isolation')!.status, 'verified');
});
