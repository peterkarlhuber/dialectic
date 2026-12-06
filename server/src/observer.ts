// Observer: living knowledge notebook + final synthesis (UJ-08, UJ-10; OBSERVER_REPORTS.md).
// The Observer is a separate CLI session that documents; it never debates. Its structured output is
// validated (schema, base version, watermark, stable IDs, references) and committed atomically as a new
// immutable notebook version — or rejected without any mutation.
import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { type Db, tx, now, AppError } from './db.ts';
import { appendEvent, seqBounds } from './events.ts';
import { getDiscussion, type DiscussionRow } from './state.ts';
import { getBrief } from './brief.ts';
import { getPreferences } from './preferences.ts';
import { languageLine, fence, transcript, briefBlock, interventionsBlock } from './context.ts';
import { requeueRejected } from './interventions.ts';
import { finalize, runReportRevision } from './synthesis.ts';
import { indexDoc } from './search.ts';
import { deriveClaimChecks, sourcesForPrompt, artifactsForPrompt } from './knowledge.ts';
import { debateTurnDeadlineMs, finalNotebookDeadlineMs } from '../../poc/src/budget.ts';
import { specErrors } from './validate.ts';
import type { Controller, ControllerHooks } from './controller.ts';
import { getConfig, type StoredConfig } from './config.ts';

export interface Ref { kind: 'message' | 'event' | 'source' | 'artifact' | 'brief' | 'knowledge'; id: string; revision?: number }
export interface Change { operation: 'create' | 'revise'; item_id: string | null; expected_revision: number | null; type: string; title: string; body: string; lifecycle: string; evidence_status: string;
  positions: Array<{ actor: string; statement: string; refs: Ref[] }>; refs: Ref[]; reason: string }
export interface NotebookUpdate { base_version: number; through_seq: number; overview: string; changes: Change[] }
export interface NotebookItem { id: string; type: string; revision: number; title: string; body: string; lifecycle: string; evidence_status: string; positions: Change['positions']; refs: Ref[]; reason: string; created_version: number; updated_version: number }
export interface Notebook { version: number; through_seq: number; overview: string; items: NotebookItem[]; created_at: string | null; observer_turn_id: string | null }

const MAX_CHANGES = 100;

export function latestNotebook(db: Db, discussionId: string, version?: number): Notebook {
  const r = (version === undefined
    ? db.prepare('SELECT version, through_seq, json, created_at, observer_turn_id FROM notebook_version WHERE discussion_id = ? ORDER BY version DESC LIMIT 1').get(discussionId)
    : db.prepare('SELECT version, through_seq, json, created_at, observer_turn_id FROM notebook_version WHERE discussion_id = ? AND version = ?').get(discussionId, version)) as { version: number; through_seq: number; json: string; created_at: string; observer_turn_id: string | null } | undefined;
  if (!r) { if (version !== undefined && version !== 0) throw new AppError(404, 'not_found', 'notebook version not found'); return { version: 0, through_seq: 0, overview: '', items: [], created_at: null, observer_turn_id: null }; }
  const j = JSON.parse(r.json) as { overview: string; items: NotebookItem[] };
  return { version: r.version, through_seq: r.through_seq, overview: j.overview, items: j.items, created_at: r.created_at, observer_turn_id: r.observer_turn_id };
}

/** Every reference must resolve inside this discussion at the frozen watermark (T-PROVENANCE). */
export function refErrors(db: Db, discussionId: string, refs: Ref[], throughSeq: number, nb: Notebook, newIds: Set<string> = new Set()): string[] {
  const errs: string[] = [];
  for (const r of refs) {
    if (r.kind === 'message') {
      // Current or an earlier epoch (reopen keeps history), and committed at or before the frozen watermark.
      const t = db.prepare(`SELECT 1 FROM turn t JOIN discussion d ON d.id = t.discussion_id AND t.epoch <= d.epoch
        WHERE t.discussion_id = ? AND t.id = ? AND t.status IN ('complete','partial')
          AND EXISTS (SELECT 1 FROM event e WHERE e.discussion_id = t.discussion_id AND e.turn_id = t.id AND e.kind IN ('turn_completed','turn_partial') AND e.seq <= ?)`).get(discussionId, r.id, throughSeq);
      if (!t) errs.push(`message ${r.id} is not a committed turn of this discussion (within the watermark)`);
    } else if (r.kind === 'event') {
      const n = Number(r.id);
      if (!Number.isInteger(n) || n < 1 || n > throughSeq || !db.prepare('SELECT 1 FROM event WHERE discussion_id = ? AND seq = ?').get(discussionId, n)) errs.push(`event ${r.id} is outside the watermark`);
    } else if (r.kind === 'brief') {
      const v = Number(String(r.id).replace(/^(brief[:-]?)?v?/i, '') || r.revision || 1);
      if (!db.prepare('SELECT 1 FROM brief WHERE discussion_id = ? AND version = ?').get(discussionId, v)) errs.push(`brief ${r.id} does not exist`);
    } else if (r.kind === 'knowledge') {
      if (!nb.items.some((i) => i.id === r.id) && !newIds.has(r.id)) errs.push(`knowledge item ${r.id} does not exist`);
    } else if (r.kind === 'source') {
      if (!db.prepare('SELECT 1 FROM source WHERE discussion_id = ? AND id = ?').get(discussionId, r.id)) errs.push(`source ${r.id} does not exist`);
    } else if (r.kind === 'artifact') {
      if (!db.prepare('SELECT 1 FROM artifact WHERE discussion_id = ? AND id = ?').get(discussionId, r.id)) errs.push(`artifact ${r.id} does not exist`);
    }
  }
  return errs;
}

/** Validate and atomically apply an Observer update. Throws AppError (no mutation) when anything is wrong. */
export function applyNotebookUpdate(db: Db, discussionId: string, u: NotebookUpdate, o: { expectedThroughSeq: number; observerTurnId: string | null }): Notebook {
  const schema = specErrors('notebook-update', u);
  if (schema.length) throw new AppError(400, 'notebook_invalid', `schema: ${schema.slice(0, 5).join('; ')}`);
  return tx(db, () => {
    const cur = latestNotebook(db, discussionId);
    const errs: string[] = [];
    if (u.base_version !== cur.version) errs.push(`stale base_version ${u.base_version} (current ${cur.version})`);
    if (u.through_seq !== o.expectedThroughSeq) errs.push(`through_seq ${u.through_seq} differs from the frozen watermark ${o.expectedThroughSeq}`);
    if (u.through_seq < cur.through_seq) errs.push('watermark must be monotonic');
    if (u.changes.length > MAX_CHANGES) errs.push(`too many changes (${u.changes.length} > ${MAX_CHANGES})`);
    const seen = new Set<string>();
    let nextNum = (db.prepare('SELECT COUNT(*) AS n FROM knowledge_item WHERE discussion_id = ?').get(discussionId) as { n: number }).n + 1;
    const allocated: string[] = [];
    for (const [i, c] of u.changes.entries()) {
      if (c.operation === 'create') {
        if (c.item_id !== null || c.expected_revision !== null) errs.push(`change ${i}: create requires item_id and expected_revision to be null`);
        allocated.push(`K${nextNum++}`);
      } else {
        allocated.push(c.item_id ?? '');
        const it = cur.items.find((x) => x.id === c.item_id);
        if (!it) errs.push(`change ${i}: item ${c.item_id} does not exist`);
        else if (c.expected_revision !== it.revision) errs.push(`change ${i}: expected revision ${c.expected_revision} but current is ${it.revision}`);
        if (c.item_id && seen.has(c.item_id)) errs.push(`change ${i}: duplicate change for ${c.item_id}`);
        if (c.item_id) seen.add(c.item_id);
      }
      if (!c.reason.trim()) errs.push(`change ${i}: reason required`);
      if (!c.refs.length && !c.positions.some((p) => p.refs.length)) errs.push(`change ${i}: at least one reference to a turn, source, artifact or item is required (F-027)`);
    }
    const newIds = new Set(allocated);
    for (const c of u.changes) errs.push(...refErrors(db, discussionId, [...c.refs, ...c.positions.flatMap((p) => p.refs)], u.through_seq, cur, newIds));
    if (errs.length) throw new AppError(409, 'notebook_rejected', errs.slice(0, 20).join('; '));
    const version = cur.version + 1;
    const items = new Map(cur.items.map((x) => [x.id, { ...x }]));
    u.changes.forEach((c, i) => {
      const id = allocated[i]!;
      const prev = items.get(id);
      const revision = prev ? prev.revision + 1 : 1;
      if (!prev) db.prepare('INSERT INTO knowledge_item (id, discussion_id, type, created_seq, created_version) VALUES (?, ?, ?, ?, ?)').run(id, discussionId, c.type, u.through_seq, version);
      db.prepare('INSERT INTO knowledge_revision (discussion_id, item_id, revision, notebook_version, title, body, evidence_status, lifecycle, positions_json, refs_json, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(discussionId, id, revision, version, c.title, c.body, c.evidence_status, c.lifecycle, JSON.stringify(c.positions), JSON.stringify(c.refs), c.reason);
      indexDoc(db, discussionId, 'knowledge', id, `${id} ${c.title}`, c.body);
      items.set(id, { id, type: c.type, revision, title: c.title, body: c.body, lifecycle: c.lifecycle, evidence_status: c.evidence_status, positions: c.positions, refs: c.refs, reason: c.reason,
        created_version: prev?.created_version ?? version, updated_version: version });
    });
    const json = { overview: u.overview, items: [...items.values()] };
    db.prepare('INSERT INTO notebook_version (id, discussion_id, version, through_seq, json, observer_turn_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), discussionId, version, u.through_seq, JSON.stringify(json), o.observerTurnId, now());
    deriveClaimChecks(db, discussionId, { version, through_seq: u.through_seq, overview: u.overview, items: [...items.values()], created_at: null, observer_turn_id: o.observerTurnId });
    appendEvent(db, discussionId, 'notebook_version', 'observer', { version, through_seq: u.through_seq, created: u.changes.filter((c) => c.operation === 'create').length, revised: u.changes.filter((c) => c.operation === 'revise').length }, o.observerTurnId);
    return latestNotebook(db, discussionId);
  });
}

/** Debate contributions, owner instructions or brief changes after the notebook's watermark. Bookkeeping events
 * (the Observer's own turn, state changes, controller notes) are not new material. */
function hasNewMaterial(db: Db, discussionId: string, throughSeq: number): boolean {
  return !!db.prepare(`SELECT 1 FROM event WHERE discussion_id = ? AND seq > ? AND (
    (kind IN ('turn_completed','turn_partial') AND actor != 'observer') OR kind IN ('intervention_queued','brief_revised','files_attached')) LIMIT 1`).get(discussionId, throughSeq);
}

function committedTurns(c: Controller, d: DiscussionRow) { return c.committed(d.id, d.epoch); }

/** Run one Observer notebook update at the current committed watermark (serial; counts against the budget). */
export async function notebookUpdate(c: Controller, d: DiscussionRow, cfg: StoredConfig, trigger: string): Promise<boolean> {
  const db = c.db;
  const watermark = seqBounds(db, d.id).max;
  const nb = latestNotebook(db, d.id);
  if (!hasNewMaterial(db, d.id, nb.through_seq)) return true; // F-043: nothing new to document → no extra Observer turn
  // During the debate a notebook update never eats into the final reserve. The final reconciliation belongs to the
  // final phase: it may use the reserve, but leaves at least one minute for every planned report turn.
  const final = getDiscussion(db, d.id).state === 'FINALIZING';
  const deadline = final ? finalNotebookDeadlineMs(c.budget(cfg.session), c.usage(d.id), c.perTurnCapMs, cfg.session.final_review)
    : debateTurnDeadlineMs(c.budget(cfg.session), c.usage(d.id), c.perTurnCapMs);
  if (deadline <= 0) { appendEvent(db, d.id, 'notebook_stale', 'controller', { reason: final ? 'no time left for the notebook before the final report' : 'no budget before final reserve', covered_through: nb.through_seq, trigger }); return false; }
  const brief = getBrief(db, d.id, d.brief_version);
  const marker = `DLX-${randomBytes(6).toString('hex')}`;
  const turns = committedTurns(c, d);
  c.applyRoleChange(d, 'observer', cfg.session.roles.observer);
  const t = await c.timed(d.id, () => c.runAgentTurn({ d, cfg, role: 'observer', round: d.completed_rounds, kind: 'notebook', schema: 'notebook-update', deadlineMs: deadline, published: true, claimInterventions: true, resume: true,
    prompt: (turnId, claimed) => {
      const tp = c.ws.writeContext(d.id, d.epoch, 'observer', 'transcript.md', transcript(brief, turns, marker));
      return [`# Levuvo Dialectic — Observer notebook update (${trigger})`, languageLine(brief, getPreferences(db).discussion_language),
        `Frozen watermark: through_seq = ${watermark}. Current notebook: base_version = ${nb.version} (covers events through ${nb.through_seq}).`,
        `Full transcript of committed contributions: ${tp}. Committed turn IDs you may cite as {"kind":"message","id":...}: ${turns.map((x) => `${x.id} (${x.role} r${x.round})`).join(', ') || 'none'}.`,
        'Current notebook (JSON):', fence('NOTEBOOK', JSON.stringify({ overview: nb.overview, items: nb.items.map((i) => ({ id: i.id, revision: i.revision, type: i.type, title: i.title, lifecycle: i.lifecycle, evidence_status: i.evidence_status })) }), marker),
        sourcesForPrompt(db, d.id) ? `Sources recorded by the app (cite as {"kind":"source","id":...}; "retrieved" means fetched, not validated; "mentioned" means only named in text):\n${sourcesForPrompt(db, d.id)}` : '',
        artifactsForPrompt(db, d.id) ? `Published artifact versions (cite as {"kind":"artifact","id":...}):\n${artifactsForPrompt(db, d.id)}` : '',
        claimed.length ? `Owner documentation instructions (record them in the notebook; they are not debate tasks):\n${interventionsBlock(claimed, marker)}` : '',
        'Return a notebook-update: base_version and through_seq exactly as given; create items with item_id=null and expected_revision=null (the app allocates IDs); revise items with their current id and revision; give a reason for every change; keep rejected ideas and dissent with attributed positions; never claim external validation you do not have.'].filter(Boolean).join('\n\n');
    } }));
  if (t.status !== 'complete') { appendEvent(db, d.id, 'notebook_stale', 'controller', { reason: `observer turn ${t.status}`, turn_id: t.id, covered_through: nb.through_seq }); return false; }
  try {
    const meta = JSON.parse(t.metadata_json ?? '{}') as Record<string, unknown>;
    const { reason: _r, detail: _d, usage: _u, error: _e, submitted: _s, native_ref: _n, ...update } = meta;
    applyNotebookUpdate(db, d.id, update as unknown as NotebookUpdate, { expectedThroughSeq: watermark, observerTurnId: t.id });
    return true;
  } catch (e) {
    appendEvent(db, d.id, 'notebook_rejected', 'controller', { turn_id: t.id, error: (e as Error).message.slice(0, 2000), covered_through: nb.through_seq }, t.id);
    requeueRejected(db, d.id, t.id);
    return false;
  }
}

export interface ReportRow { id: string; version: number; status: string; watermark: number; draft_hash: string; markdown: string; summary: string; meta_json: string; created_at: string; turn_id: string | null; epoch: number; reason: string | null }

export function listReports(db: Db, discussionId: string): Array<Omit<ReportRow, 'markdown' | 'meta_json'>> {
  return db.prepare('SELECT id, version, status, watermark, draft_hash, summary, created_at, turn_id, epoch, reason FROM report WHERE discussion_id = ? ORDER BY version DESC').all(discussionId) as unknown as Array<Omit<ReportRow, 'markdown' | 'meta_json'>>;
}
export function getReport(db: Db, discussionId: string, version?: number): ReportRow {
  const r = (version === undefined ? db.prepare('SELECT * FROM report WHERE discussion_id = ? ORDER BY version DESC LIMIT 1').get(discussionId)
    : db.prepare('SELECT * FROM report WHERE discussion_id = ? AND version = ?').get(discussionId, version)) as ReportRow | undefined;
  if (!r) throw new AppError(404, 'not_found', 'report not found');
  return r;
}

export function storeReport(db: Db, d: DiscussionRow, r: { status: string; watermark: number; markdown: string; summary: string; meta: Record<string, unknown>; turnId: string | null; reason: string }): ReportRow {
  return tx(db, () => {
    const v = ((db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM report WHERE discussion_id = ?').get(d.id) as { v: number }).v) + 1;
    const id = randomUUID(); const hash = createHash('sha256').update(r.markdown).digest('hex');
    db.prepare('INSERT INTO report (id, discussion_id, epoch, version, status, watermark, draft_hash, markdown, summary, meta_json, turn_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, d.id, d.epoch, v, r.status, r.watermark, hash, r.markdown, r.summary, JSON.stringify(r.meta), r.turnId, r.reason, now());
    indexDoc(db, d.id, 'report', `v${v}`, `Report v${v}`, `${r.summary}\n${r.markdown}`);
    appendEvent(db, d.id, 'report_created', 'observer', { report_id: id, version: v, status: r.status, draft_hash: hash, watermark: r.watermark }, r.turnId);
    return getReport(db, d.id, v);
  });
}

/** Observer cadence: rounds 1/2/3/5 or final only. Cadence and owner refresh queue the same background job (F-031). */
export const observerHooks: ControllerHooks = {
  async afterRound(c, d, cfg, round) {
    const iv = (getConfig(c.db, d.id) ?? cfg).session.observer_interval; // F-043: cadence changes apply to future rounds
    if (iv === 'final' || round % iv !== 0) return;
    if (!['REVEAL', 'DEBATE', 'PAUSING'].includes(getDiscussion(c.db, d.id).state)) return; // FINALIZING reconciles itself
    c.enqueueNotebookJob(d.id, `cadence: every ${iv} round(s), round ${round}`);
  },
  async notebookJob(c, d, cfg, trigger) { return notebookUpdate(c, getDiscussion(c.db, d.id), getConfig(c.db, d.id) ?? cfg, trigger); },
  async reportRevision(c, d, cfg, job) { return runReportRevision(c, d, cfg, job); },
  async finalize(c, d, cfg) {
    const nb = latestNotebook(c.db, d.id);
    await notebookUpdate(c, d, cfg, 'final reconciliation'); // no-op when nothing new since the last notebook
    if (getDiscussion(c.db, d.id).state !== 'FINALIZING') return false;
    return finalize(c, getDiscussion(c.db, d.id), cfg);
  },
};
