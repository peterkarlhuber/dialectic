// Shared deterministic fake scripts for controller/API tests.
import type { Clock } from '../src/controller.ts';
import { defaultScript, type FakeScript } from '../src/fake-runner.ts';
import type { TurnRequest } from '../src/providers.ts';

export class FakeClock implements Clock { t = 0; now() { return this.t; } }

/** Observer-aware script: notebook and report outputs are derived from the watermark stated in the prompt. */
export function scripted(over: (req: TurnRequest, n: number) => ReturnType<FakeScript> | undefined = () => undefined, clock?: FakeClock, msPerTurn = 1000): FakeScript {
  return (req, n) => {
    if (clock) clock.t += msPerTurn;
    const o = over(req, n); if (o) return o;
    const ts = Number(/through_seq = (\d+)/.exec(req.prompt)?.[1] ?? 0);
    if (req.schema === 'notebook-update') {
      const base = Number(/base_version = (\d+)/.exec(req.prompt)?.[1] ?? 0);
      const msg = /([0-9a-f-]{36}) \((analyst|explorer) r\d+\)/.exec(req.prompt)?.[1];
      const v = { base_version: base, through_seq: ts, overview: `Overview at ${ts}`, changes: [{ operation: 'create', item_id: null, expected_revision: null, type: 'hypothesis', title: `H at ${ts}`, body: 'body',
        lifecycle: 'active', evidence_status: 'unverified', positions: msg ? [{ actor: 'analyst', statement: 'claims', refs: [{ kind: 'message', id: msg }] }] : [], refs: [], reason: 'new in this window' }] };
      return { result: { status: 'complete', reason: 'none', structured: v, sessionRef: '00000000-0000-4000-8000-0000000000aa' } };
    }
    if (req.schema === 'review') {
      const hash = /draft_sha256 = ([a-f0-9]{64})/.exec(req.prompt)?.[1] ?? '0'.repeat(64);
      const v = { draft_sha256: hash, reviewer: req.role, findings: [{ code: `${req.role}-clarity`, severity: 'low', description: `${req.role}: state the counterexample explicitly`, recommendation: 'add n=40', refs: [] }], limitations: [] };
      return { result: { status: 'complete', reason: 'none', structured: v } };
    }
    if (req.schema === 'report') {
      const profile = /profile = ([a-z_]+)/.exec(req.prompt)?.[1] ?? 'auto';
      const ids = [...new Set([...req.prompt.matchAll(/FINDING ((?:E\d+-)?R[AE]\d+)/g)].map((m) => m[1]!))];
      const revised = /REVISION of the final report/.test(req.prompt);
      const v = { title: 'Final report', profile, through_seq: ts, summary_markdown: revised ? 'Summary (revised)' : 'Summary', report_markdown: `## Findings\n$e^{i\\pi}+1=0$ ✓${revised ? '\n\nCounterexample: n=40.' : ''}\n\n## Idea provenance\nOwner input; discussion ideas.`,
        limitations: ['fake provider'], unresolved_questions: [], refs: [], review_dispositions: ids.map((id) => ({ finding_id: id, status: 'applied', reason: 'added', refs: [] })) };
      return { result: { status: 'complete', reason: 'none', structured: v } };
    }
    return defaultScript(req, n);
  };
}

