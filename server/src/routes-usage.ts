// Usage & Costs routes (F-093..F-100): aggregated usage for a period, per-discussion summary, CSV of the filtered ledger.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Db, AppError } from './db.ts';
import { getDiscussion } from './state.ts';
import { usageReport, usageRows, usageCsv, discussionUsage, type UsageFilter } from './usage.ts';

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const ISO = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?Z$';
const short = { type: 'string', maxLength: 100, pattern: '^[A-Za-z0-9 ._:()\\[\\]-]*$' } as const;
const query = { type: 'object', additionalProperties: false, properties: {
  from: { type: 'string', pattern: ISO }, to: { type: 'string', pattern: ISO }, discussion_id: { type: 'string', pattern: UUID },
  provider: { enum: ['openai', 'anthropic'] }, auth: { enum: ['subscription', 'api'] }, role: { enum: ['analyst', 'explorer', 'observer'] },
  model: short, effort: short, phase: short, tz: { type: 'string', pattern: '^-?\\d{1,4}$' } } } as const;
type Q = UsageFilter & { tz?: string };
const filterOf = (q: Q): UsageFilter => { const { tz: _tz, ...f } = q; if (f.from && f.to && f.from > f.to) throw new AppError(400, 'bad_range', '"from" is after "to"'); return f; };

export function registerUsageRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/usage', { schema: { querystring: query } }, async (req: FastifyRequest<{ Querystring: Q }>) =>
    usageReport(db, filterOf(req.query), { tzOffsetMin: req.query.tz ? Number(req.query.tz) : 0 }));

  app.get('/api/usage/export.csv', { schema: { querystring: query } }, async (req: FastifyRequest<{ Querystring: Q }>, reply) => {
    const csv = usageCsv(usageRows(db, filterOf(req.query)));
    const stamp = new Date().toISOString().slice(0, 10);
    return reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="dialectic-usage-${stamp}.csv"`).send(csv);
  });

  app.get('/api/discussions/:id/usage', { schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: UUID } } } } },
    async (req: FastifyRequest<{ Params: { id: string } }>) => { getDiscussion(db, req.params.id); return { usage: discussionUsage(db, req.params.id) }; });
}
