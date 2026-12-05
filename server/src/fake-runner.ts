// Deterministic fake provider runner — FOR TESTS AND UI DEVELOPMENT ONLY (ACCEPTANCE.md: fake adapters solely for
// deterministic tests). Never wired into production startup; results from it are never provider evidence.
import type { NormalizedEvent, TurnResult } from '../../poc/src/events.ts';
import type { ProviderRunner, TurnRequest, TurnOutcome } from './providers.ts';

export interface FakeScript { (req: TurnRequest, n: number): { result: TurnResult; events?: NormalizedEvent[]; delayMs?: number; submitted?: boolean; throws?: string } }

export const turnJson = (message: string, recommendation: 'continue' | 'conclude' = 'continue') =>
  ({ message_markdown: message, recommendation, next_step: 'next', new_insights: ['insight'], unresolved_issues: [], refs: [] });

/** Default script: every turn completes with a schema-valid structured result naming the role and round. */
export const defaultScript: FakeScript = (req, n) => {
  const provider = req.provider === 'openai' ? 'codex' : 'claude';
  const sessionRef = req.resumeRef ?? `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const structured = req.schema === 'turn' ? turnJson(`${req.role} says hello (call ${n})`) : undefined;
  return {
    events: [{ kind: 'session_ref', provider, providerType: 'fake', data: { session_id: sessionRef } },
      { kind: 'tool_start', provider, providerType: 'fake', data: { tool: 'python', input: 'print(2+3)' } },
      { kind: 'tool_end', provider, providerType: 'fake', data: { tool: 'python', output: '5' } }],
    result: { status: 'complete', reason: 'none', sessionRef, structured, finalText: structured ? JSON.stringify(structured) : `${req.role} output ${n}` },
  };
};

export class FakeRunner implements ProviderRunner {
  calls: TurnRequest[] = [];
  script: FakeScript;
  prepared: string[][] = [];
  constructor(script: FakeScript = defaultScript) { this.script = script; }
  reap(): string[] { return []; }
  async prepare(dirs: string[]): Promise<void> { this.prepared.push(dirs); }
  async run(req: TurnRequest): Promise<TurnOutcome> {
    const n = this.calls.push(req);
    const s = this.script(req, n);
    if (s.throws) throw new Error(s.throws);
    for (const e of s.events ?? []) req.onEvent(e);
    if (s.delayMs) {
      const aborted = await new Promise<boolean>((resolve) => {
        if (req.signal.aborted) return resolve(true);
        const t = setTimeout(() => resolve(false), s.delayMs);
        req.signal.addEventListener('abort', () => { clearTimeout(t); resolve(true); }, { once: true });
      });
      if (aborted) return { result: { status: 'partial', reason: 'cancelled', finalText: 'partial text before interrupt' }, events: s.events ?? [], submitted: true };
    }
    return { result: s.result, events: s.events ?? [], submitted: s.submitted ?? true };
  }
}
