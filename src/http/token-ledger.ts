// The token ledger's reads (issue #2302, design.md "The token ledger"): GET /api/jobs/:id/tokens, one job's token use
// and estimated cost, and GET /api/usage/tokens, the request's user's ledger summed by job, issue, repository, machine,
// lane, account, model or day, with the top spenders; with their waste signals and tokens per merged pull request (part 4).
// Counts and metadata only: no text of a session. Read only.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DomainEvent } from '../domain/types.ts';
import { jobTokenView, sumTokenUse, TOKEN_GROUPS, tokenRollup, type JobTokenFacts, type JobTokenView, type TokenRollupRow, type TokenTotals } from '../domain/token-usage.ts';
import { perMergedPullRequest, tokenWaste, type PerMergedPullRequest, type TokenWaste, type TokenWasteLine } from '../domain/token-waste.ts';
import type { UserStore } from '../domain/ports.ts';
import { pricingOfStore } from '../engine/usage-pricing.ts';
import { HttpError, parseWith } from './errors.ts';
import type { Operation } from './openapi-operation.ts';
import type { TenantParts } from './tenants.ts';
import { USAGE_ALERT_OPERATIONS } from './ui/usage-alerts.ts'; import { USAGE_ALERT_POLICY_OPERATIONS } from './ui/usage-alert-policy.ts';
import { TOKEN_BUDGET_OPERATIONS } from './ui/token-budget.ts'; import { USAGE_EVENT_SETTINGS_OPERATIONS } from './ui/usage-event-settings.ts'; import { USAGE_EVENT_OPERATIONS } from './usage-events.ts'; import { USAGE_STATS_OPERATIONS } from './usage-stats.ts'; import { USAGE_METRICS_OPERATIONS } from './usage-metrics.ts'; import { MODEL_ROUTING_OPERATIONS } from './ui/model-routing.ts'; import { USAGE_PRICING_OPERATIONS } from './ui/usage-pricing.ts'; import { ownerOf, USAGE_ATTRIBUTION_OPERATIONS } from './ui/usage-attribution.ts'; import { USAGE_RECONCILIATION_OPERATIONS } from './usage-reconciliation.ts'; import { USAGE_VALUE_OPERATIONS } from './usage-value.ts';
import { TAG_KEYS } from '../domain/usage-attribution.ts';
import { attributionSettingsOf, jobAttribution } from '../engine/usage-attribution.ts';
import { callGroup } from '../domain/call-spend.ts';
import { helperCallers, jobCallSpend, supportingRowsOf } from '../engine/call-spend.ts';

/** How many jobs the top spenders list. */
const TOP = 10;
/** How many flagged jobs the waste list holds. */
const WASTE_TOP = 20;
/** The events that hold a job's pushes through the hopper. */
const PROXY_DONE = ['github_proxy.done', 'gitlab_proxy.done'] as const;
const isPush = (e: DomainEvent): boolean => (e.data as { op?: unknown }).op === 'git.push';

export const tokenLedgerQuery = z.object({
  by: z.enum(TOKEN_GROUPS).default('repo'),
  split: z.enum(TOKEN_GROUPS).optional(),
  job: z.string().min(1).optional(),
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(),
  since: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).optional(),
  tag: z.enum(TAG_KEYS).optional(),
}).refine((q) => q.tag !== undefined || (q.by !== 'tag' && q.split !== 'tag'), { message: 'name the tag key: tag=team, feature, environment, cost_center or product' });

export const TOKEN_LEDGER_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/jobs/:id/tokens', tag: 'Jobs', summary: 'A job\'s token use and estimated cost', description: 'What the job\'s agent spent (issue #2302, the token ledger), read from its agent session\'s log — the usage block of each assistant message — at each checkpoint and once more as each run ends, so a job that resumed on another machine keeps it. `total`: `turns` (assistant messages), `input`, `output`, `cacheRead`, `cacheWrite` (of which `cacheWrite1h` to the one-hour cache), `costUsd` (its list-price equivalent) and `costKnown` (false: a model in it has no price, and its share counts nothing); `cost` (issue #3021): `equivalentUsd` (at list price, always), `billedUsd` (the part on accounts whose billing mode bills tokens: `usage-based`, `api-key`; a `subscription` account is billed its seat fee, not its tokens), `costKnown` and `unpricedTokens` (the tokens of models with no price, counted as no cost). Each row is priced by the price book (`GET /api/usage/pricing`) at the price valid on the day of its session\'s last counted message. `models`: the same per model, the costliest first. `sessions`: its agent sessions read; `machines` and `accounts`: where they were read last and who its Claude was signed in as; `billingModes`: how those accounts are billed; `first` and `last`: its first and last counted message. Counts only: never the text of a session. A job of an executor that keeps no agent session has none (`sessions` 0). `total.failedTests`: the local test runs its agent started that failed (absent: none). `waste`: its waste signals (`kind` `no_progress`: many turns with no commit and no push; `failing_tests`: repeated failing test runs; `resume_loop`: started again and again; `cache_churn`: much written to the cache, little read back; each with `why`). Signals only: nothing is paused for one. `attribution` (issue #3021 part 2, `GET /api/usage/attribution`): its `user` (the hopper user who owns it), `project`, `projectFrom` (`label`, `rule`, `repo` or `none`) and `tags`; what it does not name is `(unattributed)`. `calls` (issue #3321): `own` (its ledger rows), `supporting` (the supporting calls made for it, summed, with `calls`, each `{ id, caller, model, at, tokens, costUsd?, unknown? }`, newest first; `unknown`: its provider reported no use) and `together` (both); `helper`: its helper\'s caller when the job is a helper run. 404: no such job.', returns: '`JobTokenView`', errors: [404] },
  { method: 'get', path: '/api/usage/tokens', tag: 'Machines and usage', summary: 'The token ledger: token use and cost by job, repository, machine, lane, account, model, day, harness, provider, billing mode, user, project, tag, caller or class', description: 'The request\'s user\'s token ledger (issue #2302) summed per group, the costliest first. `by`: `job`, `issue` (`owner/name#N`), `repo`, `machine`, `lane`, `account` (who the machine\'s Claude was signed in as), `model`, `day` (the UTC day of a session\'s last counted message), `harness` (the job\'s executor), `provider` (the model\'s, as its price names it) `billing_mode` (the account\'s: `subscription`, `usage-based`, `api-key`), `user` (the hopper user who owns the job), `project` or `tag` (the values of the tag key `tag` names: `team`, `feature`, `environment`, `cost_center`, `product`; needed with `by=tag` or `split=tag`) — the job\'s attribution, issue #3021 part 2, `GET /api/usage/attribution`; work it does not name is the group `(unattributed)`, never dropped —, `caller` (issue #3321: the part of the hopper that made the call — `job` for a job\'s agent, a helper run\'s helper such as `room-watcher` or `conductor:<id>`, a supporting call\'s own caller such as `questions:<level>`, `jev:<point>` or `plugin:<id>`) or `class` (`job` or `supporting`; a helper run\'s job is `supporting`); default `repo`. By `caller` or `class` (as `by` or `split`), each ended supporting agent-call record outside the ledger is a row too — its tokens priced by the price book, its reported cost where they cannot be; a record with no use counts in `unknownCalls`, never as zero —; `total` is then the ledger\'s plus them, `ledgerTotal` the ledger\'s alone (what every other group sums to) and `supportingCalls` theirs; a job\'s run record, a model proxy call and a helper run\'s own record are left out, as the ledger counts them. Every row, its `total` and each group carry `cost`, as on `GET /api/jobs/:id/tokens`: the groups of any `by` sum to the same total. A group the ledger cannot name is `(none)`. `split` (one of the same groups): each group also has `parts`, its rows summed per that second group, which sum to it — `by=day&split=repo` or `split=account` is the Dashboard\'s tokens over time, stacked. Filters: `job` (one job\'s id), `repo` (`owner/name`), `since` (a date or a time: sessions whose last counted message is at or after it). `total`: every row the filters keep; each group\'s `jobs`: how many jobs it holds. `top`: the jobs that cost most, at most ten, with their title and repository. `waste`: the jobs with a waste signal, the costliest first, at most twenty, each with its `signals` (as on `GET /api/jobs/:id/tokens`). `perMerged`: the efficiency number — `pullRequests` merged in the range (from `since`, else from the ledger\'s first message; of the `job` or `repo` filter), and every token and the estimated cost divided by them (`tokens`, `costUsd`; absent when none was merged). Counts only. 400: a bad query.', query: tokenLedgerQuery, returns: '`TokenLedgerRollup` `{ by, total, ledgerTotal?, supportingCalls?, groups: TokenRollupRow[] (with `parts` when split), top: (TokenTotals & { jobId, title?, repo? })[], waste: TokenWasteLine[], perMerged: { pullRequests, tokens?, costUsd? } }`', errors: [400] },
  ...TOKEN_BUDGET_OPERATIONS, ...USAGE_ALERT_OPERATIONS, ...USAGE_ALERT_POLICY_OPERATIONS, ...MODEL_ROUTING_OPERATIONS, ...USAGE_EVENT_OPERATIONS, ...USAGE_STATS_OPERATIONS, ...USAGE_METRICS_OPERATIONS, ...USAGE_EVENT_SETTINGS_OPERATIONS, ...USAGE_PRICING_OPERATIONS, ...USAGE_ATTRIBUTION_OPERATIONS, ...USAGE_RECONCILIATION_OPERATIONS, ...USAGE_VALUE_OPERATIONS,
];

export interface TokenLedgerRollup {
  by: string; total: TokenTotals; groups: TokenRollupRow[];
  /** By caller or class (issue #3321): the ledger's rows alone, what every other group sums to, and the supporting calls outside it that `total` adds. */
  ledgerTotal?: TokenTotals; supportingCalls?: TokenTotals; top: (TokenTotals & { jobId: string; title?: string; repo?: string })[];
  waste: TokenWasteLine[]; perMerged: PerMergedPullRequest;
}

/** A job's waste signals from its totals: its pushes (from `pushes`, the job's own when absent), last checkpoint's commits and claims. */
function wasteOf(store: UserStore, jobId: string, t: TokenTotals, pushes?: number): TokenWaste[] {
  const job = store.jobs.get(jobId);
  if (!job) return [];
  const pushed = pushes ?? store.events.recent(1000, [...PROXY_DONE], jobId).filter(isPush).length;
  return tokenWaste(t, { pushes: pushed, commits: job.checkpoint?.commits.length ?? 0, attempts: job.attempts });
}

export function tokenLedgerRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/jobs/:id/tokens', async (req): Promise<JobTokenView> => {
    const { id } = parseWith(z.object({ id: z.string() }), req.params);
    const { store } = o.tenant(req);
    if (!store.jobs.get(id)) throw new HttpError(404, `job ${id} not found`);
    const ledger = store.tokenLedger.list({ jobId: id }), pricing = pricingOfStore(store), view = jobTokenView(id, ledger, pricing);
    return { ...view, waste: view.sessions > 0 ? wasteOf(store, id, view.total) : [], attribution: jobAttribution(attributionSettingsOf(store), store.jobs.get(id)!, ownerOf(req)), calls: jobCallSpend(store, store.jobs.get(id)!, ledger, pricing) };
  });

  app.get('/api/usage/tokens', async (req): Promise<TokenLedgerRollup> => {
    const q = parseWith(tokenLedgerQuery, req.query);
    const { store } = o.tenant(req);
    const pricing = pricingOfStore(store), attribution = attributionSettingsOf(store), owner = ownerOf(req), helperOf = helperCallers(store);
    const facts = new Map<string, (JobTokenFacts & { title?: string }) | undefined>();
    const factsOf = (jobId: string) => {
      if (!facts.has(jobId)) {
        const job = store.jobs.get(jobId), s = job?.source;
        const a = job && jobAttribution(attribution, job, owner);
        facts.set(jobId, job && a ? { repo: s?.repo, issue: s?.repo && s.number !== undefined ? `${s.repo}#${s.number}` : undefined, title: s?.title, harness: job.spec.executor, user: a.user, project: a.project, tags: a.tags, helper: helperOf(job) } : undefined);
      }
      return facts.get(jobId);
    };
    const since = q.since && q.since.length === 10 ? `${q.since}T00:00:00.000Z` : q.since;
    const entries = store.tokenLedger.list({ ...(q.job ? { jobId: q.job } : {}), ...(since && !q.job ? { since } : {}) })
      .filter((e) => (!since || (e.last ?? e.readAt) >= since) && (!q.repo || factsOf(e.jobId)?.repo === q.repo));
    // Issue #3321: by caller or class, the supporting calls outside the ledger are rows too, of the same filters.
    const calls = callGroup(q.by) || callGroup(q.split)
      ? supportingRowsOf(store, q.job ? { jobIds: [q.job] } : since ? { since } : {}).filter((e) => !q.repo || (e.jobId !== '' && factsOf(e.jobId)?.repo === q.repo))
      : undefined;
    const top = tokenRollup(entries, 'job', factsOf, undefined, pricing).slice(0, TOP).map(({ key, jobs: _, ...t }) => {
      const f = factsOf(key);
      return { jobId: key, ...(f?.title ? { title: f.title } : {}), ...(f?.repo ? { repo: f.repo } : {}), ...t };
    });
    const total = sumTokenUse(entries, pricing);
    // The pushes are read from the first message of the range's jobs, so a push before `since` still counts as progress;
    // the merges over the range: the filter's, else the ledger's own, from its first message.
    const first = entries.reduce<string | undefined>((m, e) => { const at = e.first ?? e.readAt; return !m || at < m ? at : m; }, undefined);
    const pushes = new Map<string, number>();
    const merged = new Set<string>();
    if (first !== undefined) {
      for (const e of store.events.between([...PROXY_DONE], first)) if (e.jobId && isPush(e)) pushes.set(e.jobId, (pushes.get(e.jobId) ?? 0) + 1);
      for (const e of store.events.between(['job.pull_request_merged'], since ?? first)) {
        if (!e.jobId || (q.job && e.jobId !== q.job) || (q.repo && factsOf(e.jobId)?.repo !== q.repo)) continue;
        merged.add((e.data as { pullRequest: string }).pullRequest);
      }
    }
    const waste = tokenRollup(entries, 'job', factsOf, undefined, pricing).flatMap(({ key, jobs: _, ...t }) => {
      const signals = wasteOf(store, key, t, pushes.get(key) ?? 0);
      if (signals.length === 0) return [];
      const f = factsOf(key);
      return [{ jobId: key, ...(f?.title ? { title: f.title } : {}), ...(f?.repo ? { repo: f.repo } : {}), ...t, signals }];
    }).slice(0, WASTE_TOP);
    if (calls) {
      const all = [...entries, ...calls];
      return { by: q.by, total: sumTokenUse(all, pricing), ledgerTotal: total, supportingCalls: sumTokenUse(calls, pricing), groups: tokenRollup(all, q.by, factsOf, q.split, pricing, q.tag), top, waste, perMerged: perMergedPullRequest(total, merged.size) };
    }
    return { by: q.by, total, groups: tokenRollup(entries, q.by, factsOf, q.split, pricing, q.tag), top, waste, perMerged: perMergedPullRequest(total, merged.size) };
  });
}
