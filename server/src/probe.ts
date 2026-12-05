// Capability verification by a minimal REAL call (F-005, F-071). Uses one tiny subscription turn per pair and
// is only run on explicit owner request (authorize_live_call). Never assumes support from documentation.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { Db } from './db.ts';
import { AppError } from './db.ts';
import { checkCandidate, recordCapability, getCapability, type Capability } from './capabilities.ts';
import type { ProviderRunner } from './providers.ts';
import type { NormalizedEvent } from '../../poc/src/events.ts';

export async function verifyCapability(db: Db, runner: ProviderRunner, workRoot: string, provider: string, model: string, effort: string): Promise<Capability> {
  checkCandidate(provider, model, effort);
  const dir = join(workRoot, '_probe', randomUUID()); mkdirSync(dir, { recursive: true });
  runner.prepare([dir]);
  const events: NormalizedEvent[] = [];
  const marker = `DLX-PROBE-${randomUUID().slice(0, 8)}`;
  const out = await runner.run({ runId: randomUUID(), discussionId: '00000000-0000-4000-8000-000000000000', role: provider === 'openai' ? 'analyst' : 'explorer', provider, model, effort,
    systemPrompt: 'Capability probe. Reply with the exact marker only.', prompt: `Reply with exactly: ${marker}`, workspace: dir,
    tools: { web: false, read_inputs: false, python: false, write_artifacts: false }, deadlineMs: 180_000, signal: new AbortController().signal, onEvent: (e) => events.push(e) });
  const r = out.result;
  const init = events.find((e) => e.kind === 'init')?.data as { model?: string } | undefined;
  const cliVersion = (events.find((e) => e.kind === 'init')?.data as { claude_code_version?: string } | undefined)?.claude_code_version ?? null;
  let status: Capability['status'] = 'unknown'; let detail: string;
  if (r.status === 'complete' && (r.finalText ?? '').includes(marker)) {
    if (provider === 'anthropic' && init?.model && init.model !== model && !init.model.startsWith(model)) { status = 'unsupported'; detail = `requested ${model} but the CLI reported ${init.model} (substitution refused)`; }
    else { status = 'verified'; detail = provider === 'anthropic' ? `CLI reported model ${init?.model ?? '(not reported)'}` : 'explicit -m call completed; Codex does not echo the model id in its event stream'; }
  } else if (r.reason === 'unsupported_model') { status = 'unsupported'; detail = r.detail ?? 'model rejected by the CLI'; }
  else detail = `probe ${r.status} (${r.reason})${r.detail ? `: ${r.detail}` : ''} — not verified`;
  recordCapability(db, { provider, model, effort, status, cli_version: cliVersion, detail: detail.slice(0, 1000) });
  return getCapability(db, provider, model, effort)!;
}

export function requireAuthorization(flag: unknown): void {
  if (flag !== true) throw new AppError(400, 'authorization_required', 'verification makes one small real call on your subscription; confirm with authorize_live_call=true');
}
