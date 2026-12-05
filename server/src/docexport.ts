// V0.3 document exports (F-056, F-057, F-053): PDF and DOCX from the same block model as Markdown, a ZIP research
// package with a SHA-256 manifest, and an app-generated provenance appendix. Local deterministic generators only
// (pdfkit + DejaVu fonts, docx, jszip); timestamps are fixed to the report's creation time. Formulas are kept as
// LaTeX source and the documents say so — nothing is silently dropped.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { type Db, AppError } from './db.ts';
import { getDiscussion } from './state.ts';
import { getBrief } from './brief.ts';
import { latestNotebook, type ReportRow } from './observer.ts';
import { listSources, listArtifacts, isDisagreement } from './knowledge.ts';
import { listFindings } from './synthesis.ts';
import { transcript } from './context.ts';
import type { BlobStore } from './files.ts';
import { redact } from '../../poc/src/redact.ts';

const require = createRequire(import.meta.url);
const FONT_DIR = join(dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');

// ---------------------------------------------------------------- provenance (F-053)
export interface Provenance { statement: string; user_input: Array<{ kind: string; id: string; text: string; at: string }>; sources: Array<{ id: string; url: string; access_state: string; claim_check_state: string; origin: string | null }>;
  discussion_ideas: Array<{ id: string; type: string; title: string; lifecycle: string; evidence_status: string; actors: string[] }>;
  /** F-052: unresolved conflicting positions, each with its references (app-generated, independent of Observer prose). */
  disagreements: Array<{ id: string; title: string; positions: Array<{ actor: string; statement: string; refs: string[] }> }>;
  /** Provider, sign-in method, model and effort each role was configured with when the report was made (2026-12-05). */
  agents: Array<{ role: string; provider: string; auth: string; model: string; effort: string }> }

/** Point in time a report covers: its event watermark and creation time. Older report versions are exported with the
 *  brief, owner input, sources and notebook as they were then, not as they are now. */
export interface AsOf { watermark: number; created_at: string }
const LATER = '9999';

/** Notebook version a report was based on: the newest one committed at or before the report's watermark and time. */
export function notebookAsOf(db: Db, discussionId: string, at?: AsOf): ReturnType<typeof latestNotebook> {
  if (!at) return latestNotebook(db, discussionId);
  const v = db.prepare('SELECT MAX(version) AS v FROM notebook_version WHERE discussion_id = ? AND through_seq <= ? AND created_at <= ?').get(discussionId, at.watermark, at.created_at) as { v: number | null };
  return latestNotebook(db, discussionId, v.v ?? 0);
}

/** Brief version that was current when the report was created. */
export function briefAsOf(db: Db, discussionId: string, at?: AsOf): ReturnType<typeof getBrief> {
  if (!at) return getBrief(db, discussionId);
  const v = db.prepare('SELECT MAX(version) AS v FROM brief WHERE discussion_id = ? AND created_at <= ?').get(discussionId, at.created_at) as { v: number | null };
  return getBrief(db, discussionId, v.v ?? 1);
}

export function provenance(db: Db, discussionId: string, at?: AsOf): Provenance {
  const until = at?.created_at ?? LATER;
  const b1 = getBrief(db, discussionId, 1);
  const briefs = db.prepare('SELECT version, objective, constraints, author, created_at FROM brief WHERE discussion_id = ? AND version > 1 AND created_at <= ? ORDER BY version').all(discussionId, until) as Array<{ version: number; objective: string | null; constraints: string | null; author: string; created_at: string }>;
  const iv = db.prepare("SELECT id, target, text, created_at FROM intervention WHERE discussion_id = ? AND status NOT IN ('withdrawn','superseded') AND created_at <= ? ORDER BY created_at").all(discussionId, until) as Array<{ id: string; target: string; text: string; created_at: string }>;
  const nb = notebookAsOf(db, discussionId, at);
  return {
    statement: 'App-generated from recorded data. "Owner input" is what you entered; "sources" are web resources the agents named or fetched (retrieved ≠ validated); "discussion ideas" are notebook items developed in this discussion. No automatic originality, novelty or validity claim is made.',
    user_input: [{ kind: 'brief', id: 'brief-v1', text: b1.original_prompt || '(file-only brief)', at: b1.created_at },
      ...briefs.map((b) => ({ kind: 'direction', id: `brief-v${b.version}`, text: [b.objective && `Objective: ${b.objective}`, b.constraints && `Constraints: ${b.constraints}`].filter(Boolean).join('\n') || '(files added)', at: b.created_at })),
      ...iv.map((i) => ({ kind: `intervention → ${i.target}`, id: i.id, text: i.text, at: i.created_at }))],
    sources: listSources(db, discussionId).filter((x) => x.created_at <= until).map((s) => ({ id: s.id, url: s.url, access_state: s.access_state, claim_check_state: s.claim_check_state, origin: s.role ? `${s.role}${s.round ? ` r${s.round}` : ''}` : null })),
    discussion_ideas: nb.items.map((i) => ({ id: i.id, type: i.type, title: i.title, lifecycle: i.lifecycle, evidence_status: i.evidence_status, actors: [...new Set(i.positions.map((p) => p.actor))] })),
    agents: agentsAsOf(db, discussionId, until),
    disagreements: nb.items.filter(isDisagreement).map((i) => ({ id: i.id, title: i.title, positions: i.positions.map((p) => ({ actor: p.actor, statement: p.statement, refs: p.refs.map((r) => `${r.kind}:${r.id}`) })) })),
  };
}

function agentsAsOf(db: Db, discussionId: string, until: string): Provenance['agents'] {
  const r = db.prepare('SELECT json FROM config WHERE discussion_id = ? AND created_at <= ? ORDER BY version DESC LIMIT 1').get(discussionId, until) as { json: string } | undefined;
  if (!r) return [];
  const c = JSON.parse(r.json) as { session: { roles: Record<string, { provider: string; auth?: string; model: string; effort: string }> } };
  return (['analyst', 'explorer', 'observer'] as const).map((role) => { const x = c.session.roles[role]!; return { role, provider: x.provider, auth: x.auth ?? 'subscription', model: x.model, effort: x.effort }; });
}

export function provenanceMarkdown(p: Provenance): string {
  const out = ['## Provenance appendix (app-generated)', '', p.statement, ''];
  if (p.agents?.length) {
    out.push('### Agents', '', '| Role | Provider | Sign-in | Model | Effort |', '|---|---|---|---|---|');
    for (const a of p.agents) out.push(`| ${a.role} | ${a.provider === 'openai' ? 'OpenAI' : 'Anthropic'} | ${a.auth === 'api' ? 'API key (billed per use)' : 'subscription'} | ${a.model} | ${a.effort} |`);
    out.push('');
  }
  out.push('### Owner input', '');
  for (const u of p.user_input) out.push(`- **${u.kind}** (${u.id}, ${u.at}): ${u.text.replace(/\s+/g, ' ').slice(0, 600)}`);
  out.push('', '### Sources', '');
  if (!p.sources.length) out.push('- none recorded');
  for (const s of p.sources) out.push(`- ${s.id} ${s.url} — ${s.access_state}${s.claim_check_state === 'claim_checked' ? ', claim-checked' : ''}${s.origin ? ` (${s.origin})` : ''}`);
  out.push('', '### Ideas developed in the discussion (notebook)', '');
  if (!p.discussion_ideas.length) out.push('- none recorded');
  for (const i of p.discussion_ideas) out.push(`- ${i.id} [${i.type}, ${i.lifecycle}, evidence: ${i.evidence_status}${i.actors.length ? `, positions: ${i.actors.join('/')}` : ''}] ${i.title}`);
  out.push('', '### Remaining disagreements', '');
  if (!p.disagreements?.length) out.push('- none recorded');
  for (const x of p.disagreements ?? []) {
    out.push(`- ${x.id} ${x.title}`);
    for (const q of x.positions) out.push(`  - ${q.actor}: ${q.statement.replace(/\s+/g, ' ').slice(0, 400)}${q.refs.length ? ` (refs: ${q.refs.join(', ')})` : ''}`);
  }
  return out.join('\n');
}

export function reviewMarkdown(db: Db, discussionId: string, r: ReportRow): string {
  const f = listFindings(db, discussionId, r.id);
  if (!f.length) return '';
  const out = ['## Independent review findings and dispositions', '', `Reviewed draft SHA-256: \`${f[0]!.draft_hash}\``, ''];
  for (const x of f) out.push(`- **${x.id}** (${x.reviewer}, ${x.severity}, ${x.code}): ${x.description} — *Recommendation:* ${x.recommendation} — **Disposition:** ${x.disposition ?? 'pending'}${x.disposition_reason ? ` (${x.disposition_reason})` : ''}`);
  return out.join('\n');
}

// ---------------------------------------------------------------- block model shared by PDF and DOCX
type Block = { t: 'h'; level: number; text: string } | { t: 'p'; text: string } | { t: 'li'; text: string } | { t: 'code'; text: string } | { t: 'math'; text: string } | { t: 'quote'; text: string } | { t: 'table'; rows: string[][] };

/** Minimal, deterministic Markdown → blocks (headings, paragraphs, bullets, code, display math, quotes, pipe tables). */
export function blocks(md: string): Block[] {
  const out: Block[] = []; const lines = md.replace(/\r\n/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => { if (para.length) { out.push({ t: 'p', text: para.join(' ') }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^```/.test(l)) { flush(); const buf: string[] = []; for (i++; i < lines.length && !/^```/.test(lines[i]!); i++) buf.push(lines[i]!); out.push({ t: 'code', text: buf.join('\n') }); continue; }
    if (/^\$\$/.test(l.trim())) { flush(); const buf: string[] = [l.trim().replace(/^\$\$/, '')]; if (!/\$\$$/.test(l.trim().slice(2))) { for (i++; i < lines.length && !/\$\$\s*$/.test(lines[i]!); i++) buf.push(lines[i]!); if (i < lines.length) buf.push(lines[i]!.replace(/\$\$\s*$/, '')); } else buf[0] = buf[0]!.replace(/\$\$$/, ''); out.push({ t: 'math', text: buf.join('\n').trim() }); continue; }
    if (/^\s*\|/.test(l) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) { // GFM table: header row + separator + body rows
      flush(); const cells = (r: string) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
      const rows = [cells(l)]; for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]!); i++) rows.push(cells(lines[i]!)); i--;
      out.push({ t: 'table', rows }); continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l); if (h) { flush(); out.push({ t: 'h', level: h[1]!.length, text: h[2]! }); continue; }
    const li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(l); if (li) { flush(); out.push({ t: 'li', text: li[1]! }); continue; }
    if (/^>\s?/.test(l)) { flush(); out.push({ t: 'quote', text: l.replace(/^>\s?/, '') }); continue; }
    if (!l.trim()) { flush(); continue; }
    para.push(l.trim());
  }
  flush();
  return out;
}
/** Inline Markdown to plain text; inline math stays as LaTeX source between $…$. */
export const inline = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1$2').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');

export const FORMULA_NOTE = 'Note: formulas are reproduced as LaTeX source (between $ signs) — this document format has no typeset math rendering. The HTML reader renders them.';

// ---------------------------------------------------------------- PDF
export async function toPdf(title: string, md: string, createdAt: string): Promise<Buffer> {
  const PDFDocument = require('pdfkit') as typeof import('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: title, Producer: 'Levuvo Dialectic', Creator: 'Levuvo Dialectic', CreationDate: new Date(createdAt), ModDate: new Date(createdAt) }, compress: true });
  doc.registerFont('body', join(FONT_DIR, 'DejaVuSans.ttf')); doc.registerFont('bold', join(FONT_DIR, 'DejaVuSans-Bold.ttf')); doc.registerFont('mono', join(FONT_DIR, 'DejaVuSansMono.ttf'));
  const chunks: Buffer[] = []; doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  doc.font('bold').fontSize(18).text(title); doc.moveDown(0.5);
  doc.font('body').fontSize(8).fillColor('#555').text(FORMULA_NOTE).fillColor('black'); doc.moveDown();
  for (const b of blocks(md)) {
    if (b.t === 'h') doc.moveDown(0.4).font('bold').fontSize(b.level === 1 ? 16 : b.level === 2 ? 13 : 11).text(inline(b.text)).moveDown(0.2);
    else if (b.t === 'p') doc.font('body').fontSize(10).text(inline(b.text), { align: 'left' }).moveDown(0.4);
    else if (b.t === 'li') doc.font('body').fontSize(10).text(`• ${inline(b.text)}`, { indent: 10 }).moveDown(0.1);
    else if (b.t === 'quote') doc.font('body').fontSize(9).fillColor('#333').text(inline(b.text), { indent: 12 }).fillColor('black').moveDown(0.2);
    else if (b.t === 'table') {
      const n = Math.max(...b.rows.map((r) => r.length)); const left = doc.page.margins.left; const w = (doc.page.width - left - doc.page.margins.right) / n;
      b.rows.forEach((r, ri) => {
        doc.font(ri === 0 ? 'bold' : 'body').fontSize(9);
        const hgt = Math.max(...Array.from({ length: n }, (_, c) => doc.heightOfString(inline(r[c] ?? ''), { width: w - 6 }))) + 4;
        if (doc.y + hgt > doc.page.height - doc.page.margins.bottom) doc.addPage();
        const y = doc.y;
        for (let c = 0; c < n; c++) { doc.rect(left + c * w, y, w, hgt).strokeColor('#999').stroke(); doc.text(inline(r[c] ?? ''), left + c * w + 3, y + 2, { width: w - 6 }); }
        doc.x = left; doc.y = y + hgt;
      });
      doc.moveDown(0.4);
    }
    else doc.font('mono').fontSize(9).text(b.t === 'math' ? `$$ ${b.text} $$` : b.text, { indent: 12 }).moveDown(0.4);
  }
  doc.end();
  return done;
}

// ---------------------------------------------------------------- DOCX
export async function toDocx(title: string, md: string, createdAt: string): Promise<Buffer> {
  const d = require('docx') as typeof import('docx');
  const H = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3, d.HeadingLevel.HEADING_4, d.HeadingLevel.HEADING_5, d.HeadingLevel.HEADING_6];
  const mono = (t: string) => t.split('\n').map((line, i) => new d.TextRun({ text: line, font: 'Consolas', break: i ? 1 : 0 }));
  const children = [new d.Paragraph({ heading: d.HeadingLevel.TITLE, children: [new d.TextRun(title)] }), new d.Paragraph({ children: [new d.TextRun({ text: FORMULA_NOTE, italics: true, size: 16 })] }),
    ...blocks(md).map((b) => b.t === 'h' ? new d.Paragraph({ heading: H[b.level - 1], children: [new d.TextRun(inline(b.text))] })
      : b.t === 'li' ? new d.Paragraph({ bullet: { level: 0 }, children: [new d.TextRun(inline(b.text))] })
      : b.t === 'code' ? new d.Paragraph({ children: mono(b.text) })
      : b.t === 'math' ? new d.Paragraph({ children: mono(`$$ ${b.text} $$`) })
      : b.t === 'quote' ? new d.Paragraph({ indent: { left: 360 }, children: [new d.TextRun({ text: inline(b.text), italics: true })] })
      : b.t === 'table' ? new d.Table({ width: { size: 100, type: d.WidthType.PERCENTAGE }, rows: b.rows.map((r, ri) => new d.TableRow({ tableHeader: ri === 0,
          children: Array.from({ length: Math.max(...b.rows.map((x) => x.length)) }, (_, c) => new d.TableCell({ children: [new d.Paragraph({ children: [new d.TextRun({ text: inline(r[c] ?? ''), bold: ri === 0 })] })] })) })) })
      : new d.Paragraph({ children: [new d.TextRun(inline(b.text))] }))];
  const doc = new d.Document({ creator: 'Levuvo Dialectic', title, description: 'Levuvo Dialectic report', styles: { default: { document: { run: { font: 'DejaVu Sans' } } } }, sections: [{ children }] });
  const buf = await d.Packer.toBuffer(doc);
  return normalizeZipDates(buf, createdAt, /docProps\/core\.xml/);
}

/** Deterministic Office/ZIP output: fixed entry dates and core-properties timestamps. */
async function normalizeZipDates(buf: Buffer, createdAt: string, coreRe?: RegExp): Promise<Buffer> {
  const JSZip = require('jszip') as typeof import('jszip');
  const z = await JSZip.loadAsync(buf); const date = new Date(createdAt); const out = new JSZip();
  for (const name of Object.keys(z.files).sort()) {
    const f = z.files[name]!; if (f.dir) continue;
    let data: Buffer | string = await f.async('nodebuffer');
    if (coreRe?.test(name)) data = data.toString('utf8').replace(/<dcterms:(created|modified)([^>]*)>[^<]*</g, `<dcterms:$1$2>${date.toISOString().replace(/\.\d{3}Z$/, 'Z')}<`);
    out.file(name, data, { date, createFolders: false });
  }
  return out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
}

// ---------------------------------------------------------------- ZIP research package (F-057)
export const PACKAGE_MAX_FILE_BYTES = 300 * 1024 * 1024;
export interface PackageOptions { transcript?: boolean; notebook?: boolean; sources?: boolean; reviews?: boolean; artifacts?: boolean; inputs?: boolean }
const seg = (s: string) => { const x = s.normalize('NFC').replace(/[\x00-\x1f<>:"\\|?*]/g, '_').replace(/^\.+$/, '_').slice(0, 120); return x || '_'; };
/** Safe relative path inside the package: every segment sanitized, never absolute, never "..". */
export function safePath(...parts: string[]): string { return parts.flatMap((p) => p.split('/')).filter((p) => p && p !== '.' && p !== '..').map(seg).join('/'); }

/** UTF-8 text without NUL bytes (binary files are never rewritten). */
const isText = (b: Buffer) => !b.includes(0) && Buffer.from(b.toString('utf8'), 'utf8').equals(b);

export async function researchPackage(db: Db, store: BlobStore, discussionId: string, r: ReportRow, files: { md: string; json: string; pdf: Buffer; docx: Buffer }, o: PackageOptions): Promise<Buffer> {
  const JSZip = require('jszip') as typeof import('jszip');
  const d = getDiscussion(db, discussionId); const date = new Date(r.created_at);
  // Everything in the package is as of this report version (an older version is not mixed with later material).
  const at: AsOf = { watermark: r.watermark, created_at: r.created_at };
  const entries = new Map<string, Buffer>(); const renamed: Array<{ path: string; original: string }> = [];
  const redacted: Array<{ path: string; original_sha256: string }> = [];
  const add = (p: string, data: Buffer | string) => {
    let path = safePath(p);
    if (entries.has(path)) { // sanitizing/truncation can map two names to one path: keep both, record the original
      const dot = path.lastIndexOf('.'); const slash = path.lastIndexOf('/'); let i = 2; let alt: string;
      do { alt = dot > slash ? `${path.slice(0, dot)}~${i}${path.slice(dot)}` : `${path}~${i}`; i++; } while (entries.has(alt));
      renamed.push({ path: alt, original: p }); path = alt;
    }
    entries.set(path, Buffer.isBuffer(data) ? data : Buffer.from(redact(data), 'utf8'));
  };
  // Bounded memory: refuse before reading blobs when the selected files would exceed the package limit.
  const arts = o.artifacts ? listArtifacts(db, d.id).filter((a) => a.created_at <= r.created_at) : []; const atts = o.inputs ? briefAsOf(db, d.id, at).attachments : [];
  const fileBytes = arts.reduce((n, a) => n + a.bytes, 0) + atts.reduce((n, a) => n + a.bytes, 0);
  if (fileBytes > PACKAGE_MAX_FILE_BYTES) throw new AppError(413, 'package_too_large', `selected artifacts and input files total ${Math.round(fileBytes / 1048576)} MB (limit ${PACKAGE_MAX_FILE_BYTES / 1048576} MB); export without artifacts or inputs, or download artifacts individually`);
  add('report/report.md', files.md); add('report/report.json', files.json); add('report/report.pdf', files.pdf); add('report/report.docx', files.docx);
  if (o.transcript !== false) {
    const turns = db.prepare("SELECT id, role, round, kind, status, output, metadata_json, ended_at FROM turn WHERE discussion_id = ? AND epoch <= ? AND role IN ('analyst','explorer') AND status IN ('complete','partial') AND kind IN ('initial','debate') AND ended_at <= ? ORDER BY started_at, rowid").all(d.id, r.epoch, r.created_at) as never[];
    add('transcript.md', transcript(briefAsOf(db, d.id, at), turns, 'DLX-EXPORT'));
  }
  if (o.notebook !== false) add('notebook.json', JSON.stringify(notebookAsOf(db, d.id, at), null, 2));
  if (o.sources !== false) add('sources.json', JSON.stringify(listSources(db, d.id).filter((x) => x.created_at <= r.created_at), null, 2));
  if (o.reviews !== false) add('reviews.json', JSON.stringify(listFindings(db, d.id).filter((f) => (f as { created_at?: string }).created_at! <= r.created_at), null, 2));
  for (const a of arts) {
    // Agent-written text files are secret-scanned like every other exported text; the original hash stays in the manifest.
    const bytes = store.get(a.blob_hash); const path = `artifacts/${a.role}/v${a.version}/${a.name}`;
    const text = isText(bytes) ? bytes.toString('utf8') : null; const clean = text === null ? null : redact(text);
    if (clean !== null && clean !== text) { add(path, Buffer.from(clean, 'utf8')); redacted.push({ path: safePath(path), original_sha256: a.blob_hash }); }
    else add(path, bytes);
  }
  for (const a of atts) add(`inputs/${a.name}`, store.get(a.blob_hash));
  const manifest = { format: 'levuvo-dialectic-package', format_version: 1, discussion_id: d.id, report_version: r.version, report_status: r.status, report_sha256: r.draft_hash, created_at: r.created_at,
    options: o, renamed, redacted, files: [...entries].sort(([a], [b]) => a.localeCompare(b)).map(([path, b]) => ({ path, bytes: b.length, sha256: createHash('sha256').update(b).digest('hex') })),
    note: 'No credentials or authentication material are included. Agent-written text artifacts are secret-scanned; files listed under "redacted" differ from the original (original_sha256). Input files are included unchanged. Verify files with the SHA-256 values above.' };
  const z = new JSZip();
  for (const [p, b] of [...entries].sort(([a], [b]) => a.localeCompare(b))) z.file(p, b, { date, createFolders: false });
  z.file('manifest.json', JSON.stringify(manifest, null, 2), { date, createFolders: false });
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
}
