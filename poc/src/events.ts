// Normalized provider event model (ARCHITECTURE.md → provider adapter contract).
// Only fields actually emitted by a provider are filled; nothing is synthesized.

export type Provider = 'codex' | 'claude';

export type EventKind =
  | 'session_ref'      // native session/thread id announced by the CLI
  | 'init'             // provider init/capability snapshot (model, tools, sandbox flag …)
  | 'message_delta'    // partial assistant text (provisional)
  | 'message_final'    // complete assistant message text
  | 'reasoning_summary'// provider-emitted reasoning summary item (never reconstructed)
  | 'plan'             // provider-emitted plan / todo list
  | 'tool_start'
  | 'tool_end'
  | 'artifact'         // file change reported by the provider
  | 'source'           // web search / fetch reported by the provider
  | 'usage'            // token usage exactly as emitted
  | 'error'            // provider error event (terminal flag says whether it ended the turn)
  | 'result'           // provider terminal result record
  | 'stderr_text'
  | 'unknown';         // unrecognized event, kept sanitized and size-bounded

export interface NormalizedEvent {
  kind: EventKind;
  provider: Provider;
  /** provider event type string, e.g. "item.completed" or "assistant" */
  providerType: string;
  text?: string;
  data?: Record<string, unknown>;
  terminal?: boolean;
}

export type TerminalStatus = 'complete' | 'partial' | 'failed' | 'unknown';
export type FailureReason =
  | 'none'
  | 'auth'            // not logged in / expired / invalid credential
  | 'quota'           // usage / rate limit reached
  | 'network'         // provider unreachable
  | 'timeout'         // application deadline reached
  | 'cancelled'       // user/controller interrupt
  | 'unsupported_model'
  | 'invalid_output'  // missing or schema-invalid structured output
  | 'not_installed'
  | 'process'         // non-zero exit without a better classification
  | 'policy'          // refused by Dialectic before submission (security clearance, runner policy)
  | 'model_mismatch'  // provider served a different model than requested (substitution refused)
  | 'unknown';

export interface TurnResult {
  status: TerminalStatus;
  reason: FailureReason;
  sessionRef?: string;
  finalText?: string;
  structured?: unknown;
  usage?: Record<string, unknown>;
  detail?: string;
}
