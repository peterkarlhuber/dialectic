// V0.3 Reviewed Synthesis (W7): AT-047..050, 053, 054, 056, 057 and T-EXPORT/T-PROVENANCE parts, FakeRunner only.
import { TEST_CLEARANCE } from '../src/clearance.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Controller } from '../src/controller.ts';
import { FakeRunner, type FakeScript } from '../src/fake-runner.ts';
import { Workspaces } from '../src/workspace.ts';
import { BlobStore } from '../src/files.ts';
import { observerHooks, listReports, getReport } from '../src/observer.ts';
import { createWithBrief } from '../src/brief.ts';
import { draftConfig, saveConfig, type SessionConfig } from '../src/config.ts';
import { transition, getDiscussion } from '../src/state.ts';
import { enqueue } from '../src/interventions.ts';
import { createExport } from '../src/exports.ts';
import { listFindings, requestReportRevision } from '../src/synthesis.ts';
import { blocks, safePath, toDocx, toPdf } from '../src/docexport.ts';
import { startGate } from '../src/app.ts';
import { AppError, type Db } from '../src/db.ts';
import { tempDb, seedModels } from './helpers.ts';
import { scripted, FakeClock } from './scripts.ts';

const require = createRequire(import.meta.url);
interface Ctx { db: Db; c: Controller; runner: FakeRunner; clock: FakeClock; id: string; store: BlobStore }
function setup(o: { script?: (clock: FakeClock) => FakeScript; cfg?: (c: SessionConfig) => void } = {}): Ctx {
  const { db } = tempDb(); seedModels(db);
  const base = mkdtempSync(join(tmpdir(), 'dlx-w7-'));
  const store = new BlobStore(join(base, 'blobs')); const clock = new FakeClock();
  const runner = new FakeRunner(o.script ? o.script(clock) : scripted(undefined, clock));
  const c = new Controller({ clearance: TEST_CLEARANCE, db, runner, store, workspaces: new Workspaces(join(base, 'work')), hooks: observerHooks, clock, perTurnCapMs: 60_000, checkpointMs: 1_000_000 });
  const d = createWithBrief(db, store, { prompt: 'Ist n²+n+41 immer prim? ✓ Grüße', language: 'de' }, [], 'owner');
  const cfg = draftConfig(db, 'quick'); cfg.observer_interval = 'final'; cfg.max_rounds = 2; o.cfg?.(cfg);
  saveConfig(db, d.id, cfg, { actor: 'owner', preset: 'quick' });
  return { db, c, runner, clock, id: d.id, store };
}
async function start(x: Ctx) { startGate(x.db, x.id); transition(x.db, x.id, 'start', { actor: 'owner' }); x.c.kick(x.id); await x.c.settled(); return getDiscussion(x.db, x.id); }
const turnKinds = (db: Db, id: string) => (db.prepare('SELECT role, kind, status FROM turn WHERE discussion_id = ? ORDER BY started_at, rowid').all(id) as Array<{ role: string; kind: string; status: string }>).map((t) => `${t.role}:${t.kind}:${t.status}`);

test('AT-047/048/050: two independent reviews of the same draft hash, exactly one revision, every finding disposed', async () => {
  const x = setup();
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  assert.deepEqual(turnKinds(x.db, x.id).slice(-4), ['observer:final:complete', 'analyst:review:complete', 'explorer:review:complete', 'observer:revision:complete']);
  const reps = listReports(x.db, x.id);
  assert.deepEqual(reps.map((r) => r.status), ['reviewed', 'draft'], 'draft kept as its own immutable version');
  const draft = getReport(x.db, x.id, 1);
  const reviews = x.runner.calls.filter((r) => r.schema === 'review');
  assert.equal(reviews.length, 2);
  for (const r of reviews) assert.ok(r.prompt.includes(`draft_sha256 = ${draft.draft_hash}`), 'same draft hash');
  const [ra, re] = [reviews.find((r) => r.role === 'analyst')!, reviews.find((r) => r.role === 'explorer')!];
  assert.ok(!ra.prompt.includes('explorer: state the counterexample') && !re.prompt.includes('analyst: state the counterexample'), 'reviewers never see each other');
  const f = listFindings(x.db, x.id);
  assert.deepEqual(f.map((x) => [x.id, x.reviewer, x.disposition]), [['RA1', 'analyst', 'applied'], ['RE1', 'explorer', 'applied']]);
  const final = getReport(x.db, x.id, 2);
  assert.equal(JSON.parse(final.meta_json).reviewed_draft_hash, draft.draft_hash);
  assert.equal(x.runner.calls.filter((r) => /REVISION of the final report/.test(r.prompt)).length, 1, 'exactly one automatic revision');
  // Re-entrancy: kicking again never re-runs a stage.
  const n = x.runner.calls.length; x.c.kick(x.id); await x.c.settled(); assert.equal(x.runner.calls.length, n);
});

test('AT-050: invalid review output is handled safely → partially reviewed; missing dispositions recorded as unresolved', async () => {
  const x = setup({ script: (clock) => scripted((req) => {
    if (req.schema === 'review' && req.role === 'explorer') return { result: { status: 'complete', reason: 'none', structured: { draft_sha256: 'f'.repeat(64), reviewer: 'explorer', findings: [], limitations: [] } } };
    if (req.schema === 'report' && /REVISION of the final report/.test(req.prompt)) {
      const ts = Number(/through_seq = (\d+)/.exec(req.prompt)![1]);
      return { result: { status: 'complete', reason: 'none', structured: { title: 'T', profile: 'auto', through_seq: ts, summary_markdown: 'S', report_markdown: 'R', limitations: [], unresolved_questions: [], refs: [], review_dispositions: [] } } };
    }
    return undefined;
  }, clock) });
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  assert.equal(listReports(x.db, x.id)[0]!.status, 'partially_reviewed');
  const f = listFindings(x.db, x.id);
  assert.deepEqual(f.map((x) => [x.id, x.disposition]), [['RA1', 'unresolved']]);
  assert.match(f[0]!.disposition_reason!, /not addressed/);
  assert.ok((x.db.prepare("SELECT COUNT(*) AS n FROM event WHERE discussion_id = ? AND kind = 'review_invalid'").get(x.id) as { n: number }).n === 1);
  const md = x.store.get((await createExport(x.db, x.store, x.id, { format: 'md' })).sha256).toString();
  assert.match(md, /Partially reviewed/); assert.match(md, /No explicit "Idea provenance"|Provenance appendix/);
});

test('AT-049 + budget: no time for reviews → the draft stays labelled "Draft — not reviewed"', async () => {
  const x = setup({ script: (clock) => scripted((req) => { if (req.schema === 'report' && !/REVISION/.test(req.prompt)) clock.t += 20 * 60_000; return undefined; }, clock) });
  const d = await start(x);
  assert.equal(d.state, 'COMPLETED', d.block_reason ?? '');
  assert.deepEqual(listReports(x.db, x.id).map((r) => r.status), ['draft']);
  assert.equal(x.runner.calls.filter((r) => r.schema === 'review').length, 0, 'no review call after the time cap');
});

test('AT-053/054: provenance appendix; owner revision creates a new version with reason and starts no debate', async () => {
  const x = setup();
  enqueue(x.db, { discussionId: x.id, target: 'both', text: 'Prüft n=40 — sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', idempotencyKey: 'iv-w7-0001', actor: 'owner' }); // secret-scan: allow-fake
  await start(x);
  const md = x.store.get((await createExport(x.db, x.store, x.id, { format: 'md' })).sha256).toString();
  assert.match(md, /## Provenance appendix \(app-generated\)/); assert.match(md, /Owner input/); assert.match(md, /Ist n²\+n\+41 immer prim/);
  assert.match(md, /No automatic originality, novelty or validity claim/); assert.ok(!md.includes('sk-ant-api03-AAAA'), 'secrets redacted');
  assert.match(md, /Independent review findings and dispositions/);
  const before = x.runner.calls.length;
  assert.throws(() => requestReportRevision(x.db, x.id, { reportVersion: 99, reason: 'x', instructions: 'y', idempotencyKey: 'rr-000001' }), (e: unknown) => e instanceof AppError && e.status === 404);
  const j = requestReportRevision(x.db, x.id, { reportVersion: 2, reason: 'Fehler in Abschnitt 2', instructions: 'Korrigiere die Formel', idempotencyKey: 'rr-000002' });
  assert.equal(requestReportRevision(x.db, x.id, { reportVersion: 2, reason: 'Fehler in Abschnitt 2', instructions: 'Korrigiere die Formel', idempotencyKey: 'rr-000002' }).job_id, j.job_id, 'idempotent');
  x.c.kick(x.id); await x.c.settled();
  const reps = listReports(x.db, x.id);
  assert.equal(reps[0]!.version, 3); assert.equal(reps[0]!.status, 'revised_after_review'); assert.match(getReport(x.db, x.id, 3).reason!, /owner revision of v2: Fehler in Abschnitt 2/);
  assert.equal(getReport(x.db, x.id, 2).status, 'reviewed', 'previous version unchanged');
  const newCalls = x.runner.calls.slice(before);
  assert.deepEqual(newCalls.map((r) => r.role), ['observer'], 'no debate turn started');
  assert.equal(getDiscussion(x.db, x.id).state, 'COMPLETED');
});

async function pdfText(buf: Buffer): Promise<string> {
  const pdfjs = await import(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')) as { getDocument: (o: unknown) => { promise: Promise<{ numPages: number; getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: Array<{ str: string }> }> }> }> } };
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
  let out = '';
  for (let i = 1; i <= doc.numPages; i++) out += (await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str).join(' ') + '\n';
  return out;
}

test('AT-056/T-EXPORT: PDF and DOCX open, contain report metadata, Unicode and formulas (as LaTeX source, disclosed); deterministic', async () => {
  const x = setup({ cfg: (c) => { c.final_review = false; } });
  await start(x);
  const pdf1 = await createExport(x.db, x.store, x.id, { format: 'pdf' }); const pdf2 = await createExport(x.db, x.store, x.id, { format: 'pdf' });
  assert.equal(pdf1.sha256, pdf2.sha256, 'deterministic PDF');
  const pdf = x.store.get(pdf1.sha256);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const txt = (await pdfText(pdf)).replace(/\s+/g, ' ');
  assert.match(txt, /Direct synthesis — NOT reviewed/); assert.match(txt, /n²\+n\+41/); assert.match(txt, /✓/); assert.match(txt, /e\^\{i\\pi\}\+1=0/); assert.match(txt, /LaTeX source/);
  const docx1 = await createExport(x.db, x.store, x.id, { format: 'docx' }); const docx2 = await createExport(x.db, x.store, x.id, { format: 'docx' });
  assert.equal(docx1.sha256, docx2.sha256, 'deterministic DOCX');
  const JSZip = require('jszip') as typeof import('jszip');
  const z = await JSZip.loadAsync(x.store.get(docx1.sha256));
  const xml = await z.file('word/document.xml')!.async('string');
  const text = xml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /Direct synthesis — NOT reviewed/); assert.match(text, /n²\+n\+41/); assert.match(text, /e\^\{i\\pi\}\+1=0/); assert.match(text, /LaTeX source/);
  assert.ok(z.file('[Content_Types].xml'), 'valid OOXML package');
  assert.deepEqual(blocks('# T\n\n$$\na^2+b^2\n$$\n- x\n```\ncode\n```').map((b) => b.t), ['h', 'math', 'li', 'code']);
});

test('AT-057/T-EXPORT: ZIP research package with SHA-256 manifest, no path escape, no secrets', async () => {
  const x = setup({ cfg: (c) => { c.final_review = false; } });
  enqueue(x.db, { discussionId: x.id, target: 'both', text: 'token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij12', idempotencyKey: 'iv-w7-0002', actor: 'owner' }); // secret-scan: allow-fake
  await start(x);
  // An artifact whose recorded name tries to escape (defence in depth: the package sanitizes paths itself).
  const h = x.store.put(x.db, Buffer.from('payload'), 'text/plain');
  x.db.prepare("INSERT INTO artifact (id, discussion_id, turn_id, role, name, version, parent_version, blob_hash, created_at) VALUES ('A99', ?, NULL, 'explorer', '../../etc/passwd', 1, NULL, ?, '2026-01-01')").run(x.id, h);
  // F-057: an agent-written text file containing a credential is redacted in the package (original hash kept); binary stays byte-exact.
  const leak = x.store.put(x.db, Buffer.from('config\nOPENAI_API_KEY=sk-proj-AAAAAAAAAAAAAAAAAAAAAAAA\n'), 'text/plain'); // secret-scan: allow-fake
  const bin = x.store.put(x.db, Buffer.from([0, 1, 2, 255, 0]), 'application/octet-stream');
  x.db.prepare("INSERT INTO artifact (id, discussion_id, turn_id, role, name, version, parent_version, blob_hash, created_at) VALUES ('A98', ?, NULL, 'analyst', 'env.txt', 1, NULL, ?, '2026-01-01'), ('A97', ?, NULL, 'analyst', 'data.bin', 1, NULL, ?, '2026-01-01')").run(x.id, leak, x.id, bin);
  const e = await createExport(x.db, x.store, x.id, { format: 'zip', include: { artifacts: true } });
  const JSZip = require('jszip') as typeof import('jszip');
  const z = await JSZip.loadAsync(x.store.get(e.sha256));
  const names = Object.keys(z.files);
  assert.ok(names.every((n) => !n.startsWith('/') && !n.split('/').includes('..')), names.join(','));
  assert.ok(names.includes('artifacts/explorer/v1/etc/passwd'));
  const manifest = JSON.parse(await z.file('manifest.json')!.async('string')) as { files: Array<{ path: string; sha256: string; bytes: number }>; report_status: string; redacted: Array<{ path: string; original_sha256: string }> };
  assert.deepEqual(manifest.redacted, [{ path: 'artifacts/analyst/v1/env.txt', original_sha256: leak }]);
  assert.match(await z.file('artifacts/analyst/v1/env.txt')!.async('string'), /OPENAI_API_KEY=\[REDACTED\]/);
  assert.deepEqual(await z.file('artifacts/analyst/v1/data.bin')!.async('nodebuffer'), Buffer.from([0, 1, 2, 255, 0]));
  for (const f of manifest.files) {
    const b = await z.file(f.path)!.async('nodebuffer');
    assert.equal(createHash('sha256').update(b).digest('hex'), f.sha256, f.path); assert.equal(b.length, f.bytes);
  }
  for (const want of ['report/report.md', 'report/report.json', 'report/report.pdf', 'report/report.docx', 'transcript.md', 'notebook.json', 'sources.json', 'reviews.json']) assert.ok(manifest.files.some((f) => f.path === want), want);
  for (const n of names) { const s = await z.file(n)!.async('string'); assert.ok(!s.includes('ghp_ABCDEFGHIJ'), `secret in ${n}`); }
  assert.equal(safePath('a/../../b', '/c'), 'a/b/c');
});

test('audit F-056: Markdown tables survive as real tables in PDF and DOCX', async () => {
  const md = '# T\n\n| n | n²+n+41 | prime |\n|---|---:|---|\n| 39 | 1601 | yes |\n| 40 | 1681 | no (41²) |\n\nafter';
  const b = blocks(md);
  assert.deepEqual(b.find((x) => x.t === 'table'), { t: 'table', rows: [['n', 'n²+n+41', 'prime'], ['39', '1601', 'yes'], ['40', '1681', 'no (41²)']] });
  assert.equal(b.at(-1)!.t, 'p');
  const JSZip = createRequire(import.meta.url)('jszip') as typeof import('jszip');
  const xml = await (await JSZip.loadAsync(await toDocx('T', md, '2026-01-01T00:00:00Z'))).file('word/document.xml')!.async('string');
  assert.equal((xml.match(/<w:tr[ >]/g) ?? []).length, 3); assert.match(xml, /no \(41²\)/);
  const pdf = await toPdf('T', md, '2026-01-01T00:00:00Z');
  assert.ok(pdf.subarray(0, 5).toString() === '%PDF-' && pdf.length > 1000);
});
