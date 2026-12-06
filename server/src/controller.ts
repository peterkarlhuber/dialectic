// Deterministic discussion controller (PROTOCOL.md, UJ-05/06/09). The only writer of lifecycle decisions.
// Server-side loop per discussion: no client timers (F-081). Every provider invocation is a `turn` row
// created before submission; ambiguous outcomes become UNKNOWN and are never repeated automatically.
import { recordUsage, backfillUsage } from './usage.ts';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { type Db, tx, now, AppError } from './db.ts';
import { getDiscussion, transition, busyGate, dropQueuedRefresh, type DiscussionRow, type State } from './state.ts';
import { appendEvent } from './events.ts';
import { getBrief } from './brief.ts';
import { getConfig, authOf, type StoredConfig, type SessionConfig } from './config.ts';
import { getPrompt, composePrompt, type Profile } from './prompts.ts';
import { getPreferences } from './preferences.ts';
import { claimForTurn, markDelivered, markUnknown, releaseClaims, recoverClaims, targetedDelivered, type Intervention } from './interventions.ts';
import { initialPrompt, debatePrompt, languageLine, transcript, type CommittedTurn } from './context.ts';
import { Workspaces } from './workspace.ts';
import { specErrors } from './validate.ts';
import { registerSources, recordArtifacts, artifactsForPrompt } from './knowledge.ts';
import { indexDoc } from './search.ts';
import { extractJson } from '../../poc/src/schema.ts';
import { mayStartDebateTurn, debateTurnDeadlineMs, mayFinalize } from '../../poc/src/budget.ts';
import { sanitize, sanitizeValue } from '../../poc/src/redact.ts';
import type { NormalizedEvent, TurnResult } from '../../poc/src/events.ts';
import type { BlobStore } from './files.ts';
import type { ProviderRunner, AgentRole, OutputSchema } from './providers.ts';
import { ClearanceRequired, requireClearance, type ClearanceGuard } from './clearance.ts';

export interface Clock { now(): number }
export const monotonic: Clock = { now: () => performance.now() };

/** Extension points for W4+ (observer notebook, final report). */
export interface ControllerHooks {
  /** After a complete debate round: observer cadence (queues a notebook job; never waits for it). */
  afterRound?(c: Controller, d: DiscussionRow, cfg: StoredConfig, round: number): Promise<void>;
  /** FINALIZING: produce the final report; return true when the discussion may complete. */
  finalize?(c: Controller, d: DiscussionRow, cfg: StoredConfig): Promise<boolean>;
  /** One Observer notebook job (cadence or owner refresh — the same mechanism, F-030/F-031). */
  notebookJob?(c: Controller, d: DiscussionRow, cfg: StoredConfig, trigger: string): Promise<boolean>;
  /** Owner-requested report revision (COMPLETED discussions). */
  reportRevision?(c: Controller, d: DiscussionRow, cfg: StoredConfig, job: { id: string; payload_json: string }): Promise<boolean>;
}

export interface ControllerDeps { db: Db; runner: ProviderRunner; store: BlobStore; workspaces: Workspaces; clock?: Clock; perTurnCapMs?: number; hooks?: ControllerHooks; checkpointMs?: number;
  /** Production security clearance (A01). Missing → every provider turn is refused (fail closed). */
  clearance?: ClearanceGuard;
  /** F-031: Observer jobs run beside the debate (default). false = sequential fallback, for providers/hosts where P12
   * shows that parallel sessions are not possible (env DIALECTIC_OBSERVER_PARALLEL=0). */
  observerParallel?: boolean;
  /** Credential paths ("openai:subscription", …) whose turns must not run at the same time — only for accounts where
   * P05/P12 show that parallel sessions fail (env DIALECTIC_SERIAL_CREDENTIALS, comma-separated). Turns of such a path
   * wait in a simple queue; initial positions stay isolated and the reveal still waits for both. */
  serialCredentials?: string[] }

const RUNNING_STATES: State[] = ['PREFLIGHT', 'INITIAL', 'REVEAL', 'DEBATE', 'PAUSING', 'INTERRUPTING', 'FINALIZING'];
export interface TurnRow extends CommittedTurn { epoch: number; session_id: string | null; error: string | null; started_at: string; active_ms: number }

class Cancelled extends Error {}

export class Controller {
  db: Db; runner: ProviderRunner; store: BlobStore; ws: Workspaces; clock: Clock; perTurnCapMs: number; hooks: ControllerHooks; checkpointMs: number; clearance: ClearanceGuard | undefined;
  private loops = new Map<string, Promise<void>>();
  private again = new Set<string>();
  private aborts = new Map<string, Set<AbortController>>(); // debate/final turns
  private obsAborts = new Map<string, Set<AbortController>>(); // background Observer notebook turns
  private observing = new Map<string, Promise<void>>(); // at most one Observer job per discussion (= per notebook)
  private timing = new Map<string, { n: number; last: number; iv: ReturnType<typeof setInterval> }>();
  observerParallel: boolean;
  private serial: Set<string>;
  private credLocks = new Map<string, Promise<void>>();
  private idle: Array<() => void> = [];

  constructor(d: ControllerDeps) {
    this.db = d.db; this.runner = d.runner; this.store = d.store; this.ws = d.workspaces;
    this.clock = d.clock ?? monotonic; this.perTurnCapMs = d.perTurnCapMs ?? 20 * 60_000; this.hooks = d.hooks ?? {}; this.checkpointMs = d.checkpointMs ?? 10_000;
    this.clearance = d.clearance;
    this.observerParallel = d.observerParallel ?? process.env.DIALECTIC_OBSERVER_PARALLEL !== '0';
    this.serial = new Set(d.serialCredentials ?? (process.env.DIALECTIC_SERIAL_CREDENTIALS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  }

  // ---------------------------------------------------------------- scheduling
  /** Wake the loop for a discussion (after user actions, interventions, startup). Idempotent. */
  kick(id: string): void {
    const d = this.db.prepare('SELECT state FROM discussion WHERE id = ?').get(id) as { state: State } | undefined;
    if (d?.state === 'INTERRUPTING') this.abortAll(id);
    if (this.loops.has(id)) { this.again.add(id); return; }
    const p = this.loop(id).catch((e: Error) => this.fail(id, e)).finally(() => {
      this.loops.delete(id);
      if (this.again.delete(id)) this.kick(id);
      else this.maybeIdle();
    });
    this.loops.set(id, p);
  }

  private maybeIdle(): void { if (this.loops.size === 0 && this.observing.size === 0) for (const r of this.idle.splice(0)) r(); }

  /** Resolves when no loop and no Observer job is running (tests, shutdown). */
  settled(): Promise<void> { return this.loops.size === 0 && this.observing.size === 0 ? Promise.resolve() : new Promise((r) => this.idle.push(r)); }

  /** Is an Observer notebook job running for this discussion right now? (UI status, finalization barrier) */
  observerBusy(id: string): boolean { return this.observing.has(id); }

  // ---------------------------------------------------------------- Observer jobs (F-030/F-031)
  /** Queue a notebook update (cadence or owner). Coalesced: at most one queued job per discussion. */
  enqueueNotebookJob(id: string, trigger: string, actor = 'controller'): { job_id: string; coalesced: boolean } {
    const r = tx(this.db, () => {
      const q = this.db.prepare("SELECT id FROM job WHERE discussion_id = ? AND kind = 'notebook_refresh' AND state = 'queued'").get(id) as { id: string } | undefined;
      if (q) return { job_id: q.id, coalesced: true };
      const jid = randomUUID();
      this.db.prepare("INSERT INTO job (id, discussion_id, kind, state, idempotency_key, payload_json, created_at, updated_at) VALUES (?, ?, 'notebook_refresh', 'queued', ?, ?, ?, ?)")
        .run(jid, id, `nb-${jid}`, JSON.stringify({ trigger }), now(), now());
      appendEvent(this.db, id, 'notebook_refresh_requested', actor, { job_id: jid, trigger });
      return { job_id: jid, coalesced: false };
    });
    if (this.observerParallel) this.startObserver(id); else this.kick(id);
    return r;
  }

  /** Start the next queued notebook job in the background (parallel mode). Never waits; never two per notebook. */
  private startObserver(id: string): void {
    if (!this.observerParallel || this.observing.has(id) || !this.hooks.notebookJob) return;
    const d = getDiscussion(this.db, id); const cfg = getConfig(this.db, id);
    if (!cfg || !['REVEAL', 'DEBATE', 'PAUSING', 'PAUSED'].includes(d.state)) return; // isolation before reveal; FINALIZING reconciles itself
    const job = this.claimNotebookJob(id); if (!job) return;
    const p = this.runNotebookJob(d, cfg, job).catch((e: Error) => { appendEvent(this.db, id, 'controller_error', 'controller', { message: `observer job: ${sanitize(e.message, 500)}` }); })
      .finally(() => { this.observing.delete(id); this.startObserver(id); this.kick(id); this.maybeIdle(); });
    this.observing.set(id, p);
  }

  private claimNotebookJob(id: string): { id: string; trigger: string } | undefined {
    return tx(this.db, () => {
      if (this.db.prepare("SELECT 1 FROM job WHERE discussion_id = ? AND kind = 'notebook_refresh' AND state = 'running'").get(id)) return undefined;
      const j = this.db.prepare("SELECT id, payload_json FROM job WHERE discussion_id = ? AND kind = 'notebook_refresh' AND state = 'queued' ORDER BY created_at LIMIT 1").get(id) as { id: string; payload_json: string | null } | undefined;
      if (!j) return undefined;
      this.db.prepare("UPDATE job SET state = 'running', updated_at = ? WHERE id = ?").run(now(), j.id);
      return { id: j.id, trigger: (JSON.parse(j.payload_json ?? '{}') as { trigger?: string }).trigger ?? 'manual refresh by owner' };
    });
  }

  private async runNotebookJob(d: DiscussionRow, cfg: StoredConfig, job: { id: string; trigger: string }): Promise<void> {
    let ok = false;
    try { ok = await this.hooks.notebookJob!(this, d, cfg, job.trigger); }
    finally {
      tx(this.db, () => {
        this.db.prepare('UPDATE job SET state = ?, updated_at = ? WHERE id = ?').run(ok ? 'done' : 'failed', now(), job.id);
        appendEvent(this.db, d.id, 'notebook_job_finished', 'controller', { job_id: job.id, ok, trigger: job.trigger });
      });
    }
  }

  private async loop(id: string): Promise<void> {
    for (let i = 0; i < 10_000; i++) {
      this.again.delete(id);
      if (!(await this.step(id))) return;
    }
    throw new Error('controller step limit exceeded');
  }

  private fail(id: string, e: Error): void {
    try {
      appendEvent(this.db, id, 'controller_error', 'controller', { message: sanitize(e.message, 2000), code: e instanceof ClearanceRequired ? e.code : undefined });
      const d = getDiscussion(this.db, id);
      if (['PREFLIGHT', 'INITIAL', 'REVEAL', 'DEBATE', 'PAUSING', 'PAUSED', 'FINALIZING'].includes(d.state)) this.block(id, e instanceof ClearanceRequired ? e.message : `internal error: ${e.message}`);
    } catch { /* journal unavailable: nothing more we can do safely */ }
  }

  private abortAll(id: string): void { for (const a of [...this.aborts.get(id) ?? [], ...this.obsAborts.get(id) ?? []]) a.abort(); }

  // ---------------------------------------------------------------- recovery (startup)
  /** Reconcile after a restart: running turns → UNKNOWN (never resubmitted), claims → UNKNOWN, kick live discussions. */
  recover(): { unknownTurns: number; reaped: number } {
    let reaped = 0;
    try { reaped = this.runner.reap().length; } catch { /* docker unavailable: preflight will report */ }
    const running = this.db.prepare("SELECT id, discussion_id, kind FROM turn WHERE status = 'running'").all() as Array<{ id: string; discussion_id: string; kind: string }>;
    for (const t of running) {
      tx(this.db, () => {
        this.db.prepare("UPDATE turn SET status = 'unknown', ended_at = ?, error = ? WHERE id = ?").run(now(), 'server restarted while the provider call was in flight; outcome unknown', t.id);
        try { recordUsage(this.db, t.id); } catch { /* usage accounting never blocks recovery */ }
        appendEvent(this.db, t.discussion_id, 'turn_unknown', 'controller', { turn_id: t.id, reason: 'restart' }, t.id);
        markUnknown(this.db, t.discussion_id, t.id);
      });
    }
    // Usage records that failed to be written (journalled controller_error) are recorded now, oldest first.
    try { backfillUsage(this.db); } catch { /* usage accounting never blocks recovery */ }
    recoverClaims(this.db, () => new Set());
    const jobs = this.db.prepare("SELECT id, discussion_id, kind FROM job WHERE state = 'running'").all() as Array<{ id: string; discussion_id: string; kind: string }>;
    for (const j of jobs) {
      this.db.prepare("UPDATE job SET state = 'failed', updated_at = ? WHERE id = ?").run(now(), j.id);
      appendEvent(this.db, j.discussion_id, 'job_failed', 'controller', { job_id: j.id, kind: j.kind, reason: 'server restarted while the job was running' });
    }
    // Queued refreshes of discussions that can no longer run them would otherwise wait (and block others) forever.
    for (const q of this.db.prepare("SELECT DISTINCT j.discussion_id AS id, d.state FROM job j JOIN discussion d ON d.id = j.discussion_id WHERE j.kind = 'notebook_refresh' AND j.state = 'queued' AND (d.state NOT IN ('INITIAL','REVEAL','DEBATE','PAUSING','PAUSED','INTERRUPTING') OR d.archived_at IS NOT NULL)").all() as Array<{ id: string; state: string }>) {
      tx(this.db, () => dropQueuedRefresh(this.db, q.id, q.state));
    }
    const live = this.db.prepare(`SELECT id, state FROM discussion WHERE state IN (${RUNNING_STATES.map(() => '?').join(',')})`).all(...RUNNING_STATES) as Array<{ id: string; state: State }>;
    for (const d of live) {
      if (running.some((t) => t.discussion_id === d.id && t.kind !== 'notebook') && d.state !== 'PAUSING' && d.state !== 'INTERRUPTING') this.block(d.id, 'server restarted during a provider call; review the UNKNOWN turn, then resume (it will not be repeated automatically)');
      this.kick(d.id);
    }
    return { unknownTurns: running.length, reaped };
  }

  // ---------------------------------------------------------------- user-facing helpers
  /** Resume guard: unacknowledged UNKNOWN turns require explicit owner acknowledgement. */
  acknowledgeUnknown(id: string, acknowledge: boolean): void {
    const unk = (this.db.prepare("SELECT * FROM turn WHERE discussion_id = ? AND kind != 'notebook' AND status IN ('unknown','failed','cancelled','partial')").all(id) as unknown as TurnRow[]).filter(needsAck);
    if (!unk.length) return;
    if (!acknowledge) throw new AppError(409, 'unknown_turn', `turn(s) ${unk.map((u) => u.id).join(', ')} ended with an UNKNOWN outcome (possibly already processed by the provider). Resume with acknowledge_unknown=true to allow a new attempt.`);
    for (const u of unk) {
      this.db.prepare("UPDATE turn SET metadata_json = json_set(COALESCE(metadata_json, '{}'), '$.acknowledged', 1) WHERE id = ?").run(u.id);
      appendEvent(this.db, id, 'turn_unknown_acknowledged', 'owner', { turn_id: u.id }, u.id);
    }
  }

  /** Manual mode: owner authorizes exactly one next debate turn. */
  authorizeNext(id: string, expectedVersion: number): DiscussionRow {
    return tx(this.db, () => {
      const d = getDiscussion(this.db, id);
      if (d.version !== expectedVersion) throw new AppError(409, 'version_conflict', `expected version ${expectedVersion}, current ${d.version}`);
      const cfg = getConfig(this.db, id);
      if (cfg?.session.mode !== 'manual') throw new AppError(409, 'not_manual', 'next is only used in manual mode');
      if (d.state !== 'DEBATE') throw new AppError(409, 'invalid_state', `next not allowed in ${d.state}`);
      this.db.prepare('UPDATE discussion SET manual_next = manual_next + 1, version = version + 1, updated_at = ? WHERE id = ?').run(now(), id);
      appendEvent(this.db, id, 'next_authorized', 'owner', {});
      return getDiscussion(this.db, id);
    });
  }

  /** Owner asks for a notebook refresh: the same durable, coalesced job as the cadence (one queued at a time). */
  requestNotebookRefresh(id: string): { job_id: string; coalesced: boolean } {
    const d = getDiscussion(this.db, id);
    if (!['DEBATE', 'PAUSED', 'PAUSING', 'INITIAL', 'REVEAL'].includes(d.state)) throw new AppError(409, 'invalid_state', `notebook refresh not possible in ${d.state}`);
    if (d.state === 'PAUSED') busyGate(this.db, id); // a refresh is a provider turn: never alongside another running discussion
    return this.enqueueNotebookJob(id, 'manual refresh by owner', 'owner');
  }

  // ---------------------------------------------------------------- the step function
  private async step(id: string): Promise<boolean> {
    const d = getDiscussion(this.db, id);
    const cfg = getConfig(this.db, id);
    if (this.observerParallel) this.startObserver(id);
    else if ((d.state === 'DEBATE' || d.state === 'PAUSED') && cfg && !this.activeCount(id) && this.hooks.notebookJob) {
      // Sequential fallback: the job runs at a safe boundary between debate turns (the debate waits for it).
      const job = this.claimNotebookJob(id);
      if (job) { await this.timed(id, () => this.runNotebookJob(d, cfg, job)); return true; }
    }
    if (d.state === 'COMPLETED' && cfg && this.hooks.reportRevision) {
      const job = this.db.prepare("SELECT id, payload_json FROM job WHERE discussion_id = ? AND kind = 'report_revision' AND state = 'queued' ORDER BY created_at LIMIT 1").get(id) as { id: string; payload_json: string } | undefined;
      if (job) {
        this.db.prepare("UPDATE job SET state = 'running', updated_at = ? WHERE id = ?").run(now(), job.id);
        let ok = false;
        try { ok = await this.hooks.reportRevision(this, d, cfg, job); } finally { this.db.prepare('UPDATE job SET state = ?, updated_at = ? WHERE id = ?').run(ok ? 'done' : 'failed', now(), job.id); }
        return true;
      }
    }
    switch (d.state) {
      case 'PREFLIGHT': return this.preflight(d, cfg);
      case 'INITIAL': return this.initial(d, cfg!);
      case 'REVEAL': transition(this.db, id, 'debate', { actor: 'controller' }); return true;
      case 'DEBATE': return this.debate(d, cfg!);
      case 'PAUSING': if (!this.activeCount(id)) { transition(this.db, id, 'paused', { actor: 'controller' }); } return false;
      case 'INTERRUPTING': if (!this.activeCount(id) && !this.observing.has(id)) { transition(this.db, id, 'interrupted', { actor: 'controller' }); } else this.abortAll(id); return false;
      case 'FINALIZING': return this.finalizing(d, cfg!);
      default: return false;
    }
  }

  private activeCount(id: string): number { return this.aborts.get(id)?.size ?? 0; }

  block(id: string, reason: string): void {
    tx(this.db, () => {
      const d = getDiscussion(this.db, id);
      if (d.state === 'BLOCKED') return;
      if (d.state === 'INTERRUPTING') { transition(this.db, id, 'interrupted', { actor: 'controller', reason }); }
      else transition(this.db, id, 'block', { actor: 'controller', reason });
      this.db.prepare('UPDATE discussion SET block_reason = ? WHERE id = ?').run(sanitize(reason, 2000), id);
    });
  }

  private async preflight(d: DiscussionRow, cfg: StoredConfig | undefined): Promise<boolean> {
    if (!cfg) { this.block(d.id, 'no configuration'); return false; }
    try {
      const reopened = d.epoch > 1 && d.completed_rounds > 0; // epochs start at 1
      const carried = reopened ? this.ws.copyEpoch(d.id, d.epoch - 1, d.epoch) : { skipped: [] as string[] }; // F-063: agent files carry over; native sessions do not
      if (carried.skipped.length) appendEvent(this.db, d.id, 'epoch_copy_incomplete', 'controller', { from_epoch: d.epoch - 1, skipped: carried.skipped.slice(0, 50), count: carried.skipped.length });
      await this.runner.prepare(this.ws.roleDirs(d.id, d.epoch)); this.ws.appDirs(d.id, d.epoch);
      if (reopened) { this.ws.publish(d.id, d.epoch, 'analyst'); this.ws.publish(d.id, d.epoch, 'explorer'); }
      const inputs = this.ws.materializeInputs(this.db, this.store, d.id, d.brief_version);
      appendEvent(this.db, d.id, 'preflight_ok', 'controller', { inputs: inputs.map((i) => ({ path: i.path, sha256: i.sha256 })), initial_mode: cfg.session.initial_mode });
    } catch (e) { this.block(d.id, `preflight failed: ${(e as Error).message}`); return false; }
    this.db.prepare('UPDATE discussion SET block_reason = NULL, next_role = ? WHERE id = ?').run('analyst', d.id);
    // A reopened discussion already has initial positions and a reveal: it continues the alternating debate.
    transition(this.db, d.id, cfg.session.initial_mode === 'sequential' || (d.epoch > 1 && d.completed_rounds > 0) ? 'preflight_ok_sequential' : 'preflight_ok_independent', { actor: 'controller' });
    return true;
  }

  // ---------------------------------------------------------------- turns table helpers
  turns(id: string, epoch: number, where = '1=1', ...args: Array<string | number>): TurnRow[] {
    return this.db.prepare(`SELECT * FROM turn WHERE discussion_id = ? AND epoch = ? AND ${where} ORDER BY started_at, rowid`).all(id, epoch, ...args) as unknown as TurnRow[];
  }
  /** Committed contributions of this and all earlier epochs (a reopened discussion keeps its whole debate). */
  committed(id: string, epoch: number): TurnRow[] {
    return this.db.prepare("SELECT * FROM turn WHERE discussion_id = ? AND epoch <= ? AND role IN ('analyst','explorer') AND status IN ('complete','partial') AND kind IN ('initial','debate') ORDER BY epoch, started_at, rowid").all(id, epoch) as unknown as TurnRow[];
  }
  /** A slot (round, role, kind) may run when it has no complete turn and no unacknowledged UNKNOWN attempt. */
  private slot(id: string, epoch: number, round: number, role: AgentRole, kind: string): 'done' | 'blocked_unknown' | 'open' {
    const rows = this.turns(id, epoch, 'round = ? AND role = ? AND kind = ?', round, role, kind);
    if (rows.some((r) => r.status === 'complete')) return 'done';
    if (rows.some(needsAck)) return 'blocked_unknown';
    return 'open';
  }

  // ---------------------------------------------------------------- time accounting
  /** Adds wall-clock active time once per phase (parallel turns are counted once) and checkpoints periodically. */
  /** Active time: wall clock while at least one provider job of the discussion runs; overlapping jobs count once. */
  async timed<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const flush = () => { const t = this.timing.get(id); if (!t) return; const n = this.clock.now(); const delta = Math.max(0, Math.round(n - t.last)); t.last = n; if (delta) this.db.prepare('UPDATE discussion SET active_ms = active_ms + ? WHERE id = ?').run(delta, id); };
    let t = this.timing.get(id);
    if (!t) { t = { n: 0, last: this.clock.now(), iv: setInterval(flush, this.checkpointMs) }; t.iv.unref(); this.timing.set(id, t); }
    t.n++;
    try { return await fn(); } finally { flush(); if (--t.n === 0) { clearInterval(t.iv); this.timing.delete(id); } }
  }

  budget(cfg: SessionConfig) { return { maxActiveMs: cfg.max_active_ms, finalReserveMs: cfg.final_reserve_ms, maxRounds: cfg.max_rounds }; }
  usage(id: string) { const d = getDiscussion(this.db, id); return { activeMs: d.active_ms, completedRounds: d.completed_rounds }; }

  // ---------------------------------------------------------------- running one provider turn
  /**
   * Create the turn row (before submission), claim interventions, run, journal events, commit the outcome.
   * Returns the committed row. Never retries.
   */
  async runAgentTurn(o: { d: DiscussionRow; cfg: StoredConfig; role: AgentRole; round: number; kind: string; prompt: (turnId: string, claimed: Intervention[]) => string;
    schema: OutputSchema | null; deadlineMs: number; published: boolean; claimInterventions: boolean; resume?: boolean; effortOverride?: string }): Promise<TurnRow> {
    const { d, cfg, role } = o;
    // A01: checked BEFORE the turn row exists, so a refusal is never mistaken for an UNKNOWN provider outcome.
    await requireClearance(this.clearance, `${cfg.session.roles[role].provider}:${authOf(cfg.session.roles[role])}`);
    const rc = cfg.session.roles[role];
    const turnId = randomUUID();
    const session = this.ensureSession(d, role, rc.provider);
    const resumeRef = o.resume ? session.native_ref ?? undefined : undefined;
    let claimed: Intervention[] = [];
    tx(this.db, () => {
      this.db.prepare("INSERT INTO turn (id, discussion_id, epoch, round, role, kind, status, session_id, started_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)")
        .run(turnId, d.id, d.epoch, o.round, role, o.kind, session.id, now());
      if (o.claimInterventions) claimed = claimForTurn(this.db, d.id, role, turnId);
      appendEvent(this.db, d.id, 'turn_started', role, { turn_id: turnId, round: o.round, kind: o.kind, provider: rc.provider, auth: authOf(rc), model: rc.model,
        effort: o.effortOverride ?? rc.effort, continuity: resumeRef ? 'native_resume' : this.db.prepare("SELECT 1 FROM turn WHERE session_id = ? AND id <> ? AND status IN ('complete','partial')").get(session.id, turnId) ? 'reconstructed' : 'new', interventions: claimed.map((i) => i.id) }, turnId);
    });
    const promptVersion = getPrompt(this.db, role, Number(rc.prompt_version));
    const systemPrompt = composePrompt(promptVersion.text, cfg.session.profile as Profile, role);
    let prompt: string;
    try { prompt = o.prompt(turnId, claimed); } catch (e) { this.finishTurn(d.id, turnId, 'failed', null, { error: `context build failed: ${(e as Error).message}` }); releaseClaims(this.db, d.id, turnId); throw e; }
    const contextHash = createHash('sha256').update(systemPrompt).update('\0').update(prompt).digest('hex');
    this.db.prepare('UPDATE turn SET context_hash = ? WHERE id = ?').run(contextHash, turnId);
    const ac = new AbortController();
    const reg = o.kind === 'notebook' ? this.obsAborts : this.aborts; // the debate never waits for a background Observer turn
    if (!reg.has(d.id)) reg.set(d.id, new Set());
    reg.get(d.id)!.add(ac);
    const t0 = this.clock.now();
    let outcome: { result: TurnResult; submitted: boolean };
    const release = await this.credentialSlot(`${rc.provider}:${authOf(rc)}`);
    try {
      if (ac.signal.aborted) throw new Cancelled();
      outcome = await this.runner.run({
        runId: turnId, discussionId: d.id, role, provider: rc.provider, auth: authOf(rc), model: rc.model, effort: o.effortOverride ?? rc.effort, systemPrompt, prompt,
        workspace: this.ws.role(d.id, d.epoch, role), inputs: cfg.session.tools.read_inputs ? this.ws.inputs(d.id) : undefined,
        published: o.published ? this.ws.published(d.id, d.epoch) : undefined, resumeRef,
        newSessionId: !resumeRef && rc.provider === 'anthropic' ? randomUUID() : undefined,
        schema: o.schema ?? undefined, tools: cfg.session.tools, deadlineMs: Math.max(1, o.deadlineMs), signal: ac.signal,
        onEvent: (e) => this.journalProviderEvent(d.id, role, turnId, e),
      });
    } catch (e) {
      // A refusal before submission (clearance revoked/stale between the two checks) is a clean failure, not UNKNOWN.
      outcome = e instanceof Cancelled ? { result: { status: 'failed', reason: 'cancelled', detail: 'cancelled while waiting for the provider queue (never sent)' }, submitted: false }
        : e instanceof ClearanceRequired ? { result: { status: 'failed', reason: 'policy', detail: e.message }, submitted: false }
        : { result: { status: 'unknown', reason: 'unknown', detail: `runner error: ${(e as Error).message}` }, submitted: true };
    } finally {
      release();
      reg.get(d.id)?.delete(ac);
    }
    const elapsed = Math.round(this.clock.now() - t0);
    const row = this.commitOutcome(d, role, turnId, session.id, outcome.result, outcome.submitted, o.schema, elapsed, resumeRef ?? null);
    // F-013: a resumed turn that failed for a session-level reason (not login/quota/policy/model/user) drops the native
    // session, so the next attempt rebuilds the context transparently from the transcript instead of retrying a dead session.
    if (resumeRef && row.status === 'failed' && ['process', 'invalid_output', 'unknown', 'not_installed'].includes(outcome.result.reason)) {
      this.db.prepare("UPDATE agent_session SET native_ref = NULL, continuity = 'reconstructed' WHERE id = ?").run(session.id);
      appendEvent(this.db, d.id, 'session_reset', 'controller', { role, turn_id: turnId, reason: 'native resume failed; next turn reconstructs from the transcript' }, turnId);
    }
    if (role !== 'observer' && (row.status === 'complete' || row.status === 'partial')) {
      try { registerSources(this.db, d.id, turnId, role, row.output); } catch (e) { appendEvent(this.db, d.id, 'controller_error', 'controller', { message: `source registration: ${sanitize((e as Error).message, 500)}` }, turnId); }
    }
    return row;
  }

  /** Simple FIFO queue per serialized credential path; other paths run in parallel as before. */
  private async credentialSlot(path: string): Promise<() => void> {
    if (!this.serial.has(path)) return () => {};
    const prev = this.credLocks.get(path) ?? Promise.resolve();
    let release!: () => void; const mine = new Promise<void>((r) => { release = r; });
    this.credLocks.set(path, prev.then(() => mine));
    await prev;
    return release;
  }

  private ensureSession(d: DiscussionRow, role: AgentRole, provider: string): { id: string; native_ref: string | null } {
    const s = this.db.prepare('SELECT id, native_ref, provider FROM agent_session WHERE discussion_id = ? AND epoch = ? AND role = ?').get(d.id, d.epoch, role) as { id: string; native_ref: string | null; provider: string } | undefined;
    // A native session belongs to one provider: never resume it with another (defence in depth; provider is fixed after start).
    if (s) return { id: s.id, native_ref: s.provider === provider ? s.native_ref : null };
    const id = randomUUID();
    this.db.prepare('INSERT INTO agent_session (id, discussion_id, epoch, role, provider, workspace_id, capability_snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, d.id, d.epoch, role, provider, `e${d.epoch}/${role}`, JSON.stringify({ model: getConfig(this.db, d.id)?.session.roles[role].model ?? null }), now());
    return { id, native_ref: null };
  }

  private journalProviderEvent(id: string, role: AgentRole, turnId: string, e: NormalizedEvent): void {
    if (e.kind === 'message_delta') return; // provisional; complete messages are journalled
    appendEvent(this.db, id, 'agent_event', role, { kind: e.kind, provider_type: e.providerType, text: e.text ? sanitize(e.text, 8_192) : undefined,
      data: e.data ? sanitizeValue(e.data, 2_048) : undefined, terminal: e.terminal ?? undefined }, turnId);
  }

  private finishTurn(id: string, turnId: string, status: string, output: string | null, meta: Record<string, unknown>, elapsed = 0): void {
    this.db.prepare('UPDATE turn SET status = ?, ended_at = ?, output = ?, metadata_json = ?, error = ?, active_ms = ? WHERE id = ?')
      .run(status, now(), output, JSON.stringify(meta), (meta.error as string | undefined) ?? null, elapsed, turnId);
    // F-094: exactly one usage record per call (idempotent). Usage accounting must never break committing the turn itself.
    try { recordUsage(this.db, turnId); } catch (e) { appendEvent(this.db, id, 'controller_error', 'controller', { message: `usage record: ${sanitize((e as Error).message, 500)}` }, turnId); }
  }

  /** Map a provider result to a committed turn (unique terminal completion enforced by index). */
  private commitOutcome(d: DiscussionRow, role: AgentRole, turnId: string, sessionId: string, r: TurnResult, submitted: boolean, schema: OutputSchema | null, elapsed: number, resumeRef: string | null = null): TurnRow {
    // Structured output: native structured value, else JSON extracted from the final text.
    let structured: Record<string, unknown> | undefined; let metaErrors: string[] = [];
    if (schema) {
      let v = r.structured; if (v === undefined && r.finalText) v = extractJson(r.finalText).value;
      if (v !== undefined) { const n = dropNullRevisions(v) as Record<string, unknown>; metaErrors = specErrors(schema, n); if (!metaErrors.length) structured = n; }
      else metaErrors = ['structured output missing'];
    }
    let text: string | undefined;
    if (schema === 'turn') {
      const ex = r.finalText ? extractJson(r.finalText).value as { message_markdown?: unknown } | undefined : undefined;
      text = (structured?.message_markdown as string | undefined) ?? (typeof ex?.message_markdown === 'string' ? ex.message_markdown : ex ? undefined : r.finalText);
    } else if (schema) text = r.finalText ?? (r.structured !== undefined ? JSON.stringify(r.structured) : undefined);
    else text = r.finalText;
    tx(this.db, () => {
      if (r.sessionRef) this.db.prepare('UPDATE agent_session SET native_ref = ?, continuity = ? WHERE id = ?').run(r.sessionRef, 'native', sessionId);
      const usable = !!text?.trim();
      let status: 'complete' | 'partial' | 'failed' | 'unknown' | 'cancelled';
      if ((r.status === 'complete' || (r.status === 'partial' && r.reason === 'invalid_output')) && usable) status = 'complete';
      else if (r.reason === 'cancelled') status = 'cancelled';
      else if (r.status === 'partial' && usable) status = 'partial';
      else if (r.status === 'unknown' || (r.status !== 'failed' && submitted)) status = 'unknown';
      else status = 'failed';
      if (status === 'complete' && schema && schema !== 'turn' && !structured) structured = { structured_invalid: true, errors: metaErrors.slice(0, 5) };
      if (status === 'complete' && schema === 'turn' && !structured) structured = { recommendation: 'continue', metadata_invalid: true, errors: metaErrors.slice(0, 5) }; // default continue, never retry for metadata alone
      this.finishTurn(d.id, turnId, status, text ?? null, { ...(structured ?? {}), reason: r.reason, submitted: submitted ? 1 : 0, detail: r.detail ? sanitize(r.detail, 2000) : undefined, usage: r.usage ?? undefined,
        native_ref: r.sessionRef ?? resumeRef, // the native session THIS call used (usage baselines, F-094)
        error: status === 'complete' ? undefined : `${r.reason}${r.detail ? `: ${sanitize(r.detail, 500)}` : ''}` }, elapsed);
      if ((status === 'complete' || status === 'partial') && role !== 'observer' && text) indexDoc(this.db, d.id, 'message', turnId, `${role} round ${(this.db.prepare('SELECT round FROM turn WHERE id = ?').get(turnId) as { round: number }).round}`, text);
      if (status === 'complete') markDelivered(this.db, d.id, turnId);
      else if (submitted || status === 'unknown' || status === 'cancelled' || status === 'partial') markUnknown(this.db, d.id, turnId);
      else releaseClaims(this.db, d.id, turnId);
      appendEvent(this.db, d.id, status === 'complete' ? 'turn_completed' : `turn_${status}`, role, { turn_id: turnId, status, reason: r.reason,
        metadata_valid: schema ? !metaErrors.length : null, recommendation: structured?.recommendation ?? null, chars: text?.length ?? 0 }, turnId);
    });
    return this.db.prepare('SELECT * FROM turn WHERE id = ?').get(turnId) as unknown as TurnRow;
  }

  /** Classify a failed turn into the discussion consequence. */
  private afterFailure(id: string, t: TurnRow): void {
    const meta = JSON.parse(t.metadata_json ?? '{}') as { reason?: string };
    const d = getDiscussion(this.db, id);
    if (d.state === 'INTERRUPTING' || d.state === 'PAUSING' || d.state === 'FINALIZING') return; // user action wins; step handles it
    const rc = getConfig(this.db, id)?.session.roles[t.role as 'analyst' | 'explorer' | 'observer'];
    const api = rc ? authOf(rc) === 'api' : false;
    const why = meta.reason === 'policy' ? `refused before submission: ${t.error ?? 'security policy'}`
      : meta.reason === 'unsupported_model' ? `the CLI rejected the configured model or effort (${t.error ?? ''}) — choose another one in the run settings, then resume`
      : meta.reason === 'auth' ? (api ? 'the provider rejected the stored API key — replace it in Settings → Provider connections, then resume'
        : 'subscription sign-in missing or expired — sign in again on the server (scripts/dialectic.sh login), then resume')
      : meta.reason === 'quota' ? (api ? 'API usage limit or credit exhausted at the provider — raise the limit or add credit in the provider console, then resume (Dialectic never switches to the subscription)'
        : 'subscription usage limit reached — resume when your quota is available again (Dialectic never switches to API billing)')
      : meta.reason === 'timeout' ? 'turn reached its time limit'
      : t.status === 'unknown' ? 'provider outcome unknown — review, then resume with acknowledgement to allow a new attempt'
      : `turn failed (${meta.reason ?? 'unknown reason'})`;
    const ack = needsAck(t) && t.status !== 'unknown' ? ' — the request had already been sent to the provider, so resuming needs your acknowledgement before a new attempt' : '';
    this.block(id, `${t.role} round ${t.round}: ${why}${ack}`);
  }

  // ---------------------------------------------------------------- INITIAL (independent, parallel)
  private async initial(d: DiscussionRow, cfg: StoredConfig): Promise<boolean> {
    const brief = getBrief(this.db, d.id, d.brief_version);
    const inputs = this.ws.materializeInputs(this.db, this.store, d.id, d.brief_version);
    const lang = languageLine(brief, getPreferences(this.db).discussion_language);
    const roles: AgentRole[] = ['analyst', 'explorer'];
    const states = roles.map((r) => this.slot(d.id, d.epoch, 1, r, 'initial'));
    if (states.includes('blocked_unknown')) { this.block(d.id, 'an initial turn has an UNKNOWN outcome; acknowledge to retry'); return false; }
    const todo = roles.filter((_, i) => states[i] === 'open');
    if (todo.length) {
      const b = this.budget(cfg.session); const u = this.usage(d.id);
      const deadline = debateTurnDeadlineMs(b, u, this.perTurnCapMs);
      if (deadline <= 0) { appendEvent(this.db, d.id, 'limit_reached', 'controller', { reason: 'reserve_reached', phase: 'initial' }); transition(this.db, d.id, 'end', { actor: 'controller', reason: 'reserve_reached' }); return true; }
      const marker = `DLX-${randomBytes(6).toString('hex')}`;
      // Isolation: separate sessions/workspaces, no /published mount, no interventions until reveal.
      const results = await this.timed(d.id, () => Promise.all(todo.map((role) => this.runAgentTurn({ d, cfg, role, round: 1, kind: 'initial', schema: 'turn', deadlineMs: deadline,
        published: false, claimInterventions: false, prompt: (turnId) => {
          // rc.3: record which brief version the initial position saw, so a brief edited before start is not announced
          // again as a "revised direction" in the first debate turn.
          appendEvent(this.db, d.id, 'turn_context', 'controller', { role, turn_id: turnId, brief_version: brief.version, resumed: false, peer_turns: [] }, turnId);
          return initialPrompt({ role, brief, inputs, language: lang, marker }); } }))));
      const bad = results.find((t) => t.status !== 'complete');
      if (bad) { this.afterFailure(d.id, bad); return true; }
    }
    if (getDiscussion(this.db, d.id).state !== 'INITIAL') return true;
    // Reveal barrier: both initial positions committed → atomic shared manifest, then publish workspaces.
    const [a, e] = roles.map((r) => this.turns(d.id, d.epoch, "round = 1 AND role = ? AND kind = 'initial' AND status = 'complete'", r)[0]!);
    const pubA = this.ws.publish(d.id, d.epoch, 'analyst'); const pubE = this.ws.publish(d.id, d.epoch, 'explorer');
    this.snapshotArtifacts(d, 'analyst', a!.id); this.snapshotArtifacts(d, 'explorer', e!.id);
    tx(this.db, () => {
      transition(this.db, d.id, 'reveal', { actor: 'controller' });
      const h = (t: TurnRow) => createHash('sha256').update(t.output ?? '').digest('hex');
      appendEvent(this.db, d.id, 'reveal', 'controller', { analyst_turn: a!.id, explorer_turn: e!.id, analyst_sha256: h(a!), explorer_sha256: h(e!), published: { analyst: pubA, explorer: pubE } });
      this.db.prepare("UPDATE discussion SET completed_rounds = 1, next_role = 'analyst', version = version + 1 WHERE id = ?").run(d.id);
      transition(this.db, d.id, 'debate', { actor: 'controller' });
    });
    await this.hooks.afterRound?.(this, getDiscussion(this.db, d.id), cfg, 1);
    return true;
  }

  // ---------------------------------------------------------------- DEBATE (alternating)
  private async debate(d: DiscussionRow, cfg: StoredConfig): Promise<boolean> {
    const s = cfg.session;
    const role = (d.next_role ?? 'analyst') as AgentRole;
    const round = d.completed_rounds + 1;
    const startOfRound = role === 'analyst';
    // Stop policy at round boundaries: round cap, adaptive consensus to conclude.
    if (startOfRound && d.completed_rounds >= s.max_rounds) { return this.stop(d, 'round_cap'); }
    if (startOfRound && s.mode === 'adaptive' && d.completed_rounds >= 2) {
      const last = this.turns(d.id, d.epoch, "round = ? AND status = 'complete' AND kind IN ('debate','initial')", d.completed_rounds);
      const rec = (r: AgentRole) => (JSON.parse(last.find((t) => t.role === r)?.metadata_json ?? '{}') as { recommendation?: string }).recommendation;
      if (rec('analyst') === 'conclude' && rec('explorer') === 'conclude') return this.stop(d, 'both_recommend_conclude');
    }
    const b = this.budget(s); const u = this.usage(d.id);
    const may = mayStartDebateTurn({ ...b, maxRounds: Number.MAX_SAFE_INTEGER }, u);
    if (!may.ok) return this.stop(d, may.reason ?? 'reserve_reached');
    // pause-first interventions: finish current turn (already done at this boundary), then pause.
    const pf = this.db.prepare("SELECT i.id FROM intervention i JOIN delivery dl ON dl.intervention_id = i.id WHERE i.discussion_id = ? AND i.timing = 'pause_first' AND dl.state = 'queued' LIMIT 1").get(d.id) as { id: string } | undefined;
    if (pf) {
      tx(this.db, () => {
        this.db.prepare("UPDATE intervention SET timing = 'next' WHERE discussion_id = ? AND timing = 'pause_first' AND status = 'queued'").run(d.id);
        appendEvent(this.db, d.id, 'pause_first_triggered', 'controller', { intervention_id: pf.id });
        transition(this.db, d.id, 'pause', { actor: 'controller', reason: 'pause_first intervention' });
      });
      return true;
    }
    const slot = this.slot(d.id, d.epoch, round, role, 'debate');
    if (slot === 'done') { // committed earlier but the post-commit steps did not finish (crash, unreadable agent files): never call the provider again
      const done = this.turns(d.id, d.epoch, "round = ? AND role = ? AND kind = 'debate' AND status = 'complete'", round, role)[0]!;
      appendEvent(this.db, d.id, 'turn_post_commit_resumed', 'controller', { turn_id: done.id, role, round }, done.id);
      return this.afterDebateTurn(d, cfg, role, round, done.id);
    }
    if (slot === 'blocked_unknown') { this.block(d.id, `${role} round ${round} has an UNKNOWN outcome; acknowledge to retry`); return false; }
    if (s.mode === 'manual' && round > 1) { // start authorizes the initial turns (also in sequential mode)
      if (d.manual_next <= 0) return false; // awaiting explicit owner authorization (POST /next)
      this.db.prepare('UPDATE discussion SET manual_next = manual_next - 1 WHERE id = ?').run(d.id);
    }
    const brief = getBrief(this.db, d.id, d.brief_version);
    const inputs = this.ws.materializeInputs(this.db, this.store, d.id, d.brief_version);
    const lang = languageLine(brief, getPreferences(this.db).discussion_language);
    const sequentialInitial = round === 1; // sequential initial mode starts in DEBATE
    const peer: AgentRole = role === 'analyst' ? 'explorer' : 'analyst';
    const committed = this.committed(d.id, d.epoch);
    const mine = committed.filter((t) => t.role === role);
    const lastMine = mine[mine.length - 1];
    const doneSeq = new Map((this.db.prepare("SELECT turn_id, seq FROM event WHERE discussion_id = ? AND kind IN ('turn_completed','turn_partial')").all(d.id) as Array<{ turn_id: string; seq: number }>).map((r) => [r.turn_id, r.seq]));
    const mySeq = lastMine ? doneSeq.get(lastMine.id) ?? 0 : 0;
    const newPeer = committed.filter((t) => t.role === peer && (doneSeq.get(t.id) ?? 0) > mySeq);
    const change = this.applyRoleChange(d, role, s.roles[role]);
    const session = this.ensureSession(d, role, s.roles[role].provider);
    const canResume = !!session.native_ref && !sequentialInitial;
    const marker = `DLX-${randomBytes(6).toString('hex')}`;
    const lastBriefSeen = mine.length ? (this.db.prepare("SELECT MAX(json_extract(payload_json, '$.brief_version')) AS v FROM event WHERE discussion_id = ? AND kind = 'turn_context' AND json_extract(payload_json, '$.role') = ?").get(d.id, role) as { v: number | null }).v ?? 1 : d.brief_version;
    const deadline = debateTurnDeadlineMs(b, u, this.perTurnCapMs);
    const t = await this.timed(d.id, () => this.runAgentTurn({ d, cfg, role, round, kind: 'debate', schema: 'turn', deadlineMs: deadline, published: !sequentialInitial || role === 'explorer',
      claimInterventions: !sequentialInitial, resume: canResume, // sequential round 1 = initial positions: no interventions before both exist
      prompt: (turnId, claimed) => {
        appendEvent(this.db, d.id, 'turn_context', 'controller', { role, turn_id: turnId, brief_version: d.brief_version, resumed: canResume, peer_turns: newPeer.map((x) => x.id) }, turnId);
        if (sequentialInitial && role === 'analyst') return initialPrompt({ role, brief, inputs, language: lang, marker });
        if (sequentialInitial && role === 'explorer') return initialPrompt({ role, brief, inputs, language: lang, marker, sequentialPeer: newPeer[newPeer.length - 1] });
        const transcriptPath = canResume ? undefined : this.ws.writeContext(d.id, d.epoch, role, 'transcript.md', transcript(brief, committed, marker));
        return debatePrompt({ role, round, brief, inputs, language: lang, marker, resumed: canResume, newPeerTurns: canResume ? newPeer : newPeer.slice(-2), interventions: claimed, transcriptPath,
          peerInterventions: targetedDelivered(this.db, (canResume ? newPeer : newPeer.slice(-2)).map((x) => x.id)), briefChanged: d.brief_version !== lastBriefSeen,
          continuityNotice: change?.notice, artifacts: artifactsForPrompt(this.db, d.id) });
      } }));
    if (t.status !== 'complete') { this.afterFailure(d.id, t); return true; }
    return this.afterDebateTurn(d, cfg, role, round, t.id);
  }

  /** Publish, snapshot artifacts and advance the alternation after a committed debate turn (idempotent). */
  private async afterDebateTurn(d: DiscussionRow, cfg: StoredConfig, role: AgentRole, round: number, turnId: string): Promise<boolean> {
    const pub = this.ws.publish(d.id, d.epoch, role);
    if (pub.skipped.length) appendEvent(this.db, d.id, 'publish_incomplete', 'controller', { role, turn_id: turnId, skipped: pub.skipped.slice(0, 50), files: pub.files }, turnId);
    this.snapshotArtifacts(d, role, turnId);
    const after = tx(this.db, () => {
      if (role === 'explorer') this.db.prepare("UPDATE discussion SET completed_rounds = completed_rounds + 1, next_role = 'analyst', version = version + 1, updated_at = ? WHERE id = ?").run(now(), d.id);
      else this.db.prepare("UPDATE discussion SET next_role = 'explorer', version = version + 1, updated_at = ? WHERE id = ?").run(now(), d.id);
      if (role === 'explorer') appendEvent(this.db, d.id, 'round_completed', 'controller', { round });
      return getDiscussion(this.db, d.id);
    });
    if (role === 'explorer') await this.hooks.afterRound?.(this, after, cfg, round);
    return true;
  }

  /**
   * F-044: model/effort changes take effect at the next turn (safe boundary). A model change starts a new native
   * session (the transcript is reconstructed from committed records); an effort change keeps the session. Either
   * way the agent gets an explicit continuity notice and the change is journalled.
   */
  applyRoleChange(d: DiscussionRow, role: AgentRole, rc: { model: string; effort: string }): { notice: string } | undefined {
    const last = this.db.prepare("SELECT payload_json FROM event WHERE discussion_id = ? AND kind = 'turn_started' AND actor = ? AND json_extract(payload_json, '$.kind') != 'final' AND turn_id IN (SELECT id FROM turn WHERE epoch = ?) ORDER BY seq DESC LIMIT 1")
      .get(d.id, role, d.epoch) as { payload_json: string } | undefined;
    if (!last) {
      if (d.epoch <= 1) return undefined;
      const ro = this.db.prepare("SELECT payload_json FROM event WHERE discussion_id = ? AND kind = 'reopened' ORDER BY seq DESC LIMIT 1").get(d.id) as { payload_json: string } | undefined;
      if (!ro) return undefined;
      const p = JSON.parse(ro.payload_json) as { add_rounds: number; add_minutes: number };
      const inc = this.db.prepare("SELECT payload_json FROM event WHERE discussion_id = ? AND kind = 'epoch_copy_incomplete' AND json_extract(payload_json, '$.from_epoch') = ? ORDER BY seq DESC LIMIT 1").get(d.id, d.epoch - 1) as { payload_json: string } | undefined;
      const missing = inc ? (JSON.parse(inc.payload_json) as { skipped: string[] }).skipped.filter((x) => x.startsWith(`${role}/`)) : [];
      return { notice: `Continuity notice: the owner reopened this completed discussion for up to ${p.add_rounds} more round(s) / ${p.add_minutes} minute(s). You run in a NEW session; the whole earlier debate is in the transcript file referenced below and your earlier workspace files were copied into your workspace.${missing.length ? ` These entries could NOT be copied (unreadable or symlinks) and are missing: ${missing.slice(0, 20).join(', ')}.` : ''} Continue from where the discussion ended.` };
    }
    const p = JSON.parse(last.payload_json) as { model: string; effort: string };
    const modelChanged = p.model !== rc.model, effortChanged = p.effort !== rc.effort;
    if (!modelChanged && !effortChanged) return undefined;
    if (modelChanged) this.db.prepare("UPDATE agent_session SET native_ref = NULL, continuity = 'reconstructed' WHERE discussion_id = ? AND epoch = ? AND role = ?").run(d.id, d.epoch, role);
    appendEvent(this.db, d.id, 'session_changed', 'controller', { role, from: { model: p.model, effort: p.effort }, to: { model: rc.model, effort: rc.effort }, new_native_session: modelChanged });
    return { notice: modelChanged
      ? `Continuity notice: the owner changed your model from ${p.model} to ${rc.model} (effort ${rc.effort}). You run in a NEW session; your earlier contributions are in the transcript file referenced below — they remain yours, read them before answering.`
      : `Continuity notice: the owner changed your reasoning effort from ${p.effort} to ${rc.effort}; same session and model (${rc.model}).` };
  }

  /** Immutable artifact versions of what was just published (F-078). Failure is journalled, never fatal. */
  private snapshotArtifacts(d: DiscussionRow, role: AgentRole, turnId: string): void {
    try { recordArtifacts(this.db, this.store, d.id, role, turnId, this.ws.publishedRole(d.id, d.epoch, role)); }
    catch (e) { appendEvent(this.db, d.id, 'controller_error', 'controller', { message: `artifact snapshot: ${sanitize((e as Error).message, 500)}` }, turnId); }
  }

  private stop(d: DiscussionRow, reason: string): boolean {
    appendEvent(this.db, d.id, 'limit_reached', 'controller', { reason, completed_rounds: d.completed_rounds, active_ms: d.active_ms });
    transition(this.db, d.id, 'end', { actor: 'controller', reason });
    return true;
  }

  // ---------------------------------------------------------------- FINALIZING
  private async finalizing(d: DiscussionRow, cfg: StoredConfig): Promise<boolean> {
    if (this.activeCount(d.id)) return false; // wait for the running debate turn (stop policy: after current turn)
    if (this.observing.has(d.id)) return false; // and for a running Observer job: finalization starts from one consistent notebook
    if (!mayFinalize(this.budget(cfg.session), this.usage(d.id))) { this.block(d.id, 'no time budget left for the final report; extend the time limit to finalize (partial notebook is kept)'); return false; }
    if (!this.hooks.finalize) { this.block(d.id, 'final report generation is not available'); return false; }
    const ok = await this.hooks.finalize(this, d, cfg);
    if (ok && getDiscussion(this.db, d.id).state === 'FINALIZING') transition(this.db, d.id, 'complete', { actor: 'controller' });
    return false;
  }
}

/**
 * A non-complete attempt that may already have been processed by the provider (UNKNOWN, or any
 * failed/cancelled/partial attempt after submission) blocks its slot until the owner acknowledges it.
 * Prevents silent re-submission of a provider turn (PROTOCOL.md: UNKNOWN is never retried automatically).
 */
export function needsAck(r: TurnRow): boolean {
  const m = JSON.parse(r.metadata_json ?? '{}') as { acknowledged?: number; submitted?: number };
  if (m.acknowledged) return false;
  if (r.status === 'unknown') return true;
  return ['failed', 'cancelled', 'partial'].includes(r.status) && m.submitted === 1;
}

/** Codex strict schemas make optional `revision` nullable; drop those nulls before validating (nothing else). */
export function dropNullRevisions(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(dropNullRevisions);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) { if (k === 'revision' && x === null) continue; o[k] = dropNullRevisions(x); }
    return o;
  }
  return v;
}
