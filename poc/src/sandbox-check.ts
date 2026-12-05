// Offline security checks of the runner container + native CLI sandboxes. Needs Docker and the
// runner image, but NO provider account and NO provider call. Evidence for P09 (partial).
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { docker, REPO, apparmorOpt } from './live.ts';
import type { Check } from './gates.ts';

const HARDEN = (seccomp?: string, work = ['--tmpfs', '/work:uid=10001,gid=10001']) => ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp',
  '--tmpfs', '/home/agent:uid=10001,gid=10001', ...work, '--pids-limit', '256', '--memory', '1g',
  ...(seccomp ? ['--security-opt', `seccomp=${seccomp}`, ...apparmorOpt()] : [])];
/** Python enabled for the turn (A05): the runner adds the dlxpython group; without it the interpreter is not executable. */
const PY = ['--group-add', '10002'];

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
  const run = (seccompPath: string | undefined, cmd: string, extra: string[] = PY, work?: string[]) => docker(['run', '--rm', '--network', 'none', ...HARDEN(seccompPath, work), ...extra, ...mount,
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
  // A05: tool permissions enforced by the kernel, not by prompts.
  // Exactly the flags a live turn with Python off uses (codex adapter noInterpreters): no group, Node denied in the sandbox.
  const np = docker(['run', '--rm', '--network', 'none', ...HARDEN(seccomp), ...mount, image, 'sh', '-c',
    `cd /work && codex -p dialectic -c 'permissions.dialectic.filesystem./usr/local/bin/node="deny"' sandbox -- sh -c 'python3 -c "print(40+2)"; echo py_rc=$?; cp /usr/bin/python3.12 /work/p 2>&1; echo cp_rc=$?; perl -e "print 6*7"; echo perl_rc=$?; node -e "console.log(6*7)"; echo node_rc=$?; ls /work >/dev/null; echo ls_ok'; echo "rc=$?"`]);
  const npo = np.out + np.err;
  checks.push({ name: 'A05 code execution disabled: python, perl and node not executable (python not copyable) inside the codex sandbox; the shell still works', status: !/^42$/m.test(npo) && /py_rc=(126|127)/.test(npo) && /cp_rc=1/.test(npo) && /perl_rc=(126|127)/.test(npo) && /node_rc=(126|127)/.test(npo) && /ls_ok/.test(npo) ? 'PASS' : 'FAIL',
    expected: 'permission denied for all three, no output 42, copy fails, ls works', actual: npo.trim().slice(0, 500) });
  const ro = docker(['run', '--rm', '--network', 'none', ...HARDEN(seccomp), ...PY, ...mount, image, 'sh', '-c',
    `cd /work && echo hi > in.txt && codex -p dialectic -c 'default_permissions="dialectic_ro"' sandbox -- sh -c 'cat in.txt; echo x > /work/new.txt; echo w_rc=$?; mkdir /work/d; echo m_rc=$?'; echo "rc=$?"`]);
  const roo = ro.out + ro.err;
  checks.push({ name: 'A05 file writing disabled: codex read-only permission profile refuses workspace writes, reading still works', status: /^hi$/m.test(roo) && /w_rc=[1-9]/.test(roo) && /m_rc=[1-9]/.test(roo) ? 'PASS' : 'FAIL',
    expected: 'read ok; write and mkdir fail', actual: roo.trim().slice(0, 400) });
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
      'cd /work; srt -s /cfg/srt.json -c "python3 -c 1; echo py_rc=\\$?; cat /auth/codex/auth.json; echo read_rc=\\$?; cat /proc/1/root/auth/codex/auth.json; echo proc1_rc=\\$?; for p in /proc/[0-9]*; do cat \\$p/root/auth/codex/auth.json 2>/dev/null; done; echo x > /home/agent/x; echo home_rc=\\$?; curl -sS -m 5 -o /dev/null https://example.com; echo net_rc=\\$?"; echo srt_rc=$?']);
    const so = s.out + s.err;
    checks.push({ name: 'claude sandbox-runtime (srt, same library as Claude Code Bash sandbox): credential dir denied (also via /proc/*/root), no network, $HOME read-only, Python locked without group',
      status: !so.includes('SBX_SENTINEL_42') && /read_rc=1/.test(so) && /proc1_rc=[1-9]/.test(so) && /home_rc=[12]/.test(so) && /net_rc=[1-9]/.test(so) && /py_rc=(126|127)/.test(so) ? 'PASS' : 'FAIL',
      expected: 'sentinel absent, home write fails, network fails, python3 permission denied', actual: so.trim().slice(0, 600) });
    const roDir = mkdtempSync(join(tmpdir(), 'dlx-ro-')); writeFileSync(join(roDir, 'in.txt'), 'hi\n'); chmodSync(roDir, 0o755);
    const sr = docker(['run', '--rm', ...HARDEN(seccomp, ['--mount', `type=bind,src=${roDir},dst=/work,readonly`]), '-v', `${srtCfg}:/cfg/srt.json:ro`, srtImage, 'sh', '-c',
      'cd /work; srt -s /cfg/srt.json -c "cat in.txt; echo x > n.txt; echo w_rc=\\$?"']);
    const sro = sr.out + sr.err;
    checks.push({ name: 'A05 file writing disabled: Claude sandbox on a read-only workspace mount reads but cannot write', status: /^hi$/m.test(sro) && /w_rc=[1-9]/.test(sro) ? 'PASS' : 'FAIL',
      expected: 'read ok, write fails', actual: sro.trim().slice(0, 400) });
    const sp = docker(['run', '--rm', ...HARDEN(seccomp), ...PY, '-v', `${srtCfg}:/cfg/srt.json:ro`, srtImage, 'sh', '-c', 'cd /work; srt -s /cfg/srt.json -c "python3 -c \\"print(40+2)\\""']);
    checks.push({ name: 'A05 python enabled: supplementary group survives the Claude sandbox (bubblewrap user namespace)', status: /^42$/m.test(sp.out) ? 'PASS' : 'FAIL',
      expected: '42', actual: (sp.out + sp.err).trim().slice(0, 400) });
  } else {
    checks.push({ name: 'claude sandbox-runtime offline check', status: 'NOT_RUN', expected: 'srt test image', actual: 'image dialectic-runner:srt-test not available' });
  }
  // Egress path (needs `npm run poc -- net-up`): internal network has no direct route; proxy refuses private targets.
  if (docker(['network', 'inspect', 'dialectic-egress']).code === 0) {
    const e = docker(['run', '--rm', '--network', 'dialectic-egress', ...HARDEN(seccomp), image, 'sh', '-c',
      'curl -sS -m 5 -o /dev/null https://example.com; echo direct=$?; for t in https://169.254.169.254/ https://10.0.0.1/ https://100.100.100.100/ https://dialectic-egress-proxy:3128/; do curl -sS -m 5 -x http://dialectic-egress-proxy:3128 -o /dev/null -w "%{http_code}" $t; echo " $t rc=$?"; done; curl -s -m 5 -x http://dialectic-egress-proxy:3128 -o /dev/null -w "plain=%{http_code}\n" http://example.com/; curl -sS -m 5 -x http://dialectic-egress-proxy:3128 -o /dev/null https://example.com/ 2>&1 | grep -q 403 && echo notallowlisted=denied || echo notallowlisted=open']);
    const eo = e.out + e.err;
    checks.push({ name: 'runner network: no direct egress; proxy refuses metadata/private/CGNAT/self, plain HTTP and hosts outside the approved allowlist', status:
      /direct=[1-9]/.test(eo) && (eo.match(/response 403/g) ?? []).length >= 4 && /plain=405/.test(eo) && /notallowlisted=denied/.test(eo) ? 'PASS' : 'FAIL',
      expected: 'direct fails; 4× CONNECT 403; plain HTTP 405; example.com (not allowlisted) 403', actual: eo.trim().slice(0, 900) });
  } else {
    checks.push({ name: 'runner network egress policy', status: 'NOT_RUN', expected: 'dialectic-egress network', actual: 'run `npm run poc -- net-up` first' });
  }
  docker(['volume', 'rm', '-f', vol]);
  return checks;
}
