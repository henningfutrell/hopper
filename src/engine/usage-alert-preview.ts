// The "would have fired" preview (issue #3023, part 5, design.md "Usage alerts"): reads the usage events a set of rules
// needs over (`from`, `to`] — one sum by minute for each spike rule's scope, from its earliest baseline window; the model
// calls of every job for the runaway and rogue prompt rules (part 12), from their longest window before `from` — and
// replays each rule (`usage-alert-preview.ts`). Reads only: nothing is kept, raised or sent.
import { notPreviewed, previewedPrompt, previewPrompt, previewRunaway, previewSpike, type UsageAlertPreview } from '../domain/usage-alert-preview.ts';
import type { PromptAlertRule } from '../domain/usage-alert-prompt.ts';
import { usageGuardOf } from '../domain/routing-policy.ts';
import type { RunawayAlertRule } from '../domain/usage-alert-runaway.ts';
import type { SpikeAlertRule, SpikeTotals } from '../domain/usage-alert-spike.ts';
import type { UsageAlertRule } from '../domain/usage-alerts.ts';
import type { UserStore } from '../domain/ports.ts';
import { pushTimesOfJob } from './usage-alerts.ts';

/** The most model calls one preview reads for its runaway and rogue prompt rules. */
export const PREVIEW_CALLS_MAX = 200_000;

const before = (iso: string, minutes: number): string => new Date(Date.parse(iso) - minutes * 60_000).toISOString();

export function previewUsageAlerts(store: UserStore, rules: readonly UsageAlertRule[], range: { from: string; to: string }): UsageAlertPreview {
  return store.tx(() => {
    const repos = new Map<string, string | undefined>(), promptOn = new Set<string>();
    const repoOf = (jobId: string): string | undefined => repos.get(jobId);
    const learn = (ids: string[]): void => {
      const jobs = store.jobs.getMany(ids.filter((id) => !repos.has(id)));
      for (const [id, job] of jobs) {
        repos.set(id, job.source?.repo);
        if (usageGuardOf(job.spec.routingPolicy).promptRules) promptOn.add(id);
      }
    };
    const windowed = rules.filter((r): r is RunawayAlertRule | PromptAlertRule => r.kind === 'runaway' || previewedPrompt(r));
    const longest = Math.max(0, ...windowed.map((r) => r.windowMinutes));
    const calls = windowed.length === 0 ? [] : store.usageEvents.replayCalls(before(range.from, longest), range.to, PREVIEW_CALLS_MAX + 1);
    const truncated = calls.length > PREVIEW_CALLS_MAX;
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
    return {
      from: range.from, to: range.to, truncated,
      rules: rules.map((r) => (r.kind === 'spike' && r.per !== 'job' ? previewSpike(r, totalsOf(r), range) : r.kind === 'runaway' ? previewRunaway(r, calls, repoOf, range, r.metric === 'noPush' ? pushesOf : undefined)
        : previewedPrompt(r) ? previewPrompt(r, calls, repoOf, (id) => promptOn.has(id), range) : notPreviewed(r))),
    };
  });
}
