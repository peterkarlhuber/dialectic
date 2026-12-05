// Generate/refresh REQUIREMENTS_TRACEABILITY.json from spec/requirements.json (canonical IDs).
// Existing status/evidence fields are preserved; new requirements are added as NOT_STARTED.
// Usage: node scripts/gen-traceability.mjs
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const spec = JSON.parse(readFileSync('spec/requirements.json', 'utf8'));
const WP = {
  W1: ['F-019', 'F-038', 'F-081', 'F-082'],
  W2: ['F-001', 'F-002', 'F-003', 'F-004', 'F-005', 'F-006', 'F-017', 'F-070', 'F-071', 'F-072', 'F-073'],
  W3: ['F-007', 'F-008', 'F-009', 'F-010', 'F-011', 'F-012', 'F-013', 'F-014', 'F-015', 'F-016', 'F-032', 'F-041', 'F-042'],
  W4: ['F-018', 'F-020', 'F-027', 'F-030', 'F-031', 'F-045', 'F-046', 'F-051', 'F-052', 'F-055'],
  W5: ['F-058', 'F-074', 'F-075', 'F-076', 'F-079', 'F-080', 'F-083', 'F-084'],
};
const GROUNDWORK = {
  'F-005': 'poc/src/adapters/* reject unsupported effort values; P02 tests bogus model (no substitution)',
  'F-009': 'poc adapters normalize real plan/tool events only (P07)',
  'F-010': 'P03 live gate; egress proxy (P09)',
  'F-011': 'P04 live gate; native sandbox Python verified offline (sandbox-test)',
  'F-013': 'P06 live gate (native resume)',
  'F-014': 'P07 stream normalization',
  'F-016': 'poc/src/budget.ts + runner deadlines (P10/P12)',
  'F-018': 'P12 live gate (observer concurrency)',
  'F-019': 'poc/src/redact.ts + normalized events',
  'F-041': 'runner process-group kill + container kill (P10)',
  'F-072': 'owner login via official CLI flows only; API-key env refused (runner.ts)',
  'F-084': 'runner image, seccomp profile, egress proxy, scripts/p13-deploy-check.sh',
};
const prev = existsSync('REQUIREMENTS_TRACEABILITY.json') ? JSON.parse(readFileSync('REQUIREMENTS_TRACEABILITY.json', 'utf8')) : { requirements: [] };
const prevById = new Map(prev.requirements.map((r) => [r.id, r]));
const wpOf = (r) => Object.entries(WP).find(([, ids]) => ids.includes(r.id))?.[0] ?? { 'V0.2': 'W6', 'V0.3': 'W7', 'V0.4': 'W8' }[r.release] ?? 'UNASSIGNED';
const rows = spec.requirements.map((r) => {
  const p = prevById.get(r.id) ?? {};
  return {
    id: r.id, title: r.title, decision: r.decision, target_release: r.release, required_for: r.required_for,
    work_package: wpOf(r), acceptance: r.acceptance, test_ids: [r.test_id],
    status: p.status ?? 'NOT_STARTED', source_files: p.source_files ?? [], test_result: p.test_result ?? 'NOT_RUN',
    evidence: p.evidence ?? [], open_findings: p.open_findings ?? [], limitations: p.limitations ?? [],
    poc_groundwork: GROUNDWORK[r.id] ?? p.poc_groundwork ?? null, notes: p.notes ?? null,
  };
});
const unassigned = rows.filter((r) => r.work_package === 'UNASSIGNED').map((r) => r.id);
if (unassigned.length) { console.error('unassigned:', unassigned); process.exit(1); }
const out = {
  generated_by: 'scripts/gen-traceability.mjs', source: 'spec/requirements.json', baseline: spec.baseline,
  status_values: ['NOT_STARTED', 'IN_PROGRESS', 'IMPLEMENTED', 'VERIFIED', 'FAILED', 'BLOCKED'],
  rule: 'VERIFIED only when the acceptance test was executed and passed with recorded evidence; real-provider behaviour requires real-provider evidence.',
  summary: rows.reduce((m, r) => { m[r.status] = (m[r.status] ?? 0) + 1; return m; }, {}),
  requirements: rows,
};
writeFileSync('REQUIREMENTS_TRACEABILITY.json', JSON.stringify(out, null, 2) + '\n');
console.log(`REQUIREMENTS_TRACEABILITY.json: ${rows.length} requirements`, out.summary);
