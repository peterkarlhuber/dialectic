// Security fingerprint of a runner environment (audit A01). A live P09 PASS (credential isolation) is only
// meaningful for the exact environment it ran in: Docker engine (target host), runner image (pinned CLI
// versions), runner policy files, seccomp profile, egress proxy, runner code and resource/network settings.
// The PoC harness records this fingerprint in every live evidence record; the app only grants a production
// security clearance while its current fingerprint equals the one recorded in the P09 evidence.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dockerOut, REPO } from './live.ts';

export interface FingerprintInput {
  image: string; network: string; proxyUrl?: string; seccompProfile: string;
  authVolume: { codex: string; claude: string };
  apiAuthVolume?: { codex: string; claude: string };
  memory: string; cpus: string; pids: number;
  /** Directory containing codex.dialectic.config.toml and claude.settings.json (default poc/config). */
  configDir?: string;
}

export interface Fingerprint {
  docker_engine_id: string | null;   // identifies the Docker host (target server)
  docker_arch: string | null;
  runner_image_id: string | null;    // content-addressed → pins the CLI versions inside it
  policy_sha256: Record<string, string | null>;
  runner_code_sha256: string;        // runner/adapters/proxy source that enforces the policy
  runner_settings_sha256: string;    // network, proxy, volumes, limits
}

/** Files whose content enforces the isolation policy (changing any of them requires a new live P09). */
export const RUNNER_CODE_FILES = ['poc/src/live.ts', 'poc/src/runner.ts', 'poc/src/adapters/codex.ts', 'poc/src/adapters/claude.ts', 'poc/src/egress-proxy.ts', 'poc/src/redact.ts',
  'server/src/providers.ts']; // owner tool switches → CLI flags (audit A05)

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const fileSha = (p: string): string | null => { try { return sha(readFileSync(p)); } catch { return null; } };

export function runnerCodeHash(root = REPO): string {
  const h = createHash('sha256');
  for (const f of RUNNER_CODE_FILES) { h.update(f).update('\0').update(fileSha(join(root, f)) ?? 'missing').update('\n'); }
  return h.digest('hex');
}

export async function computeFingerprint(i: FingerprintInput, exec = dockerOut): Promise<Fingerprint> {
  const cfgDir = i.configDir ?? join(REPO, 'poc', 'config');
  const [info, img, net] = await Promise.all([
    exec(['info', '--format', '{{.ID}} {{.Architecture}}'], 20_000),
    exec(['image', 'inspect', '--format', '{{.Id}}', i.image], 20_000),
    exec(['network', 'inspect', '--format', '{{.Internal}}', i.network], 20_000),
  ]);
  const [engineId, arch] = info.code === 0 ? info.out.trim().split(/\s+/) : [];
  return {
    docker_engine_id: engineId || null,
    docker_arch: arch || null,
    runner_image_id: img.code === 0 ? img.out.trim() || null : null,
    policy_sha256: {
      'codex.dialectic.config.toml': fileSha(join(cfgDir, 'codex.dialectic.config.toml')),
      'claude.settings.json': fileSha(join(cfgDir, 'claude.settings.json')),
      'claude.api.settings.json': fileSha(join(cfgDir, 'claude.api.settings.json')),
      'seccomp-bwrap.json': fileSha(i.seccompProfile),
      'apparmor-dialectic-runner': fileSha(join(REPO, 'poc', 'docker', 'apparmor-dialectic-runner')),
      'compose.infra.yaml': fileSha(join(REPO, 'deploy', 'compose.infra.yaml')), // egress allowlist default
    },
    runner_code_sha256: runnerCodeHash(),
    runner_settings_sha256: sha(JSON.stringify({ network: i.network, network_internal: net.code === 0 ? net.out.trim() : 'missing', apparmor: process.env.DIALECTIC_RUNNER_APPARMOR ?? null, egress_allow: process.env.DIALECTIC_EGRESS_ALLOW_HOSTS || 'default', proxyUrl: i.proxyUrl ?? null, authVolume: i.authVolume, apiAuthVolume: i.apiAuthVolume ?? null, memory: i.memory, cpus: i.cpus, pids: i.pids })),
  };
}

/** Human-readable differences; empty = identical and complete. Missing values never count as equal. */
export function fingerprintDiff(granted: Fingerprint, current: Fingerprint): string[] {
  const out: string[] = [];
  const cmp = (name: string, a: string | null | undefined, b: string | null | undefined) => {
    if (!a || !b) out.push(`${name}: not determinable (${a ? 'current' : 'recorded'} value missing)`);
    else if (a !== b) out.push(`${name} changed (${a.slice(0, 19)} → ${b.slice(0, 19)})`);
  };
  cmp('Docker host', granted.docker_engine_id, current.docker_engine_id);
  cmp('architecture', granted.docker_arch, current.docker_arch);
  cmp('runner image (CLI versions)', granted.runner_image_id, current.runner_image_id);
  for (const k of new Set([...Object.keys(granted.policy_sha256 ?? {}), ...Object.keys(current.policy_sha256 ?? {})])) cmp(`policy ${k}`, granted.policy_sha256?.[k], current.policy_sha256?.[k]);
  cmp('runner code', granted.runner_code_sha256, current.runner_code_sha256);
  cmp('runner settings (network/proxy/volumes/limits)', granted.runner_settings_sha256, current.runner_settings_sha256);
  return out;
}
