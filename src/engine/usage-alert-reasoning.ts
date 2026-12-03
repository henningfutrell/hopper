// The baselines of the rogue prompt rule (issue #3023 parts 16 and 17, design.md "Usage alerts"): the calls in the
// `baselineDays` before a job's window — of the jobs of the job's repository, every job's when it has none —, by one read of
// the usage events. `reasoning`: for the models of the window that used reasoning tokens, their calls; reads nothing when no
// call of the window used reasoning tokens. `size`: the count and the median context of the calls. `new` (part 18): the count,
// and which of the window's models and harnesses the calls used. The spike rule per job's usual minute (part 22): the count
// and the medians of the jobs' minutes with use.
import type { MinuteBaseline, SpikeAlertRule } from '../domain/usage-alert-spike.ts';
import { newcomers, reasoningModels, type PromptAlertRule, type PromptCall, type ReasoningBaseline, type SeenBaseline, type SizeBaseline } from '../domain/usage-alert-prompt.ts';
import type { UserStore } from '../domain/ports.ts';

/** The baseline's range for the rule — `since` up to `until`, the window's start — and the jobs it reads, all when undefined. */
function rangeOf(store: UserStore, rule: Pick<PromptAlertRule, 'windowMinutes' | 'baselineDays'>, repo: string | undefined, calls: readonly PromptCall[]): { since: string; until: string; jobIds?: string[] } {
  const last = Math.max(...calls.map((c) => Date.parse(c.at ?? c.readAt)));
  const start = last - rule.windowMinutes * 60_000, since = new Date(start - (rule.baselineDays ?? 0) * 86_400_000).toISOString(), until = new Date(start).toISOString();
  if (repo === undefined) return { since, until };
  const ids = store.usageEvents.jobIds(since), jobs = store.jobs.getMany(ids);
  return { since, until, jobIds: ids.filter((id) => jobs.get(id)?.source?.repo === repo) };
}

/** A model's baseline for the rule, for the job of `repo` whose window holds `calls`. */
export function reasoningBaselineOf(store: UserStore, rule: PromptAlertRule, repo: string | undefined, calls: readonly PromptCall[]): (model: string) => ReasoningBaseline | undefined {
  const models = reasoningModels(calls);
  if (models.length === 0) return () => undefined;
  const { since, until, jobIds } = rangeOf(store, rule, repo, calls);
  const counts = new Map(store.usageEvents.modelBaseline(models, since, until, jobIds).map(({ model, ...b }) => [model, b]));
  return (model) => counts.get(model);
}

/** The usual size for the rule, for the job of `repo` whose window holds `calls`; undefined with no call. */
export function sizeBaselineOf(store: UserStore, rule: PromptAlertRule, repo: string | undefined, calls: readonly PromptCall[]): SizeBaseline | undefined {
  if (calls.length === 0) return undefined;
  const { since, until, jobIds } = rangeOf(store, rule, repo, calls);
  return store.usageEvents.contextBaseline(since, until, jobIds);
}

/** What the baseline of a new rule saw, for the job of `repo` whose window holds `calls`; undefined with no call. */
export function seenBaselineOf(store: UserStore, rule: PromptAlertRule, repo: string | undefined, calls: readonly PromptCall[]): SeenBaseline | undefined {
  if (calls.length === 0) return undefined;
  const { since, until, jobIds } = rangeOf(store, rule, repo, calls), { models, harnesses } = newcomers(calls);
  const seen = store.usageEvents.seenBaseline(models, harnesses, since, until, jobIds);
  return { calls: seen.calls, models: new Set(seen.models), harnesses: new Set(seen.harnesses) };
}

/** Part 22: the usual minute for a spike rule per job, for the job of `repo` whose window holds `calls`; undefined with no call. */
export function minuteBaselineOf(store: UserStore, rule: SpikeAlertRule, repo: string | undefined, calls: readonly PromptCall[]): MinuteBaseline | undefined {
  if (calls.length === 0) return undefined;
  const { since, until, jobIds } = rangeOf(store, rule, repo, calls);
  return store.usageEvents.minuteBaseline(since, until, jobIds);
}
