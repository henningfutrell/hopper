// The wake-on-change monitors' settings (issue #3175 part 7, design.md "Wake-on-change monitors"): each monitor kind on or off,
// the longest time between checks, the deadline and what the hopper does at it, for all the user's work, a job source, an org
// or a repository. Kept in the database, never in a file; the wait checks read it at each pass, so a change applies with no
// restart. When never set: every kind on, a day, then overdue. Part 9: whether a change that wakes a job is kept as a Signal
// (`signals`, off when never set). Least role to change: admin.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MONITOR_BOUND_ACTIONS, MONITOR_KINDS, effectiveMonitors, monitorSettingsCounts, normalMonitorSettings } from '../../domain/monitor-settings.ts';
import type { MonitorSource } from '../../domain/monitors.ts';
import { CHANGE_KINDS, MONITOR_CHANGES } from '../../domain/monitor-changes.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ORG = /^[A-Za-z0-9_.-]+$/;
const SOURCE = /^[A-Za-z0-9_.:@-]{1,128}$/;
const kinds = z.strictObject(Object.fromEntries(MONITOR_KINDS.map((k) => [k, z.boolean().optional()])) as Record<MonitorSource, z.ZodOptional<z.ZodBoolean>>);
const changes = z.strictObject(Object.fromEntries(CHANGE_KINDS.map((k) => [k, z.array(z.enum(MONITOR_CHANGES[k])).max(MONITOR_CHANGES[k].length * 2).optional()])));
const monitorSet = z.strictObject({
  kinds: kinds.optional(),
  changes: changes.optional(),
  everyMinutes: z.number().int().min(1).max(1440).optional(),
  deadlineHours: z.number().int().min(1).max(168).optional(),
  atBound: z.enum(MONITOR_BOUND_ACTIONS).optional(),
  signals: z.boolean().optional(),
});
const scopes = (key: RegExp, what: string) => z.record(z.string().regex(key, what), monitorSet).refine((r) => Object.keys(r).length <= 500, 'at most 500 of each scope').default({});
export const monitorSettingsBody = z.strictObject({
  all: monitorSet.default({}),
  orgs: scopes(ORG, 'an org is the owner part of owner/name'),
  repos: scopes(REPO, 'a repository is owner/name'),
  sources: scopes(SOURCE, 'a job source is its name'),
});
const atQuery = z.strictObject({ repo: z.string().regex(REPO, 'a repository is owner/name').optional(), source: z.string().regex(SOURCE, 'a job source is its name').optional() });

const keys = (k: keyof typeof MONITOR_CHANGES): string => MONITOR_CHANGES[k].map((c) => `\`${c}\``).join(', ');
const CHANGES = `Part 8, a set's \`changes\`: each kind's changes that wake a job — \`pull_request\`: ${keys('pull_request')}; \`issue\`: ${keys('issue')}; \`branch\`: ${keys('branch')}; \`deployment\`: ${keys('deployment')}. Kept in that order, once each. An empty list: only its end (merged, closed or gone), which always wakes. A change not named moves the monitor's mark and wakes no job. \`effective.changes\`: each kind's \`wakeOn\`, with \`from\`.`;
const SIGNALS = ' Part 9, a set\'s `signals`: `true`, a change that wakes a job is also kept as a Signal (source type `monitor`) about the pull request, the issue or the repository the monitor watches, once per state, so a wait on that Signal wakes too; it makes no job. A wait on a Signal makes none. Off when never set. `effective.signals`: `on`, with `from`.';
const VIEW = '`settings`: the setting — `all` (all the user\'s work), `orgs` (the owner part of `owner/name` → its set), `repos` (`owner/name` → its set) and `sources` (a job source\'s name → its set); each set names only what it changes, the rest left to a wider scope: `kinds` (`pull_request`, `issue`, `branch`, `deployment`, `signal`: `true` on, `false` off — off, a job\'s `on:` line for it is the wait it was before the monitor), `everyMinutes` (the longest time between two checks, 1–1440), `deadlineHours` (the deadline after the wait began, 1–168) and `atBound` (at the deadline: `overdue`, a person is told once and the job stays parked; `end`, the wait ends and the job is woken; `park`, the job stays parked with no notice). `effective`: each value as it applies to the query\'s `repo` and `source`, with `from` (`repo`, `org`, `source`, `all`, or `default`). When never set: every kind on, `maxEveryMs` the kind\'s own (30 minutes, 5 for a Signal), a deadline of 24 hours, `overdue`, every change of each kind. ' + CHANGES + SIGNALS;

export const MONITOR_SETTINGS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/monitor-settings', tag: 'Jobs', summary: 'The wake-on-change monitors\' settings', description: `Issue #3175 part 7: the monitors' settings and, for a wait of the query's \`repo\` (\`owner/name\`) in a job of its \`source\` (a job source's name), both optional, the ones that apply. For each value the most specific scope that sets it wins: the repository, then its org, then the job source, then all. ${VIEW}`, returns: '`{ settings, effective }`', errors: [400] },
  { method: 'post', path: '/ui/api/monitor-settings', tag: 'Jobs', summary: 'Set the wake-on-change monitors\' settings', description: `Issue #3175 part 7: the whole setting; orgs and repositories kept in lowercase, a scope that sets nothing dropped. 400 for a field the hopper does not know, a value out of its range, or a scope name it cannot read. Recorded as \`monitor_settings.changed\`. The wait checks apply it at their next pass, with no restart. ${VIEW}`, role: 'admin', body: monitorSettingsBody, returns: '`{ settings, effective }`, `effective` for all the user\'s work', errors: [400] },
];

export function registerMonitorSettingsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/monitor-settings', async (req) => {
    const at = parseWith(atQuery, req.query ?? {});
    const settings = o.tenant(req).store.settings.getMonitorSettings();
    return { settings, effective: effectiveMonitors(settings, at) };
  });
  app.post('/ui/api/monitor-settings', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the monitor settings');
    const t = o.tenant(req);
    const settings = normalMonitorSettings(parseWith(monitorSettingsBody, req.body));
    t.store.tx(() => {
      t.store.settings.setMonitorSettings(settings);
      t.store.events.append({ type: 'monitor_settings.changed', data: { by: personOf(s), ...monitorSettingsCounts(settings) } });
    });
    return { settings, effective: effectiveMonitors(settings, {}) };
  });
}
