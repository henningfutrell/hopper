// The rogue prompt rule (issue #3023, part 7, design.md "Usage alerts"): a usage alert rule that looks at the model calls of
// one job in a window — the `windowMinutes` that end at the job's last model call, as the runaway rule's — and reads only
// their token counts, never the text of a prompt (the metadata checks; the content checks are a later part, opt-in). Its
// `check`: `bloat`, the window's fresh input (input and cache writes: what the model read that was not cached) is `limit`
// times its output or more, and `minimum` tokens at least (prompt bloat); `growth`, the context of each call (input, cache
// reads and cache writes) grew at each of the job's last calls, `limit` of them in a row with no compaction, to `minimum`
// tokens at least. One alert per job and check; it clears when the window no longer holds it. Pure.
import type { UsageEvent } from './usage-events.ts';
import type { RuleEvaluation, UsageAlertRuleBase } from './usage-alerts.ts';

export const PROMPT_CHECKS = ['bloat', 'growth'] as const;
export type PromptCheck = (typeof PROMPT_CHECKS)[number];

/** The most calls in a row a growth limit names: a window is read with at most that many calls. */
export const PROMPT_GROWTH_MAX = 500;

/**
 * A rogue prompt rule: its check over the `windowMinutes` that end at a job's last model call. `limit`: the ratio of fresh
 * input to output (more than 1) for `bloat`, the calls in a row (a whole number, 2 to 500) for `growth`. `minimum`: tokens
 * — the window's fresh input for `bloat`, the last call's context for `growth` — under which the rule does not cross.
 */
export interface PromptAlertRule extends UsageAlertRuleBase { kind: 'prompt'; check: PromptCheck; windowMinutes: number; limit: number; minimum: number }

/** What a problem with a rogue prompt rule is, or undefined. */
export function promptRuleProblem(r: PromptAlertRule): string | undefined {
  if (!Number.isInteger(r.windowMinutes) || r.windowMinutes < 1 || r.windowMinutes > 1440) return `rule ${r.id}: the window is a whole number of minutes from 1 to 1440`;
  if (r.check === 'bloat' && !(r.limit > 1)) return `rule ${r.id}: a bloat limit is a ratio of more than 1`;
  if (r.check === 'growth' && (!Number.isInteger(r.limit) || r.limit < 2 || r.limit > PROMPT_GROWTH_MAX)) return `rule ${r.id}: a growth limit is a whole number of calls from 2 to ${PROMPT_GROWTH_MAX}`;
  if (!Number.isInteger(r.minimum) || r.minimum < 0) return `rule ${r.id}: the minimum is a whole number of tokens, 0 or more`;
  return undefined;
}

/** What the rule reads of a model call: its counts and when it was. */
export type PromptCall = Pick<UsageEvent, 'id' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'at' | 'readAt'>;

/** What a rogue prompt rule is given: the job, and its window's calls. */
export interface PromptInput { job: { id: string; repo?: string | undefined }; calls: readonly PromptCall[] }

const fresh = (c: PromptCall): number => c.input + c.cacheWrite;
const context = (c: PromptCall): number => c.input + c.cacheRead + c.cacheWrite;
const tokens = (n: number): string => Math.round(n).toLocaleString('en-US');
const timeOf = (c: PromptCall): number => Date.parse(c.at ?? c.readAt);

/** The calls in the order they were made: by time, then id. */
const inOrder = (calls: readonly PromptCall[]): PromptCall[] => [...calls].sort((a, b) => timeOf(a) - timeOf(b) || a.id.localeCompare(b.id));

/** How many of the last calls in a row each had a larger context than the one before; 1 for one call, 0 for none. */
export function growthRun(calls: readonly PromptCall[]): number {
  if (calls.length === 0) return 0;
  let n = 1;
  for (let i = calls.length - 1; i > 0 && context(calls[i]!) > context(calls[i - 1]!); i--) n++;
  return n;
}

/** What crossed, or undefined: `used` and the words. */
function crossed(rule: PromptAlertRule, calls: readonly PromptCall[]): { used: number; text: string } | undefined {
  if (rule.check === 'bloat') {
    const input = calls.reduce((s, c) => s + fresh(c), 0), output = calls.reduce((s, c) => s + c.output, 0);
    const ratio = Math.round((input / Math.max(output, 1)) * 10) / 10;
    if (input < rule.minimum || ratio < rule.limit) return undefined;
    return { used: ratio, text: `The job's prompts read ${ratio} times the tokens its answers wrote: ${tokens(input)} fresh input tokens against ${tokens(output)} output tokens in ${rule.windowMinutes} minutes.` };
  }
  const ordered = inOrder(calls), run = growthRun(ordered), last = ordered.at(-1);
  if (!last || run < rule.limit || context(last) < rule.minimum) return undefined;
  return { used: run, text: `The job's context grew at each of its last ${run} model calls with no compaction, to ${tokens(context(last))} tokens, in ${rule.windowMinutes} minutes.` };
}

/** The base the rule looks at for a job in its scope, and its crossing: one per job and check. */
export function promptCrossings(rule: PromptAlertRule, input: PromptInput): RuleEvaluation {
  const { job } = input;
  if (rule.scope.kind === 'repo' && job.repo !== rule.scope.repo) return { bases: [], crossings: [] };
  const base = `${rule.id}|${rule.check}|job:${job.id}`;
  const c = crossed(rule, input.calls);
  if (!c) return { bases: [base], crossings: [] };
  return {
    bases: [base],
    crossings: [{
      rule: rule.id, kind: 'prompt', severity: rule.severity, check: rule.check, windowMinutes: rule.windowMinutes, subject: `job:${job.id}`, jobId: job.id,
      ...(job.repo ? { repo: job.repo } : {}), period: '', threshold: rule.limit, used: c.used, cap: rule.limit, unit: rule.check === 'bloat' ? 'ratio' : 'calls',
      base, key: base, text: c.text,
    }],
  };
}
