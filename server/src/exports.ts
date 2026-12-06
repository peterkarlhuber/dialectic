// Report exports (MD/JSON since V0.1; PDF/DOCX/ZIP research package since V0.3, F-056/F-057). Local deterministic generators only;
// secrets are redacted; exports are stored as immutable blobs and downloaded as attachments.
import { randomUUID } from 'node:crypto';
import { type Db, now, AppError, tx } from './db.ts';
import { getDiscussion } from './state.ts';
import { getBrief } from './brief.ts';
import { getReport, type ReportRow } from './observer.ts';
import { appendEvent } from './events.ts';
import { redact } from '../../poc/src/redact.ts';
import type { BlobStore } from './files.ts';
import { provenance, briefAsOf, type AsOf, provenanceMarkdown, reviewMarkdown, toPdf, toDocx, researchPackage, type PackageOptions } from './docexport.ts';
import { listFindings } from './synthesis.ts';
import { discussionUsage, usageMarkdown } from './usage.ts';

export const EXPORT_FORMATS = ['md', 'json', 'pdf', 'docx', 'zip'] as const;
export type ExportFormat = typeof EXPORT_FORMATS[number];
export const STATUS_LABEL: Record<string, string> = {
  direct_not_reviewed: 'Direct synthesis — NOT reviewed', reviewed: 'Reviewed by Analyst and Explorer', partially_reviewed: 'Partially reviewed (one independent review)', draft: 'Draft — not reviewed', revised_after_review: 'Revised by owner request after review — revision itself not reviewed',
};

/** Exports describe the state the report version was made from (historically correct for older versions). */
const asOf = (r: ReportRow): AsOf => ({ watermark: r.watermark, created_at: r.created_at });

export function reportMarkdown(db: Db, discussionId: string, r: ReportRow): string {
  const d = getDiscussion(db, discussionId); const b = getBrief(db, discussionId, 1); const at = asOf(r); const cur = briefAsOf(db, discussionId, at);
  const meta = JSON.parse(r.meta_json) as { title?: string; limitations?: string[]; unresolved_questions?: string[]; refs?: Array<{ kind: string; id: string }>; incomplete_turns?: unknown[] };
  const lines = [`# ${meta.title ?? d.title}`, '', `> **Status:** ${STATUS_LABEL[r.status] ?? r.status} · Report version ${r.version} · Discussion ${d.id} · Profile ${d.profile} · Generated ${r.created_at}`,
    `> Content SHA-256: \`${r.draft_hash}\` · Events covered through #${r.watermark}`, '',
    '## Original brief', '', '```text', b.original_prompt || '(file-only brief)', '```', ''];
  if (cur.objective) lines.push(`**Current objective (brief v${cur.version}):** ${cur.objective}`, '');
  if (cur.attachments.length) lines.push('**Attached files:** ' + cur.attachments.map((a) => `${a.name} (sha256 ${a.blob_hash.slice(0, 12)}…)`).join(', '), '');
  lines.push('## Executive summary', '', r.summary, '', '## Report', '', r.markdown, '');
  if (meta.limitations?.length) lines.push('## Limitations', '', ...meta.limitations.map((x) => `- ${x}`), '');
  if (meta.unresolved_questions?.length) lines.push('## Unresolved questions', '', ...meta.unresolved_questions.map((x) => `- ${x}`), '');
  if (meta.refs?.length) lines.push('## References', '', ...meta.refs.map((x) => `- ${x.kind}: ${x.id}`), '');
  const rv = reviewMarkdown(db, discussionId, r); if (rv) lines.push(rv, '');
  lines.push(usageMarkdown(discussionUsage(db, discussionId, r.created_at)), '');
  lines.push(provenanceMarkdown(provenance(db, discussionId, at)), '');
  return redact(lines.join('\n'));
}

export function reportJson(db: Db, discussionId: string, r: ReportRow): string {
  const d = getDiscussion(db, discussionId); const at = asOf(r); const b = briefAsOf(db, discussionId, at);
  const doc = { format: 'levuvo-dialectic-report', format_version: 1, generated_at: now(),
    discussion: { id: d.id, title: d.title, profile: d.profile, epoch: r.epoch },
    brief: { version: b.version, original_prompt: b.original_prompt, objective: b.objective, language: b.language, constraints: b.constraints, attachments: b.attachments.map((a) => ({ name: a.name, sha256: a.blob_hash, bytes: a.bytes, mime: a.mime })) },
    report: { version: r.version, status: r.status, status_label: STATUS_LABEL[r.status] ?? r.status, watermark: r.watermark, sha256: r.draft_hash, created_at: r.created_at, reason: r.reason, summary_markdown: r.summary, report_markdown: r.markdown, ...JSON.parse(r.meta_json) },
    review_findings: listFindings(db, discussionId, r.id), usage: discussionUsage(db, discussionId, r.created_at), provenance: provenance(db, discussionId, at) };
  return redact(JSON.stringify(doc, null, 2));
}

const safeName = (s: string) => (s.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'report');

const MIME: Record<ExportFormat, string> = { md: 'text/markdown; charset=utf-8', json: 'application/json', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', zip: 'application/zip' };

export async function createExport(db: Db, store: BlobStore, discussionId: string, o: { format: ExportFormat; reportVersion?: number; include?: PackageOptions }) {
  if (!EXPORT_FORMATS.includes(o.format)) throw new AppError(400, 'bad_format', 'unsupported export format');
  const r = getReport(db, discussionId, o.reportVersion);
  const d = getDiscussion(db, discussionId);
  const title = (JSON.parse(r.meta_json) as { title?: string }).title ?? d.title;
  const md = reportMarkdown(db, discussionId, r);
  let content: Buffer;
  if (o.format === 'md') content = Buffer.from(md, 'utf8');
  else if (o.format === 'json') content = Buffer.from(reportJson(db, discussionId, r), 'utf8');
  else if (o.format === 'pdf') content = await toPdf(title, md, r.created_at);
  else if (o.format === 'docx') content = await toDocx(title, md, r.created_at);
  else content = await researchPackage(db, store, discussionId, r, { md, json: reportJson(db, discussionId, r), pdf: await toPdf(title, md, r.created_at), docx: await toDocx(title, md, r.created_at) }, o.include ?? {});
  const id = randomUUID(); const filename = `${safeName(d.title)}-report-v${r.version}${o.format === 'zip' ? '-package' : ''}.${o.format}`;
  // The discussion may have been deleted while the document was rendered: check and store in one synchronous step.
  const hash = tx(db, () => {
    if (!db.prepare('SELECT 1 FROM report WHERE id = ?').get(r.id)) throw new AppError(404, 'not_found', 'the discussion or report was deleted during the export');
    const h = store.put(db, content, MIME[o.format]);
    db.prepare("INSERT INTO export_job (id, discussion_id, report_id, format, status, blob_hash, filename, created_at) VALUES (?, ?, ?, ?, 'done', ?, ?, ?)").run(id, discussionId, r.id, o.format, h, filename, now());
    appendEvent(db, discussionId, 'export_created', 'owner', { export_id: id, format: o.format, report_version: r.version, sha256: h, include: o.include ?? null });
    return h;
  });
  return { id, format: o.format, filename, sha256: hash, bytes: content.length };
}

export function getExport(db: Db, discussionId: string, exportId: string): { filename: string; blob_hash: string; format: string } {
  const e = db.prepare("SELECT filename, blob_hash, format FROM export_job WHERE discussion_id = ? AND id = ? AND status = 'done'").get(discussionId, exportId) as { filename: string; blob_hash: string; format: string } | undefined;
  if (!e) throw new AppError(404, 'not_found', 'export not found');
  return e;
}
