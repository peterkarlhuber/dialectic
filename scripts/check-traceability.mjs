// Validates REQUIREMENTS_TRACEABILITY.json against spec/requirements.json (CI, audit A06/§5).
// Fails on: missing/duplicate/unknown IDs, invalid status values, and optimistic claims that the rules forbid.
import { readFileSync } from 'node:fs';
const spec = JSON.parse(readFileSync('spec/requirements.json', 'utf8')).requirements;
const t = JSON.parse(readFileSync('REQUIREMENTS_TRACEABILITY.json', 'utf8'));
const V = {
  implementation: ['IMPLEMENTED', 'PARTIAL', 'NOT_IMPLEMENTED', 'BLOCKED'],
  offline_test: ['PASS', 'FAIL', 'NOT_RUN', 'NO_AUTOMATED_TEST'],
  live_test: ['PASS', 'FAIL', 'NOT_RUN', 'NOT_REQUIRED'],
  acceptance: ['PENDING', 'ACCEPTED', 'REJECTED'],
};
const errs = [];
const ids = new Set(spec.map((r) => r.id));
const seen = new Set();
for (const r of t.requirements) {
  if (!ids.has(r.id)) errs.push(`${r.id}: not in spec`);
  if (seen.has(r.id)) errs.push(`${r.id}: duplicate`); seen.add(r.id);
  for (const [k, vals] of Object.entries(V)) if (!vals.includes(r[k])) errs.push(`${r.id}: ${k}=${r[k]} not in ${vals.join('|')}`);
  if (!Array.isArray(r.tests)) errs.push(`${r.id}: tests must be a list`);
  if (r.offline_test === 'PASS' && !r.tests?.length) errs.push(`${r.id}: offline PASS without named tests`);
  if (r.offline_test === 'NO_AUTOMATED_TEST' && r.tests?.length) errs.push(`${r.id}: tests listed but NO_AUTOMATED_TEST`);
  if (r.live_test === 'PASS' && !(r.evidence ?? []).some((e) => /^evidence\/poc\/live-/.test(e))) errs.push(`${r.id}: live PASS needs evidence/poc/live-* evidence`);
  if (r.acceptance === 'ACCEPTED' && (r.offline_test === 'FAIL' || !['PASS', 'NOT_REQUIRED'].includes(r.live_test) || r.implementation !== 'IMPLEMENTED')) errs.push(`${r.id}: ACCEPTED requires implementation + tests + live evidence`);
  if (r.implementation === 'IMPLEMENTED' && (r.open_findings ?? []).some((f) => /^(CRITICAL|HIGH)\b/.test(f))) errs.push(`${r.id}: IMPLEMENTED with an open CRITICAL/HIGH finding`);
}
for (const id of ids) if (!seen.has(id)) errs.push(`${id}: missing`);
if (errs.length) { console.error(errs.join('\n')); process.exit(1); }
const count = (k) => Object.fromEntries(V[k].map((v) => [v, t.requirements.filter((r) => r[k] === v).length]).filter(([, n]) => n));
console.log(`traceability OK: ${t.requirements.length} requirements`, JSON.stringify({ implementation: count('implementation'), offline_test: count('offline_test'), live_test: count('live_test'), acceptance: count('acceptance') }));
