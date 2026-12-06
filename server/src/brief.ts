// Adaptive discussion brief (F-001, F-002, F-004, UJ-04): prompt and/or files, optional objective/language/
// constraints, exact original preserved. Brief versions are immutable; revisions add a new version.
import { randomUUID } from 'node:crypto';
import { type Db, tx, now, AppError } from './db.ts';
import { createDiscussion, getDiscussion } from './state.ts';
import { appendEvent } from './events.ts';
import { indexDoc } from './search.ts';
import { getPreferences } from './preferences.ts';
import { validateUpload, LIMITS, type BlobStore, type ValidatedFile } from './files.ts';

export interface BriefInput { prompt: string; title?: string; profile?: string; objective?: string; language?: string; constraints?: string }
export interface UploadedFile { name: string; data: Buffer }
export interface Attachment { id: string; name: string; mime: string; bytes: number; blob_hash: string; extraction: string; brief_version: number; created_at: string }
export interface Brief { version: number; original_prompt: string; objective: string | null; language: string | null; constraints: string | null; author: string; created_at: string; attachments: Attachment[] }

function validateAll(files: UploadedFile[], existing = 0): ValidatedFile[] {
  if (files.length + existing > LIMITS.maxFiles) throw new AppError(413, 'too_many_files', `at most ${LIMITS.maxFiles} files per brief`);
  const total = files.reduce((s, f) => s + f.data.length, 0);
  if (total > LIMITS.maxTotalBytes) throw new AppError(413, 'files_too_large', 'total upload size exceeded');
  return files.map((f) => validateUpload(f.name, f.data));
}

function insertAttachments(db: Db, store: BlobStore, discussionId: string, briefVersion: number, files: UploadedFile[], v: ValidatedFile[]): void {
  files.forEach((f, i) => {
    const m = v[i]!;
    store.put(db, f.data, m.mime);
    db.prepare('INSERT INTO attachment (id, discussion_id, brief_version, blob_hash, name, mime, bytes, extraction, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), discussionId, briefVersion, m.hash, m.name, m.mime, m.bytes, m.extraction, now());
  });
}

/** F-001/F-002: non-blank prompt OR at least one valid file; prompt stored byte-exact. */
export function createWithBrief(db: Db, store: BlobStore, b: BriefInput, files: UploadedFile[], actor: string) {
  if (!b.prompt.trim() && files.length === 0) throw new AppError(400, 'blank_prompt', 'enter a prompt or attach at least one file');
  const v = validateAll(files);
  return tx(db, () => {
    const d = createDiscussion(db, { prompt: b.prompt, title: b.title?.trim() || deriveTitle(b.prompt, v), profile: b.profile, actor });
    db.prepare('UPDATE brief SET objective = ?, language = ?, constraints = ? WHERE discussion_id = ? AND version = 1')
      .run(b.objective ?? null, b.language || getPreferences(db).discussion_language || null, b.constraints ?? null, d.id); // F-004: default pinned at creation
    insertAttachments(db, store, d.id, 1, files, v);
    indexDoc(db, d.id, 'brief', 'v1', 'Brief v1', [b.prompt, b.objective, b.constraints].filter(Boolean).join('\n'));
    if (files.length) appendEvent(db, d.id, 'files_attached', actor, { brief_version: 1, files: v.map((f) => ({ name: f.name, sha256: f.hash, bytes: f.bytes, extraction: f.extraction })) });
    return getDiscussion(db, d.id);
  });
}

export function deriveTitle(prompt: string, files: ValidatedFile[]): string {
  // Short, readable title: the first sentence of the first line if it fits, otherwise cut at a word boundary.
  const line = (prompt.trim().split('\n')[0] ?? '').replace(/^#+\s*/, '').trim();
  if (line) {
    const sentence = /^.{8,80}?(?:[?!]|(?<=\p{L}{3})\.)(?=\s|$)/u.exec(line)?.[0]; // "z. B." is no sentence end
    if (sentence) return sentence;
    if (line.length <= 70) return line;
    const cut = line.slice(0, 70); const sp = cut.lastIndexOf(' ');
    return `${(sp > 30 ? cut.slice(0, sp) : cut).replace(/[\s,;:–-]+$/u, '')}…`;
  }
  return files[0] ? `Files: ${files.map((f) => f.name).join(', ')}`.slice(0, 80) : 'Untitled';
}

export function getBrief(db: Db, discussionId: string, version?: number): Brief {
  const d = getDiscussion(db, discussionId);
  const v = version ?? d.brief_version;
  const r = db.prepare('SELECT version, original_prompt, objective, language, constraints, author, created_at FROM brief WHERE discussion_id = ? AND version = ?').get(d.id, v) as Omit<Brief, 'attachments'> | undefined;
  if (!r) throw new AppError(404, 'not_found', 'brief version not found');
  // Attachments are cumulative across brief versions (a later version never removes earlier originals).
  const attachments = db.prepare('SELECT id, name, mime, bytes, blob_hash, extraction, brief_version, created_at FROM attachment WHERE discussion_id = ? AND brief_version <= ? ORDER BY created_at, rowid').all(d.id, v) as unknown as Attachment[];
  return { ...r, attachments };
}

/** New brief version: objective/language/constraints revised and files added; the original prompt is never rewritten (F-036, F-037). */
export function reviseBrief(db: Db, store: BlobStore, discussionId: string, patch: { objective?: string | null; language?: string | null; constraints?: string | null; expected_version: number }, files: UploadedFile[], actor: string): Brief {
  const cur = getBrief(db, discussionId);
  const v = validateAll(files, cur.attachments.length);
  return tx(db, () => {
    const d = getDiscussion(db, discussionId);
    if (d.version !== patch.expected_version) throw new AppError(409, 'version_conflict', `expected version ${patch.expected_version}, current ${d.version}`);
    if (['COMPLETED', 'FAILED'].includes(d.state)) throw new AppError(409, 'invalid_state', `brief cannot change in ${d.state}`);
    // F-036: mid-run files are validated, stored immutably and become part of this new brief version; agents receive
    // them at their next turn (safe boundary). Earlier versions keep their exact file manifest.
    const nv = d.brief_version + 1;
    db.prepare('INSERT INTO brief (discussion_id, version, original_prompt, objective, language, constraints, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(d.id, nv, cur.original_prompt, patch.objective !== undefined ? patch.objective : cur.objective, patch.language !== undefined ? patch.language : cur.language,
        patch.constraints !== undefined ? patch.constraints : cur.constraints, actor, now());
    insertAttachments(db, store, d.id, nv, files, v);
    db.prepare('UPDATE discussion SET brief_version = ?, version = version + 1, updated_at = ? WHERE id = ?').run(nv, now(), d.id);
    indexDoc(db, d.id, 'brief', `v${nv}`, `Brief v${nv}`, [cur.original_prompt, patch.objective !== undefined ? patch.objective : cur.objective, patch.constraints !== undefined ? patch.constraints : cur.constraints].filter(Boolean).join('\n'));
    appendEvent(db, d.id, 'brief_revised', actor, { brief_version: nv, changed: Object.keys(patch).filter((k) => k !== 'expected_version'), files: v.map((f) => ({ name: f.name, sha256: f.hash })) });
    return getBrief(db, d.id, nv);
  });
}

export function getAttachment(db: Db, discussionId: string, attachmentId: string): Attachment {
  const a = db.prepare('SELECT id, name, mime, bytes, blob_hash, extraction, brief_version, created_at FROM attachment WHERE discussion_id = ? AND id = ?').get(discussionId, attachmentId) as Attachment | undefined;
  if (!a) throw new AppError(404, 'not_found', 'attachment not found');
  return a;
}
