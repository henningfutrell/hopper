// A job's usage attribution (issue #3021 part 2, design.md "Usage attribution"): its user, project and tags under the
// user's attribution settings, read from the job's item — its repository, labels and job source.
import { attributionOf, usageAttributionOf, type UsageAttribution, type UsageAttributionSettings } from '../domain/usage-attribution.ts';
import type { UserStore } from '../domain/ports.ts';
import type { Job } from '../domain/types.ts';

/** The user's attribution settings. */
export const attributionSettingsOf = (store: Pick<UserStore, 'settings'>): UsageAttributionSettings => usageAttributionOf(store.settings.getUsageAttribution());

/** A job's attribution; `user`: the hopper user who owns it. */
export const jobAttribution = (s: UsageAttributionSettings, job: Pick<Job, 'source'>, user: string | undefined): UsageAttribution =>
  attributionOf(s, { user, repo: job.source?.repo, labels: job.source?.labels, source: job.source?.source });
