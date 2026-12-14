// The usage events' reads (issue #3019, design.md "Usage events"): GET /api/usage/events, the request's user's model calls,
// newest first and paged, and GET /api/jobs/:id/usage, one job's with how its harness is metered and the model routing
// chose next to the models the harness ran. Counts and identifiers only: no text of a prompt or an answer. Read only.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { cursorOf, HARNESS_NAME, meteringOf, pricedEvent, requestedModelOf, serves, usageEventSettingsOf, type Metering, type UsageEvent } from '../domain/usage-events.ts';
import { bookOfStore } from '../engine/usage-pricing.ts';
import { HttpError, parseWith } from './errors.ts';
import type { Operation } from './openapi-operation.ts';
import type { TenantParts } from './tenants.ts';
import type { UsageAttribution } from '../domain/usage-attribution.ts';
import { attributionSettingsOf, jobAttribution } from '../engine/usage-attribution.ts';
import { ownerOf } from './ui/usage-attribution.ts';
import { AGENT_CALL_CLASSES, AGENT_CALL_SUBSYSTEM, type AgentCallClass } from '../domain/agent-calls.ts';
import { callerOfRow, classOfRow } from '../domain/call-spend.ts';
import { helperCallers } from '../engine/call-spend.ts';

const when = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
const asTime = (t: string | undefined): string | undefined => (t && t.length === 10 ? `${t}T00:00:00.000Z` : t);

export const usageEventQuery = z.object({
  job: z.string().min(1).optional(),
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(),
  harness: z.string().regex(HARNESS_NAME).optional(),
  project: z.string().min(1).max(200).optional(),
  model: z.string().min(1).max(200).optional(),
  caller: z.string().regex(AGENT_CALL_SUBSYSTEM).optional(),
  class: z.enum(AGENT_CALL_CLASSES).optional(),
  since: when.optional(),
  until: when.optional(),
  before: z.string().regex(/^[^|]+\|.+$/).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const USAGE_EVENT_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/events', tag: 'Machines and usage', summary: 'The usage events: one record per model call of a job\'s harness', description: 'The request\'s user\'s usage events (issue #3019), newest first: each model call of a job\'s harness, read from what the harness already writes (its session log at each checkpoint and as a run ends, its print-mode answer), never from a call the hopper makes to a model. Each event: `id` (the harness\'s request id where it gives one, so an event read again is kept once), `jobId`, `session`, `turn`, `at`, `harness`, `source` (`log` or `print`), `provider`, `requestedModel` (what the job asked for), `model` (what served it), `input`, `output`, `cacheRead`, `cacheWrite`, `cacheWrite1h`, `reasoning`, `durationMs`, `status`, `retries`, `toolCalls`, `toolHash` (issue #3023 part 20: 16 hex characters of a hash of the call\'s tool uses, their names and inputs, so the same tool call has the same hash; never the uses themselves), `promptHash` (issue #3023 part 23: 16 hex characters of a hash of the prompt the call was the first to answer, so the same prompt sent again has the same hash; never its text), `machineId`, `account`, `serviceTier` (issue #3020 part 6: the provider\'s service tier that served the call, where the harness reports it), `speed` (the call\'s own, where its harness reports it) and `costUsd` (the list-price equivalent by the user\'s price book at the time of the call, priced again at each read so a price changed since counts: reasoning tokens at their reasoning price, times the price\'s region, fast, flex or batch multiplier the call names; unrounded; absent: no price). A job\'s events sum to its token ledger rows (`GET /api/jobs/:id/tokens`). Each event\'s `attribution` (issue #3021 part 2): its job\'s `user`, `project`, `projectFrom` and `tags`, as on `GET /api/jobs/:id/tokens`. Each event\'s `caller` and `class` (issue #3321): `job` and `job` for a job\'s agent; for a helper run\'s job, its helper (`room-watcher`, `conductor:<id>`) and `supporting`. Filters: `job`, `repo` (`owner/name`), `harness` (a harness name: a built-in\'s or a custom executor plugin\'s), `project` (an attributed project), `model`, `caller`, `class` (`job` or `supporting`), `since`, `until` (a date or a time). Paged: `limit` (default 100, at most 500); `next`, when there is more, is the `before` of the next page. Counts and identifiers only: never the text of a prompt or an answer. 400: a bad query.', query: usageEventQuery, returns: '`{ events: (UsageEvent & { attribution?: UsageAttribution; caller: string; class: AgentCallClass })[], next?: string }`', errors: [400] },
  { method: 'get', path: '/api/jobs/:id/usage', tag: 'Jobs', summary: 'A job\'s usage events, how its harness is metered, and the model it asked for next to the models it ran', description: 'One job\'s usage events (issue #3019), newest first, at most 500. `metering`: `{ metered: true, harness, sources }` when its executor\'s plugin declares a harness adapter (part 7: any executor plugin may, a custom one too), else `{ metered: false, why }` — an unmetered job has no events, and its use is not known, not zero. `routing`: `requested` (the model routing chose, else its payload\'s; absent: the harness\'s default), `served` (the models its events name) and `differs` (a model served that is not the one asked for: a fallback, an escalation or a harness default; an alias asked for, such as `sonnet`, is served by a model whose name has it as one part). 404: no such job.', returns: '`{ events: UsageEvent[], metering: Metering, routing: { requested?, served: string[], differs: boolean } }`', errors: [404] },
];

export interface JobUsage { events: UsageEvent[]; metering: Metering; routing: { requested?: string; served: string[]; differs: boolean } }


export function usageEventRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/usage/events', async (req): Promise<{ events: (UsageEvent & { attribution?: UsageAttribution; caller: string; class: AgentCallClass })[]; next?: string }> => {
    const q = parseWith(usageEventQuery, req.query);
    const { store } = o.tenant(req);
    // Each event's caller and class (issue #3321): its job's agent (`job`), or the helper whose run its job is (`supporting`).
    const helperOf = helperCallers(store), helpers = new Map<string, string | undefined>();
    const helper = (jobId: string) => {
      if (!helpers.has(jobId)) { const j = store.jobs.get(jobId); helpers.set(jobId, j && helperOf(j)); }
      return helpers.get(jobId);
    };
    const callerOf = (jobId: string) => callerOfRow({ jobId }, helper), classOf = (jobId: string) => classOfRow({ jobId }, helper);
    // Each event's attribution (issue #3021 part 2): its job's user, project and tags.
    const settings = attributionSettingsOf(store), owner = ownerOf(req), jobs = new Map<string, UsageAttribution | undefined>();
    const attributionOf = (jobId: string) => {
      if (!jobs.has(jobId)) { const j = store.jobs.get(jobId); jobs.set(jobId, j && jobAttribution(settings, j, owner)); }
      return jobs.get(jobId);
    };
    const jobIds = q.repo || q.project || q.caller || q.class ? [...store.jobs.getMany(store.usageEvents.jobIds()).values()]
      .filter((j) => (!q.repo || j.source?.repo === q.repo) && (!q.project || jobAttribution(settings, j, owner).project === q.project)
        && (!q.caller || callerOf(j.id) === q.caller) && (!q.class || classOf(j.id) === q.class)).map((j) => j.id) : undefined;
    const since = asTime(q.since), until = asTime(q.until);
    const events = store.usageEvents.list({ ...(q.job ? { jobId: q.job } : {}), ...(jobIds ? { jobIds } : {}), ...(q.harness ? { harness: q.harness } : {}), ...(q.model ? { model: q.model } : {}),
      ...(since ? { since } : {}), ...(until ? { until } : {}), ...(q.before ? { before: q.before } : {}), limit: q.limit + 1 });
    const page = events.slice(0, q.limit), book = bookOfStore(store);
    return {
      events: page.map((e) => { const a = attributionOf(e.jobId), priced = { ...pricedEvent(e, book), caller: callerOf(e.jobId), class: classOf(e.jobId) }; return a ? { ...priced, attribution: a } : priced; }),
      ...(events.length > q.limit ? { next: cursorOf(page.at(-1)!) } : {}),
    };
  });

  app.get('/api/jobs/:id/usage', async (req): Promise<JobUsage> => {
    const { id } = parseWith(z.object({ id: z.string() }), req.params);
    const { store, plugins } = o.tenant(req);
    const job = store.jobs.get(id);
    if (!job) throw new HttpError(404, `job ${id} not found`);
    const report = plugins.report(), plugin = report.executors.instances.find((e) => e.instance.name === job.spec.executor)?.instance.plugin;
    const book = bookOfStore(store), events = store.usageEvents.list({ jobId: id }).map((e) => pricedEvent(e, book));
    const requested = requestedModelOf(job), served = [...new Set(events.map((e) => e.model))].sort();
    // Events of an executor no longer configured still say which harness ran.
    const known = meteringOf(plugin, report.plugins.find((p) => p.id === plugin)?.harness, usageEventSettingsOf(store.settings.getUsageEvents()));
    const metering: Metering = known.metered || events.length === 0 || plugin !== undefined ? known : { metered: true, harness: events[0]!.harness, sources: [...new Set(events.map((e) => e.source))].sort() };
    return { events, metering, routing: { ...(requested ? { requested } : {}), served, differs: requested !== undefined && served.some((m) => !serves(m, requested)) } };
  });
}
