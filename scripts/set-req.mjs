// Update one requirement's tracking fields in REQUIREMENTS_TRACEABILITY.json.
// Usage: node scripts/set-req.mjs F-038 IMPLEMENTED "server/src/a.ts,server/test/b.test.ts" "note"
import { readFileSync, writeFileSync } from 'node:fs';
const [id, status, files = '', note = ''] = process.argv.slice(2);
const path = new URL('../REQUIREMENTS_TRACEABILITY.json', import.meta.url);
const t = JSON.parse(readFileSync(path, 'utf8'));
if (!t.status_values.includes(status)) throw new Error(`bad status ${status}`);
const r = t.requirements.find((x) => x.id === id);
if (!r) throw new Error(`unknown ${id}`);
if (status === 'VERIFIED' && !note) throw new Error('VERIFIED needs evidence note');
r.status = status;
if (files) r.source_files = [...new Set([...(r.source_files ?? []), ...files.split(',').filter(Boolean)])];
if (note) r.notes = note;
t.summary = {};
for (const x of t.requirements) t.summary[x.status] = (t.summary[x.status] ?? 0) + 1;
writeFileSync(path, JSON.stringify(t, null, 2) + '\n');
console.log(id, status, JSON.stringify(t.summary));
