// Bounded process runner: argv only (no shell), allowlisted environment, own process group,
// hard deadline, cooperative cancel, kill of the whole process tree, bounded output capture.
import { spawn } from 'node:child_process';

/** Variables that would silently switch a CLI from subscription auth to API billing, or leak secrets. */
export const FORBIDDEN_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_PROFILE',
  'OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_BASE_URL',
] as const;

const BASE_ALLOW = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'TERM', 'HOME', 'USER', 'TMPDIR',
  'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];

/** Opt-outs that keep the official CLIs from sending non-essential traffic (SECURITY.md: no telemetry). */
export const PRIVACY_ENV: Record<string, string> = {
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
};

export function buildEnv(source: NodeJS.ProcessEnv, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of BASE_ALLOW) { const v = source[k]; if (v !== undefined) env[k] = v; }
  Object.assign(env, PRIVACY_ENV, extra);
  for (const k of FORBIDDEN_ENV) {
    if (k in env) throw new Error(`refusing to pass forbidden variable ${k} to an agent process`);
  }
  return env;
}

/** Returns forbidden variables present in the parent environment (used by doctor/live gating). */
export function forbiddenPresent(source: NodeJS.ProcessEnv): string[] {
  return FORBIDDEN_ENV.filter((k) => source[k] !== undefined && source[k] !== '');
}

export interface RunOptions {
  cmd: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin?: string;
  deadlineMs: number;
  graceMs?: number;
  maxOutputBytes?: number;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
  signal?: AbortSignal;
  /** Called once when the run is being stopped (timeout/cancel/overflow), e.g. to `docker kill` a container. */
  onStop?: (why: 'timeout' | 'cancel' | 'overflow') => void;
}

export interface RunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
  stdout: string;
  stderr: string;
  truncated: boolean;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  pid?: number;
}

function killGroup(pid: number | undefined, sig: NodeJS.Signals): void {
  if (!pid) return;
  try { process.kill(-pid, sig); } catch { /* group already gone */ }
}

export function runBounded(o: RunOptions): Promise<RunResult> {
  const grace = o.graceMs ?? 3_000;
  if (!Number.isFinite(o.deadlineMs) || o.deadlineMs <= 0) throw new Error('deadlineMs must be a positive number');
  const maxBytes = o.maxOutputBytes ?? 8 * 1024 * 1024;
  const t0 = Date.now();
  const startedAt = new Date(t0).toISOString();
  return new Promise((resolve) => {
    let stdout = '', stderr = '', bytes = 0, truncated = false;
    let timedOut = false, cancelled = false, settled = false;
    let outBuf = '', errBuf = '';
    const child = spawn(o.cmd, o.args, {
      cwd: o.cwd, env: o.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stopping = false;
    const stopTree = (why: 'timeout' | 'cancel' | 'overflow') => {
      if (!stopping) { stopping = true; try { o.onStop?.(why); } catch { /* best effort */ } }
      killGroup(child.pid, 'SIGTERM');
      setTimeout(() => killGroup(child.pid, 'SIGKILL'), grace).unref();
    };
    const timer = setTimeout(() => { timedOut = true; stopTree('timeout'); }, o.deadlineMs);
    const onAbort = () => { cancelled = true; stopTree('cancel'); };
    if (o.signal?.aborted) onAbort(); else o.signal?.addEventListener('abort', onAbort, { once: true });

    const take = (s: string, which: 'out' | 'err') => {
      bytes += Buffer.byteLength(s);
      if (bytes > maxBytes) { if (!truncated) { truncated = true; stopTree('overflow'); } return; }
      if (which === 'out') {
        stdout += s; outBuf += s;
        let i; while ((i = outBuf.indexOf('\n')) >= 0) { const line = outBuf.slice(0, i); outBuf = outBuf.slice(i + 1); if (line.trim()) o.onStdoutLine?.(line); }
      } else {
        stderr += s; errBuf += s;
        let i; while ((i = errBuf.indexOf('\n')) >= 0) { const line = errBuf.slice(0, i); errBuf = errBuf.slice(i + 1); if (line.trim()) o.onStderrLine?.(line); }
      }
    };
    // setEncoding keeps multi-byte UTF-8 characters intact across chunk boundaries.
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c: string) => take(c, 'out'));
    child.stderr.on('data', (c: string) => take(c, 'err'));
    child.stdin.on('error', () => { /* child may exit before reading stdin */ });
    if (o.stdin !== undefined) child.stdin.end(o.stdin); else child.stdin.end();

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null, spawnError?: string) => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      if (outBuf.trim()) o.onStdoutLine?.(outBuf);
      if (errBuf.trim()) o.onStderrLine?.(errBuf);
      // Make sure no orphaned grandchildren survive the turn.
      killGroup(child.pid, 'SIGKILL');
      const t1 = Date.now();
      resolve({ exitCode, signal, timedOut, cancelled, spawnError, stdout, stderr, truncated,
        startedAt, endedAt: new Date(t1).toISOString(), durationMs: t1 - t0, pid: child.pid });
    };
    child.on('error', (e) => finish(null, null, e.message));
    child.on('close', (code, sig) => finish(code, sig));
  });
}
