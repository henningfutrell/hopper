// Model routing's words and forms (issue #2848, part 2): the setting in Settings, an admin's, as a draft a person edits —
// on and off, escalation, the executors, each model choice's model and token budget, and the rules and the repositories'
// budgets as JSON —, what a save sends, and what is on in one sentence; a person's job budget on one job, its form and its
// line. Part 3: tuning from grades — on and off, the least graded jobs of each model, the margin. Pure.
import { tokenCount, tokensOf } from './token-ledger.ts';
import type { JobBudget, ModelBudget, ModelRoutingSettings, TokenTotals } from './wire.ts';

type Choice = 'cheap' | 'strong';

export interface ModelRoutingDraft {
  on: boolean; escalate: boolean; executors: string;
  cheapModel: string; cheapTokens: string;
  strongModel: string; strongTokens: string;
  rules: string; repos: string;
  tuneOn: boolean; tuneMinSamples: string; tuneMargin: string;
}

export const modelRoutingDraftOf = (s: ModelRoutingSettings): ModelRoutingDraft => ({
  on: s.on, escalate: s.escalate, executors: s.executors.join(', '),
  cheapModel: s.cheap.model, cheapTokens: String(s.cheap.jobTokens),
  strongModel: s.strong.model, strongTokens: String(s.strong.jobTokens),
  rules: JSON.stringify(s.rules, null, 2), repos: JSON.stringify(s.repos, null, 2),
  tuneOn: s.tune.on, tuneMinSamples: String(s.tune.minSamples), tuneMargin: String(s.tune.margin),
});

type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/** A token cap as a person typed it: empty is 0; a whole number. */
function capOf(text: string): Checked<number> {
  const n = Number(text.trim() || '0');
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return { ok: false, error: 'Tokens: a whole number from 0' };
  return { ok: true, value: n };
}

function jsonOf<T>(text: string, what: string, shape: (v: unknown) => boolean): Checked<T> {
  try {
    const v: unknown = JSON.parse(text);
    return shape(v) ? { ok: true, value: v as T } : { ok: false, error: `${what}: not the right shape` };
  } catch {
    return { ok: false, error: `${what}: not JSON` };
  }
}

/**
 * The change a save sends: the fields that differ, each whole (undefined: nothing to save), or why the draft is refused. The
 * daemon checks the rest (a model name, a rule's fields) and answers why it refuses.
 */
export function modelRoutingPatch(s: ModelRoutingSettings, d: ModelRoutingDraft): { ok: true; patch: Partial<ModelRoutingSettings> | undefined } | { ok: false; error: string } {
  const choice = (c: Choice): Checked<ModelRoutingSettings[Choice]> => {
    const tokens = capOf(d[`${c}Tokens`]);
    return tokens.ok ? { ok: true, value: { model: d[`${c}Model`].trim(), jobTokens: tokens.value } } : tokens;
  };
  const cheap = choice('cheap'), strong = choice('strong');
  if (!cheap.ok) return cheap;
  if (!strong.ok) return strong;
  const rules = jsonOf<ModelRoutingSettings['rules']>(d.rules, 'Rules', Array.isArray);
  if (!rules.ok) return rules;
  const repos = jsonOf<ModelRoutingSettings['repos']>(d.repos, 'Repository budgets', (v) => typeof v === 'object' && v !== null && !Array.isArray(v));
  if (!repos.ok) return repos;
  const minSamples = Number(d.tuneMinSamples.trim()), margin = Number(d.tuneMargin.trim() || '0');
  if (!Number.isInteger(minSamples) || minSamples < 1) return { ok: false, error: 'Grades: a whole number from 1' };
  if (!Number.isFinite(margin) || margin < 0 || margin > 100) return { ok: false, error: 'Margin: a number of points from 0 to 100' };
  const to: ModelRoutingSettings = {
    on: d.on, escalate: d.escalate, executors: d.executors.split(',').map((e) => e.trim()).filter((e) => e !== ''),
    cheap: cheap.value, strong: strong.value, rules: rules.value, repos: repos.value, tune: { on: d.tuneOn, minSamples, margin },
  };
  const keys = (Object.keys(to) as (keyof ModelRoutingSettings)[]).filter((k) => JSON.stringify(to[k]) !== JSON.stringify(s[k]));
  return { ok: true, patch: keys.length > 0 ? Object.fromEntries(keys.map((k) => [k, to[k]])) as Partial<ModelRoutingSettings> : undefined };
}

const budgetText = (b: ModelBudget): string => (b.jobTokens > 0 ? `${tokenCount(b.jobTokens)} tokens` : 'the token budget\'s job cap');

/** What is on, in one sentence. */
export function modelRoutingSummary(s: ModelRoutingSettings): string {
  if (!s.on) return 'Off: every job runs on the model its job source or its agent gives it.';
  const model = (c: Choice) => s[c].model || 'the agent\'s default';
  return `On for ${s.executors.join(', ') || 'no executor'}: simple work runs on ${model('cheap')} (budget: ${budgetText(s.cheap)}), other work on ${model('strong')} (budget: ${budgetText(s.strong)}). `
    + (s.escalate ? 'A cheap job that fails, stalls or reaches its budget escalates once to the strong model.' : 'No escalation.')
    + (s.tune.on ? ` Grade history tunes the choice: at least ${s.tune.minSamples} graded jobs of each model, a margin of ${s.tune.margin} points.` : '');
}

export interface JobBudgetDraft { jobTokens: string }

/** A job budget's change: the cap when it differs from what the job has (undefined: nothing to save), or why it is refused. */
export function jobBudgetPatch(own: JobBudget | undefined, d: JobBudgetDraft): { ok: true; patch: ModelBudget | undefined } | { ok: false; error: string } {
  const tokens = capOf(d.jobTokens);
  if (!tokens.ok) return tokens;
  return { ok: true, patch: tokens.value !== (own?.jobTokens ?? 0) ? { jobTokens: tokens.value } : undefined };
}

/** A job's own budget against its spend, as its job view says it; undefined: none set, or its cap 0. */
export function jobBudgetLine(own: JobBudget | undefined, spent: TokenTotals | undefined): string | undefined {
  if (!own || !(own.jobTokens > 0)) return undefined;
  return `Job budget: ${tokenCount(spent ? tokensOf(spent) : 0)} of ${tokenCount(own.jobTokens)} tokens spent${own.by ? `, set by ${own.by}` : ''}`;
}
