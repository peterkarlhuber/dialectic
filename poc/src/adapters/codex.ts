// Codex CLI adapter (OpenAI). Verified surface: codex-cli 0.174.0 `--help` + official docs
// (learn.chatgpt.com/docs/non-interactive-mode). Item field names marked VERIFY are taken from
// documentation and must be confirmed against a sanitized live capture (gate P07).
import type { NormalizedEvent, TurnResult, FailureReason } from '../events.ts';
import { sanitize, sanitizeValue } from '../redact.ts';

export interface CodexTurnRequest {
  workspace: string;           // agent-writable working root (-C)
  prompt: string;              // sent via stdin, never interpolated into a shell
  model?: string;              // must come from the verified capability table
  effort?: string;             // model_reasoning_effort value, verified
  outputSchemaPath?: string;   // JSON schema file for the final message
  lastMessagePath?: string;    // -o target
  resumeSessionId?: string;    // native thread id
  ephemeral?: boolean;
  profile?: string;            // CODEX_HOME/<profile>.config.toml, default "dialectic"
  webSearch?: boolean;         // false → web_search="disabled" for this turn (owner tool permission)
  shell?: boolean;             // false → shell tools off for this turn (features.shell_tool / unified_exec)
  readOnlyWorkspace?: boolean; // true → permission profile "dialectic_ro" (workspace read-only inside the CLI sandbox)
  noInterpreters?: boolean;    // true → Node is denied inside the CLI sandbox (Python/Perl are locked by the image group)
}

const DANGEROUS = ['--dangerously-bypass-approvals-and-sandbox', 'danger-full-access', '--full-auto', '--trust'];

export function codexArgs(r: CodexTurnRequest): string[] {
  const a: string[] = ['exec', '--json', '--strict-config', '-p', r.profile ?? 'dialectic', '--skip-git-repo-check',
    '--color', 'never', '-C', r.workspace];
  if (r.model) a.push('-m', r.model);
  if (r.effort) a.push('-c', `model_reasoning_effort="${r.effort.replace(/[^a-z_]/gi, '')}"`);
  if (r.webSearch === false) a.push('-c', 'web_search="disabled"');
  if (r.shell === false) a.push('-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false');
  if (r.readOnlyWorkspace) a.push('-c', 'default_permissions="dialectic_ro"');
  // Owner switched code execution ("Python") off but the shell stays for reading/writing files: deny the Node binary
  // inside the sandbox too, so `node -e` is no way around the switch (audit A05). Verified by sandbox-test.
  if (r.noInterpreters) a.push('-c', `permissions.${r.readOnlyWorkspace ? 'dialectic_ro' : 'dialectic'}.filesystem./usr/local/bin/node="deny"`);
  if (r.outputSchemaPath) a.push('--output-schema', r.outputSchemaPath);
  if (r.lastMessagePath) a.push('-o', r.lastMessagePath);
  if (r.ephemeral) a.push('--ephemeral');
  if (r.resumeSessionId) {
    if (!/^[0-9a-f-]{36}$/i.test(r.resumeSessionId)) throw new Error('invalid codex session id');
    a.push('resume', r.resumeSessionId);
  }
  a.push('-'); // prompt from stdin
  for (const d of DANGEROUS) if (a.includes(d)) throw new Error(`dangerous codex flag ${d}`);
  return a;
}

function str(v: unknown): string | undefined { return typeof v === 'string' ? v : undefined; }

export function parseCodexLine(line: string): NormalizedEvent[] {
  let o: Record<string, unknown>;
  try { o = JSON.parse(line); } catch {
    return [{ kind: 'stderr_text', provider: 'codex', providerType: 'non-json', text: sanitize(line, 2048) }];
  }
  const t = str(o.type) ?? 'missing-type';
  const ev = (kind: NormalizedEvent['kind'], extra: Partial<NormalizedEvent> = {}): NormalizedEvent =>
    ({ kind, provider: 'codex', providerType: t, ...extra });
  switch (t) {
    case 'thread.started': return [ev('session_ref', { data: { session_id: str(o.thread_id) } })];
    case 'turn.started': return [];
    case 'turn.completed': return [ev('usage', { data: sanitizeValue(o.usage) as Record<string, unknown> }), ev('result', { terminal: true, data: { ok: true } })];
    case 'turn.failed': {
      const err = (o.error ?? {}) as Record<string, unknown>;
      return [ev('error', { terminal: true, text: sanitize(str(err.message) ?? 'turn failed', 4096) })];
    }
    case 'error': return [ev('error', { terminal: false, text: sanitize(str(o.message) ?? '', 4096) })];
  }
  if (t.startsWith('item.')) {
    const item = (o.item ?? {}) as Record<string, unknown>;
    const it = str(item.type) ?? 'unknown';
    const done = t === 'item.completed';
    const pt = `${t}:${it}`;
    const e = (kind: NormalizedEvent['kind'], extra: Partial<NormalizedEvent> = {}): NormalizedEvent =>
      ({ kind, provider: 'codex', providerType: pt, ...extra });
    switch (it) {
      case 'agent_message': return done ? [e('message_final', { text: sanitize(str(item.text) ?? '', 262_144) })] : [];
      case 'reasoning': return done ? [e('reasoning_summary', { text: sanitize(str(item.text) ?? '', 16_384) })] : [];
      case 'command_execution': // VERIFY fields: command, aggregated_output, exit_code, status
        return [e(done ? 'tool_end' : 'tool_start', { data: sanitizeValue({ id: item.id, tool: 'shell', command: item.command,
          exit_code: item.exit_code, status: item.status, output: done ? item.aggregated_output : undefined }, 8192) as Record<string, unknown> })];
      case 'file_change': // VERIFY fields: changes[{path,kind}], status
        return done ? [e('artifact', { data: sanitizeValue({ id: item.id, changes: item.changes, status: item.status }) as Record<string, unknown> })] : [];
      case 'mcp_tool_call':
        return [e(done ? 'tool_end' : 'tool_start', { data: sanitizeValue({ id: item.id, tool: `mcp:${str(item.server)}/${str(item.tool)}`, status: item.status }) as Record<string, unknown> })];
      case 'web_search': // VERIFY fields: query (and possibly action/url)
        return [e(done ? 'source' : 'tool_start', { data: sanitizeValue({ id: item.id, tool: 'web_search', query: item.query, action: item.action }) as Record<string, unknown> })];
      case 'todo_list': return [e('plan', { data: sanitizeValue({ id: item.id, items: item.items }) as Record<string, unknown> })];
      case 'error': return [e('error', { terminal: false, text: sanitize(str(item.message) ?? '', 4096) })];
    }
    return [e('unknown', { data: sanitizeValue(item, 2048) as Record<string, unknown> })];
  }
  return [ev('unknown', { data: sanitizeValue(o, 2048) as Record<string, unknown> })];
}

export function classifyCodexText(text: string): FailureReason {
  const s = text.toLowerCase();
  if (/not logged in|unauthori[sz]ed|401|invalid.*(token|credential)|login|refresh token|expired/.test(s)) return 'auth';
  if (/usage limit|rate limit|429|quota|too many requests|limit reached|billing|insufficient.*(credit|funds|balance)/.test(s)) return 'quota';
  if (/model.*(not (found|supported|available))|unsupported model|does not exist/.test(s)) return 'unsupported_model';
  if (/connection failed|error sending request|dns|lookup address|network|timed out|stream disconnected/.test(s)) return 'network';
  return 'unknown';
}

/** Fold a complete Codex event list + process outcome into a terminal result. */
export function codexResult(events: NormalizedEvent[], proc: { exitCode: number | null; timedOut: boolean; cancelled: boolean; truncated?: boolean }): TurnResult {
  const sessionRef = events.find((e) => e.kind === 'session_ref')?.data?.session_id as string | undefined;
  const finals = events.filter((e) => e.kind === 'message_final');
  const finalText = finals.at(-1)?.text;
  const usage = events.filter((e) => e.kind === 'usage').at(-1)?.data;
  const ok = events.some((e) => e.kind === 'result' && e.terminal);
  const termErr = events.find((e) => e.kind === 'error' && e.terminal);
  if (proc.cancelled) return { status: finalText ? 'partial' : 'failed', reason: 'cancelled', sessionRef, finalText, usage };
  if (proc.timedOut) return { status: finalText ? 'partial' : 'failed', reason: 'timeout', sessionRef, finalText, usage };
  if (proc.truncated) return { status: finalText ? 'partial' : 'failed', reason: 'invalid_output', sessionRef, finalText, usage, detail: 'output size limit reached' };
  if (ok && proc.exitCode === 0 && finalText !== undefined) return { status: 'complete', reason: 'none', sessionRef, finalText, usage };
  if (termErr) return { status: finalText ? 'partial' : 'failed', reason: classifyCodexText(termErr.text ?? ''), sessionRef, finalText, usage, detail: termErr.text };
  const lastErr = events.filter((e) => e.kind === 'error').at(-1);
  if (lastErr) return { status: 'failed', reason: classifyCodexText(lastErr.text ?? ''), sessionRef, finalText, usage, detail: lastErr.text };
  // Non-zero exit before any thread was started: nothing reached the provider → failed (classified from stderr).
  if (!sessionRef && proc.exitCode !== 0) {
    const err = events.filter((e) => e.kind === 'stderr_text').map((e) => e.text ?? '').join('\n');
    const r = classifyCodexText(err);
    return { status: 'failed', reason: r === 'unknown' ? 'process' : r, usage, detail: sanitize(err, 2048) };
  }
  // Process ended without a terminal provider record after submission: we do not know what the provider did.
  return { status: 'unknown', reason: proc.exitCode === 0 ? 'unknown' : 'process', sessionRef, finalText, usage };
}
