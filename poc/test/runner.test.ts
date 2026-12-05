import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBounded, buildEnv, forbiddenPresent } from '../src/runner.ts';

import { readFileSync } from 'node:fs';
// A killed process whose parent is gone may linger as a zombie until PID 1 reaps it; zombies run no code.
const alive = (pid: number) => { try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };

test('P10: deadline kills the whole process tree (grandchildren included)', async () => {
  const pids: number[] = [];
  const r = await runBounded({ cmd: 'sh', args: ['-c', 'sleep 300 & echo $!; sleep 300 & echo $!; wait'], cwd: '/', env: { PATH: process.env.PATH! },
    deadlineMs: 400, graceMs: 200, onStdoutLine: (l) => pids.push(Number(l)) });
  assert.equal(r.timedOut, true);
  await new Promise((res) => setTimeout(res, 400));
  assert.equal(pids.length, 2);
  for (const p of pids) assert.equal(alive(p), false, `grandchild ${p} still alive`);
});

test('P10: cooperative cancel marks cancelled and keeps partial output', async () => {
  const ac = new AbortController();
  const lines: string[] = [];
  setTimeout(() => ac.abort(), 300);
  const r = await runBounded({ cmd: 'sh', args: ['-c', 'echo partial-line; sleep 300'], cwd: '/', env: { PATH: process.env.PATH! },
    deadlineMs: 10_000, graceMs: 200, signal: ac.signal, onStdoutLine: (l) => lines.push(l), onStop: () => lines.push('onStop') });
  assert.equal(r.cancelled, true);
  assert.equal(r.timedOut, false);
  assert.deepEqual(lines, ['partial-line', 'onStop']);
});

test('P10: output overflow stops the process instead of buffering without bound', async () => {
  const r = await runBounded({ cmd: 'sh', args: ['-c', 'yes AAAAAAAAAAAAAAAAAAAAAAAA'], cwd: '/', env: { PATH: process.env.PATH! }, deadlineMs: 10_000, graceMs: 200, maxOutputBytes: 100_000 });
  assert.equal(r.truncated, true);
  assert.ok(r.stdout.length <= 200_000);
});

test('P11: missing binary is reported, not thrown', async () => {
  const r = await runBounded({ cmd: '/nonexistent/codex', args: [], cwd: '/', env: {}, deadlineMs: 1000 });
  assert.ok(r.spawnError);
});

test('P09: agent env is allowlisted; API-billing variables are refused', () => {
  const env = buildEnv({ PATH: '/bin', HOME: '/h', SECRET_DB_PASSWORD: 'x', AWS_SECRET_ACCESS_KEY: 'y' }, { CODEX_HOME: '/auth/codex' });
  assert.equal(env.SECRET_DB_PASSWORD, undefined);
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(env.DISABLE_TELEMETRY, '1');
  assert.throws(() => buildEnv({ PATH: '/bin' }, { ANTHROPIC_API_KEY: 'sk-ant-xxx' }), /forbidden/);
  assert.deepEqual(forbiddenPresent({ OPENAI_API_KEY: 'k', CODEX_API_KEY: '' }), ['OPENAI_API_KEY']);
});
