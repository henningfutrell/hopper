// The "would have fired" preview (issue #3023, part 5, design.md "Usage alerts"): reads the usage events a set of rules
// needs over (`from`, `to`] — one sum by minute for each spike rule's scope, from its earliest baseline window; the model
// calls of every job for the runaway, rogue prompt (part 12) and drift (part 28) rules, from their longest window before
// `from`, with a rogue prompt rule's baseline days (part 30), and for a spike rule per job (part 31) with its baseline days — and replays each rule (`usage-alert-preview.ts`). A tier rule (part 29) reads each job's model route and the price book. A drift rule tests each job's models with its routing policy as
// it is now — the org's too when `c` gives it — and the price book (`driftTestsOf`). A budget rule (part 32) reads the model
// calls from the start of `from`'s UTC day, or month while a month cap is on, each job's spend before them, and the caps as
// they are now. Reads only: nothing is kept, raised or sent.
import { notPreviewed, previewDrift, previewedPrompt, previewJobSpike, previewPrompt, previewRunaway, previewSpike, type UsageAlertPreview } from '../domain/usage-alert-preview.ts';
import { tierOf, type PromptAlertRule, type PromptCall, type Tier } from '../domain/usage-alert-prompt.ts';
import { tierPricingOf } from './usage-pricing.ts';
import { previewBudget } from '../domain/usage-alert-preview-budget.ts';
import { monthBudgetOn, projectMonthBudgetOn, tokenBudgetOf, type TokenSpend } from '../domain/token-budget.ts';
import { capsOf } from './token-budget.ts';
import { projectOfJobs } from './usage-attribution.ts';
import { usageGuardOf } from '../domain/routing-policy.ts';
import type { DriftAlertRule } from '../domain/usage-alert-drift.ts';
import type { RunawayAlertRule } from '../domain/usage-alert-runaway.ts';
import type { SpikeAlertRule, SpikeTotals } from '../domain/usage-alert-spike.ts';
import type { BudgetAlertRule, UsageAlertRule } from '../domain/usage-alerts.ts';
import type { UserStore } from '../domain/ports.ts';
import { driftTestsOf, pushTimesOfJob, type AlertContext } from './usage-alerts.ts';
import type { DriftTests } from '../domain/usage-alert-drift.ts';
import type { Job } from '../domain/types.ts';

/** The most model calls one preview reads for its runaway and rogue prompt rules. */
export const PREVIEW_CALLS_MAX = 200_000;

const before = (iso: string, minutes: number): string => new Date(Date.parse(iso) - minutes * 60_000).toISOString();

/** `c`: the org's routing policy and the user's id, for the drift rules (part 28); with none, the user's policy alone, now. */
export function previewUsageAlerts(store: UserStore, rules: readonly UsageAlertRule[], range: { from: string; to: string }, c: Omit<AlertContext, 'store'> = { clock: { now: () => new Date() } }): UsageAlertPreview {
  return store.tx(() => {
    const repos = new Map<string, string | undefined>(), promptOn = new Set<string>(), jobs = new Map<string, Job>();
    const repoOf = (jobId: string): string | undefined => repos.get(jobId);
    const learn = (ids: string[]): void => {
      const found = store.jobs.getMany(ids.filter((id) => !repos.has(id)));
      for (const [id, job] of found) {
        jobs.set(id, job);
        repos.set(id, job.source?.repo);
        if (usageGuardOf(job.spec.routingPolicy).promptRules) promptOn.add(id);
      }
    };
    const windowed = rules.filter((r): r is RunawayAlertRule | PromptAlertRule | DriftAlertRule | SpikeAlertRule => r.kind === 'runaway' || r.kind === 'drift' || previewedPrompt(r) || (r.kind === 'spike' && r.per === 'job'));
    // Parts 30 and 31: a rogue prompt rule that reads a baseline, and a spike rule per job, read the calls of their `baselineDays` before their window too.
    const longest = Math.max(0, ...windowed.map((r) => r.windowMinutes + (r.kind === 'prompt' || r.kind === 'spike' ? (r.baselineDays ?? 0) * 1440 : 0)));
    const calls = windowed.length === 0 ? [] : store.usageEvents.replayCalls(before(range.from, longest), range.to, PREVIEW_CALLS_MAX + 1);
    let truncated = calls.length > PREVIEW_CALLS_MAX;
    if (truncated) calls.length = PREVIEW_CALLS_MAX;
    learn([...new Set(calls.map((c) => c.jobId))]);
    const minutes = new Map<string, ReadonlyMap<number, SpikeTotals>>();
    const totalsOf = (rule: SpikeAlertRule): ReadonlyMap<number, SpikeTotals> => {
      const since = before(range.from, rule.baselineDays * 1440 + rule.windowMinutes);
      const key = `${rule.scope.kind === 'repo' ? rule.scope.repo : ''}|${since}`;
      if (!minutes.has(key)) {
        let jobIds: string[] | undefined;
        if (rule.scope.kind === 'repo') {
          const ids = store.usageEvents.jobIds(since);
          learn(ids);
          jobIds = ids.filter((id) => repoOf(id) === (rule.scope as { repo: string }).repo);
        }
        minutes.set(key, new Map(store.usageEvents.minuteTotals(since, range.to, jobIds).map((m) => [m.minute, { tokens: m.tokens, costUsd: m.costUsd }])));
      }
      return minutes.get(key)!;
    };
    // Part 21: each job's push times, read once a rule of calls with no push asks for them.
    const pushes = new Map<string, readonly string[]>();
    const pushesOf = (jobId: string): readonly string[] => {
      if (!pushes.has(jobId)) pushes.set(jobId, pushTimesOfJob(store, jobId));
      return pushes.get(jobId)!;
    };
    // Part 28: each job's drift tests, made once; a job gone tests every model as allowed and priced.
    const testOf = driftTestsOf({ ...c, store }), tests = new Map<string, DriftTests>();
    const testsOf = (jobId: string): DriftTests => {
      const job = jobs.get(jobId);
      if (!job) return { allowed: () => true, priced: () => true };
      if (!tests.has(jobId)) tests.set(jobId, testOf(job));
      return tests.get(jobId)!;
    };
    // Part 29: a job's tier for a tier rule, by its model route, with the price book read once.
    let pricing: ReturnType<typeof tierPricingOf> | undefined;
    const tierOfJob = (jobId: string, window: readonly PromptCall[]): Tier | undefined => {
      const job = jobs.get(jobId);
      return job ? tierOf(job.spec.modelRoute, window, (pricing ??= tierPricingOf(store))) : undefined;
    };
    // Part 32: the budget rules' calls, read once from the start of the range's first UTC day (month, with a month cap on).
    let budget: ((r: BudgetAlertRule) => ReturnType<typeof previewBudget>) | undefined;
    const budgetOf = (rule: BudgetAlertRule): ReturnType<typeof previewBudget> => {
      if (!budget) {
        const caps = tokenBudgetOf(store.settings.getTokenBudget()), month = monthBudgetOn(caps);
        const since = `${range.from.slice(0, month ? 7 : 10)}${month ? '-01' : ''}T00:00:00.000Z`;
        const read = store.usageEvents.replayCalls(since, range.to, PREVIEW_CALLS_MAX + 1);
        if (read.length > PREVIEW_CALLS_MAX) { read.length = PREVIEW_CALLS_MAX; truncated = true; }
        const ids = [...new Set(read.map((c) => c.jobId))];
        learn(ids);
        const projectOf = projectOfJobs(store, projectMonthBudgetOn(caps), jobs);
        const own = new Map(ids.flatMap((id) => { const job = jobs.get(id); return job ? [[id, capsOf(store, job)] as const] : []; }));
        // What each job spent before `since`: one sum of its events.
        const upTo = new Date(Date.parse(since) - 1).toISOString(), spent = new Map<string, TokenSpend>();
        const before = (id: string): TokenSpend => {
          if (!spent.has(id)) spent.set(id, store.usageEvents.windowTotals([{ from: '1970-01-01T00:00:00.000Z', to: upTo }], [id])[0] ?? { tokens: 0, costUsd: 0 });
          return spent.get(id)!;
        };
        budget = (r) => previewBudget(r, read, { repoOf, ...(projectOf ? { projectOf } : {}), capsOf: (id) => own.get(id), caps, before, month }, range);
      }
      return budget(rule);
    };
    const previews = rules.map((r) => (r.kind === 'budget' ? budgetOf(r) : r.kind === 'spike' ? (r.per === 'job' ? previewJobSpike(r, calls, repoOf, range) : previewSpike(r, totalsOf(r), range)) : r.kind === 'runaway' ? previewRunaway(r, calls, repoOf, range, r.metric === 'noPush' ? pushesOf : undefined)
        : r.kind === 'drift' ? previewDrift(r, calls, repoOf, testsOf, range)
        : previewedPrompt(r) ? previewPrompt(r, calls, repoOf, (id) => promptOn.has(id), range, tierOfJob) : notPreviewed(r)));
    return { from: range.from, to: range.to, truncated, rules: previews };
  });
}
