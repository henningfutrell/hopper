// The rogue prompt content checks (issue #3023, part 24, design.md "Usage alerts"): opt-in and off by default. A content rule
// is a usage alert rule that looks at the text of each prompt a job's harness exports to the usage receiver, in memory on
// the receiver, with one local pattern check (src/engine/usage-alert-content.ts): `secret`, a token or a key; `override`, a
// prompt that tells the agent to ignore its rules; `url`, a URL to a host other than its `allowedHosts` (or their
// subdomains). What it keeps is the rule, the job and the prompt's hash (`promptHashOf`), never the text. One alert per
// prompt hash and job. A job is told to export the text of its prompts only while a content rule is on
// (`contentChecksOn`); an admin turns one on, as the rules are an admin's to save. Pure.
import type { RuleEvaluation, UsageAlertFacts, UsageAlertRule, UsageAlertRuleBase } from './usage-alerts.ts';

export const CONTENT_CHECKS = ['secret', 'override', 'url'] as const;
export type ContentCheck = (typeof CONTENT_CHECKS)[number];

/** A content rule: its check, and for `url` the hosts whose URLs it allows. */
export interface ContentAlertRule extends UsageAlertRuleBase { kind: 'content'; check: ContentCheck; allowedHosts?: string[] }

export const CONTENT_ALLOWED_HOSTS_MAX = 50;
export const DEFAULT_ALLOWED_HOSTS = ['github.com', 'githubusercontent.com'];

const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** What a problem with a content rule is, or undefined. */
export function contentRuleProblem(r: ContentAlertRule): string | undefined {
  if (r.allowedHosts === undefined) return undefined;
  if (r.check !== 'url') return `rule ${r.id}: only a url check has allowed hosts`;
  if (r.allowedHosts.length > CONTENT_ALLOWED_HOSTS_MAX) return `rule ${r.id}: at most ${CONTENT_ALLOWED_HOSTS_MAX} allowed hosts`;
  const bad = r.allowedHosts.find((h) => !HOST.test(h));
  return bad === undefined ? undefined : `rule ${r.id}: the allowed host ${JSON.stringify(bad)} is not a host name in lower case, such as github.com`;
}

/** Whether a content rule is on: only then is a job told to export the text of its prompts, and only then is it read. */
export const contentChecksOn = (rules: readonly UsageAlertRule[]): boolean => rules.some((r) => r.kind === 'content' && r.on);

const WHAT: Record<ContentCheck, string> = {
  secret: 'holds a secret or a key',
  override: 'tells the agent to ignore its rules',
  url: 'has a URL to a host the rule does not allow',
};

/** The alerts a content rule's matches raise: one per prompt hash of the job. No text, only the hashes. */
export function contentCrossings(rule: ContentAlertRule, job: { id: string; repo?: string | undefined }, hashes: readonly string[]): RuleEvaluation {
  if (rule.scope.kind === 'repo' && job.repo !== rule.scope.repo) return { bases: [], crossings: [] };
  const crossings: UsageAlertFacts[] = [...new Set(hashes)].map((promptHash) => {
    const base = `${rule.id}|${rule.check}|job:${job.id}|${promptHash}`;
    return {
      rule: rule.id, kind: 'content', severity: rule.severity, check: rule.check, promptHash, subject: `job:${job.id}`, jobId: job.id, ...(job.repo ? { repo: job.repo } : {}),
      period: '', threshold: 1, used: 1, cap: 1, unit: 'prompts', base, key: base, text: `A prompt of the job ${WHAT[rule.check]} (prompt hash ${promptHash}).`,
    };
  });
  return { bases: crossings.map((c) => c.base), crossings };
}
