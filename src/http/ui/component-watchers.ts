// Component watchers (issue #1077, design.md "Component watchers"): each watcher with its last check and the drift it
// found, and the setting whether a drift files a drift issue. The setting is the user's, in the database, changed by an
// admin; it applies at the next check. An instance watcher (the stack's) is read only by the hopper's admin, as the stack
// resources are. The resync (issue #3406) reads the ledger's items on GitHub again now, as at a start, and checks the
// ledger-vs-GitHub watcher after it, so its drift answers what GitHub says now.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import type { InstanceAdmin } from '../instance-admin.ts';
import { LEDGER_GITHUB, viewFor } from '../../domain/drift.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

export const componentWatchersBody = z.strictObject({ fileIssues: z.boolean() });
export const workItemResyncBody = z.strictObject({});

export const COMPONENT_WATCHER_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/component-watchers', tag: 'State', summary: 'Component watchers', description: 'Issue #1077: whether a drift files a drift issue (`settings.fileIssues`, default false), and each component watcher — `name`, the `component` it checks against which source of `truth`, `intervalSeconds`, its last check (`checkedAt`, `error` when it failed, `issueError` when its drift issue could not be written) and the drift it found now: per `kind`, how many `items` and each (`list`: its `key`, what the component `says` and what its source of `truth` says, `since` when), `since` when, and its drift `issue`. An instance watcher (`instance: true`, the stack\'s) is listed only for the hopper\'s admin. Not cached.', returns: '`ComponentWatchersView`' },
  { method: 'post', path: '/ui/api/component-watchers', tag: 'State', summary: 'Change whether drift files an issue', description: 'Issue #1077: `fileIssues`. On, each kind of drift is one drift issue on the hopper\'s own repository, filed and updated with your own GitHub connection. Saved for the user (`component_watchers.settings_changed`); applies at the next check. The same value changes nothing.', role: 'admin', body: componentWatchersBody, returns: '`ComponentWatchersView`', errors: [400] },
  { method: 'post', path: '/ui/api/work-items/resync', tag: 'Jobs', summary: 'Read the work-item ledger on GitHub again', description: 'Issue #3406: the ledger\'s fallback read\'s first read, now, as at a start: every item no job or person acts on and not done (and the done ones of the last week whose issue the ledger holds open) has its issue read on GitHub, and every item the ledger-vs-GitHub watcher reads, not in PR open, its pull request, with your own GitHub connection. A close or reopen of an issue (`work_item.issue_closed`, `work_item.issue_reopened`) and a pull request state the ledger holds wrong (`work_item.pull_request_read`) are recorded: GitHub wins. A read under way is waited for first. Then the ledger-vs-GitHub watcher checks, so its drift is GitHub\'s state now. `recorded`: how many events the read recorded; `watcher`: the ledger-vs-GitHub watcher after its check (`error` when it failed, for example with no GitHub connection). `hopper red resync` does the same.', role: 'operator', body: workItemResyncBody, returns: '`{ recorded: number, watcher?: ComponentWatcherView }`', errors: [400] },
];

export function componentWatcherReadRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts; instanceAdmin: InstanceAdmin }): void {
  app.get('/api/component-watchers', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const s = signedInOf(req);
    return viewFor(o.tenant(req).githubProxy.componentWatchers.view(), !s || o.instanceAdmin(s));
  });
}

export function registerComponentWatcherRoutes(app: FastifyInstance, o: { admin: Guard; operator: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.post('/ui/api/work-items/resync', o.operator, async (req) => {
    parseWith(workItemResyncBody, req.body ?? {});
    const { ledgerFallbackRead, componentWatchers } = o.tenant(req).githubProxy;
    const recorded = await ledgerFallbackRead.resync();
    await componentWatchers.check(LEDGER_GITHUB);
    return { recorded, watcher: componentWatchers.view().watchers.find((w) => w.name === LEDGER_GITHUB) };
  });
  app.post('/ui/api/component-watchers', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the component watchers');
    const b = parseWith(componentWatchersBody, req.body);
    return o.tenant(req).githubProxy.componentWatchers.change(b, personOf(s));
  });
}
