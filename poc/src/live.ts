// Live execution of real CLI turns inside hardened runner containers (owner-authorized only).
import { mkdirSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { runBounded, forbiddenPresent, PRIVACY_ENV, type RunResult } from './runner.ts';
import { codexArgs, parseCodexLine, codexResult, type CodexTurnRequest } from './adapters/codex.ts';
import { claudeArgs, parseClaudeLine, claudeResult, type ClaudeTurnRequest } from './adapters/claude.ts';
import type { NormalizedEvent, Provider, TurnResult } from './events.ts';
import { sanitize } from './redact.ts';

export const REPO = resolve(import.meta.dirname, '..', '..');

export interface LiveConfig {
  image: string;
  seccompProfile: string;
  authVolume: Record<Provider, string>;
  /** Credential volumes for the API-key sign-in method (2026-12-05); one per provider, separate from the subscription ones. */
  apiAuthVolume: Record<Provider, string>;
  network: string;          // internal docker network that only reaches the egress proxy
  proxyUrl?: string;        // http://dialectic-egress-proxy:3128
  workRoot: string;         // host directory for workspaces (never committed)
  evidenceDir: string;      // sanitized evidence for this run
  models: Partial<Record<Provider, string>>;
  efforts: Partial<Record<Provider, string>>;
  deadlineMs: number;
  memory: string;
  cpus: string;
  pids: number;
  configDir?: string;       // host path of poc/config copies (app in a container: must be a host-visible path)
}

/** AppArmor profile for runner containers (hosts with AppArmor need one that allows bubblewrap; see poc/docker/apparmor-dialectic-runner). */
export const apparmorOpt = (): string[] => (process.env.DIALECTIC_RUNNER_APPARMOR ? ['--security-opt', `apparmor=${process.env.DIALECTIC_RUNNER_APPARMOR}`] : []);

export function defaultLiveConfig(runId: string): LiveConfig {
  const e = process.env;
  return {
    image: e.DIALECTIC_RUNNER_IMAGE ?? 'dialectic-runner:poc',
    seccompProfile: join(REPO, 'poc', 'docker', 'seccomp-bwrap.json'),
    authVolume: { codex: e.DIALECTIC_CODEX_AUTH_VOLUME ?? 'dialectic-auth-codex', claude: e.DIALECTIC_CLAUDE_AUTH_VOLUME ?? 'dialectic-auth-claude' },
    apiAuthVolume: { codex: e.DIALECTIC_CODEX_API_AUTH_VOLUME ?? 'dialectic-auth-codex-api', claude: e.DIALECTIC_CLAUDE_API_AUTH_VOLUME ?? 'dialectic-auth-claude-api' },
    network: e.DIALECTIC_RUNNER_NETWORK ?? 'dialectic-egress',
    proxyUrl: e.DIALECTIC_EGRESS_PROXY ?? 'http://dialectic-egress-proxy:3128',
    workRoot: join(REPO, 'poc', '.work', runId),
    evidenceDir: join(REPO, 'evidence', 'poc', `live-${runId}`),
    models: { codex: e.DIALECTIC_CODEX_MODEL || undefined, claude: e.DIALECTIC_CLAUDE_MODEL || undefined },
    efforts: { codex: e.DIALECTIC_CODEX_EFFORT || undefined, claude: e.DIALECTIC_CLAUDE_EFFORT || undefined },
    deadlineMs: positive(e.DIALECTIC_TURN_DEADLINE_MS, 600_000),
    memory: e.DIALECTIC_RUNNER_MEMORY ?? '2g',
    cpus: e.DIALECTIC_RUNNER_CPUS ?? '2',
    pids: positive(e.DIALECTIC_RUNNER_PIDS, 256),
  };
}

function positive(v: string | undefined, dflt: number): number {
  if (v === undefined || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`invalid positive number: ${v}`);
  return n;
}

export const RUN_LABEL = 'dialectic.poc=1';
const execFileP = promisify(execFile);
/** Async, non-blocking docker call (used on the kill path). */
export async function dockerAsync(args: string[]): Promise<number> {
  try { await execFileP('docker', args, { timeout: 30_000 }); return 0; } catch { return 1; }
}

/** Async docker call with output (never blocks the event loop of the app server). */
export async function dockerOut(args: string[], timeoutMs = 120_000): Promise<{ code: number; out: string; err: string }> {
  try { const r = await execFileP('docker', args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }); return { code: 0, out: r.stdout, err: r.stderr }; }
  catch (e) { const x = e as { code?: number; stdout?: string; stderr?: string; message?: string }; return { code: typeof x.code === 'number' ? x.code : -1, out: x.stdout ?? '', err: x.stderr ?? x.message ?? '' }; }
}

/** Bind mount without the ':'-sensitive -v syntax; rejects paths with commas/newlines. */
export function bind(src: string, dst: string, ro = false): string[] {
  if (/[,\n]/.test(src) || /[,\n]/.test(dst)) throw new Error(`unsafe mount path: ${src}`);
  return ['--mount', `type=bind,src=${src},dst=${dst}${ro ? ',readonly' : ''}`];
}

/** Remove every leftover PoC runner container (startup reaper / after-turn guarantee). */
export function reapContainers(): string[] {
  const r = docker(['ps', '-aq', '--filter', `label=${RUN_LABEL}`]);
  const ids = r.out.split('\n').map((s) => s.trim()).filter(Boolean);
  if (ids.length) docker(['rm', '-f', ...ids]);
  return ids;
}

/** Files an agent could plant in its workspace to influence the NEXT turn's CLI configuration. */
export const CONTROL_FILES = ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md', 'CLAUDE.local.md', '.claude', '.codex', '.mcp.json', '.git'];

/** Live calls need: explicit flag, DIALECTIC_LIVE=1, and no API-key variables (no paid API fallback). */
export function assertLiveAuthorized(flag: boolean): void {
  if (!flag || process.env.DIALECTIC_LIVE !== '1') {
    throw new Error('live provider calls require --i-authorize-live-calls AND DIALECTIC_LIVE=1 (owner authorization)');
  }
  const bad = forbiddenPresent(process.env);
  if (bad.length) throw new Error(`refusing live run: API-billing/credential variables present in environment: ${bad.join(', ')}`);
}

export function docker(args: string[], input?: string): { code: number; out: string; err: string } {
  const r = spawnSync('docker', args, { input, encoding: 'utf8', timeout: 120_000 });
  return { code: r.status ?? -1, out: r.stdout ?? '', err: r.stderr ?? '' };
}

/** Create host dirs owned by the container agent UID (10001) using a short root helper container. */
export function prepareDirs(cfg: LiveConfig, dirs: string[]): void {
  for (const d of dirs) mkdirSync(d, { recursive: true });
  const mounts = dirs.flatMap((d, i) => bind(d, `/d${i}`));
  const r = docker(['run', '--rm', '--user', '0', '--network', 'none', ...mounts, '--entrypoint', 'sh', cfg.image, '-c',
    `chown -R 10001:10001 ${dirs.map((_, i) => `/d${i}`).join(' ')}`]);
  if (r.code !== 0) throw new Error(`prepareDirs failed: ${r.err}`);
}

/** Non-blocking variant of prepareDirs (app server). */
export async function prepareDirsAsync(cfg: LiveConfig, dirs: string[]): Promise<void> {
  for (const d of dirs) mkdirSync(d, { recursive: true });
  const mounts = dirs.flatMap((d, i) => bind(d, `/d${i}`));
  const r = await dockerOut(['run', '--rm', '--user', '0', '--network', 'none', ...mounts, '--entrypoint', 'sh', cfg.image, '-c',
    `chown -R 10001:10001 ${dirs.map((_, i) => `/d${i}`).join(' ')}`]);
  if (r.code !== 0) throw new Error(`prepareDirs failed: ${r.err}`);
}

export interface TurnSpec {
  label: string;
  provider: Provider;
  role: 'analyst' | 'explorer' | 'observer';
  prompt: string;
  workspace: string;                 // host path → /work
  inputs?: string;                   // host path → /inputs (ro)
  published?: string;                // host path → /published (ro)
  authVolumeOverride?: string;       // e.g. an empty volume for the auth-failure test
  /** Sign-in method (default subscription). Selects the credential volume AND the CLI's own login restriction, so a
   *  turn can only ever use the one credential chosen for it (no fallback in either direction). */
  auth?: 'subscription' | 'api';
  model?: string; effort?: string;
  sessionId?: string; resumeSessionId?: string;
  jsonSchema?: string;               // claude: schema JSON string
  outputSchemaHostPath?: string;     // codex: schema file on host (mounted ro)
  systemPrompt?: string;
  tools?: string;
  deadlineMs?: number;
  signal?: AbortSignal;
  onEvent?: (e: NormalizedEvent) => void;
  webSearch?: boolean;               // codex: false disables the provider web tool for this turn
  python?: boolean;                  // default true: add the dlxpython group so the interpreter is executable (A05)
  workspaceReadOnly?: boolean;       // true: /work is mounted read-only (file writing disabled, A05)
  codexShell?: boolean;              // default true: false switches the Codex shell tools off (A05)
}

/** GID of the group that may execute Python inside the runner image (poc/docker/Dockerfile.runner). */
export const PYTHON_GID = '10002';

export interface TurnOutcome {
  label: string; provider: Provider; containerName: string;
  argvSanitized: string[]; proc: Omit<RunResult, 'stdout' | 'stderr'>;
  events: NormalizedEvent[]; result: TurnResult; rawPath: string;
}

export async function runTurn(cfg: LiveConfig, t: TurnSpec): Promise<TurnOutcome> {
  const name = `dlx-${t.label.replace(/[^a-z0-9-]/gi, '-').toLowerCase()}-${randomUUID().slice(0, 8)}`;
  // Strip agent-plantable CLI control files from the workspace before every turn (review finding #8).
  const strip = await dockerOut(['run', '--rm', '--user', '0', '--network', 'none', ...bind(t.workspace, '/w'), '--entrypoint', 'sh', cfg.image, '-c',
    `cd /w && rm -rf ${CONTROL_FILES.map((f) => `'${f}'`).join(' ')}`]);
  if (strip.code !== 0) throw new Error(`workspace preparation failed: ${strip.err}`);
  const api = t.auth === 'api';
  const volName = t.authVolumeOverride ?? (api ? cfg.apiAuthVolume[t.provider] : cfg.authVolume[t.provider]);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(volName)) throw new Error('invalid volume name');
  // File writing disabled (A05): Claude → kernel-level read-only bind mount; Codex → its read-only permission profile
  // (bubblewrap needs to create mount points inside the workspace root, so a read-only mount would stop every command).
  const mounts: string[] = ['--mount', `type=volume,src=${volName},dst=/auth`, ...bind(t.workspace, '/work', t.workspaceReadOnly === true && t.provider === 'claude')];
  if (t.inputs) mounts.push(...bind(t.inputs, '/inputs', true));
  if (t.published) mounts.push(...bind(t.published, '/published', true));
  const env: Record<string, string> = { ...PRIVACY_ENV, HOME: '/home/agent', TERM: 'dumb' };
  if (cfg.proxyUrl) Object.assign(env, { HTTPS_PROXY: cfg.proxyUrl, https_proxy: cfg.proxyUrl, NO_PROXY: '', no_proxy: '' });
  let cliArgs: string[]; let cli: string;
  if (t.provider === 'codex') {
    cli = 'codex';
    env.CODEX_HOME = '/auth/codex';
    mounts.push(...bind(join(cfg.configDir ?? join(REPO, 'poc', 'config'), 'codex.dialectic.config.toml'), '/auth/codex/dialectic.config.toml', true));
    const req: CodexTurnRequest = { workspace: '/work', prompt: t.prompt, model: t.model ?? cfg.models.codex, effort: t.effort ?? cfg.efforts.codex,
      resumeSessionId: t.resumeSessionId, webSearch: t.webSearch, shell: t.codexShell !== false, readOnlyWorkspace: t.workspaceReadOnly === true, noInterpreters: t.python === false };
    if (t.outputSchemaHostPath) { mounts.push(...bind(t.outputSchemaHostPath, '/etc/dialectic/output.schema.json', true)); req.outputSchemaPath = '/etc/dialectic/output.schema.json'; }
    // Native billing guard per turn: the profile forces a ChatGPT login; an API-key turn overrides it with "api", so a
    // ChatGPT login can never be used for an API turn and vice versa (Codex logs out and exits on a mismatch).
    cliArgs = api ? ['-c', 'forced_login_method="api"', ...codexArgs(req)] : codexArgs(req);
  } else {
    cli = 'claude';
    env.CLAUDE_CONFIG_DIR = '/auth/claude';
    // Subscription: forceLoginMethod "claudeai". API key: apiKeyHelper reads the key file inside the API credential
    // volume (never an environment variable, so agent shell commands cannot inherit it; /auth is denied to them).
    mounts.push(...bind(join(cfg.configDir ?? join(REPO, 'poc', 'config'), api ? 'claude.api.settings.json' : 'claude.settings.json'), '/etc/dialectic/claude.settings.json', true));
    const req: ClaudeTurnRequest = { prompt: t.prompt, settingsPath: '/etc/dialectic/claude.settings.json', model: t.model ?? cfg.models.claude,
      effort: t.effort ?? cfg.efforts.claude, sessionId: t.sessionId, resumeSessionId: t.resumeSessionId, jsonSchema: t.jsonSchema,
      appendSystemPrompt: t.systemPrompt, tools: t.tools, addDirs: [t.inputs ? '/inputs' : '', t.published ? '/published' : ''].filter(Boolean) };
    cliArgs = claudeArgs(req);
  }
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const args = ['run', '--rm', '-i', '--name', name, '--label', RUN_LABEL, '--user', '10001:10001', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--security-opt', `seccomp=${cfg.seccompProfile}`, ...apparmorOpt(),
    '--read-only', '--tmpfs', '/tmp:rw,size=512m', '--tmpfs', '/home/agent:rw,uid=10001,gid=10001,size=128m',
    '--pids-limit', String(cfg.pids), '--memory', cfg.memory, '--cpus', cfg.cpus, ...(t.python === false ? [] : ['--group-add', PYTHON_GID]),
    '--network', cfg.network, ...mounts, ...envArgs, cfg.image, cli, ...cliArgs];
  const hostEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !forbiddenPresent({ [k]: v }).length) hostEnv[k] = v;
  mkdirSync(cfg.evidenceDir, { recursive: true });
  const rawPath = join(cfg.evidenceDir, `${t.label}.events.jsonl`);
  const events: NormalizedEvent[] = [];
  const parse = t.provider === 'codex' ? parseCodexLine : parseClaudeLine;
  // Billing guard on EVERY turn: a Claude session whose credential source is not the one chosen for the turn is aborted at init.
  const guard = new AbortController();
  let policyViolation: string | undefined;
  t.signal?.addEventListener('abort', () => guard.abort(), { once: true });
  if (t.signal?.aborted) guard.abort();
  let proc: RunResult;
  try {
    proc = await runBounded({
    cmd: 'docker', args, cwd: REPO, env: hostEnv, stdin: t.prompt, deadlineMs: t.deadlineMs ?? cfg.deadlineMs, signal: guard.signal,
    onStop: () => { void dockerAsync(['kill', name]); },
    onStdoutLine: (line) => { for (const e of parse(line)) {
      events.push(e); appendFileSync(rawPath, JSON.stringify({ at: Date.now(), ...e }) + '\n');
      try { t.onEvent?.(e); } catch { /* observer hook must not break the turn */ }
      // Subscription turns must report apiKeySource "none" (claude.ai login); API-key turns exactly "apiKeyHelper" (the
      // key file of the API credential volume) — any other source would be a different, unchosen billing path.
      if (e.kind === 'init' && (e.data?.apiKeySource !== (api ? 'apiKeyHelper' : 'none') || e.data?.permissionMode !== 'dontAsk' || e.data?.sandbox_enabled !== true)) {
        policyViolation = `runner policy violated at init: apiKeySource=${String(e.data?.apiKeySource)} permissionMode=${String(e.data?.permissionMode)} sandbox=${String(e.data?.sandbox_enabled)}`;
        guard.abort();
      }
    } },
    onStderrLine: (line) => { const e: NormalizedEvent = { kind: 'stderr_text', provider: t.provider, providerType: 'stderr', text: sanitize(line, 2048) }; events.push(e); appendFileSync(rawPath, JSON.stringify({ at: Date.now(), ...e }) + '\n'); },
    });
  } finally {
    // Guarantee: no runner container survives its turn (deadline before create, client crash, …).
    for (let i = 0; i < 5; i++) { await dockerAsync(['rm', '-f', name]); if (await containerGoneAsync(name)) break; await new Promise((r) => setTimeout(r, 2_000)); }
  }
  const result = t.provider === 'codex' ? codexResult(events, proc) : claudeResult(events, proc, !!t.jsonSchema);
  if (policyViolation) Object.assign(result, { status: 'failed', reason: 'auth', detail: policyViolation });
  if (!existsSync(rawPath)) writeFileSync(rawPath, '');
  const { stdout: _o, stderr: _e, ...procMeta } = proc;
  const argvSanitized = args.map((a) => (a === t.prompt ? '[PROMPT via stdin]' : sanitize(a, 512)));
  return { label: t.label, provider: t.provider, containerName: name, argvSanitized, proc: procMeta, events, result, rawPath };
}

export function containerGone(name: string): boolean {
  const r = docker(['ps', '-a', '--filter', `name=^/${name}$`, '--format', '{{.Names}}']);
  return r.code === 0 && r.out.trim() === '';
}

export async function containerGoneAsync(name: string): Promise<boolean> {
  const r = await dockerOut(['ps', '-a', '--filter', `name=^/${name}$`, '--format', '{{.Names}}'], 30_000);
  return r.code === 0 && r.out.trim() === '';
}
