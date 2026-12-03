// Usage attribution (issue #3021 part 2, design.md "Usage attribution"): whose work and which project a job's spend
// belongs to, and its tags. A **project** is a named set of repositories (globs), labels or job sources, kept in the
// user's settings, with an optional owner and default tags. A job's project: a `project:<name>` label on its item first
// (when labels count), then the first project whose repositories, labels or job sources match the job, then its
// repository, which is its own project; work with none of them is **unattributed**, a group of its own, never dropped.
// **Tags** are a few short, stable labels with fixed keys (`team`, `feature`, `environment`, `cost_center`, `product`):
// the project's defaults, then the item's `<key>:<value>` labels. The **user** is the hopper user who owns the job. The
// ledger reads attribution from the job and the current settings, so a project saved later also groups earlier spend. Pure.
import { z } from 'zod';
import { glob } from './glob.ts';

export const TAG_KEYS = ['team', 'feature', 'environment', 'cost_center', 'product'] as const;
export type TagKey = (typeof TAG_KEYS)[number];
export type UsageTags = Partial<Record<TagKey, string>>;

/** One project: it matches a job when any of its repositories (globs), labels or job sources does. */
export interface UsageProject { name: string; repos?: string[]; labels?: string[]; sources?: string[]; owner?: string; tags?: UsageTags }

/** A user's attribution settings: the projects, in order (the first match wins), and whether item labels count. */
export interface UsageAttributionSettings { projects: UsageProject[]; labels: boolean }

export const DEFAULT_USAGE_ATTRIBUTION: UsageAttributionSettings = { projects: [], labels: true };

/** One project the ledger attributes spend to, or one the settings name: its tokens and jobs in the last 90 days. */
export interface AttributedProject { key: string; jobs: number; tokens: number; configured: boolean }

/** `GET /api/usage/attribution`. */
export interface UsageAttributionView { settings: UsageAttributionSettings; projects: AttributedProject[] }

/** The group of work no user, project or tag names. */
export const UNATTRIBUTED = '(unattributed)';

/** Where a job's project came from: a label, a project rule, its repository, or nothing. */
export type ProjectFrom = 'label' | 'rule' | 'repo' | 'none';

/** A job's attribution. */
export interface UsageAttribution { user: string; project: string; projectFrom: ProjectFrom; tags: UsageTags }

/** What attribution reads of a job: its user, repository, the item's labels and its job source's name. */
export interface AttributedWork { user?: string | undefined; repo?: string | undefined; labels?: readonly string[] | undefined; source?: string | undefined }

const PROJECT_LABEL = /^project:(.+)$/i;
const TAG_LABEL = new RegExp(`^(${TAG_KEYS.join('|')}):(.+)$`, 'i');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function matches(p: UsageProject, w: AttributedWork): boolean {
  if (w.repo !== undefined && (p.repos ?? []).some((r) => glob(r, w.repo!))) return true;
  if ((p.labels ?? []).some((l) => (w.labels ?? []).some((x) => same(x, l)))) return true;
  return w.source !== undefined && (p.sources ?? []).some((s) => same(s, w.source!));
}

/** A job's user, project and tags under these settings. */
export function attributionOf(s: UsageAttributionSettings, w: AttributedWork): UsageAttribution {
  const labels = s.labels ? (w.labels ?? []) : [];
  const named = labels.map((l) => PROJECT_LABEL.exec(l.trim())?.[1]?.trim()).find((n): n is string => !!n);
  const ruled = named === undefined ? s.projects.find((p) => matches(p, w)) : undefined;
  const project = named !== undefined ? (s.projects.find((p) => same(p.name, named))?.name ?? named) : ruled?.name ?? w.repo ?? UNATTRIBUTED;
  const projectFrom: ProjectFrom = named !== undefined ? 'label' : ruled ? 'rule' : w.repo !== undefined ? 'repo' : 'none';
  const tags: UsageTags = { ...s.projects.find((p) => same(p.name, project))?.tags };
  for (const l of labels) {
    const m = TAG_LABEL.exec(l.trim());
    if (m?.[2]?.trim()) tags[m[1]!.toLowerCase() as TagKey] = m[2].trim();
  }
  return { user: w.user || UNATTRIBUTED, project, projectFrom, tags };
}

const text = z.string().trim().min(1).max(100);
const list = z.array(text).max(100).optional();

export const USAGE_PROJECT = z.strictObject({
  name: text.refine((n) => n !== UNATTRIBUTED, { message: `${UNATTRIBUTED} is reserved` }),
  repos: list, labels: list, sources: list, owner: text.optional(),
  tags: z.strictObject(Object.fromEntries(TAG_KEYS.map((k) => [k, text.optional()])) as Record<TagKey, z.ZodOptional<typeof text>>).optional(),
});

export const USAGE_ATTRIBUTION = z.strictObject({
  projects: z.array(USAGE_PROJECT).max(200).superRefine((projects, ctx) => {
    const seen = new Set<string>();
    for (const p of projects) {
      if (seen.has(p.name.toLowerCase())) ctx.addIssue({ code: 'custom', message: `project ${p.name} is named twice` });
      seen.add(p.name.toLowerCase());
    }
  }),
  labels: z.boolean(),
});

export const usageAttributionOf = (s: Partial<UsageAttributionSettings> | undefined): UsageAttributionSettings => ({ ...DEFAULT_USAGE_ATTRIBUTION, ...s });
