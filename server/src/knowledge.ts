// Living Knowledge (V0.2, UJ-07/UJ-08): profile categories, registers, position history, historical notebook,
// search and pins, sources (mentioned / retrieved / claim-checked kept apart), versioned agent artifacts.
// The app derives sources and artifacts from recorded events and files — never from model claims alone.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { type Db, tx, now, AppError } from './db.ts';
import { appendEvent } from './events.ts';
import type { BlobStore } from './files.ts';
import type { Notebook, NotebookItem, Ref } from './observer.ts';
import type { Profile } from './prompts.ts';

// ---------------------------------------------------------------- F-021 profile categories
/** Common item types rendered under profile-specific category labels (OBSERVER_REPORTS.md "Categories"). */
export const CATEGORY_LABELS: Record<Profile, { order: string[]; labels: Record<string, string> }> = {
  research: { order: ['Hypotheses', 'Evidence', 'Findings', 'Questions', 'Experiments', 'Disagreements', 'Other'],
    labels: { hypothesis: 'Hypotheses', evidence: 'Evidence', finding: 'Findings', question: 'Questions', experiment: 'Experiments', disagreement: 'Disagreements' } },
  mathematics: { order: ['Definitions', 'Assumptions', 'Conjectures', 'Proofs', 'Counterexamples', 'Numerical checks', 'Open questions', 'Other'],
    labels: { definition: 'Definitions', assumption: 'Assumptions', hypothesis: 'Conjectures', proof: 'Proofs', counterexample: 'Counterexamples', experiment: 'Numerical checks', question: 'Open questions' } },
  creativity: { order: ['Ideas', 'Branches', 'Alternatives', 'Rejected', 'Questions', 'Other'],
    labels: { idea: 'Ideas', next_step: 'Branches', hypothesis: 'Alternatives', question: 'Questions' } },
  innovation: { order: ['Opportunities', 'Concepts', 'Risks', 'Experiments', 'Questions', 'Other'],
    labels: { finding: 'Opportunities', idea: 'Concepts', risk: 'Risks', experiment: 'Experiments', question: 'Questions' } },
  critical_review: { order: ['Findings', 'Corrections', 'Verification', 'Risks', 'Questions', 'Other'],
    labels: { finding: 'Findings', next_step: 'Corrections', evidence: 'Verification', experiment: 'Verification', risk: 'Risks', question: 'Questions' } },
  free_exploration: { order: ['Insights', 'Disagreements', 'Questions', 'Other'],
    labels: { finding: 'Insights', idea: 'Insights', hypothesis: 'Insights', disagreement: 'Disagreements', question: 'Questions' } },
  auto: { order: ['Ideas', 'Hypotheses', 'Findings', 'Evidence', 'Questions', 'Disagreements', 'Other'],
    labels: { idea: 'Ideas', hypothesis: 'Hypotheses', finding: 'Findings', evidence: 'Evidence', question: 'Questions', disagreement: 'Disagreements' } },
};

/** Category for an item: rejected items are their own category in creativity; disputed items surface as disagreements. */
export function categoryOf(profile: Profile, item: Pick<NotebookItem, 'type' | 'lifecycle'>): string {
  const p = CATEGORY_LABELS[profile] ?? CATEGORY_LABELS.auto;
  if (profile === 'creativity' && item.lifecycle === 'rejected') return 'Rejected';
  return p.labels[item.type] ?? (item.type === 'disagreement' && p.order.includes('Disagreements') ? 'Disagreements' : 'Other');
}

/** Disagreement (F-024): explicit disagreement items, or items whose positions come from more than one actor while unresolved. */
export function isDisagreement(i: NotebookItem): boolean {
  if (i.type === 'disagreement') return i.lifecycle !== 'resolved';
  const actors = new Set(i.positions.map((p) => p.actor));
  return actors.size > 1 && i.lifecycle === 'unresolved';
}

export interface ItemView extends NotebookItem { category: string; pinned: boolean; disagreement: boolean }

export function itemViews(db: Db, discussionId: string, profile: Profile, nb: Notebook): ItemView[] {
  const pins = new Set((db.prepare('SELECT item_id FROM pin WHERE discussion_id = ?').all(discussionId) as Array<{ item_id: string }>).map((r) => r.item_id));
  return nb.items.map((i) => ({ ...i, category: categoryOf(profile, i), pinned: pins.has(i.id), disagreement: isDisagreement(i) }));
}

// ---------------------------------------------------------------- F-029 search and pin
export function searchItems(items: ItemView[], q: string, f: { type?: string; lifecycle?: string; pinned?: boolean } = {}): ItemView[] {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((i) => {
    if (f.type && i.type !== f.type) return false;
    if (f.lifecycle && i.lifecycle !== f.lifecycle) return false;
    if (f.pinned && !i.pinned) return false;
    const hay = `${i.id} ${i.title} ${i.body} ${i.positions.map((p) => p.statement).join(' ')}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

export function setPin(db: Db, discussionId: string, itemId: string, pinned: boolean, actor: string): void {
  tx(db, () => {
    if (!db.prepare('SELECT 1 FROM knowledge_item WHERE discussion_id = ? AND id = ?').get(discussionId, itemId)) throw new AppError(404, 'not_found', 'knowledge item not found');
    if (pinned) db.prepare('INSERT INTO pin (discussion_id, item_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(discussionId, itemId, now());
    else db.prepare('DELETE FROM pin WHERE discussion_id = ? AND item_id = ?').run(discussionId, itemId);
    appendEvent(db, discussionId, pinned ? 'item_pinned' : 'item_unpinned', actor, { item_id: itemId });
  });
}

// ---------------------------------------------------------------- F-026 position history
export interface ItemRevision { revision: number; notebook_version: number; title: string; body: string; lifecycle: string; evidence_status: string; positions: NotebookItem['positions']; refs: Ref[]; reason: string; created_at: string | null }

export function itemHistory(db: Db, discussionId: string, itemId: string): { id: string; type: string; revisions: ItemRevision[] } {
  const it = db.prepare('SELECT id, type FROM knowledge_item WHERE discussion_id = ? AND id = ?').get(discussionId, itemId) as { id: string; type: string } | undefined;
  if (!it) throw new AppError(404, 'not_found', 'knowledge item not found');
  const rows = db.prepare(`SELECT r.revision, r.notebook_version, r.title, r.body, r.lifecycle, r.evidence_status, r.positions_json, r.refs_json, r.reason, n.created_at
    FROM knowledge_revision r LEFT JOIN notebook_version n ON n.discussion_id = r.discussion_id AND n.version = r.notebook_version
    WHERE r.discussion_id = ? AND r.item_id = ? ORDER BY r.revision`).all(discussionId, itemId) as Array<Record<string, unknown>>;
  return { ...it, revisions: rows.map((r) => ({ revision: Number(r.revision), notebook_version: Number(r.notebook_version), title: String(r.title), body: String(r.body), lifecycle: String(r.lifecycle),
    evidence_status: String(r.evidence_status), positions: JSON.parse(String(r.positions_json)), refs: JSON.parse(String(r.refs_json)), reason: String(r.reason), created_at: (r.created_at as string | null) ?? null })) };
}

/** Immutable snapshot of one item revision (attached to notebook interventions, F-035). */
export function itemRevision(db: Db, discussionId: string, itemId: string, revision: number): ItemRevision & { id: string; type: string } {
  const h = itemHistory(db, discussionId, itemId);
  const r = h.revisions.find((x) => x.revision === revision);
  if (!r) throw new AppError(404, 'not_found', `item ${itemId} has no revision ${revision}`);
  return { id: h.id, type: h.type, ...r };
}

// ---------------------------------------------------------------- F-023 sources
const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/g;
const MAX_SOURCES_PER_TURN = 200;

export function extractUrls(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(URL_RE)) {
    const u = m[0].replace(/[.,;:!?]+$/, '');
    if (u.length > 2048) continue;
    try { const p = new URL(u); if (p.protocol === 'http:' || p.protocol === 'https:') out.add(p.toString()); } catch { /* not a URL */ }
  }
  return [...out];
}

export interface SourceRow { id: string; url: string; title: string | null; access_state: string; claim_check_state: string; retrieval_event_seq: number | null; turn_id: string | null; role: string | null; metadata_json: string; created_at: string }

/**
 * Register sources for a committed (or partial) turn from what the app actually recorded:
 * provider web events → `retrieved` (with the event seq); URLs only present in the text → `mentioned`.
 * Retrieval is never treated as validation; claim checks are derived separately.
 */
export function registerSources(db: Db, discussionId: string, turnId: string, role: string, output: string | null): number {
  return tx(db, () => {
    const events = db.prepare("SELECT seq, payload_json FROM event WHERE discussion_id = ? AND turn_id = ? AND kind = 'agent_event' ORDER BY seq").all(discussionId, turnId) as Array<{ seq: number; payload_json: string }>;
    const retrieved = new Map<string, number>();
    const fetchCalls = new Map<string, { url: string; seq: number }>();
    for (const e of events) {
      const p = JSON.parse(e.payload_json) as { kind?: string; data?: Record<string, unknown> };
      const data = p.data ?? {};
      if (p.kind === 'source') for (const u of extractUrls(JSON.stringify(data))) if (!retrieved.has(u)) retrieved.set(u, e.seq);
      if (p.kind === 'tool_start' && /^(WebFetch|web_fetch)$/.test(String(data.tool ?? ''))) {
        const url = extractUrls(JSON.stringify((data.input as Record<string, unknown> | undefined)?.url ?? ''))[0];
        if (url && data.id) fetchCalls.set(String(data.id), { url, seq: e.seq });
      }
      if (p.kind === 'tool_end' && data.id && fetchCalls.has(String(data.id)) && data.is_error !== true) {
        const f = fetchCalls.get(String(data.id))!; if (!retrieved.has(f.url)) retrieved.set(f.url, f.seq);
      }
    }
    const mentioned = extractUrls(output ?? '').filter((u) => !retrieved.has(u));
    let n = (db.prepare('SELECT COUNT(*) AS n FROM source WHERE discussion_id = ?').get(discussionId) as { n: number }).n;
    let added = 0;
    const upsert = (url: string, state: 'retrieved' | 'mentioned', seq: number | null) => {
      if (added >= MAX_SOURCES_PER_TURN) return;
      const ex = db.prepare('SELECT id, access_state FROM source WHERE discussion_id = ? AND url = ?').get(discussionId, url) as { id: string; access_state: string } | undefined;
      if (ex) {
        if (state === 'retrieved' && ex.access_state !== 'retrieved') {
          db.prepare("UPDATE source SET access_state = 'retrieved', retrieval_event_seq = ? WHERE discussion_id = ? AND id = ?").run(seq, discussionId, ex.id);
          appendEvent(db, discussionId, 'source_retrieved', 'controller', { source_id: ex.id, turn_id: turnId, event_seq: seq }, turnId);
        }
        return;
      }
      const id = `S${++n}`; added++;
      db.prepare('INSERT INTO source (id, discussion_id, url, access_state, retrieval_event_seq, turn_id, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, discussionId, url, state, seq, turnId, role, now());
      appendEvent(db, discussionId, 'source_registered', 'controller', { source_id: id, url, access_state: state, event_seq: seq }, turnId);
    };
    for (const [u, seq] of retrieved) upsert(u, 'retrieved', seq);
    for (const u of mentioned) upsert(u, 'mentioned', null);
    return added;
  });
}

/**
 * Claim-check state is derived, never asserted: a RETRIEVED source cited by a notebook item whose evidence status is
 * supported/contradicted/mixed counts as claim-checked against that item revision. Mentioned-only sources stay unchecked.
 */
export function deriveClaimChecks(db: Db, discussionId: string, nb: Notebook): void {
  const checked = new Map<string, Array<{ item: string; revision: number; evidence_status: string }>>();
  for (const i of nb.items) {
    if (!['supported', 'contradicted', 'mixed'].includes(i.evidence_status)) continue;
    for (const r of [...i.refs, ...i.positions.flatMap((p) => p.refs)]) if (r.kind === 'source') {
      const l = checked.get(r.id) ?? []; l.push({ item: i.id, revision: i.revision, evidence_status: i.evidence_status }); checked.set(r.id, l);
    }
  }
  for (const [sid, items] of checked) {
    const s = db.prepare('SELECT access_state, metadata_json FROM source WHERE discussion_id = ? AND id = ?').get(discussionId, sid) as { access_state: string; metadata_json: string } | undefined;
    if (!s || s.access_state !== 'retrieved') continue;
    const meta = { ...(JSON.parse(s.metadata_json) as Record<string, unknown>), claim_checks: items, notebook_version: nb.version };
    db.prepare("UPDATE source SET claim_check_state = 'claim_checked', metadata_json = ? WHERE discussion_id = ? AND id = ?").run(JSON.stringify(meta), discussionId, sid);
  }
}

export function listSources(db: Db, discussionId: string): Array<Omit<SourceRow, 'metadata_json'> & { metadata: Record<string, unknown>; round: number | null }> {
  const rows = db.prepare('SELECT s.*, t.round FROM source s LEFT JOIN turn t ON t.id = s.turn_id WHERE s.discussion_id = ? ORDER BY s.created_at, s.rowid').all(discussionId) as unknown as Array<SourceRow & { round: number | null }>;
  return rows.map(({ metadata_json, ...r }) => ({ ...r, metadata: JSON.parse(metadata_json) as Record<string, unknown> }));
}

/** Compact list for Observer prompts (IDs the Observer may cite). */
export function sourcesForPrompt(db: Db, discussionId: string, limit = 200): string {
  const rows = db.prepare('SELECT id, url, access_state, role FROM source WHERE discussion_id = ? ORDER BY rowid DESC LIMIT ?').all(discussionId, limit) as Array<{ id: string; url: string; access_state: string; role: string | null }>;
  return rows.reverse().map((r) => `${r.id} ${r.url} [${r.access_state}${r.role ? ` by ${r.role}` : ''}]`).join('\n');
}

// ---------------------------------------------------------------- F-077 / F-078 versioned artifacts
const MIME_BY_EXT: Record<string, string> = { '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json', '.py': 'text/x-python', '.tex': 'text/x-tex',
  '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf' };
export const TEXT_PREVIEW = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json', 'text/x-python', 'text/x-tex', 'text/html', 'image/svg+xml']);
/** Raster images that browsers cannot execute: safe to show inline (served with nosniff). */
export const INLINE_IMAGE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const mimeFor = (name: string) => MIME_BY_EXT[extname(name).toLowerCase()] ?? 'application/octet-stream';

export interface ArtifactRow { id: string; turn_id: string | null; role: string; name: string; version: number; parent_version: number | null; blob_hash: string; visibility: string; kind: string; created_at: string }

/**
 * Snapshot a role's published files as immutable artifact versions: a changed file gets version+1 with its parent;
 * unchanged files create nothing; nothing is ever overwritten (content-addressed blobs).
 */
export function recordArtifacts(db: Db, store: BlobStore, discussionId: string, role: string, turnId: string, publishedRoleDir: string, maxFileBytes = 20 * 1024 * 1024, maxTotalBytes = 100 * 1024 * 1024): ArtifactRow[] {
  // Bounded per snapshot (audit: memory/disk exhaustion); files beyond the limits are not versioned and are reported.
  const files: Array<{ name: string; data: Buffer }> = []; const skipped: string[] = []; let total = 0;
  const walk = (dir: string, rel: string, depth: number) => {
    if (depth > 12 || !existsSync(dir)) return;
    for (const n of readdirSync(dir).sort()) {
      const p = join(dir, n); const st = lstatSync(p); const r = rel ? `${rel}/${n}` : n;
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { walk(p, r, depth + 1); continue; }
      if (!st.isFile()) continue;
      if (st.size > maxFileBytes || total + st.size > maxTotalBytes) { skipped.push(r); continue; }
      total += st.size; files.push({ name: r, data: readFileSync(p) });
    }
  };
  walk(publishedRoleDir, '', 0);
  return tx(db, () => {
    const out: ArtifactRow[] = [];
    if (skipped.length) appendEvent(db, discussionId, 'artifact_skipped', role, { reason: `over the size limit (${maxFileBytes / 1048576} MB per file, ${maxTotalBytes / 1048576} MB per turn)`, files: skipped.slice(0, 50) }, turnId);
    let n = (db.prepare('SELECT COUNT(*) AS n FROM artifact WHERE discussion_id = ?').get(discussionId) as { n: number }).n;
    for (const f of files) {
      const hash = createHash('sha256').update(f.data).digest('hex');
      const prev = db.prepare('SELECT version, blob_hash FROM artifact WHERE discussion_id = ? AND role = ? AND name = ? ORDER BY version DESC LIMIT 1').get(discussionId, role, f.name) as { version: number; blob_hash: string } | undefined;
      if (prev?.blob_hash === hash) continue;
      store.put(db, f.data, mimeFor(f.name));
      const id = `A${++n}`;
      db.prepare("INSERT INTO artifact (id, discussion_id, turn_id, role, name, version, parent_version, blob_hash, visibility, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', 'file', ?)")
        .run(id, discussionId, turnId, role, f.name, (prev?.version ?? 0) + 1, prev?.version ?? null, hash, now());
      appendEvent(db, discussionId, 'artifact_version', role, { artifact_id: id, name: f.name, version: (prev?.version ?? 0) + 1, parent_version: prev?.version ?? null, sha256: hash }, turnId);
      out.push(db.prepare('SELECT * FROM artifact WHERE discussion_id = ? AND id = ?').get(discussionId, id) as unknown as ArtifactRow);
    }
    return out;
  });
}

export function listArtifacts(db: Db, discussionId: string): Array<ArtifactRow & { bytes: number; mime: string; round: number | null }> {
  return db.prepare(`SELECT a.*, b.bytes, b.mime, t.round FROM artifact a JOIN file_blob b ON b.hash = a.blob_hash LEFT JOIN turn t ON t.id = a.turn_id
    WHERE a.discussion_id = ? ORDER BY a.role, a.name, a.version`).all(discussionId) as unknown as Array<ArtifactRow & { bytes: number; mime: string; round: number | null }>;
}

export function getArtifact(db: Db, discussionId: string, id: string): ArtifactRow & { bytes: number; mime: string } {
  const r = db.prepare('SELECT a.*, b.bytes, b.mime FROM artifact a JOIN file_blob b ON b.hash = a.blob_hash WHERE a.discussion_id = ? AND a.id = ?').get(discussionId, id) as unknown as (ArtifactRow & { bytes: number; mime: string }) | undefined;
  if (!r) throw new AppError(404, 'not_found', 'artifact not found');
  return r;
}

export function artifactsForPrompt(db: Db, discussionId: string, limit = 200): string {
  const rows = db.prepare('SELECT a.id, a.role, a.name, a.version, a.blob_hash, t.round FROM artifact a LEFT JOIN turn t ON t.id = a.turn_id WHERE a.discussion_id = ? ORDER BY a.rowid DESC LIMIT ?').all(discussionId, limit) as Array<{ id: string; role: string; name: string; version: number; blob_hash: string; round: number | null }>;
  return rows.reverse().map((r) => `${r.id} ${r.role}/${r.name} v${r.version}${r.round !== null ? ` (round ${r.round})` : ''} sha256:${r.blob_hash.slice(0, 12)}`).join('\n');
}
