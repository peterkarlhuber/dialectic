// FTS5 full-text index (F-059): brief versions, committed messages, knowledge items and reports. Updated inside the
// same transaction as the source record; removed with the discussion.
import type { Db } from './db.ts';

export type SearchKind = 'brief' | 'message' | 'knowledge' | 'report';

export function indexDoc(db: Db, discussionId: string, kind: SearchKind, ref: string, title: string, body: string): void {
  db.prepare('DELETE FROM search_index WHERE discussion_id = ? AND kind = ? AND ref = ?').run(discussionId, kind, ref);
  if (title.trim() || body.trim()) db.prepare('INSERT INTO search_index (discussion_id, kind, ref, title, body) VALUES (?, ?, ?, ?, ?)').run(discussionId, kind, ref, title.slice(0, 1000), body.slice(0, 500_000));
}

export function unindexDiscussion(db: Db, discussionId: string): void {
  db.prepare('DELETE FROM search_index WHERE discussion_id = ?').run(discussionId);
}

/** Rebuild one discussion's entries from the source records (backfill after upgrade, restore verification). */
export function reindexDiscussion(db: Db, id: string): void {
  unindexDiscussion(db, id);
  for (const b of db.prepare('SELECT version, original_prompt, objective, constraints FROM brief WHERE discussion_id = ?').all(id) as Array<{ version: number; original_prompt: string; objective: string | null; constraints: string | null }>)
    indexDoc(db, id, 'brief', `v${b.version}`, `Brief v${b.version}`, [b.original_prompt, b.objective, b.constraints].filter(Boolean).join('\n'));
  for (const t of db.prepare("SELECT id, role, round, output FROM turn WHERE discussion_id = ? AND role IN ('analyst','explorer') AND status IN ('complete','partial') AND output IS NOT NULL").all(id) as Array<{ id: string; role: string; round: number; output: string }>)
    indexDoc(db, id, 'message', t.id, `${t.role} round ${t.round}`, t.output);
  for (const k of db.prepare('SELECT r.item_id, r.title, r.body FROM knowledge_revision r WHERE r.discussion_id = ? AND r.revision = (SELECT MAX(revision) FROM knowledge_revision x WHERE x.discussion_id = r.discussion_id AND x.item_id = r.item_id)').all(id) as Array<{ item_id: string; title: string; body: string }>)
    indexDoc(db, id, 'knowledge', k.item_id, `${k.item_id} ${k.title}`, k.body);
  for (const r of db.prepare('SELECT version, summary, markdown FROM report WHERE discussion_id = ?').all(id) as Array<{ version: number; summary: string; markdown: string }>)
    indexDoc(db, id, 'report', `v${r.version}`, `Report v${r.version}`, `${r.summary}\n${r.markdown}`);
}

/** One-time backfill when the index is empty but records exist (databases created before migration v8). */
export function ensureIndexed(db: Db): number {
  const has = db.prepare('SELECT 1 FROM search_index LIMIT 1').get();
  if (has) return 0;
  const ids = (db.prepare('SELECT id FROM discussion').all() as Array<{ id: string }>).map((r) => r.id);
  for (const id of ids) reindexDiscussion(db, id);
  return ids.length;
}

/** Turn free user text into a safe FTS5 query: quoted terms (no operators), prefix match on the last term. */
export function ftsQuery(q: string): string | null {
  const terms = q.normalize('NFKC').split(/\s+/).map((t) => t.replace(/"/g, '').trim()).filter(Boolean).slice(0, 12);
  if (!terms.length) return null;
  return terms.map((t, i) => `"${t}"${i === terms.length - 1 ? '*' : ''}`).join(' ');
}
