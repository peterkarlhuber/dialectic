// Model / reasoning-effort evidence from machine-readable CLI output (audit A02). Distinguishes
//   requested  — what Dialectic passed on the command line,
//   accepted   — the CLI and provider completed the call with that explicit flag (no rejection),
//   observed   — a value reported back in machine-readable output, with its source,
//   verified   — observed from a PROVIDER-reported source and equal to the requested value.
// Nothing is inferred from documentation and no provider metadata is invented. What cannot be observed stays
// "unverified"; a contrary observation is a "mismatch" (silent substitution → refused).
//
// Sources (pinned CLIs, inspected 2026-12-05; field names are confirmed by the live gates P02/P07):
//  * Claude Code stream-json: system/init.model = model resolved by the CLI (CLI-reported);
//    result.modelUsage = per-model usage keyed by the model id the API responded with (provider-reported).
//    No machine-readable echo of the effort level exists → effort can never be "verified" for Claude.
//  * Codex exec --json: no model or effort field in the JSONL stream. The CLI logs
//    "server reported model X while requested model was Y" and emits model_reroute events when the
//    provider serves a different model; such text in the stream/stderr is treated as a mismatch.
//    Without a provider echo, model and effort stay "unverified" (accepted only).
import type { NormalizedEvent } from './events.ts';

export type EvidenceLevel = 'verified' | 'unverified' | 'mismatch';
export interface PropertyEvidence {
  requested: string; accepted: boolean; observed: string | null; observed_source: string | null; status: EvidenceLevel; note?: string;
}
export interface ModelEvidence { model: PropertyEvidence; effort: PropertyEvidence; auxiliary_models: string[] }

/** Requested id equals an observed id, or the observed id is the requested alias plus a date/version suffix. */
export function sameModel(requested: string, observed: string): boolean {
  if (requested === observed) return true;
  return observed.startsWith(`${requested}-`) && /^-?\d{6,8}$|^-v?\d+(\.\d+)*$/.test(observed.slice(requested.length));
}

const REROUTE = /server reported model\s+([\w.:[\]-]+)\s+while requested model was\s+([\w.:[\]-]+)/i;

export function modelEvidence(provider: 'codex' | 'claude', requested: { model: string; effort: string }, events: NormalizedEvent[], completed: boolean): ModelEvidence {
  const model: PropertyEvidence = { requested: requested.model, accepted: completed, observed: null, observed_source: null, status: 'unverified' };
  const effort: PropertyEvidence = { requested: requested.effort, accepted: completed, observed: null, observed_source: null, status: 'unverified',
    note: provider === 'claude' ? 'Claude Code emits no machine-readable effort echo' : 'Codex exec JSONL emits no effort echo' };
  let auxiliary: string[] = [];
  if (provider === 'claude') {
    const init = events.find((e) => e.kind === 'init')?.data as { model?: unknown } | undefined;
    const usage = events.filter((e) => e.kind === 'usage').at(-1)?.data as { modelUsage?: unknown } | undefined;
    const used = usage?.modelUsage && typeof usage.modelUsage === 'object' ? Object.keys(usage.modelUsage as object) : [];
    if (used.length) {
      const hit = used.find((m) => sameModel(requested.model, m));
      auxiliary = used.filter((m) => m !== hit);
      model.observed = hit ?? used.join(', '); model.observed_source = 'claude result.modelUsage (provider-reported)';
      model.status = hit ? 'verified' : 'mismatch';
      if (hit && auxiliary.length) model.note = `auxiliary models also used by the CLI: ${auxiliary.join(', ')}`;
    } else if (typeof init?.model === 'string') {
      model.observed = init.model; model.observed_source = 'claude system/init.model (CLI-reported, not provider-confirmed)';
      model.status = sameModel(requested.model, init.model) ? 'unverified' : 'mismatch';
    }
  } else {
    for (const e of events) {
      const text = `${e.text ?? ''} ${e.providerType.includes('reroute') ? JSON.stringify(e.data ?? {}) : ''}`;
      const m = REROUTE.exec(text);
      if (m && !sameModel(requested.model, m[1]!)) { model.observed = m[1]!; model.observed_source = 'codex server-reported model warning'; model.status = 'mismatch'; break; }
      if (/model_reroute/i.test(e.providerType)) { model.observed = String((e.data as { to_model?: unknown } | undefined)?.to_model ?? 'rerouted'); model.observed_source = 'codex model_reroute event'; model.status = 'mismatch'; break; }
    }
    if (model.status !== 'mismatch') model.note = 'Codex exec does not echo the served model; accepted with explicit -m, no reroute observed';
  }
  if (!completed && model.status !== 'mismatch') model.status = 'unverified';
  return { model, effort, auxiliary_models: auxiliary };
}

/** Capability status from evidence: verified only if BOTH properties are provider-verified. */
export function capabilityStatus(ev: ModelEvidence, completed: boolean): 'verified' | 'accepted' | 'unsupported' | 'unknown' {
  if (ev.model.status === 'mismatch' || ev.effort.status === 'mismatch') return 'unsupported';
  if (!completed) return 'unknown';
  return ev.model.status === 'verified' && ev.effort.status === 'verified' ? 'verified' : 'accepted';
}
