// Upload validation and content-addressed immutable storage (F-002, SECURITY.md upload rules).
// Uploads are never executed or interpreted here: type is decided by extension AND content sniffing,
// filenames are normalized, bytes are stored unchanged under their SHA-256 (random storage path never
// derived from user input), Office ZIPs are checked for traversal and expansion bombs.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync, existsSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, now, AppError } from './db.ts';

export const LIMITS = { maxFileBytes: 25 * 1024 * 1024, maxFiles: 10, maxTotalBytes: 100 * 1024 * 1024, maxZipEntries: 5000, maxZipUncompressed: 300 * 1024 * 1024, maxZipRatio: 200 };

type Kind = 'text' | 'pdf' | 'docx' | 'xlsx' | 'png' | 'jpeg' | 'gif' | 'webp';
const TEXT_EXT = new Set(['md', 'markdown', 'txt', 'csv', 'tsv', 'json', 'jsonl', 'py', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'java', 'c', 'h', 'cc', 'cpp', 'hpp',
  'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'scala', 'r', 'jl', 'm', 'sh', 'sql', 'html', 'css', 'xml', 'yaml', 'yml', 'toml', 'ini', 'tex', 'bib', 'ipynb', 'lean', 'hs', 'ml', 'lua', 'pl', 'dart']);
const BIN_EXT: Record<string, Kind> = { pdf: 'pdf', docx: 'docx', xlsx: 'xlsx', png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp' };
const MIME: Record<Kind, string> = { text: 'text/plain; charset=utf-8', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/** NFC, no path components, no control/bidi characters, bounded length, never empty or dot-only. */
export function normalizeFilename(raw: string): string {
  let n = raw.normalize('NFC').split(/[\\/]/).pop() ?? '';
  n = n.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '').replace(/^[.\s]+/, '').trim();
  if (n.length > 180) { const ext = n.includes('.') ? n.slice(n.lastIndexOf('.')) : ''; n = n.slice(0, 180 - ext.length) + ext; }
  return n || 'file';
}

const startsWith = (b: Buffer, sig: number[], off = 0) => sig.every((x, i) => b[off + i] === x);

function sniff(b: Buffer): Kind | undefined {
  if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf';
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(b, [0x47, 0x49, 0x46, 0x38])) return 'gif';
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  if (startsWith(b, [0x50, 0x4b, 0x03, 0x04])) return 'docx'; // refined by zip inspection
  return undefined;
}

/** Inspect a ZIP central directory without decompressing: entry names, count, declared sizes. */
export function inspectZip(b: Buffer): { names: string[] } {
  const bad = (m: string) => new AppError(400, 'unsafe_archive', m);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw bad('zip directory not found');
  const count = b.readUInt16LE(eocd + 10), cdSize = b.readUInt32LE(eocd + 12), cdOff = b.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw bad('zip64 archives are not accepted');
  if (count > LIMITS.maxZipEntries) throw bad('too many archive entries');
  if (cdOff + cdSize > b.length) throw bad('corrupt zip directory');
  const names: string[] = [];
  let p = cdOff, total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw bad('corrupt zip entry');
    const comp = b.readUInt32LE(p + 20), unc = b.readUInt32LE(p + 24);
    const nl = b.readUInt16LE(p + 28), xl = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32);
    const name = b.subarray(p + 46, p + 46 + nl).toString('utf8');
    if (comp === 0xffffffff || unc === 0xffffffff) throw bad('zip64 entries are not accepted');
    if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || /^[a-zA-Z]:/.test(name)) throw bad('archive path traversal');
    total += unc;
    if (total > LIMITS.maxZipUncompressed) throw bad('archive expands too much');
    if (unc > 1_000_000 && comp > 0 && unc / comp > LIMITS.maxZipRatio) throw bad('suspicious compression ratio');
    if (unc > 1_000_000 && comp === 0) throw bad('suspicious compression ratio');
    names.push(name);
    p += 46 + nl + xl + cl;
  }
  return { names };
}

export interface ValidatedFile { name: string; kind: Kind; mime: string; bytes: number; hash: string; extraction: 'text' | 'native' }

export function validateUpload(rawName: string, data: Buffer): ValidatedFile {
  const name = normalizeFilename(rawName);
  if (data.length === 0) throw new AppError(400, 'empty_file', `${name} is empty`);
  if (data.length > LIMITS.maxFileBytes) throw new AppError(413, 'file_too_large', `${name} exceeds ${LIMITS.maxFileBytes} bytes`);
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  const sniffed = sniff(data);
  let kind: Kind;
  if (TEXT_EXT.has(ext)) {
    if (sniffed && sniffed !== 'docx') throw new AppError(400, 'type_mismatch', `${name}: content is ${sniffed}, not text`);
    if (data.includes(0)) throw new AppError(400, 'type_mismatch', `${name}: binary content in a text file`);
    try { new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { throw new AppError(400, 'encoding', `${name}: text files must be UTF-8`); }
    kind = 'text';
  } else if (BIN_EXT[ext]) {
    const want = BIN_EXT[ext]!;
    if (want === 'docx' || want === 'xlsx') {
      if (sniffed !== 'docx') throw new AppError(400, 'type_mismatch', `${name}: not an Office Open XML file`);
      const { names } = inspectZip(data);
      const ok = names.includes('[Content_Types].xml') && names.some((n) => n.startsWith(want === 'docx' ? 'word/' : 'xl/'));
      if (!ok) throw new AppError(400, 'type_mismatch', `${name}: not a valid ${ext.toUpperCase()} document`);
      if (names.some((n) => /vbaProject\.bin$/i.test(n))) throw new AppError(400, 'unsafe_document', `${name}: macro-enabled documents are not accepted`);
    } else if (sniffed !== want) throw new AppError(400, 'type_mismatch', `${name}: content does not match .${ext}`);
    kind = want;
  } else {
    throw new AppError(400, 'unsupported_type', `${name}: unsupported file type (allowed: PDF, MD, TXT, CSV, XLSX, DOCX, JSON, code, PNG/JPEG/GIF/WebP)`);
  }
  const hash = createHash('sha256').update(data).digest('hex');
  return { name, kind, mime: MIME[kind], bytes: data.length, hash, extraction: kind === 'text' ? 'text' : 'native' };
}

/** Content-addressed store: <root>/<aa>/<sha256>, written via temp file + rename, read-only afterwards. */
export class BlobStore {
  root: string;
  constructor(root: string) { this.root = root; mkdirSync(root, { recursive: true, mode: 0o700 }); }
  path(hash: string): string {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new AppError(400, 'bad_hash', 'invalid blob hash');
    return join(this.root, hash.slice(0, 2), hash);
  }
  put(db: Db, data: Buffer, mime: string): string {
    const hash = createHash('sha256').update(data).digest('hex');
    const target = this.path(hash);
    if (!existsSync(target)) {
      mkdirSync(join(this.root, hash.slice(0, 2)), { recursive: true, mode: 0o700 });
      const tmp = join(this.root, `.tmp-${randomUUID()}`);
      writeFileSync(tmp, data, { mode: 0o400, flag: 'wx' });
      renameSync(tmp, target);
    }
    db.prepare('INSERT INTO file_blob (hash, bytes, mime, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(hash) DO NOTHING').run(hash, data.length, mime, now());
    return hash;
  }
  get(hash: string): Buffer {
    const b = readFileSync(this.path(hash));
    if (createHash('sha256').update(b).digest('hex') !== hash) throw new AppError(409, 'blob_corrupt', 'stored file failed its integrity check');
    return b;
  }
  /** Make a stored blob read-only (defence in depth for restored stores). */
  seal(hash: string): void { chmodSync(this.path(hash), 0o400); }
}
