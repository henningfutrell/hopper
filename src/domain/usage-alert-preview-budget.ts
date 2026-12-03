// The "would have fired" preview of a budget rule (issue #3023, part 32, design.md "Usage alerts"): the rule replayed at
// each time a job made a model call in the range, as at a checkpoint of that job, with `budgetCrossings` and the plan of
// the live rule. The caps are the caps as they are now (no earlier caps are kept), as a drift rule's routing policy is.
// The spend comes from the usage events, each call on its own UTC day and month: the job's from its first call (with what
// it spent before the calls read), the day's and each repository's day, and — only while a month cap is on, as the live
// rule reads the month — the month's, each repository's month and each project's month. A person's go-on past a job's
// budget is not replayed: the events do not say when it was. An account day budget is not replayed: it is read from a usage
// source's state now. Counts only. Pure.
import type { MonthSpend, TokenBudgetSettings, TokenSpend } from './token-budget.ts';
import { replayer, type RulePreview } from './usage-alert-preview.ts';
import type { ReplayCall } from './usage-events.ts';
import { budgetCrossings, type BudgetAlertRule } from './usage-alerts.ts';

/** What a budget rule's replay reads besides the calls. */
export interface BudgetReplay {
  repoOf: (jobId: string) => string | undefined;
  /** A job's project (issue #3022 part 14), when a project month cap is on. */
  projectOf?: (jobId: string) => string | undefined;
  /** A job's own caps now; undefined for a job that is gone, which has no job budget. */
  capsOf: (jobId: string) => TokenBudgetSettings | undefined;
  /** The user's caps now. */
  caps: TokenBudgetSettings;
  /** What a job spent before the first call read. */
  before: (jobId: string) => TokenSpend;
  /** A month cap is on: the replay looks at the months. */
  month: boolean;
}

const ZERO = (): TokenSpend => ({ tokens: 0, costUsd: 0 });
const add = (into: TokenSpend, c: ReplayCall): void => { into.tokens += c.tokens; into.costUsd += c.costUsd; };
const of = (m: Map<string, TokenSpend>, k: string): TokenSpend => { let s = m.get(k); if (!s) m.set(k, (s = ZERO())); return s; };
const record = (m: Map<string, TokenSpend>): Record<string, TokenSpend> => Object.fromEntries(m);

/** `calls`: every job's, from before the range's first day (or month, with `month`), in any order. */
export function previewBudget(rule: BudgetAlertRule, calls: readonly ReplayCall[], r: BudgetReplay, range: { from: string; to: string }): RulePreview {
  const from = Date.parse(range.from), to = Date.parse(range.to), out = replayer(rule);
  const ordered = [...calls].sort((x, y) => x.at.localeCompare(y.at) || x.jobId.localeCompare(y.jobId) || x.id.localeCompare(y.id));
  const jobs = new Map<string, TokenSpend>();
  let day = '', dayTotal = ZERO(), dayRepos = new Map<string, TokenSpend>();
  let month = '', monthTotal = ZERO(), monthRepos = new Map<string, TokenSpend>(), monthProjects = new Map<string, TokenSpend>();
  for (let i = 0; i < ordered.length;) {
    // Every call of one time counts before any checkpoint at it.
    const at = ordered[i]!.at, stepped: string[] = [];
    for (; i < ordered.length && ordered[i]!.at === at; i++) {
      const c = ordered[i]!, repo = r.repoOf(c.jobId);
      if (at.slice(0, 10) !== day) { day = at.slice(0, 10); dayTotal = ZERO(); dayRepos = new Map(); }
      if (at.slice(0, 7) !== month) { month = at.slice(0, 7); monthTotal = ZERO(); monthRepos = new Map(); monthProjects = new Map(); }
      if (!jobs.has(c.jobId)) jobs.set(c.jobId, { ...r.before(c.jobId) });
      add(jobs.get(c.jobId)!, c);
      add(dayTotal, c);
      add(monthTotal, c);
      if (repo !== undefined) { add(of(dayRepos, repo), c); add(of(monthRepos, repo), c); }
      const project = r.projectOf?.(c.jobId);
      if (project !== undefined) add(of(monthProjects, project), c);
      if (!stepped.includes(c.jobId)) stepped.push(c.jobId);
    }
    const t = Date.parse(at);
    if (!(t > from && t <= to)) continue;
    const m: MonthSpend = { month, total: { ...monthTotal }, repos: record(monthRepos), projects: record(monthProjects) };
    for (const jobId of stepped) {
      const caps = r.capsOf(jobId), repo = r.repoOf(jobId), project = r.projectOf?.(jobId);
      const job = caps ? { id: jobId, repo, project, spend: { ...jobs.get(jobId)! }, caps } : undefined;
      const e = budgetCrossings(rule, { ...(job ? { job } : {}), day: { day, total: { ...dayTotal }, repos: record(dayRepos) }, ...(r.month ? { month: m } : {}), caps: r.caps });
      out.step(at, e);
    }
  }
  return out.result();
}
