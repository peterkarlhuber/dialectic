// Local JSON Schema validation (draft 2020-12, Ajv) for app-side contracts.
import { createRequire } from 'node:module';
import { AppError } from './db.ts';
import { schemaText, type SchemaName } from '../../poc/src/schema.ts';

type Validator = ((d: unknown) => boolean) & { errors?: Array<{ instancePath: string; message?: string }> | null };
const require = createRequire(import.meta.url);
const Ajv2020 = require('ajv/dist/2020.js').default as new (o: object) => { compile: (s: object) => Validator };
const ajv = new Ajv2020({ allErrors: true, strict: false });
const cache = new WeakMap<object, Validator>();
const named = new Map<SchemaName, Validator>();
const fmt = (v: Validator) => (v.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`.trim());

export function validateJson(schema: object, data: unknown, what: string): void {
  let v = cache.get(schema);
  if (!v) { v = ajv.compile(schema); cache.set(schema, v); }
  if (!v(data)) throw new AppError(400, 'validation', `${what}: ${fmt(v).join('; ')}`);
}

export function specErrors(name: SchemaName, data: unknown): string[] {
  let v = named.get(name);
  if (!v) { const s = JSON.parse(schemaText(name)); delete s.$id; v = ajv.compile(s); named.set(name, v); }
  return v(data) ? [] : fmt(v);
}
