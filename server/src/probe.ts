// Capability verification by a minimal REAL call (F-005, F-071, audit A02/A03). Uses one tiny subscription turn per
// pair and is only run on explicit owner request (authorize_live_call). Never assumes support from documentation.
// The result separates requested / accepted / observed / verified model and effort (poc/src/model-evidence.ts);
// a different observed model is refused as substitution. This is an isolated, owner-authorized TEST call
// (purpose 'capability_probe': fixed marker prompt, every tool disabled, no discussion content), so it does not
// require the production security clearance — otherwise the clearance could never be obtained.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync, rmSync } from 'node:fs';
import type { Db } from './db.ts';
import { AppError } from './db.ts';
import { checkCandidate, recordCapability, getCapability, type Capability } from './capabilities.ts';
import type { ProviderRunner } from './providers.ts';
import type { NormalizedEvent } from '../../poc/src/events.ts';
import { modelEvidence, capabilityStatus } from '../../poc/src/model-evidence.ts';

const inflight = new Set<string>();

export async function verifyCapability(db: Db, runner: ProviderRunner, workRoot: string, provider: string, model: string, effort: string, o: { deadlineMs?: number } = {}): Promise<Capability> {
  checkCandidate(provider, model, effort);
  const key = `${provider}/${model}/${effort}`;
  // Double submission guard: one probe per pair at a time (each probe is a real, quota-consuming call).
  if (inflight.has(key)) throw new AppError(409, 'probe_running', 'a verification for this pair is already running');
  inflight.add(key);
  const dir = join(workRoot, '_probe', randomUUID());
  try {
    mkdirSync(dir, { recursive: true });
    await runner.prepare([dir]); // A03: the workspace must be owned by the agent UID BEFORE the container starts
    const events: NormalizedEvent[] = [];
    const marker = `DLX-PROBE-${randomUUID().slice(0, 8)}`;
    const out = await runner.run({ runId: randomUUID(), discussionId: '00000000-0000-4000-8000-000000000000', role: provider === 'openai' ? 'analyst' : 'explorer', provider, model, effort,
      purpose: 'capability_probe',
      systemPrompt: 'Capability probe. Reply with the exact marker only.', prompt: `Reply with exactly: ${marker}`, workspace: dir,
      tools: { web: false, read_inputs: false, python: false, write_artifacts: false }, deadlineMs: o.deadlineMs ?? 180_000, signal: new AbortController().signal, onEvent: (e) => events.push(e) });
    const r = out.result;
    const all = out.events.length ? out.events : events;
    const init = all.find((e) => e.kind === 'init')?.data as { claude_code_version?: string } | undefined;
    const completed = r.status === 'complete' && (r.finalText ?? '').includes(marker);
    const ev = modelEvidence(provider === 'openai' ? 'codex' : 'claude', { model, effort }, all, completed);
    let status = capabilityStatus(ev, completed);
    let detail: string;
    if (status === 'unsupported') detail = `requested ${model} but observed ${ev.model.observed} (${ev.model.observed_source}) — substitution refused`;
    else if (completed) detail = status === 'verified' ? 'model and effort confirmed by provider-reported output'
      : `call completed; model ${ev.model.status}${ev.model.observed ? ` (${ev.model.observed_source})` : ''}, effort ${ev.effort.status} — accepted, not fully verifiable with official CLI output`;
    else if (r.reason === 'unsupported_model') { status = 'unsupported'; detail = r.detail ?? 'model rejected by the CLI'; }
    else detail = `probe ${r.status} (${r.reason})${r.detail ? `: ${r.detail}` : ''} — not verified`;
    recordCapability(db, { provider, model, effort, status, cli_version: init?.claude_code_version ?? null, detail: detail.slice(0, 1000), evidence_json: JSON.stringify(ev) });
    return getCapability(db, provider, model, effort)!;
  } finally {
    inflight.delete(key);
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort: agent-owned leftovers stay under _probe */ }
  }
}

export function requireAuthorization(flag: unknown): void {
  if (flag !== true) throw new AppError(400, 'authorization_required', 'verification makes one small real call on your subscription; confirm with authorize_live_call=true');
}
