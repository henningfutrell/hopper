// The reasoning baseline of a rogue prompt rule (issue #3023 part 16, design.md "Usage alerts"): for the models of a job's
// window that used reasoning tokens, their calls in the `baselineDays` before the window — of the jobs of the job's
// repository, every job's when it has none —, by one count of the usage events. Reads nothing when no call of the window
// used reasoning tokens.
import { reasoningModels, type PromptAlertRule, type PromptCall, type ReasoningBaseline } from '../domain/usage-alert-prompt.ts';
import type { UserStore } from '../domain/ports.ts';

/** A model's baseline for the rule, for the job of `repo` whose window holds `calls`. */
export function reasoningBaselineOf(store: UserStore, rule: PromptAlertRule, repo: string | undefined, calls: readonly PromptCall[]): (model: string) => ReasoningBaseline | undefined {
  const models = reasoningModels(calls);
  if (models.length === 0) return () => undefined;
  const last = Math.max(...calls.map((c) => Date.parse(c.at ?? c.readAt)));
  const start = last - rule.windowMinutes * 60_000, since = new Date(start - (rule.baselineDays ?? 0) * 86_400_000).toISOString();
  let jobIds: string[] | undefined;
  if (repo !== undefined) {
    const ids = store.usageEvents.jobIds(since), jobs = store.jobs.getMany(ids);
    jobIds = ids.filter((id) => jobs.get(id)?.source?.repo === repo);
  }
  const counts = new Map(store.usageEvents.modelBaseline(models, since, new Date(start).toISOString(), jobIds).map(({ model, ...b }) => [model, b]));
  return (model) => counts.get(model);
}
