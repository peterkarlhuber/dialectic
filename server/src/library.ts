// Connected Discovery (V0.4, UJ-10/UJ-11): library search and organization, archive/restore, controlled deletion,
// reopen with a new epoch, branches from a discussion/item/message with selected immutable context, discovery map.
import { createHash, randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { dockerOut, bind } from '../../poc/src/live.ts';
import { type Db, tx, now, AppError } from './db.ts';
import { appendEvent } from './events.ts';
import { getDiscussion, transition, busyGate, createDiscussion, type DiscussionRow } from './state.ts';
import { getBrief } from './brief.ts';
import { getConfig, saveConfig } from './config.ts';
import { latestNotebook, getReport } from './observer.ts';
import { itemRevision } from './knowledge.ts';
import { ftsQuery, unindexDiscussion, indexDoc } from './search.ts';
import type { BlobStore } from './files.ts';
import type { Workspaces } from './workspace.ts';

// ---------------------------------------------------------------- F-058/F-059/F-060 library
export interface LibraryQuery { q?: string; tag?: string; favorite?: boolean; profile?: string; state?: string; archived?: boolean; sort?: 'updated' | 'created' | 'title' }
export interface LibraryRow { id: string; title: string; profile: string; state: string; version: number; favorite: number; parent_id: string | null; created_at: string; updated_at: string; archived_at: string | null; tags: string[]; hits?: Array<{ kind: string; ref: string; snippet: string }> }

export function searchLibrary(db: Db, q: LibraryQuery): LibraryRow[] {
  const where: string[] = ['((? = 1) = (d.archived_at IS NOT NULL))']; const args: Array<string | number> = [q.archived ? 1 : 0];
  if (q.favorite) where.push('d.favorite = 1');
  if (q.profile) { where.push('d.profile = ?'); args.push(q.profile); }
  if (q.state) { where.push('d.state = ?'); args.push(q.state); }
  if (q.tag) { where.push('EXISTS (SELECT 1 FROM discussion_tag dt JOIN tag t ON t.id = dt.tag_id WHERE dt.discussion_id = d.id AND t.name = ?)'); args.push(q.tag); }
  const fts = q.q ? ftsQuery(q.q) : null;
  const hits = new Map<string, Array<{ kind: string; ref: string; snippet: string }>>();
  if (fts) {
    const rows = db.prepare(`SELECT discussion_id, kind, ref, snippet(search_index, 4, '[[', ']]', '…', 12) AS snip FROM search_index WHERE search_index MATCH ? ORDER BY rank LIMIT 500`).all(fts) as Array<{ discussion_id: string; kind: string; ref: string; snip: string }>;
    for (const r of rows) { const l = hits.get(r.discussion_id) ?? []; if (l.length < 3) l.push({ kind: r.kind, ref: r.ref, snippet: r.snip }); hits.set(r.discussion_id, l); }
    const esc = `%${q.q!.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
    where.push(`(d.id IN (SELECT value FROM json_each(?)) OR d.title LIKE ? ESCAPE '\\')`); args.push(JSON.stringify([...hits.keys()]), esc);
  }
  const order = q.sort === 'title' ? 'd.title COLLATE NOCASE ASC' : q.sort === 'created' ? 'd.created_at DESC' : 'd.updated_at DESC';
  const rows = db.prepare(`SELECT d.id, d.title, d.profile, d.state, d.version, d.favorite, d.parent_id, d.created_at, d.updated_at, d.archived_at,
      (SELECT json_group_array(t.name) FROM discussion_tag dt JOIN tag t ON t.id = dt.tag_id WHERE dt.discussion_id = d.id) AS tags
    FROM discussion d WHERE ${where.join(' AND ')} ORDER BY d.favorite DESC, ${order} LIMIT 500`).all(...args) as unknown as Array<Omit<LibraryRow, 'tags'> & { tags: string }>;
  return rows.map((r) => ({ ...r, tags: (JSON.parse(r.tags) as Array<string | null>).filter((x): x is string => !!x).sort(), ...(fts ? { hits: hits.get(r.id) ?? [] } : {}) }));
}

export function setFavorite(db: Db, id: string, favorite: boolean): void {
  getDiscussion(db, id); db.prepare('UPDATE discussion SET favorite = ? WHERE id = ?').run(favorite ? 1 : 0, id);
}

export function setTags(db: Db, id: string, tags: string[]): string[] {
  const seen = new Set<string>();
  const clean = tags.map((t) => t.normalize('NFC').trim().replace(/\s+/g, ' ')).filter((t) => t.length > 0 && t.length <= 40 && !seen.has(t.toLowerCase()) && !!seen.add(t.toLowerCase())).slice(0, 20);
  return tx(db, () => {
    getDiscussion(db, id);
    db.prepare('DELETE FROM discussion_tag WHERE discussion_id = ?').run(id);
    for (const t of clean) {
      db.prepare('INSERT INTO tag (name) VALUES (?) ON CONFLICT(name) DO NOTHING').run(t);
      const tid = (db.prepare('SELECT id FROM tag WHERE name = ?').get(t) as { id: number }).id;
      db.prepare('INSERT INTO discussion_tag (discussion_id, tag_id) VALUES (?, ?)').run(id, tid);
    }
    db.prepare('DELETE FROM tag WHERE id NOT IN (SELECT tag_id FROM discussion_tag)').run();
    appendEvent(db, id, 'tags_changed', 'owner', { tags: clean });
    return clean;
  });
}
export const listTags = (db: Db) => (db.prepare('SELECT t.name, COUNT(dt.discussion_id) AS n FROM tag t LEFT JOIN discussion_tag dt ON dt.tag_id = t.id GROUP BY t.id ORDER BY t.name COLLATE NOCASE').all() as Array<{ name: string; n: number }>);

const LIBRARY_VIEW_KEY = 'library_view';
export function getLibraryView(db: Db): LibraryQuery {
  const r = db.prepare('SELECT json FROM preferences WHERE key = ?').get(LIBRARY_VIEW_KEY) as { json: string } | undefined;
  return r ? JSON.parse(r.json) as LibraryQuery : { sort: 'updated' };
}
export function saveLibraryView(db: Db, v: LibraryQuery): LibraryQuery {
  const keep: LibraryQuery = { sort: v.sort ?? 'updated', ...(v.tag ? { tag: v.tag } : {}), ...(v.favorite ? { favorite: true } : {}), ...(v.profile ? { profile: v.profile } : {}), ...(v.state ? { state: v.state } : {}), ...(v.archived ? { archived: true } : {}) };
  db.prepare('INSERT INTO preferences (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json').run(LIBRARY_VIEW_KEY, JSON.stringify(keep));
  return keep;
}

// ---------------------------------------------------------------- F-061 archive / restore
const ACTIVE = ['PREFLIGHT', 'INITIAL', 'REVEAL', 'DEBATE', 'PAUSING', 'INTERRUPTING', 'FINALIZING'];
export function setArchived(db: Db, id: string, archived: boolean, expectedVersion: number): DiscussionRow {
  return tx(db, () => {
    const d = getDiscussion(db, id);
    if (d.version !== expectedVersion) throw new AppError(409, 'version_conflict', `expected version ${expectedVersion}, current ${d.version}`);
    if (archived && ACTIVE.includes(d.state)) throw new AppError(409, 'invalid_state', 'pause or end the discussion before archiving it');
    if (archived === !!d.archived_at) return d;
    db.prepare('UPDATE discussion SET archived_at = ?, version = version + 1, updated_at = ? WHERE id = ?').run(archived ? now() : null, now(), id);
    appendEvent(db, id, archived ? 'archived' : 'restored', 'owner', { state: d.state });
    return getDiscussion(db, id);
  });
}

// ---------------------------------------------------------------- F-062 controlled deletion
export function deletePreview(db: Db, id: string): { discussion: { id: string; title: string; state: string }; children: Array<{ id: string; title: string }>; files: number; reports: number; confirm_token: string; note: string } {
  const d = getDiscussion(db, id);
  const children = db.prepare('SELECT child_id AS id, (SELECT title FROM discussion WHERE id = child_id) AS title FROM branch WHERE parent_id = ?').all(id) as Array<{ id: string; title: string }>;
  const files = (db.prepare('SELECT (SELECT COUNT(*) FROM attachment WHERE discussion_id = ?) + (SELECT COUNT(*) FROM artifact WHERE discussion_id = ?) + (SELECT COUNT(*) FROM export_job WHERE discussion_id = ?) AS n').get(id, id, id) as { n: number }).n;
  const reports = (db.prepare('SELECT COUNT(*) AS n FROM report WHERE discussion_id = ?').get(id) as { n: number }).n;
  return { discussion: { id: d.id, title: d.title, state: d.state }, children, files, reports, confirm_token: confirmToken(d),
    note: children.length ? 'Branches keep their own snapshot copies; they will show this discussion as a deleted parent.' : 'No branches depend on this discussion.' };
}
const confirmToken = (d: DiscussionRow) => createHash('sha256').update(`delete:${d.id}:${d.version}`).digest('hex').slice(0, 24);

/** Delete one discussion: rows (cascade), search entries, workspaces, unreferenced blobs. Children are never deleted. */
export function deleteDiscussion(db: Db, store: BlobStore, ws: Workspaces | undefined, id: string, token: string, gcLock: { held: boolean }): { deleted: string; blobs_removed: number; leftover_dirs: string[] } {
  const removed = tx(db, () => {
    const d = getDiscussion(db, id);
    if (ACTIVE.includes(d.state)) throw new AppError(409, 'invalid_state', 'pause or end the discussion before deleting it');
    if (db.prepare("SELECT 1 FROM job WHERE discussion_id = ? AND state IN ('queued','running')").get(id)) throw new AppError(409, 'busy', 'a notebook or report job is still running; try again when it has finished');
    if (token !== confirmToken(d)) throw new AppError(409, 'confirmation_required', 'confirmation token missing or stale; review the deletion preview again');
    const blobs = (db.prepare(`SELECT blob_hash AS h FROM attachment WHERE discussion_id = ? UNION SELECT blob_hash FROM artifact WHERE discussion_id = ? UNION SELECT blob_hash FROM export_job WHERE discussion_id = ? AND blob_hash IS NOT NULL`).all(id, id, id) as Array<{ h: string }>).map((r) => r.h);
    db.prepare('UPDATE discussion SET parent_id = NULL WHERE parent_id = ?').run(id); // children keep parent_original_id in branch
    unindexDiscussion(db, id);
    db.prepare('DELETE FROM discussion WHERE id = ?').run(id);
    return blobs;
  });
  // Agent workspaces contain files owned by the runner UID (10001); the app user may not be allowed to remove them.
  // The discussion is already gone at this point, so a failure here must not turn into an error: the directories are
  // returned and removed with the runner image as root by the caller (removeLeftoverDirs).
  const leftover: string[] = [];
  if (ws) for (const p of ws.discussionDirs(id)) { try { rmSync(p, { recursive: true, force: true }); } catch { leftover.push(p); } }
  return { deleted: id, blobs_removed: gcBlobs(db, store, removed, gcLock), leftover_dirs: leftover };
}

/** Remove blobs no longer referenced anywhere (attachments, artifacts, exports of any discussion). Serialized with backups. */
export function gcBlobs(db: Db, store: BlobStore, candidates: string[], gcLock: { held: boolean }): number {
  if (gcLock.held) return 0; // a backup is reading the store; unreferenced blobs are collected next time
  gcLock.held = true;
  try {
    let n = 0;
    // Also sweep any blob no row references (e.g. left over when an earlier clean-up was postponed by a backup).
    const orphans = (db.prepare(`SELECT hash FROM file_blob f WHERE NOT EXISTS (SELECT 1 FROM attachment WHERE blob_hash = f.hash)
      AND NOT EXISTS (SELECT 1 FROM artifact WHERE blob_hash = f.hash) AND NOT EXISTS (SELECT 1 FROM export_job WHERE blob_hash = f.hash)`).all() as Array<{ hash: string }>).map((r) => r.hash);
    for (const h of new Set([...candidates, ...orphans])) {
      const used = db.prepare('SELECT 1 FROM attachment WHERE blob_hash = ? UNION ALL SELECT 1 FROM artifact WHERE blob_hash = ? UNION ALL SELECT 1 FROM export_job WHERE blob_hash = ? LIMIT 1').get(h, h, h);
      if (used) continue;
      db.prepare('DELETE FROM file_blob WHERE hash = ?').run(h);
      rmSync(store.path(h), { force: true }); n++;
    }
    return n;
  } finally { gcLock.held = false; }
}

// ---------------------------------------------------------------- F-063 reopen
/** Reopen a completed discussion with explicitly added limits: new epoch and sessions, history and reports kept. */
export function reopen(db: Db, id: string, o: { add_rounds: number; add_minutes: number; expected_version: number }): DiscussionRow {
  return tx(db, () => {
    const d = getDiscussion(db, id);
    if (d.version !== o.expected_version) throw new AppError(409, 'version_conflict', `expected version ${o.expected_version}, current ${d.version}`);
    if (d.state !== 'COMPLETED') throw new AppError(409, 'invalid_state', 'only completed discussions can be reopened');
    if (d.archived_at) throw new AppError(409, 'archived', 'restore the discussion from the archive first');
    busyGate(db, id);
    const cfg = getConfig(db, id); if (!cfg) throw new AppError(409, 'no_config', 'no configuration');
    const c = structuredClone(cfg.session);
    c.max_rounds = d.completed_rounds + o.add_rounds;
    c.max_active_ms = d.active_ms + o.add_minutes * 60_000;
    db.prepare("UPDATE discussion SET state = 'DRAFT' WHERE id = ?").run(id); // config may change freely only in DRAFT; restored below
    saveConfig(db, id, c, { actor: 'owner', preset: cfg.preset });
    db.prepare("UPDATE discussion SET state = 'PREFLIGHT', resume_state = NULL, epoch = epoch + 1, next_role = 'analyst', block_reason = NULL, version = version + 1, updated_at = ? WHERE id = ?").run(now(), id);
    appendEvent(db, id, 'reopened', 'owner', { from_epoch: d.epoch, epoch: d.epoch + 1, completed_rounds: d.completed_rounds, add_rounds: o.add_rounds, add_minutes: o.add_minutes, max_rounds: c.max_rounds, max_active_ms: c.max_active_ms });
    appendEvent(db, id, 'state_changed', 'owner', { action: 'reopen', from: 'COMPLETED', to: 'PREFLIGHT' });
    return getDiscussion(db, id);
  });
}

// ---------------------------------------------------------------- F-064..F-067 branches
export type ContextPreset = 'minimal' | 'relevant' | 'complete' | 'custom';
export interface BranchRequest { origin: { type: 'discussion' | 'item' | 'message'; id?: string; revision?: number }; context: ContextPreset; include?: { item_ids?: string[]; turn_ids?: string[]; attachment_ids?: string[]; report?: boolean }; prompt?: string; title?: string;
  /** sha256 of the previewed context markdown: creation refuses (409) if the parent changed since the preview (F-066). */
  expected_context_sha256?: string }
interface Snapshot { format: 'levuvo-dialectic-branch-context'; parent: { id: string; title: string; epoch: number; brief_version: number }; origin: BranchRequest['origin'] & { text?: string }; preset: ContextPreset;
  brief: { original_prompt: string; objective: string | null }; items: Array<{ id: string; revision: number; type: string; title: string; body: string; lifecycle: string; evidence_status: string; positions: unknown[] }>;
  messages: Array<{ id: string; role: string; round: number; text: string }>; report: { version: number; status: string; summary: string } | null; attachments: Array<{ id: string; name: string; sha256: string; bytes: number }>; created_at: string }

/** Build the immutable context snapshot (preview before launch, F-066). Everything is copied, nothing referenced live. */
export function branchSnapshot(db: Db, parentId: string, r: BranchRequest): Snapshot {
  const p = getDiscussion(db, parentId); const b = getBrief(db, parentId); const nb = latestNotebook(db, parentId);
  const turns = db.prepare("SELECT id, role, round, output FROM turn WHERE discussion_id = ? AND role IN ('analyst','explorer') AND status IN ('complete','partial') AND output IS NOT NULL ORDER BY started_at, rowid").all(parentId) as Array<{ id: string; role: string; round: number; output: string }>;
  const origin: Snapshot['origin'] = { ...r.origin };
  let originItem: Snapshot['items'][number] | undefined; let originMsg: Snapshot['messages'][number] | undefined;
  if (r.origin.type === 'item') {
    if (!r.origin.id) throw new AppError(400, 'validation', 'origin item id required');
    const cur = nb.items.find((i) => i.id === r.origin.id);
    const it = itemRevision(db, parentId, r.origin.id, r.origin.revision ?? cur?.revision ?? 1);
    originItem = { id: it.id, revision: it.revision, type: it.type, title: it.title, body: it.body, lifecycle: it.lifecycle, evidence_status: it.evidence_status, positions: it.positions };
    origin.revision = it.revision; origin.text = `${it.title}\n\n${it.body}`;
  } else if (r.origin.type === 'message') {
    const t = turns.find((x) => x.id === r.origin.id); if (!t) throw new AppError(404, 'not_found', 'origin message not found');
    originMsg = { id: t.id, role: t.role, round: t.round, text: t.output }; origin.text = t.output;
  }
  const itemSnap = (id: string) => { const i = nb.items.find((x) => x.id === id); return i ? { id: i.id, revision: i.revision, type: i.type, title: i.title, body: i.body, lifecycle: i.lifecycle, evidence_status: i.evidence_status, positions: i.positions } : undefined; };
  const pins = (db.prepare('SELECT item_id FROM pin WHERE discussion_id = ?').all(parentId) as Array<{ item_id: string }>).map((x) => x.item_id);
  let items: Snapshot['items'] = []; let messages: Snapshot['messages'] = []; let report: Snapshot['report'] = null; let attachments: Snapshot['attachments'] = [];
  const latestReport = () => { try { const rep = getReport(db, parentId); return { version: rep.version, status: rep.status, summary: rep.summary }; } catch { return null; } };
  const allAtt = b.attachments.map((a) => ({ id: a.id, name: a.name, sha256: a.blob_hash, bytes: a.bytes }));
  if (r.context === 'minimal') { items = originItem ? [originItem] : []; messages = originMsg ? [originMsg] : []; }
  else if (r.context === 'relevant') {
    const refIds = new Set<string>(originItem ? (nb.items.find((i) => i.id === originItem!.id)?.refs ?? []).filter((x) => x.kind === 'knowledge').map((x) => x.id) : []);
    items = [...new Map([originItem, ...pins.map(itemSnap), ...[...refIds].map(itemSnap)].filter((x): x is NonNullable<typeof x> => !!x).map((x) => [x.id, x])).values()];
    messages = originMsg ? [originMsg] : []; report = latestReport(); attachments = allAtt;
  } else if (r.context === 'complete') {
    items = nb.items.map((i) => itemSnap(i.id)!); if (originItem && !items.some((i) => i.id === originItem!.id)) items.unshift(originItem);
    messages = turns.map((t) => ({ id: t.id, role: t.role, round: t.round, text: t.output })); report = latestReport(); attachments = allAtt;
  } else {
    const inc = r.include ?? {};
    items = [originItem, ...(inc.item_ids ?? []).map(itemSnap)].filter((x): x is NonNullable<typeof x> => !!x);
    messages = [...(originMsg ? [originMsg] : []), ...turns.filter((t) => (inc.turn_ids ?? []).includes(t.id) && t.id !== originMsg?.id).map((t) => ({ id: t.id, role: t.role, round: t.round, text: t.output }))];
    report = inc.report ? latestReport() : null; attachments = allAtt.filter((a) => (inc.attachment_ids ?? []).includes(a.id));
  }
  return { format: 'levuvo-dialectic-branch-context', parent: { id: p.id, title: p.title, epoch: p.epoch, brief_version: b.version }, origin, preset: r.context,
    brief: { original_prompt: b.original_prompt, objective: b.objective }, items, messages, report, attachments, created_at: now() };
}

export const contextSha256 = (markdown: string) => createHash('sha256').update(markdown, 'utf8').digest('hex');

export function snapshotMarkdown(s: Snapshot): string {
  const out = [`# Context carried over from "${s.parent.title}" (immutable snapshot)`, '', `Branch origin: ${s.origin.type}${s.origin.id ? ` ${s.origin.id}` : ''}${s.origin.revision ? ` revision ${s.origin.revision}` : ''} · context preset: ${s.preset}`, '',
    'This is a copy made when the branch was created; later changes in the parent discussion do not affect it.', '', '## Parent brief', '', s.brief.original_prompt || '(file-only brief)', ''];
  if (s.brief.objective) out.push(`Objective: ${s.brief.objective}`, '');
  if (s.origin.text) out.push('## Branch origin', '', s.origin.text, '');
  if (s.items.length) { out.push('## Notebook items'); for (const i of s.items) out.push('', `### ${i.id} r${i.revision} [${i.type}, ${i.lifecycle}, evidence: ${i.evidence_status}] ${i.title}`, '', i.body); out.push(''); }
  if (s.messages.length) { out.push('## Messages'); for (const m of s.messages) out.push('', `### ${m.role} round ${m.round} (${m.id})`, '', m.text); out.push(''); }
  if (s.report) out.push(`## Parent report v${s.report.version} (${s.report.status}) — summary`, '', s.report.summary, '');
  return out.join('\n');
}

/** Create the branch as a new DRAFT discussion with its own IDs, sessions, notebook and reports (F-064/F-065/F-067). */
export function createBranch(db: Db, store: BlobStore, parentId: string, r: BranchRequest): { discussion: DiscussionRow; snapshot_sha256: string } {
  const snap = branchSnapshot(db, parentId, r);
  const json = JSON.stringify(snap); const sha = createHash('sha256').update(json).digest('hex');
  const md = Buffer.from(snapshotMarkdown(snap), 'utf8');
  if (r.expected_context_sha256 && createHash('sha256').update(md).digest('hex') !== r.expected_context_sha256)
    throw new AppError(409, 'context_changed', 'the parent discussion changed since the preview; review the context again before creating the branch');
  return tx(db, () => {
    const parent = getDiscussion(db, parentId);
    const prompt = r.prompt?.trim() || (snap.origin.text ? `Continue from this ${r.origin.type} of "${parent.title}":\n\n${snap.origin.text.slice(0, 4000)}` : `Continue the discussion "${parent.title}" from a new angle.`);
    const child = createDiscussion(db, { prompt, title: r.title?.trim() || `Branch: ${parent.title}`.slice(0, 120), profile: parent.profile, actor: 'owner' });
    const brief = getBrief(db, parentId);
    db.prepare('UPDATE brief SET objective = ?, language = ?, constraints = ? WHERE discussion_id = ? AND version = 1').run(brief.objective, brief.language, brief.constraints, child.id);
    db.prepare('UPDATE discussion SET parent_id = ? WHERE id = ?').run(parentId, child.id);
    // Immutable local copies: the context file and selected attachments are owned by the child (content-addressed blobs).
    const ctxHash = store.put(db, md, 'text/markdown');
    const ins = db.prepare("INSERT INTO attachment (id, discussion_id, brief_version, name, mime, bytes, blob_hash, extraction, created_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)");
    ins.run(randomUUID(), child.id, 'branch-context.md', 'text/markdown', md.length, ctxHash, 'text', now());
    for (const a of snap.attachments) {
      const row = db.prepare('SELECT name, mime, bytes, blob_hash, extraction FROM attachment WHERE id = ?').get(a.id) as { name: string; mime: string; bytes: number; blob_hash: string; extraction: string };
      ins.run(randomUUID(), child.id, row.name, row.mime, row.bytes, row.blob_hash, row.extraction, now());
    }
    const mid = randomUUID();
    db.prepare('INSERT INTO manifest (id, discussion_id, json, sha256, created_at) VALUES (?, ?, ?, ?, ?)').run(mid, child.id, json, sha, now());
    db.prepare('INSERT INTO branch (child_id, parent_id, parent_original_id, parent_title, origin_type, origin_id, origin_revision, context_preset, snapshot_hash, manifest_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(child.id, parentId, parentId, parent.title, r.origin.type, r.origin.id ?? null, snap.origin.revision ?? null, r.context, sha, mid, now());
    const cfg = getConfig(db, parentId);
    if (cfg) { const c = structuredClone(cfg.session); saveConfig(db, child.id, c, { actor: 'owner', preset: cfg.preset }); }
    indexDoc(db, child.id, 'brief', 'v1', 'Brief v1', prompt);
    appendEvent(db, child.id, 'branch_created', 'owner', { parent_id: parentId, origin: { type: r.origin.type, id: r.origin.id ?? null, revision: snap.origin.revision ?? null }, preset: r.context, snapshot_sha256: sha, items: snap.items.length, messages: snap.messages.length, attachments: snap.attachments.length });
    appendEvent(db, parentId, 'branched', 'owner', { child_id: child.id, origin: r.origin.type, preset: r.context });
    return { discussion: getDiscussion(db, child.id), snapshot_sha256: sha };
  });
}

interface BranchRow { child_id: string; parent_id: string | null; parent_original_id: string; parent_title: string; origin_type: string; origin_id: string | null; origin_revision: number | null; context_preset: string; snapshot_hash: string; manifest_id: string; created_at: string }
export function getBranchInfo(db: Db, id: string) {
  const b = db.prepare('SELECT * FROM branch WHERE child_id = ?').get(id) as BranchRow | undefined;
  if (!b) return null;
  const m = db.prepare('SELECT json, sha256 FROM manifest WHERE id = ?').get(String(b.manifest_id)) as { json: string; sha256: string };
  return { ...b, parent_exists: !!b.parent_id, snapshot: JSON.parse(m.json) as Snapshot, snapshot_verified: createHash('sha256').update(m.json).digest('hex') === m.sha256 };
}

// ---------------------------------------------------------------- F-068 discovery map
export function discoveryMap(db: Db): { nodes: Array<{ id: string; title: string; state: string; archived: boolean; parent_id: string | null; parent_original_id: string | null; parent_title: string | null; parent_missing: boolean; origin_type: string | null }> } {
  const rows = db.prepare(`SELECT d.id, d.title, d.state, d.archived_at, b.parent_id, b.parent_original_id, b.parent_title, b.origin_type FROM discussion d LEFT JOIN branch b ON b.child_id = d.id ORDER BY d.created_at`).all() as Array<{ id: string; title: string; state: string; archived_at: string | null; parent_id: string | null; parent_original_id: string | null; parent_title: string | null; origin_type: string | null }>;
  return { nodes: rows.map((r) => ({ id: r.id, title: r.title, state: r.state, archived: !!r.archived_at, parent_id: r.parent_id, parent_original_id: r.parent_original_id, parent_title: r.parent_title, parent_missing: !!r.parent_original_id && !r.parent_id, origin_type: r.origin_type })) };
}

/** Remove workspace directories the app user cannot delete (agent-owned files) with a short root helper container of the
 * runner image (no network, only that directory mounted). Returns the directories that still exist. */
export async function removeLeftoverDirs(dirs: string[], image: string | undefined, run: (args: string[]) => Promise<{ code: number }> = (a) => dockerOut(a, 60_000)): Promise<string[]> {
  const left: string[] = [];
  for (const d of dirs) {
    if (image) await run(['run', '--rm', '--user', '0', '--network', 'none', ...bind(d, '/d'), '--entrypoint', 'sh', image, '-c', 'rm -rf /d/* /d/.[!.]* /d/..?* 2>/dev/null; true']).catch(() => ({ code: -1 }));
    try { rmSync(d, { recursive: true, force: true }); } catch { /* still not removable */ }
    if (existsSync(d)) left.push(d);
  }
  return left;
}
