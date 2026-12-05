// Local JSON Schema (draft 2020-12) validation of agent structured outputs against spec/schemas.
// Validation proves shape only, never truth (spec/schemas/README.md).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
// ajv ships CommonJS; the 2020 build is the draft 2020-12 validator.
const Ajv2020 = require('ajv/dist/2020.js').default as new (o: object) => {
  compile: (s: object) => ((d: unknown) => boolean) & { errors?: Array<{ instancePath: string; message?: string }> | null };
};

export const SPEC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'spec');
export type SchemaName = 'turn' | 'notebook-update' | 'report' | 'review' | 'session-config';

const ajv = new Ajv2020({ allErrors: true, strict: true });
const cache = new Map<SchemaName, ReturnType<typeof ajv.compile>>();

export function schemaText(name: SchemaName): string {
  return readFileSync(join(SPEC_DIR, 'schemas', `${name}.schema.json`), 'utf8');
}

export function validate(name: SchemaName, data: unknown): { ok: boolean; errors: string[] } {
  let v = cache.get(name);
  if (!v) { v = ajv.compile(JSON.parse(schemaText(name))); cache.set(name, v); }
  const ok = v(data);
  return { ok, errors: ok ? [] : (v.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`.trim()) };
}

/** Bounded extraction of a JSON object from model text: whole text, else the LAST fenced ```json block. */
export function extractJson(text: string, maxBytes = 262_144): { value?: unknown; error?: string } {
  if (Buffer.byteLength(text) > maxBytes) return { error: 'output too large' };
  const tryParse = (s: string) => { try { return { value: JSON.parse(s) as unknown }; } catch (e) { return { error: (e as Error).message }; } };
  const whole = tryParse(text.trim());
  if (!whole.error) return whole;
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)\n```/g)];
  if (blocks.length === 0) return { error: 'no JSON object found' };
  return tryParse(blocks[blocks.length - 1]![1]!);
}
