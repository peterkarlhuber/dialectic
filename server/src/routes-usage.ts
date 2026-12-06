// Usage & Costs routes (F-093..F-100): aggregated usage for a period, per-discussion summary, CSV of the filtered ledger.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Db, AppError } from './db.ts';
import { getDiscussion } from './state.ts';
import { usageReport, usageRows, usageCsv, discussionUsage, isoBound, validTimeZone, MAX_ROWS, type UsageFilter } from './usage.ts';

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const ISO = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?Z$';
const short = { type: 'string', maxLength: 100, pattern: '^[A-Za-z0-9 ._:()\\[\\]-]*$' } as const;
const query = { type: 'object', additionalProperties: false, properties: {
  from: { type: 'string', pattern: ISO }, to: { type: 'string', pattern: ISO }, discussion_id: { type: 'string', pattern: UUID },
  provider: { enum: ['openai', 'anthropic'] }, auth: { enum: ['subscription', 'api'] }, role: { enum: ['analyst', 'explorer', 'observer'] },
  model: short, effort: short, phase: short,
  /** IANA time zone of the viewer (DST-correct day grouping); a getTimezoneOffset() number is still accepted. */
  tz: { type: 'string', maxLength: 64, pattern: '^(-?\\d{1,4}|[A-Za-z][A-Za-z0-9_+\\-/]{0,63})$' } } } as const;
type Q = UsageFilter & { tz?: string };
const filterOf = (q: Q): UsageFilter => {
  const { tz: _tz, ...f } = q;
  const from = isoBound(f.from), to = isoBound(f.to);
  if ((f.from && !from) || (f.to && !to)) throw new AppError(400, 'bad_range', 'invalid date');
  if (from && to && from > to) throw new AppError(400, 'bad_range', '"from" is after "to"');
  return { ...f, ...(from ? { from } : {}), ...(to ? { to } : {}) };
};
const tzOf = (q: Q): string | number | undefined => {
  if (!q.tz) return undefined;
  if (/^-?\d+$/.test(q.tz)) return Number(q.tz);
  if (!validTimeZone(q.tz)) throw new AppError(400, 'bad_tz', 'unknown time zone');
  return q.tz;
};

export function registerUsageRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/usage', { schema: { querystring: query } }, async (req: FastifyRequest<{ Querystring: Q }>) =>
    usageReport(db, filterOf(req.query), { tz: tzOf(req.query) }));

  app.get('/api/usage/export.csv', { schema: { querystring: query } }, async (req: FastifyRequest<{ Querystring: Q }>, reply) => {
    const rows = usageRows(db, filterOf(req.query));
    const csv = usageCsv(rows);
    if (rows.length >= MAX_ROWS) reply.header('x-dialectic-truncated', String(MAX_ROWS)); // narrow the period to export the rest
    const stamp = new Date().toISOString().slice(0, 10);
    return reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="dialectic-usage-${stamp}.csv"`).send(csv);
  });

  app.get('/api/discussions/:id/usage', { schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: UUID } } } } },
    async (req: FastifyRequest<{ Params: { id: string } }>) => { getDiscussion(db, req.params.id); return { usage: discussionUsage(db, req.params.id) }; });
}
