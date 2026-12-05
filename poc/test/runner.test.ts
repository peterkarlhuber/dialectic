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

test('2026-12-05: each turn mounts only the credential volume and CLI login policy of its chosen sign-in method; Claude falls back to nothing', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { runTurn, defaultLiveConfig } = await import('../src/live.ts');
  const dir = mkdtempSync(join(tmpdir(), 'dlx-fakedocker-')); const log = join(dir, 'log');
  // Fake docker: records argv; for a Claude run it prints the init line the test asks for.
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\nprintf '%s|' "$@" >> "${log}"; echo >> "${log}"\ncase "$*" in *" claude "*) [ -n "$FAKE_INIT" ] && echo "$FAKE_INIT";; esac\nexit 0\n`);
  chmodSync(join(dir, 'docker'), 0o755);
  const oldPath = process.env.PATH; process.env.PATH = `${dir}:${oldPath}`;
  try {
    const cfg = { ...defaultLiveConfig('t'), authVolume: { codex: 'VOL-CODEX-SUB', claude: 'VOL-CLAUDE-SUB' }, apiAuthVolume: { codex: 'VOL-CODEX-API', claude: 'VOL-CLAUDE-API' },
      evidenceDir: join(dir, 'ev'), deadlineMs: 20_000 };
    const ws = mkdtempSync(join(tmpdir(), 'dlx-ws-'));
    const runLine = () => readFileSync(log, 'utf8').trim().split('\n').filter((l) => l.startsWith('run|') && l.includes('--name|dlx-')).at(-1)!;
    const cases = [
      { provider: 'codex', auth: 'subscription', vol: 'VOL-CODEX-SUB', has: [], not: ['forced_login_method="api"'] },
      { provider: 'codex', auth: 'api', vol: 'VOL-CODEX-API', has: ['-c|forced_login_method="api"|'], not: [] },
      { provider: 'claude', auth: 'subscription', vol: 'VOL-CLAUDE-SUB', has: ['claude.settings.json'], not: ['claude.api.settings.json'] },
      { provider: 'claude', auth: 'api', vol: 'VOL-CLAUDE-API', has: ['claude.api.settings.json'], not: [] },
    ] as const;
    for (const c of cases) {
      process.env.FAKE_INIT = '';
      await runTurn(cfg, { label: `t-${c.provider}-${c.auth}`, provider: c.provider, auth: c.auth, role: 'analyst', workspace: ws, prompt: 'hi' });
      const line = runLine();
      assert.ok(line.includes(`type=volume,src=${c.vol},dst=/auth`), `${c.provider}/${c.auth} mounts ${c.vol}`);
      for (const other of ['VOL-CODEX-SUB', 'VOL-CODEX-API', 'VOL-CLAUDE-SUB', 'VOL-CLAUDE-API'].filter((v) => v !== c.vol)) assert.ok(!line.includes(other), `${c.provider}/${c.auth} never mounts ${other}`);
      for (const h of c.has) assert.ok(line.includes(h), `${c.provider}/${c.auth} has ${h}`);
      for (const n of c.not) assert.ok(!line.includes(n), `${c.provider}/${c.auth} lacks ${n}`);
      assert.ok(!/API_KEY=|AUTH_TOKEN=/.test(line), 'no key in the container environment');
    }
    const init = (src: string) => JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', apiKeySource: src, permissionMode: 'dontAsk', sandbox_enabled: true, tools: [], model: 'm' });
    process.env.FAKE_INIT = init('none');
    const fallback = await runTurn(cfg, { label: 't-claude-api-fallback', provider: 'claude', auth: 'api', role: 'analyst', workspace: ws, prompt: 'hi' });
    assert.equal(fallback.result.reason, 'auth'); assert.match(fallback.result.detail ?? '', /apiKeySource=none/, 'an API turn that would run on the subscription is stopped');
    process.env.FAKE_INIT = init('apiKeyHelper');
    const sub = await runTurn(cfg, { label: 't-claude-sub-key', provider: 'claude', auth: 'subscription', role: 'analyst', workspace: ws, prompt: 'hi' });
    assert.match(sub.result.detail ?? '', /apiKeySource=apiKeyHelper/, 'a subscription turn that would bill an API key is stopped');
  } finally { process.env.PATH = oldPath; delete process.env.FAKE_INIT; }
});
