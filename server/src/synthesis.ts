// Final synthesis (OBSERVER_REPORTS.md "Final"): frozen inputs → Observer draft → two independent reviews of the same
// draft hash (Analyst and Explorer, unaware of each other) → exactly one Observer revision that disposes every finding.
// Direct mode skips reviews and is labelled "not reviewed". Owner-requested report revisions create a new immutable
// version with a reason and never start a new debate (F-047..F-050, F-053, F-054).
import { randomBytes } from 'node:crypto';
import { type Db, tx, now, AppError } from './db.ts';
import { appendEvent, seqBounds } from './events.ts';
import { getDiscussion, busyGate, type DiscussionRow } from './state.ts';
import { getBrief } from './brief.ts';
import { getPreferences } from './preferences.ts';
import { languageLine, fence, transcript, briefBlock } from './context.ts';
import { specErrors } from './validate.ts';
import { latestNotebook, refErrors, storeReport, getReport, type Ref, type ReportRow } from './observer.ts';
import { sourcesForPrompt, artifactsForPrompt } from './knowledge.ts';
import type { Controller, TurnRow } from './controller.ts';
import type { StoredConfig } from './config.ts';
import type { AgentRole } from './providers.ts';

export interface ReportOut { title: string; profile: string; through_seq: number; summary_markdown: string; report_markdown: string; limitations: string[]; unresolved_questions: string[]; refs: Ref[];
  review_dispositions: Array<{ finding_id: string; status: 'applied' | 'partially_applied' | 'unresolved' | 'rejected_with_reason'; reason: string; refs: Ref[] }> }
interface Finding { id: string; reviewer: string; draft_hash: string; code: string; severity: string; description: string; recommendation: string; refs_json: string; disposition: string | null; disposition_reason: string | null }

const REVIEWERS: AgentRole[] = ['analyst', 'explorer'];
const PROVENANCE = /^#{1,4}\s*(idea provenance|provenance)/im;
const meta = (t: TurnRow) => { const { reason: _r, detail: _d, usage: _u, error: _e, submitted: _s, native_ref: _n, ...rest } = JSON.parse(t.metadata_json ?? '{}') as Record<string, unknown>; return rest; };
const finalReports = (db: Db, d: DiscussionRow) => db.prepare("SELECT * FROM report WHERE discussion_id = ? AND epoch = ? AND json_extract(meta_json, '$.final_stage') IS NOT NULL ORDER BY version").all(d.id, d.epoch) as unknown as ReportRow[];
const stageOf = (r: ReportRow) => (JSON.parse(r.meta_json) as { final_stage?: string }).final_stage;

/** F-045: debate turns that ended incomplete and were NOT redone successfully (same role, round and kind). */
function incompleteTurns(db: Db, discussionId: string, epoch: number) {
  return db.prepare(`SELECT id, role, round, status FROM turn t WHERE discussion_id = ? AND epoch = ? AND role != 'observer' AND status IN ('partial','unknown','failed','cancelled')
    AND NOT EXISTS (SELECT 1 FROM turn x WHERE x.discussion_id = t.discussion_id AND x.epoch = t.epoch AND x.role = t.role AND x.round = t.round AND x.kind = t.kind AND x.status = 'complete')`).all(discussionId, epoch);
}

/** Shared report-prompt context: frozen records, not the notebook alone. */
function frozenContext(c: Controller, d: DiscussionRow, cfg: StoredConfig, watermark: number, marker: string, transcriptName: string): string[] {
  const db = c.db; const brief = getBrief(db, d.id, d.brief_version); const first = getBrief(db, d.id, 1); const nb = latestNotebook(db, d.id);
  const turns = c.committed(d.id, d.epoch);
  const partial = incompleteTurns(db, d.id, d.epoch) as Array<{ id: string; role: string; round: number; status: string }>;
  const interventions = db.prepare("SELECT id, target, text, status FROM intervention WHERE discussion_id = ? AND status NOT IN ('withdrawn','superseded') ORDER BY created_at").all(d.id) as Array<{ id: string; target: string; text: string; status: string }>;
  const tp = c.ws.writeContext(d.id, d.epoch, 'observer', transcriptName, transcript(brief, turns, marker));
  return [languageLine(brief, getPreferences(db).discussion_language),
    `Frozen watermark: through_seq = ${watermark}; profile = ${cfg.session.profile}. Base the report on the original records in ${tp} (not on the notebook alone).`,
    briefBlock(first, [], marker), brief.version > 1 ? `Current objective (brief v${brief.version}): ${brief.objective ?? '(unchanged)'}` : '',
    `Committed turn IDs (cite as {"kind":"message","id":...}): ${turns.map((x) => `${x.id} (${x.role} r${x.round}${x.status === 'partial' ? ', partial' : ''})`).join(', ')}`,
    partial.length ? `Incomplete work to label explicitly: ${partial.map((p) => `${p.role} r${p.round} ${p.status} (${p.id})`).join(', ')}` : '',
    interventions.length ? `Owner interventions (user contributions, keep separate from agent ideas):\n${interventions.map((i) => fence(`INTERVENTION ${i.id} → ${i.target} [${i.status}]`, i.text, marker)).join('\n')}` : '',
    sourcesForPrompt(db, d.id) ? `Sources (retrieved = fetched, not validated; mentioned = named only):\n${sourcesForPrompt(db, d.id)}` : '',
    artifactsForPrompt(db, d.id) ? `Artifacts:\n${artifactsForPrompt(db, d.id)}` : '',
    'Latest notebook (JSON):', fence('NOTEBOOK', JSON.stringify({ version: nb.version, overview: nb.overview, items: nb.items }), marker)].filter(Boolean);
}

const REPORT_SHAPE = 'Return the report structure: title, profile (as given), through_seq (as given), summary_markdown (executive summary), report_markdown (objective, methodology/work performed, findings and arguments, hypotheses and counterarguments, evidence status, dissent, limitations, unresolved questions, next steps, references/artifacts; profile-specific structure; and a section "## Idea provenance" that separates (a) the owner\'s original input and interventions, (b) existing knowledge or literature — cite sources, and (c) ideas developed in this discussion), limitations, unresolved_questions, refs. Never claim originality or novelty unless literature evidence in the records supports it; never claim validation you do not have.';

/** Validate an Observer report output against schema, frozen watermark, profile and references. */
function validateReport(db: Db, d: DiscussionRow, cfg: StoredConfig, rep: Record<string, unknown>, watermark: number, findingIds: string[] | null): { r?: ReportOut; errors: string[]; notes: string[] } {
  const errs = specErrors('report', rep); const notes: string[] = [];
  if (errs.length) return { errors: errs, notes };
  const r = rep as unknown as ReportOut;
  if (r.through_seq !== watermark) errs.push(`through_seq ${r.through_seq} differs from frozen watermark ${watermark}`);
  if (r.profile !== cfg.session.profile) errs.push(`profile ${r.profile} differs from ${cfg.session.profile}`);
  const nb = latestNotebook(db, d.id);
  errs.push(...refErrors(db, d.id, [...r.refs, ...r.review_dispositions.flatMap((x) => x.refs)], watermark, nb));
  if (findingIds === null) { if (r.review_dispositions.length) errs.push('this report must not contain review dispositions'); }
  else {
    const known = new Set(findingIds);
    for (const x of r.review_dispositions) if (!known.has(x.finding_id)) errs.push(`disposition for unknown finding ${x.finding_id}`);
    const seen = r.review_dispositions.map((x) => x.finding_id);
    if (new Set(seen).size !== seen.length) errs.push('duplicate dispositions');
  }
  if (!PROVENANCE.test(r.report_markdown)) notes.push('The report has no explicit "Idea provenance" section; see the app-generated provenance appendix.');
  return { r: errs.length ? undefined : r, errors: errs, notes };
}

async function reportTurn(c: Controller, d: DiscussionRow, cfg: StoredConfig, o: { kind: string; title: string; extra: string[]; watermark: number; findingIds: string[] | null; deadlineMs: number }):
  Promise<{ ok: true; r: ReportOut; turn: TurnRow; notes: string[] } | { ok: false; turn: TurnRow; errors: string[] }> {
  const marker = `DLX-${randomBytes(6).toString('hex')}`;
  const t = await c.timed(d.id, () => c.runAgentTurn({ d, cfg, role: 'observer', round: d.completed_rounds, kind: o.kind, schema: 'report', deadlineMs: o.deadlineMs, published: true,
    claimInterventions: false, resume: true, effortOverride: cfg.session.roles.observer.final_effort,
    prompt: () => [o.title, ...frozenContext(c, d, cfg, o.watermark, marker, `${o.kind}-transcript.md`), ...o.extra.map((x) => x.replaceAll('{{MARKER}}', marker)), REPORT_SHAPE].join('\n\n') }));
  if (t.status !== 'complete') return { ok: false, turn: t, errors: [`${o.kind} turn ${t.status}: ${t.error ?? ''}`] };
  const v = validateReport(c.db, d, cfg, meta(t), o.watermark, o.findingIds);
  if (!v.r) { appendEvent(c.db, d.id, 'report_rejected', 'controller', { turn_id: t.id, stage: o.kind, errors: v.errors.slice(0, 20) }, t.id); return { ok: false, turn: t, errors: v.errors }; }
  return { ok: true, r: v.r, turn: t, notes: v.notes };
}

function store(c: Controller, d: DiscussionRow, r: ReportOut, o: { status: string; watermark: number; stage: string; turnId: string; reason: string; notes: string[]; extra?: Record<string, unknown> }): ReportRow {
  const nb = latestNotebook(c.db, d.id);
  const incomplete = incompleteTurns(c.db, d.id, d.epoch);
  return storeReport(c.db, d, { status: o.status, watermark: o.watermark, markdown: r.report_markdown, summary: r.summary_markdown, turnId: o.turnId, reason: o.reason,
    meta: { title: r.title, profile: r.profile, limitations: [...r.limitations, ...o.notes], unresolved_questions: r.unresolved_questions, refs: r.refs, review_dispositions: r.review_dispositions,
      notebook_version: nb.version, incomplete_turns: incomplete, final_stage: o.stage, ...(o.extra ?? {}) } });
}

const remainingMs = (c: Controller, d: DiscussionRow, cfg: StoredConfig) => cfg.session.max_active_ms - c.usage(d.id).activeMs;

/**
 * FINALIZING step. Re-entrant: completed stages are detected from stored reports/turns, so a blocked or restarted
 * finalization continues where it stopped (never re-running a committed stage). Returns true when finished.
 */
export async function finalize(c: Controller, d: DiscussionRow, cfg: StoredConfig): Promise<boolean> {
  const db = c.db;
  const review = cfg.session.final_review;
  let reports = finalReports(db, d);
  let base = reports.find((r) => stageOf(r) === 'draft' || stageOf(r) === 'direct');
  if (!base) {
    const watermark = seqBounds(db, d.id).max;
    appendEvent(db, d.id, 'final_frozen', 'controller', { through_seq: watermark, brief_version: d.brief_version, config_version: d.config_version, notebook_version: latestNotebook(db, d.id).version, review });
    const res = await reportTurn(c, d, cfg, { kind: 'final', watermark, findingIds: null, deadlineMs: Math.min(remainingMs(c, d, cfg), c.perTurnCapMs), extra: [],
      title: review ? '# Levuvo Dialectic — Observer FINAL SYNTHESIS: DRAFT for independent review' : '# Levuvo Dialectic — Observer FINAL SYNTHESIS (direct, not reviewed)' });
    if (!res.ok) { c.block(d.id, `final report: ${res.errors.slice(0, 3).join('; ')}`); return false; }
    base = store(c, d, res.r, { status: review ? 'draft' : 'direct_not_reviewed', watermark, stage: review ? 'draft' : 'direct', turnId: res.turn.id, reason: review ? 'final synthesis draft' : 'final synthesis (direct)', notes: res.notes });
    if (!review) return true;
    reports = finalReports(db, d);
  }
  if (stageOf(base) === 'direct') return true;
  if (reports.some((r) => stageOf(r) === 'revised')) return true; // exactly one automatic revision
  if (getDiscussion(db, d.id).state !== 'FINALIZING') return false;

  // Independent reviews of the same draft hash; reviewers never see each other's review.
  const round = d.completed_rounds;
  const reviewTurns = () => c.turns(d.id, d.epoch, "kind = 'review' AND round = ?", round);
  // One attempt per reviewer; only an UNKNOWN attempt the owner acknowledged may be retried.
  const acked = (t: TurnRow) => !!(JSON.parse(t.metadata_json ?? '{}') as { acknowledged?: number }).acknowledged;
  const pending = REVIEWERS.filter((role) => reviewTurns().filter((t) => t.role === role).every((t) => t.status === 'unknown' && acked(t)));
  const blocked = reviewTurns().find((t) => t.status === 'unknown' && !(JSON.parse(t.metadata_json ?? '{}') as { acknowledged?: number }).acknowledged);
  if (blocked) { c.block(d.id, `${blocked.role} review has an UNKNOWN outcome; acknowledge to retry`); return false; }
  const left = remainingMs(c, d, cfg);
  if (pending.length && left > 0) {
    const draftHash = base.draft_hash;
    await c.timed(d.id, () => Promise.all(pending.map((role) => {
      const marker = `DLX-${randomBytes(6).toString('hex')}`;
      return c.runAgentTurn({ d, cfg, role, round, kind: 'review', schema: 'review', deadlineMs: Math.min(left, c.perTurnCapMs), published: true, claimInterventions: false, resume: true,
        prompt: () => {
          const draftPath = c.ws.writeContext(d.id, d.epoch, role, `review-draft-${draftHash.slice(0, 16)}.md`, `# Draft report (sha256 ${draftHash})\n\n## Summary\n${base!.summary}\n\n${base!.markdown}`);
          return [`# Levuvo Dialectic — independent REVIEW by the ${role === 'analyst' ? 'Analyst' : 'Explorer'}`,
            `Review the Observer's draft final report. draft_sha256 = ${draftHash}. The draft is in ${draftPath} and below. You review independently: you do not see the other reviewer's review, and this does not reopen the debate.`,
            fence('DRAFT REPORT', `${base!.summary}\n\n${base!.markdown}`, marker),
            'Check: faithfulness to the committed records, evidence status (retrieval is not validation), missing dissent or counterarguments, unsupported claims of novelty or validity, errors in calculations or proofs, missing limitations.',
            `Return the review structure: draft_sha256 (exactly as given), reviewer = "${role}", findings (each: code, severity critical|high|medium|low|note, description, recommendation, refs to records you were given), limitations.`].join('\n\n');
        } });
    })));
  }
  // Validate reviews, persist structured findings (invalid output is recorded and treated as a missing review).
  const valid: AgentRole[] = [];
  for (const role of REVIEWERS) {
    const t = reviewTurns().find((x) => x.role === role && x.status === 'complete');
    if (!t) continue;
    if (db.prepare('SELECT 1 FROM review_finding WHERE discussion_id = ? AND turn_id = ?').get(d.id, t.id) || (JSON.parse(t.metadata_json ?? '{}') as { review_ok?: boolean }).review_ok) { valid.push(role); continue; }
    if ((JSON.parse(t.metadata_json ?? '{}') as { review_invalid?: boolean }).review_invalid) continue;
    const rv = meta(t) as { draft_sha256?: string; reviewer?: string; findings?: Array<{ code: string; severity: string; description: string; recommendation: string; refs: Ref[] }>; limitations?: string[] };
    const errs = specErrors('review', rv);
    if (!errs.length) {
      if (rv.draft_sha256 !== base.draft_hash) errs.push(`review is for draft ${rv.draft_sha256}, not ${base.draft_hash}`);
      if (rv.reviewer !== role) errs.push(`reviewer ${rv.reviewer} is not ${role}`);
      errs.push(...refErrors(db, d.id, (rv.findings ?? []).flatMap((f) => f.refs), base.watermark, latestNotebook(db, d.id)));
    }
    tx(db, () => {
      if (errs.length) {
        db.prepare("UPDATE turn SET metadata_json = json_set(metadata_json, '$.review_invalid', json('true')) WHERE id = ?").run(t.id);
        appendEvent(db, d.id, 'review_invalid', 'controller', { turn_id: t.id, reviewer: role, errors: errs.slice(0, 10) }, t.id);
        return;
      }
      (rv.findings ?? []).forEach((f, i) => db.prepare(`INSERT INTO review_finding (id, discussion_id, report_id, turn_id, reviewer, draft_hash, code, severity, description, recommendation, refs_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(`${d.epoch > 1 ? `E${d.epoch}-` : ''}R${role === 'analyst' ? 'A' : 'E'}${i + 1}`, d.id, base!.id, t.id, role, base!.draft_hash, f.code, f.severity, f.description, f.recommendation, JSON.stringify(f.refs), now()));
      db.prepare("UPDATE turn SET metadata_json = json_set(metadata_json, '$.review_ok', json('true')) WHERE id = ?").run(t.id);
      appendEvent(db, d.id, 'review_recorded', role, { turn_id: t.id, draft_hash: base!.draft_hash, findings: (rv.findings ?? []).length }, t.id);
      valid.push(role);
    });
  }
  if (getDiscussion(db, d.id).state !== 'FINALIZING') return false;
  if (!valid.length) {
    appendEvent(db, d.id, 'review_unavailable', 'controller', { draft_report: base.version, reason: left <= 0 ? 'no time left' : 'no valid review' });
    return true; // the stored draft stays labelled "Draft" — never presented as reviewed
  }
  // Exactly one Observer revision that disposes every finding.
  const findings = db.prepare('SELECT * FROM review_finding WHERE discussion_id = ? AND report_id = ? ORDER BY id').all(d.id, base.id) as unknown as Finding[];
  const left2 = remainingMs(c, d, cfg);
  if (left2 <= 0) { appendEvent(db, d.id, 'review_unrevised', 'controller', { draft_report: base.version, reason: 'no time left for the revision' }); return true; }
  const res = await reportTurn(c, d, cfg, { kind: 'revision', watermark: base.watermark, findingIds: findings.map((f) => f.id), deadlineMs: Math.min(left2, c.perTurnCapMs),
    title: '# Levuvo Dialectic — Observer REVISION of the final report (single revision after independent reviews)',
    extra: [`Your draft (sha256 ${base.draft_hash}):`, fence('DRAFT', `${base.summary}\n\n${base.markdown}`, '{{MARKER}}'),
      `Review findings (from ${valid.join(' and ')}${valid.length < 2 ? '; the other review is missing — say so' : ''}). Address EVERY finding: apply it, apply it partially, or keep it unresolved / reject it with a reason. Do not force consensus.`,
      ...findings.map((f) => fence(`FINDING ${f.id} (${f.reviewer}, ${f.severity}, ${f.code})`, `${f.description}\nRecommendation: ${f.recommendation}`, '{{MARKER}}')),
      'review_dispositions: one entry per finding_id above (status applied|partially_applied|unresolved|rejected_with_reason, reason, refs).'] });
  if (!res.ok) { c.block(d.id, `report revision: ${res.errors.slice(0, 3).join('; ')}`); return false; }
  const given = new Set(res.r.review_dispositions.map((x) => x.finding_id));
  const missing = findings.filter((f) => !given.has(f.id));
  res.r.review_dispositions.push(...missing.map((f) => ({ finding_id: f.id, status: 'unresolved' as const, reason: 'not addressed by the Observer revision (recorded by the app)', refs: [] })));
  const status = valid.length === 2 ? 'reviewed' : 'partially_reviewed';
  tx(db, () => {
    const rev = store(c, d, res.r, { status, watermark: base!.watermark, stage: 'revised', turnId: res.turn.id, reason: `single revision after ${valid.length} independent review(s)`, notes: res.notes,
      extra: { reviewed_draft_hash: base!.draft_hash, reviewers: valid, draft_version: base!.version } });
    for (const x of res.r.review_dispositions) db.prepare('UPDATE review_finding SET disposition = ?, disposition_reason = ?, disposition_report_id = ? WHERE discussion_id = ? AND id = ? AND report_id = ?').run(x.status, x.reason, rev.id, d.id, x.finding_id, base!.id);
  });
  return true;
}

export function listFindings(db: Db, discussionId: string, reportId?: string) {
  const rows = (reportId
    ? db.prepare('SELECT * FROM review_finding WHERE discussion_id = ? AND (report_id = ? OR disposition_report_id = ?) ORDER BY id').all(discussionId, reportId, reportId)
    : db.prepare('SELECT * FROM review_finding WHERE discussion_id = ? ORDER BY created_at, id').all(discussionId)) as unknown as Array<Finding & { refs_json: string }>;
  return rows.map(({ refs_json, ...f }) => ({ ...f, refs: JSON.parse(refs_json) as Ref[] }));
}

// ---------------------------------------------------------------- F-054 owner-requested report revisions
/** Queue a targeted revision of a report (COMPLETED discussions). Durable job; never starts a debate. */
export function requestReportRevision(db: Db, discussionId: string, o: { reportVersion: number; reason: string; instructions: string; idempotencyKey: string }): { job_id: string; created: boolean } {
  return tx(db, () => {
    const d = getDiscussion(db, discussionId);
    if (d.state !== 'COMPLETED') throw new AppError(409, 'invalid_state', 'report revisions are possible once the discussion is completed');
    const ex = db.prepare('SELECT id FROM job WHERE idempotency_key = ?').get(`rr-${discussionId}-${o.idempotencyKey}`) as { id: string } | undefined;
    if (ex) return { job_id: ex.id, created: false };
    if (db.prepare("SELECT 1 FROM job WHERE discussion_id = ? AND kind = 'report_revision' AND state IN ('queued','running')").get(discussionId)) throw new AppError(409, 'busy', 'a report revision is already running');
    busyGate(db, discussionId);
    getReport(db, discussionId, o.reportVersion);
    const id = `rr-${randomBytes(8).toString('hex')}`;
    db.prepare("INSERT INTO job (id, discussion_id, kind, state, idempotency_key, payload_json, created_at, updated_at) VALUES (?, ?, 'report_revision', 'queued', ?, ?, ?, ?)")
      .run(id, discussionId, `rr-${discussionId}-${o.idempotencyKey}`, JSON.stringify({ report_version: o.reportVersion, reason: o.reason, instructions: o.instructions }), now(), now());
    appendEvent(db, discussionId, 'report_revision_requested', 'owner', { job_id: id, report_version: o.reportVersion, reason: o.reason });
    return { job_id: id, created: true };
  });
}

/** Run one queued owner revision: Observer edits the given version; new immutable version with the owner's reason. */
export async function runReportRevision(c: Controller, d: DiscussionRow, cfg: StoredConfig, job: { id: string; payload_json: string }): Promise<boolean> {
  const p = JSON.parse(job.payload_json) as { report_version: number; reason: string; instructions: string };
  const prev = getReport(c.db, d.id, p.report_version);
  const prevMeta = JSON.parse(prev.meta_json) as { review_dispositions?: ReportOut['review_dispositions']; final_stage?: string };
  const findingIds = (prevMeta.review_dispositions ?? []).map((x) => x.finding_id);
  const res = await reportTurn(c, d, cfg, { kind: 'report_revision', watermark: prev.watermark, findingIds: findingIds.length ? findingIds : null, deadlineMs: c.perTurnCapMs,
    title: '# Levuvo Dialectic — Observer: targeted report revision requested by the owner',
    extra: [`Revise report version ${prev.version} (sha256 ${prev.draft_hash}). Keep everything that is not affected; do not invent new research; this does not start a new debate.`,
      fence('REPORT', `${prev.summary}\n\n${prev.markdown}`, '{{MARKER}}'), 'Owner request (reason and instructions):', fence('OWNER REQUEST', `Reason: ${p.reason}\n\n${p.instructions}`, '{{MARKER}}'),
      findingIds.length ? `Keep review_dispositions for findings ${findingIds.join(', ')} (update reasons only if the revision changes them).` : 'review_dispositions = [].'] });
  if (!res.ok) { appendEvent(c.db, d.id, 'report_revision_failed', 'controller', { job_id: job.id, errors: res.errors.slice(0, 5) }); return false; }
  // A revision of a reviewed report is no longer the reviewed text: status says so explicitly.
  const status = prev.status === 'reviewed' || prev.status === 'partially_reviewed' ? 'revised_after_review' : prev.status;
  store(c, d, res.r, { status, watermark: prev.watermark, stage: 'owner_revision', turnId: res.turn.id, reason: `owner revision of v${prev.version}: ${p.reason}`, notes: res.notes, extra: { parent_version: prev.version } });
  return true;
}
