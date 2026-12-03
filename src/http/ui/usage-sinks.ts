// The usage sinks (issue #3076 part 3, design.md "Usage pull, part 3"): each sends the answer of one usage stats or usage
// pull query to a webhook subscription every so many minutes. Listed with each one's last send at GET /api/usage-sinks; an
// admin adds or changes one (POST /ui/api/usage-sinks), removes one (POST /ui/api/usage-sinks/remove), each
// `usage_sink.changed`, and sends one now (POST /ui/api/usage-sinks/send). Kept in the user's settings record `usageSinks`.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { USAGE_PULL_FORMATS } from '../../domain/usage-pull-settings.ts';
import { USAGE_SINK_BOUNDS, USAGE_SINK_READS, USAGE_SINKS_MAX, usageSinkProblem, usageSinkSettingsOf, type UsageSink, type UsageSinkLast, type UsageSinksView } from '../../domain/usage-sinks.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const B = USAGE_SINK_BOUNDS;
export const usageSinkBody = z.strictObject({
  name: z.string().min(1).max(40), on: z.boolean().default(true), webhook: z.string().min(1).max(200), read: z.enum(USAGE_SINK_READS),
  query: z.string().max(B.query).default(''), format: z.enum(USAGE_PULL_FORMATS).default('json'),
  everyMinutes: z.number().int().min(B.everyMinutes[0]).max(B.everyMinutes[1]), monthly: z.literal(true).optional(), retries: z.number().int().min(B.retries[0]).max(B.retries[1]).default(3),
  quietHours: z.strictObject({ from: z.string(), to: z.string(), timeZone: z.string().min(1).max(64) }).optional(),
});
const nameBody = z.strictObject({ name: z.string().min(1).max(40) });

const SINK_FIELDS = '`name` (lower case letters, digits and `-`), `on` (default on), `webhook` (the name of one of the user\'s webhook subscriptions: the URL it is sent to and the secret it is signed with), `read` (`stats`, `pull` or `financials`, issue #3022 part 12), `query` (the query string of `GET /api/usage/stats`, `GET /api/usage/pull` or `GET /api/usage/financials`, as `range=day&groupBy=model`, without `format`, `cursor` or `after`), `format` (`json`, `ndjson`, `csv`; default `json`; a financials sink `json` or `csv`), `everyMinutes` (5 to 10080: due at each multiple of it since 1970-01-01 UTC, so 60 is each hour on the hour and 1440 each day at 00:00 UTC), `monthly` (`true`: due at 00:00 UTC on the first of each month instead), `retries` (0 to 10, default 3: a failed send is tried again after 30 seconds, then twice as long each time, at most 30 minutes), `quietHours` (`{ from, to, timeZone }`, HH:MM: no send in them)';
export const USAGE_SINK_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage-sinks', tag: 'Machines and usage', summary: 'The usage sinks, each with its last send', description: `Issue #3076 part 3. A usage sink sends the answer of one usage stats, usage pull or financials query, as the API answers it, to a webhook subscription every so many minutes, signed as a webhook delivery is (\`x-hopper-signature\`, \`x-hopper-timestamp\`; \`x-hopper-event: usage_sink.export\`, \`x-hopper-sink\`, \`x-hopper-due\`). A pull sink keeps its watermark: each send has only the events kept after the one before, the next page at the next look when a page was full, and an empty page is not sent. A financials sink (issue #3022 part 12), the scheduled summary, sends the financials as they stood at the instant before its due time, so a daily sink of \`range=day\` sends the day that just ended and a monthly one of \`range=month\` the month that just ended. Each sink: ${SINK_FIELDS}; \`last\`, its last send (\`ok\`, \`due\`, \`rows\`, \`status\`, \`error\`, \`watermark\`, \`by\` for Send now). Counts and identifiers only: never the text of a prompt or an answer.`, returns: '`UsageSinksView` `{ sinks }`' },
  { method: 'post', path: '/ui/api/usage-sinks', tag: 'Machines and usage', summary: 'Add or change a usage sink', description: `A usage sink by its name: a new name adds one (at most ${USAGE_SINKS_MAX}), a known name changes it (\`usage_sink.changed\`). ${SINK_FIELDS}. 400: a bad field, a query its read refuses, no webhook subscription of that name, or too many sinks.`, role: 'admin', body: usageSinkBody, returns: '`UsageSinksView`', errors: [400] },
  { method: 'post', path: '/ui/api/usage-sinks/remove', tag: 'Machines and usage', summary: 'Remove a usage sink', description: 'By its `name` (`usage_sink.changed` with no `to`). 404: no sink of that name.', role: 'admin', body: nameBody, returns: '`UsageSinksView`', errors: [404] },
  { method: 'post', path: '/ui/api/usage-sinks/send', tag: 'Machines and usage', summary: 'Send a usage sink now', description: 'Sends the sink named `name` once now, whatever its due time, its quiet hours and whether it is on; not tried again. Recorded as `usage_sink.sent` or `usage_sink.failed` with `by`; a pull sink\'s watermark moves on a send that went through. Answers `{ ok, rows?, status?, watermark?, error?, empty? }` (`empty`: a pull sink had no new event, so nothing was sent). 404: no sink of that name.', role: 'admin', body: nameBody, returns: '`{ ok: boolean, rows?: number, status?: number, watermark?: string, error?: string, empty?: true }`', errors: [404] },
];

const sinksOf = (t: Pick<TenantParts, 'store'>): UsageSink[] => usageSinkSettingsOf(t.store.settings.getUsageSinks()).sinks;

export function usageSinksView(t: Pick<TenantParts, 'store'>): UsageSinksView {
  const last = new Map<string, UsageSinkLast>();
  for (const e of t.store.events.recent(500, ['usage_sink.sent', 'usage_sink.failed'])) {
    const d = e.data, name = d.sink as string;
    if (last.has(name)) continue;
    last.set(name, {
      at: e.at, ok: e.type === 'usage_sink.sent', due: d.due as string, ...(typeof d.rows === 'number' ? { rows: d.rows } : {}), ...(typeof d.status === 'number' ? { status: d.status } : {}),
      ...(typeof d.error === 'string' ? { error: d.error } : {}), ...(typeof d.watermark === 'string' ? { watermark: d.watermark } : {}), ...(typeof d.by === 'string' ? { by: d.by } : {}),
    });
  }
  return { sinks: sinksOf(t).map((s) => ({ ...s, ...(last.has(s.name) ? { last: last.get(s.name)! } : {}) })) };
}

export function registerUsageSinkRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  const by = (req: FastifyRequest): string => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the usage sinks');
    return personOf(s);
  };
  app.get('/api/usage-sinks', async (req) => usageSinksView(o.tenant(req)));

  app.post('/ui/api/usage-sinks', o.admin, async (req) => {
    const who = by(req), b = parseWith(usageSinkBody, req.body), t = o.tenant(req);
    const sink: UsageSink = { name: b.name, on: b.on, webhook: b.webhook, read: b.read, query: b.query, format: b.format, everyMinutes: b.everyMinutes, ...(b.monthly ? { monthly: true } : {}), ...(b.quietHours ? { quietHours: b.quietHours } : {}), retries: b.retries };
    const problem = usageSinkProblem(sink, t.store.webhooks.list().map((w) => w.name));
    if (problem) throw new HttpError(400, problem);
    t.store.tx(() => {
      const sinks = sinksOf(t), from = sinks.find((s) => s.name === sink.name);
      if (!from && sinks.length >= USAGE_SINKS_MAX) throw new HttpError(400, `at most ${USAGE_SINKS_MAX} usage sinks: remove one first`);
      if (from && JSON.stringify(from) === JSON.stringify(sink)) return;
      t.store.settings.setUsageSinks({ sinks: from ? sinks.map((s) => (s.name === sink.name ? sink : s)) : [...sinks, sink] });
      t.store.events.append({ type: 'usage_sink.changed', data: { name: sink.name, ...(from ? { from } : {}), to: sink, by: who } });
    });
    return usageSinksView(t);
  });

  app.post('/ui/api/usage-sinks/remove', o.admin, async (req) => {
    const who = by(req), { name } = parseWith(nameBody, req.body), t = o.tenant(req);
    t.store.tx(() => {
      const sinks = sinksOf(t), from = sinks.find((s) => s.name === name);
      if (!from) throw new HttpError(404, `no usage sink is named ${name}`);
      t.store.settings.setUsageSinks({ sinks: sinks.filter((s) => s.name !== name) });
      t.store.events.append({ type: 'usage_sink.changed', data: { name, from, by: who } });
    });
    return usageSinksView(t);
  });

  app.post('/ui/api/usage-sinks/send', o.admin, async (req) => {
    const who = by(req), { name } = parseWith(nameBody, req.body);
    const r = await o.tenant(req).usageSinks.sendNow(name, who);
    if (!r) throw new HttpError(404, `no usage sink is named ${name}`);
    return r;
  });
}
