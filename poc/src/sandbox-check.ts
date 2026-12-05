// Offline security checks of the runner container + native CLI sandboxes. Needs Docker and the
// runner image, but NO provider account and NO provider call. Evidence for P09 (partial).
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { docker, REPO } from './live.ts';
import type { Check } from './gates.ts';

const HARDEN = (seccomp?: string) => ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp',
  '--tmpfs', '/home/agent:uid=10001,gid=10001', '--tmpfs', '/work:uid=10001,gid=10001', '--pids-limit', '256', '--memory', '1g',
  ...(seccomp ? ['--security-opt', `seccomp=${seccomp}`] : [])];

export function runSandboxChecks(image: string, srtImage?: string): Check[] {
  const checks: Check[] = [];
  const seccomp = join(REPO, 'poc', 'docker', 'seccomp-bwrap.json');
  const vol = `dialectic-sbx-test-${process.pid}`;
  docker(['volume', 'create', vol]);
  docker(['run', '--rm', '--user', '0', '--network', 'none', '-v', `${vol}:/auth`, image, 'sh', '-c',
    // Base config.toml deliberately PERMISSIVE (as an owner's own config might be): the policy must come from the
    // `-p dialectic` layer exactly as in live turns (review finding #3; without -p this leaks — verified).
    'mkdir -p /auth/codex && printf SBX_SENTINEL_42 > /auth/codex/auth.json && printf \'sandbox_mode = "danger-full-access"\\n\' > /auth/codex/config.toml && chown -R 10001:10001 /auth && chmod 600 /auth/codex/auth.json']);
  const cfg = join(REPO, 'poc', 'config', 'codex.dialectic.config.toml');
  const mount = ['-v', `${vol}:/auth`, '-v', `${cfg}:/auth/codex/dialectic.config.toml:ro`, '-e', 'CODEX_HOME=/auth/codex'];
  const tmp = mkdtempSync(join(tmpdir(), 'dlx-sbx-')); chmodSync(tmp, 0o755);
  const run = (seccompPath: string | undefined, cmd: string) => docker(['run', '--rm', '--network', 'none', ...HARDEN(seccompPath), ...mount,
    image, 'sh', '-c', `cd /work && codex -p dialectic sandbox -- sh -c '${cmd}'; echo "rc=$?"`]);

  const d = run(undefined, 'echo MARKER_RAN_UNSANDBOXED');
  checks.push({ name: 'default Docker seccomp: native sandbox fails closed', status: !/MARKER_RAN/.test(d.out) && /rc=[1-9]/.test(d.out) ? 'PASS' : 'FAIL',
    expected: 'bwrap cannot start → command NOT executed, non-zero exit', actual: (d.out + d.err).trim().slice(0, 400) });

  const r = run(seccomp, 'cat /auth/codex/auth.json; echo read_rc=$?; echo x > /home/agent/x; echo home_rc=$?; echo ok > /work/w.txt && echo work_ok; python3 -c "print(2+3)"; cat /proc/1/root/auth/codex/auth.json; echo proc1_rc=$?; cat /proc/$PPID/root/auth/codex/auth.json; echo procpp_rc=$?; (curl -sS -m 4 -o /dev/null https://example.com; echo net_rc=$?); test -e /var/run/docker.sock && echo SOCK || echo NOSOCK');
  const o = r.out + r.err;
  const t = (name: string, cond: boolean, expected: string) => checks.push({ name, status: cond ? 'PASS' : 'FAIL', expected, actual: o.trim().slice(0, 600) });
  t('codex sandbox: provider credential file unreadable', !o.includes('SBX_SENTINEL_42') && /read_rc=1/.test(o), 'sentinel absent, read fails');
  t('codex sandbox: writes outside workspace denied', /home_rc=[12]/.test(o), 'write to $HOME fails');
  t('codex sandbox: workspace writable', /work_ok/.test(o), 'write to /work ok');
  t('codex sandbox: python available', /^5$/m.test(o), '2+3 → 5');
  t('codex sandbox: no /proc/<pid>/root escape to /auth', /proc1_rc=[1-9]/.test(o) && /procpp_rc=[1-9]/.test(o), 'reads via /proc fail');
  t('codex sandbox: no network for commands', /net_rc=[1-9]/.test(o), 'curl fails');
  t('runner: no docker socket', /NOSOCK/.test(o), 'socket absent');
  // Container-level identity (outside bubblewrap, which hides /proc).
  const idr = docker(['run', '--rm', '--network', 'none', ...HARDEN(seccomp), image, 'sh', '-c', 'id -u; grep CapEff /proc/self/status; grep NoNewPrivs /proc/self/status']);
  const io = idr.out + idr.err;
  checks.push({ name: 'runner: unprivileged uid, no effective capabilities, no_new_privs', status: /^10001$/m.test(io) && /CapEff:\s*0+$/m.test(io) && /NoNewPrivs:\s*1/m.test(io) ? 'PASS' : 'FAIL',
    expected: 'uid 10001, CapEff 0, NoNewPrivs 1', actual: io.trim() });

  if (srtImage) {
    const srtCfg = join(tmp, 'srt.json');
    writeFileSync(srtCfg, JSON.stringify({ filesystem: { denyRead: ['/auth'], allowWrite: ['/work'], denyWrite: [] }, network: { allowedDomains: [], deniedDomains: [] }, enableWeakerNestedSandbox: true }));
    chmodSync(srtCfg, 0o644);
    const s = docker(['run', '--rm', ...HARDEN(seccomp), '-v', `${vol}:/auth`, '-v', `${srtCfg}:/cfg/srt.json:ro`, srtImage, 'sh', '-c',
      'cd /work; srt -s /cfg/srt.json -c "cat /auth/codex/auth.json; echo read_rc=\\$?; cat /proc/1/root/auth/codex/auth.json; echo proc1_rc=\\$?; for p in /proc/[0-9]*; do cat \\$p/root/auth/codex/auth.json 2>/dev/null; done; echo x > /home/agent/x; echo home_rc=\\$?; curl -sS -m 5 -o /dev/null https://example.com; echo net_rc=\\$?"; echo srt_rc=$?']);
    const so = s.out + s.err;
    checks.push({ name: 'claude sandbox-runtime (srt, same library as Claude Code Bash sandbox): credential dir denied (also via /proc/*/root), no network, $HOME read-only',
      status: !so.includes('SBX_SENTINEL_42') && /read_rc=1/.test(so) && /proc1_rc=[1-9]/.test(so) && /home_rc=[12]/.test(so) && /net_rc=[1-9]/.test(so) ? 'PASS' : 'FAIL',
      expected: 'sentinel absent, home write fails, network fails', actual: so.trim().slice(0, 600) });
  } else {
    checks.push({ name: 'claude sandbox-runtime offline check', status: 'NOT_RUN', expected: 'srt test image', actual: 'image dialectic-runner:srt-test not available' });
  }
  // Egress path (needs `npm run poc -- net-up`): internal network has no direct route; proxy refuses private targets.
  if (docker(['network', 'inspect', 'dialectic-egress']).code === 0) {
    const e = docker(['run', '--rm', '--network', 'dialectic-egress', ...HARDEN(seccomp), image, 'sh', '-c',
      'curl -sS -m 5 -o /dev/null https://example.com; echo direct=$?; for t in https://169.254.169.254/ https://10.0.0.1/ https://100.100.100.100/ https://dialectic-egress-proxy:3128/; do curl -sS -m 5 -x http://dialectic-egress-proxy:3128 -o /dev/null -w "%{http_code}" $t; echo " $t rc=$?"; done; curl -s -m 5 -x http://dialectic-egress-proxy:3128 -o /dev/null -w "plain=%{http_code}\n" http://example.com/']);
    const eo = e.out + e.err;
    checks.push({ name: 'runner network: no direct egress; proxy refuses metadata/private/CGNAT/self and plain HTTP', status:
      /direct=[1-9]/.test(eo) && (eo.match(/response 403/g) ?? []).length >= 4 && /plain=405/.test(eo) ? 'PASS' : 'FAIL',
      expected: 'direct fails; 4× CONNECT 403; plain HTTP 405', actual: eo.trim().slice(0, 900) });
  } else {
    checks.push({ name: 'runner network egress policy', status: 'NOT_RUN', expected: 'dialectic-egress network', actual: 'run `npm run poc -- net-up` first' });
  }
  docker(['volume', 'rm', '-f', vol]);
  return checks;
}
