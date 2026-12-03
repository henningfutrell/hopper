// Usage attribution (issue #3021 part 2, design.md "Usage attribution"): GET /api/usage/attribution reads the user's
// projects, whether item labels count, and each project the ledger's last 90 days attribute spend to; POST
// /ui/api/usage/attribution, an admin's, saves the projects and the labels switch, each whole.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { UNATTRIBUTED, USAGE_ATTRIBUTION, type UsageAttributionSettings } from '../../domain/usage-attribution.ts';
import type { Clock } from '../../domain/ports.ts';
import { attributionSettingsOf, jobAttribution } from '../../engine/usage-attribution.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, userIdOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

/** Either field, whole; one left out keeps its value. */
export const usageAttributionBody = USAGE_ATTRIBUTION.partial().refine((b) => b.projects !== undefined || b.labels !== undefined, { message: 'name projects or labels' });

/** One project the ledger attributes spend to, or one the settings name: its tokens and jobs in the last 90 days. */
export interface AttributedProject { key: string; jobs: number; tokens: number; configured: boolean }

/** `GET /api/usage/attribution`. */
export interface UsageAttributionView { settings: UsageAttributionSettings; projects: AttributedProject[] }

export const USAGE_ATTRIBUTION_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/attribution', tag: 'Machines and usage', summary: 'The projects spend is attributed to', description: 'Issue #3021: how the token ledger and the usage events attribute a job\'s spend. `settings.projects`, in order: each project\'s `name`, the `repos` (globs: `*` any run of characters), `labels` and `sources` (job source names) that put a job in it — any one matches —, its `owner` and its default `tags`. `settings.labels`: whether the item\'s labels count — `project:<name>` names the project, `<key>:<value>` sets a tag (`team`, `feature`, `environment`, `cost_center`, `product`). A job\'s project: its project label, else the first project that matches, else its repository (its own project), else `(unattributed)`. `projects`: each project the ledger\'s last 90 days attribute spend to, and each one the settings name, with its `tokens`, `jobs` and whether it is `configured`. Attribution is read from the job and the current settings: a project saved later also groups earlier spend.', returns: '`UsageAttributionView`' },
  { method: 'post', path: '/ui/api/usage/attribution', tag: 'Machines and usage', summary: 'Change the projects spend is attributed to', description: 'Either field, whole; one left out keeps its value (`usage_attribution.settings_changed`). `projects`: as `GET /api/usage/attribution` says (two of one name, any case, and the reserved name `(unattributed)` are refused); `labels`: whether item labels count. Applies to the next read, without a restart.', role: 'admin', body: usageAttributionBody, returns: '`UsageAttributionView`', errors: [400] },
];

const UNATTRIBUTED_DAYS = 90;
const DAY_MS = 86_400_000;

/** The hopper user who owns the request's store, as attribution names them: their email, else their id. */
export const ownerOf = (req: FastifyRequest): string | undefined => signedInOf(req)?.email ?? userIdOf(req);

export function usageAttributionView(t: Pick<TenantParts, 'store'>, user: string | undefined, now: Date): UsageAttributionView {
  const settings = attributionSettingsOf(t.store);
  const entries = t.store.tokenLedger.list({ since: new Date(now.getTime() - UNATTRIBUTED_DAYS * DAY_MS).toISOString() });
  const jobs = t.store.jobs.getMany([...new Set(entries.map((e) => e.jobId))]);
  const byProject = new Map<string, { tokens: number; jobs: Set<string> }>(settings.projects.map((p) => [p.name, { tokens: 0, jobs: new Set<string>() }]));
  for (const e of entries) {
    const job = jobs.get(e.jobId);
    const key = job ? jobAttribution(settings, job, user).project : UNATTRIBUTED;
    const g = byProject.get(key) ?? { tokens: 0, jobs: new Set<string>() };
    g.tokens += e.input + e.output + e.cacheRead + e.cacheWrite;
    g.jobs.add(e.jobId);
    byProject.set(key, g);
  }
  const configured = new Set(settings.projects.map((p) => p.name));
  return { settings, projects: [...byProject].map(([key, g]) => ({ key, jobs: g.jobs.size, tokens: g.tokens, configured: configured.has(key) })).sort((a, b) => a.key.localeCompare(b.key)) };
}

export function registerUsageAttributionRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/usage/attribution', async (req) => usageAttributionView(o.tenant(req), ownerOf(req), o.clock.now()));
  app.post('/ui/api/usage/attribution', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the projects');
    const t = o.tenant(req);
    const patch = parseWith(usageAttributionBody, req.body);
    t.store.tx(() => {
      const from = attributionSettingsOf(t.store);
      const to: UsageAttributionSettings = { projects: patch.projects ?? from.projects, labels: patch.labels ?? from.labels };
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      t.store.settings.setUsageAttribution(to);
      t.store.events.append({ type: 'usage_attribution.settings_changed', data: { from, to, by: personOf(s) } });
    });
    return usageAttributionView(t, ownerOf(req), o.clock.now());
  });
}
