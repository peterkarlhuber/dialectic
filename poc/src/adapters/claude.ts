// Claude Code CLI adapter (Anthropic). Verified surface: claude 2.1.337 `--help`, docs
// (code.claude.com/docs: headless, authentication, sandboxing) and a real no-credential capture.
import type { NormalizedEvent, TurnResult, FailureReason } from '../events.ts';
import { sanitize, sanitizeValue } from '../redact.ts';

export interface ClaudeTurnRequest {
  prompt: string;              // via stdin
  settingsPath: string;        // sandbox + permission policy (poc/config/claude.settings.json)
  model?: string;
  effort?: string;             // low|medium|high|xhigh|max (CLI help); verified per model in P02
  jsonSchema?: string;         // JSON schema string for structured final output
  sessionId?: string;          // pre-assigned UUID for a new session
  resumeSessionId?: string;    // native session to resume
  appendSystemPrompt?: string; // role prompt (common.md + role.md + profile)
  tools?: string;              // built-in tools to expose
  addDirs?: string[];          // read-only inputs / published peer artifacts
  includePartial?: boolean;
}

/** Flags that must never be used: bypass sandbox/permissions, silent model substitution, API-only billing. */
const FORBIDDEN = ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--fallback-model',
  '--bare', '--max-budget-usd', 'bypassPermissions', '--chrome'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export function claudeArgs(r: ClaudeTurnRequest): string[] {
  // --restricted: ignores user/project/local settings (only --settings applies) and confines the in-process
  // file tools (Read/Edit/Write/Glob/Grep) to the working directories — the OS sandbox only covers Bash.
  const a = ['-p', '--restricted', '--output-format', 'stream-json', '--verbose', '--settings', r.settingsPath,
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands', '--no-chrome',
    '--tools', r.tools ?? 'Bash,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch'];
  if (r.model) a.push('--model', r.model);
  if (r.effort) { if (!EFFORTS.has(r.effort)) throw new Error(`unsupported claude effort ${r.effort}`); a.push('--effort', r.effort); }
  if (r.jsonSchema) a.push('--json-schema', claudeJsonSchema(r.jsonSchema));
  if (r.resumeSessionId) { if (!UUID.test(r.resumeSessionId)) throw new Error('invalid session id'); a.push('--resume', r.resumeSessionId); }
  else if (r.sessionId) { if (!UUID.test(r.sessionId)) throw new Error('invalid session id'); a.push('--session-id', r.sessionId); }
  if (r.appendSystemPrompt) a.push('--append-system-prompt', r.appendSystemPrompt);
  for (const d of r.addDirs ?? []) a.push('--add-dir', d);
  if (r.includePartial) a.push('--include-partial-messages');
  for (const f of FORBIDDEN) if (a.includes(f)) throw new Error(`forbidden claude flag ${f}`);
  return a;
}

/** Claude Code's --json-schema validator knows no draft-2020-12 meta-schema (live P08, 2.1.337: "no schema with key or
 * ref https://json-schema.org/draft/2020-12/schema"), so the `$schema` declaration is dropped; the rules stay unchanged. */
export function claudeJsonSchema(text: string): string {
  const o = JSON.parse(text) as Record<string, unknown>;
  delete o.$schema;
  return JSON.stringify(o);
}

function str(v: unknown): string | undefined { return typeof v === 'string' ? v : undefined; }

export function parseClaudeLine(line: string): NormalizedEvent[] {
  let o: Record<string, unknown>;
  try { o = JSON.parse(line); } catch {
    return [{ kind: 'stderr_text', provider: 'claude', providerType: 'non-json', text: sanitize(line, 2048) }];
  }
  const t = str(o.type) ?? 'missing-type';
  const st = str(o.subtype);
  const pt = st ? `${t}/${st}` : t;
  const ev = (kind: NormalizedEvent['kind'], extra: Partial<NormalizedEvent> = {}): NormalizedEvent =>
    ({ kind, provider: 'claude', providerType: pt, ...extra });
  if (t === 'system' && st === 'init') {
    return [ev('session_ref', { data: { session_id: str(o.session_id) } }),
      ev('init', { data: sanitizeValue({ model: o.model, tools: o.tools, mcp_servers: o.mcp_servers, permissionMode: o.permissionMode,
        apiKeySource: o.apiKeySource, claude_code_version: o.claude_code_version, sandbox_enabled: o.sandbox_enabled,
        analytics_disabled: o.analytics_disabled, plugins: o.plugins }, 1024) as Record<string, unknown> })];
  }
  if (t === 'assistant' || t === 'user') {
    const msg = (o.message ?? {}) as Record<string, unknown>;
    const content = Array.isArray(msg.content) ? msg.content as Array<Record<string, unknown>> : [];
    const out: NormalizedEvent[] = [];
    if (t === 'assistant' && str(o.error)) {
      out.push(ev('error', { terminal: false, text: sanitize(`${str(o.error)}${str(o.api_error) ? ':' + str(o.api_error) : ''} ${content.map((c) => str(c.text) ?? '').join(' ')}`, 4096) }));
      return out;
    }
    for (const c of content) {
      const ct = str(c.type);
      if (t === 'assistant' && ct === 'text') out.push(ev('message_final', { text: sanitize(str(c.text) ?? '', 262_144) }));
      else if (t === 'assistant' && ct === 'tool_use') {
        const name = str(c.name) ?? 'tool';
        const input = (c.input ?? {}) as Record<string, unknown>;
        if (name === 'TodoWrite') out.push(ev('plan', { data: sanitizeValue({ id: c.id, todos: input.todos }) as Record<string, unknown> }));
        else out.push(ev('tool_start', { data: sanitizeValue({ id: c.id, tool: name, input }, 4096) as Record<string, unknown> }));
      } else if (t === 'user' && ct === 'tool_result') {
        const body = Array.isArray(c.content) ? (c.content as Array<Record<string, unknown>>).map((x) => str(x.text) ?? '').join('\n') : str(c.content) ?? '';
        out.push(ev('tool_end', { data: { id: c.tool_use_id, is_error: c.is_error === true, output: sanitize(body, 8192) } }));
      } else if (t === 'assistant' && (ct === 'server_tool_use' || ct === 'web_search_tool_result')) {
        out.push(ev('source', { data: sanitizeValue(c, 4096) as Record<string, unknown> }));
      }
      // 'thinking' blocks are deliberately not surfaced as content (no hidden chain-of-thought claims).
    }
    return out;
  }
  if (t === 'stream_event') {
    const e = (o.event ?? {}) as Record<string, unknown>;
    const d = (e.delta ?? {}) as Record<string, unknown>;
    if (str(d.type) === 'text_delta') return [ev('message_delta', { text: sanitize(str(d.text) ?? '', 65_536) })];
    return [];
  }
  if (t === 'result') {
    const isErr = o.is_error === true;
    const out: NormalizedEvent[] = [ev('usage', { data: sanitizeValue({ usage: o.usage, modelUsage: o.modelUsage, duration_ms: o.duration_ms, num_turns: o.num_turns, total_cost_usd_reported: o.total_cost_usd }) as Record<string, unknown> })];
    // NOTE (real capture): result.subtype can be "success" while is_error=true. Never trust subtype alone.
    out.push(ev('result', { terminal: true, text: sanitize(str(o.result) ?? '', 262_144),
      data: sanitizeValue({ is_error: isErr, api_error: o.api_error, terminal_reason: o.terminal_reason, structured_output: o.structured_output,
        stop_reason: o.stop_reason, permission_denials: o.permission_denials, session_id: o.session_id }, 65_536) as Record<string, unknown> }));
    return out;
  }
  return [ev('unknown', { data: sanitizeValue(o, 2048) as Record<string, unknown> })];
}

export function classifyClaude(apiError: string | undefined, text: string): FailureReason {
  const s = `${apiError ?? ''} ${text}`.toLowerCase();
  if (/no_credential|authentication_failed|not logged in|login expired|oauth|401|invalid api key/.test(s)) return 'auth';
  if (/rate_limit|usage limit|quota|429|overloaded|limit reached|out of (extra )?usage|credit balance|billing/.test(s)) return 'quota';
  if (/model.*(not found|not available|not supported|invalid)|unknown model/.test(s)) return 'unsupported_model';
  if (/econnrefused|enotfound|network|connection|timed? ?out|socket/.test(s)) return 'network';
  return 'unknown';
}

export function claudeResult(events: NormalizedEvent[], proc: { exitCode: number | null; timedOut: boolean; cancelled: boolean; truncated?: boolean }, expectStructured = false): TurnResult {
  const sessionRef = events.find((e) => e.kind === 'session_ref')?.data?.session_id as string | undefined;
  const res = events.find((e) => e.kind === 'result');
  const usage = events.filter((e) => e.kind === 'usage').at(-1)?.data;
  const lastText = events.filter((e) => e.kind === 'message_final').at(-1)?.text;
  const finalText = res?.text || lastText;
  const structured = res?.data?.structured_output;
  if (proc.cancelled) return { status: lastText ? 'partial' : 'failed', reason: 'cancelled', sessionRef, finalText: lastText, usage };
  if (proc.timedOut) return { status: lastText ? 'partial' : 'failed', reason: 'timeout', sessionRef, finalText: lastText, usage };
  if (proc.truncated) return { status: lastText ? 'partial' : 'failed', reason: 'invalid_output', sessionRef, finalText: lastText, usage, detail: 'output size limit reached' };
  if (!res) return { status: 'unknown', reason: proc.exitCode === 0 ? 'unknown' : 'process', sessionRef, finalText: lastText, usage };
  if (res.data?.is_error === true) {
    const errText = events.filter((e) => e.kind === 'error').map((e) => e.text).join(' ') + ' ' + (res.text ?? '');
    return { status: 'failed', reason: classifyClaude(res.data?.api_error as string | undefined, errText), sessionRef, usage, detail: sanitize(errText, 2048) };
  }
  if (proc.exitCode !== 0 || !/\/success$/.test(res.providerType)) {
    return { status: lastText ? 'partial' : 'failed', reason: 'process', sessionRef, finalText: lastText, usage, detail: `exit ${proc.exitCode}, ${res.providerType}` };
  }
  if (expectStructured && (structured === undefined || structured === null)) {
    return { status: 'partial', reason: 'invalid_output', sessionRef, finalText, usage, detail: 'structured output requested but missing' };
  }
  return { status: 'complete', reason: 'none', sessionRef, finalText, structured, usage };
}
