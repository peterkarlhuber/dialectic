// Provider adapter contract (ARCHITECTURE.md): startTurn → normalized event stream + terminal result;
// cancel via AbortSignal (kills the isolated container and its process tree). The production runner reuses
// the Phase 0 adapters and hardened runner (poc/src/live.ts). Behaviour against real providers is
// UNVERIFIED until the owner runs the live gates (DEVELOPMENT_STATUS.md).
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NormalizedEvent, TurnResult } from '../../poc/src/events.ts';
import { runTurn, prepareDirsAsync, reapContainers, REPO, type LiveConfig } from '../../poc/src/live.ts';
import { schemaText } from '../../poc/src/schema.ts';
import { toStrictSchema } from '../../poc/src/strict-schema.ts';
import type { RunnerEnv } from './setup.ts';
import type { ProviderId, AuthMethod } from './models.ts';

export type AgentRole = 'analyst' | 'explorer' | 'observer';
export type OutputSchema = 'turn' | 'notebook-update' | 'report' | 'review';

export interface TurnRequest {
  runId: string;                     // turn id (also used for container naming)
  discussionId: string;
  role: AgentRole;
  provider: ProviderId;
  auth: AuthMethod;                  // sign-in method chosen for this role (never switched automatically)
  model: string; effort: string;
  systemPrompt: string;              // composed policy floor + role prompt
  prompt: string;                    // turn content (brief, peer messages, interventions)
  workspace: string;                 // host dir, rw for this role only
  inputs?: string;                   // host dir with original attachments, ro
  published?: string;                // host dir with peer-published material, ro (only after reveal)
  resumeRef?: string;                // native session to resume (verified behaviour: P06)
  newSessionId?: string;             // Claude: explicit session id for a new session
  schema?: OutputSchema;             // structured final output requested
  tools: { web: boolean; read_inputs: boolean; python: boolean; write_artifacts: boolean };
  deadlineMs: number;
  signal: AbortSignal;
  onEvent: (e: NormalizedEvent) => void;
}
export interface TurnOutcome { result: TurnResult; events: NormalizedEvent[]; submitted: boolean }

export interface ProviderRunner {
  run(req: TurnRequest): Promise<TurnOutcome>;
  /** Remove leftover runner containers (startup reconciliation). */
  reap(): string[];
  prepare(dirs: string[]): Promise<void>;
}

/**
 * Technical enforcement of the owner's tool permissions (F-010/F-011/F-012, audit A05). Every switch maps to a
 * mechanism outside the model's control — never to a prompt instruction:
 *  - python:          kernel file permissions — the interpreter is executable only with the supplementary group
 *                     dlxpython, added to the container only when enabled (both providers, every shell route).
 *                     Claude additionally gets no Bash tool without Python.
 *  - write_artifacts: Claude: the role workspace is bind-mounted READ-ONLY (kernel) and Write/Edit are absent;
 *                     Codex: permission profile "dialectic_ro" — the CLI sandbox mounts the workspace read-only
 *                     (a read-only bind mount would stop bubblewrap, which creates mount points in the workspace).
 *  - web:             Claude: no WebSearch/WebFetch tools; Codex: web_search="disabled" for the turn. Agent shell
 *                     commands never have network (CLI sandboxes + internal Docker network).
 *  - read_inputs:     the original attachments are not mounted at all when disabled.
 *  - shell:           Codex reads files through its shell; the shell tool is switched off (features.shell_tool /
 *                     unified_exec) when Python, file writing and input reading are all disabled.
 *  - native planning: always available (Claude TodoWrite, Codex plan tool) — no side effects (F-009).
 */
export interface ToolPolicy { claudeTools: string; python: boolean; workspaceReadOnly: boolean; codexShell: boolean; web: boolean }
export function toolPolicy(t: TurnRequest['tools']): ToolPolicy {
  return { claudeTools: claudeTools(t), python: t.python, workspaceReadOnly: !t.write_artifacts, codexShell: t.python || t.write_artifacts || t.read_inputs, web: t.web };
}
export function claudeTools(t: TurnRequest['tools']): string {
  const tools = ['Read', 'Glob', 'Grep', 'TodoWrite'];
  if (t.python) tools.push('Bash');
  if (t.write_artifacts) tools.push('Write', 'Edit');
  if (t.web) tools.push('WebSearch', 'WebFetch');
  return tools.join(',');
}

/** Copy the runner policy files under the (host-visible) data dir; these copies are mounted AND fingerprinted. */
export function syncRuntimeConfig(dataDir: string): string {
  const dir = join(dataDir, 'runtime-config'); mkdirSync(dir, { recursive: true });
  for (const f of ['codex.dialectic.config.toml', 'claude.settings.json', 'claude.api.settings.json']) copyFileSync(join(REPO, 'poc', 'config', f), join(dir, f));
  return dir;
}

export class DockerRunner implements ProviderRunner {
  env: RunnerEnv; dataDir: string;
  configDir: string;
  constructor(env: RunnerEnv, dataDir: string) {
    this.env = env; this.dataDir = dataDir;
    // Runner policy files are bind-mounted into runner containers; copy them under the (host-visible) data dir.
    this.configDir = syncRuntimeConfig(dataDir);
  }
  private cfg(discussionId: string): LiveConfig {
    return {
      image: this.env.image, seccompProfile: this.env.seccompProfile,
      authVolume: { codex: this.env.authVolume.openai, claude: this.env.authVolume.anthropic },
      apiAuthVolume: { codex: this.env.apiAuthVolume.openai, claude: this.env.apiAuthVolume.anthropic },
      network: this.env.network, proxyUrl: this.env.proxyUrl, workRoot: this.env.workRoot,
      evidenceDir: join(this.dataDir, 'raw', discussionId), models: {}, efforts: {},
      deadlineMs: 600_000, configDir: this.configDir, memory: process.env.DIALECTIC_RUNNER_MEMORY ?? '2g', cpus: process.env.DIALECTIC_RUNNER_CPUS ?? '2', pids: Number(process.env.DIALECTIC_RUNNER_PIDS ?? 256),
    };
  }
  prepare(dirs: string[]): Promise<void> { return prepareDirsAsync(this.cfg('setup'), dirs); }
  reap(): string[] { return reapContainers(); }
  async run(r: TurnRequest): Promise<TurnOutcome> {
    const cfg = this.cfg(r.discussionId);
    const policy = toolPolicy(r.tools);
    const provider = r.provider === 'openai' ? 'codex' : 'claude';
    let outputSchemaHostPath: string | undefined; let jsonSchema: string | undefined;
    if (r.schema) {
      const s = schemaText(r.schema);
      if (provider === 'codex') {
        const dir = join(this.dataDir, 'schemas'); mkdirSync(dir, { recursive: true });
        outputSchemaHostPath = join(dir, `${r.schema}.strict.schema.json`);
        writeFileSync(outputSchemaHostPath, JSON.stringify(toStrictSchema(JSON.parse(s))));
      } else jsonSchema = s;
    }
    let submitted = false;
    const o = await runTurn(cfg, {
      label: `${r.role}-${r.runId}`, provider, auth: r.auth, role: r.role, workspace: r.workspace, inputs: r.inputs, published: r.published,
      model: r.model, effort: r.effort,
      // Codex exec has no system-prompt flag: the composed prompt is sent inline ahead of the turn content.
      prompt: provider === 'codex' && !r.resumeRef ? `${r.systemPrompt}\n\n---\n\n${r.prompt}` : r.prompt,
      systemPrompt: provider === 'claude' ? r.systemPrompt : undefined,
      sessionId: provider === 'claude' && !r.resumeRef ? r.newSessionId : undefined, resumeSessionId: r.resumeRef,
      jsonSchema, outputSchemaHostPath, webSearch: policy.web, tools: provider === 'claude' ? policy.claudeTools : undefined,
      python: policy.python, workspaceReadOnly: policy.workspaceReadOnly, codexShell: policy.codexShell,
      deadlineMs: r.deadlineMs, signal: r.signal,
      onEvent: (e) => { if (e.kind === 'session_ref' || e.kind === 'init') submitted = true; r.onEvent(e); },
    });
    // A container that produced any provider event may have submitted the request (billing/side effects).
    return { result: o.result, events: o.events, submitted: submitted || o.events.some((e) => e.kind !== 'stderr_text') };
  }
}
