// Routing policy budgets (issue #3020 part 5, design.md "Routing policy budgets"): a guardrail's day and month caps, in
// tokens or estimated cost, as **spend caps**. An org or user rule's cap counts all the user's jobs (`scope: user`); a
// project rule's counts the jobs of the repositories its `match.repo` names (`scope: project`). Every cap of every layer
// holds, so a lower layer only adds caps and narrows; an admin's override widens the org rule's own. A waiting job is held
// while a cap it is under is reached, as the token budget's day and month budgets hold it. Pure.
import { glob } from './glob.ts';
import type { DaySpend, MonthSpend, TokenSpend } from './token-budget.ts';

/** The guardrail fields of a spend cap; 0 or absent: none from this rule. */
export interface PeriodCaps { dayTokens?: number; dayCostUsd?: number; monthTokens?: number; monthCostUsd?: number }

/** One spend cap a rule set: whose spend it counts, over which UTC period, in which unit. `repo`: a project rule's glob. */
export interface SpendCap { layer: 'org' | 'project' | 'user'; rule: string; scope: 'user' | 'project'; repo?: string; period: 'day' | 'month'; unit: 'tokens' | 'USD'; limit: number }

const FIELDS = [['dayTokens', 'day', 'tokens'], ['dayCostUsd', 'day', 'USD'], ['monthTokens', 'month', 'tokens'], ['monthCostUsd', 'month', 'USD']] as const;

/** The caps a rule's guardrails set. A project rule's count the repositories of its match; the others, all the user's jobs. */
export function spendCapsOf(by: PeriodCaps, layer: SpendCap['layer'], rule: string, repo: string | undefined): SpendCap[] {
  return FIELDS.flatMap(([field, period, unit]) => {
    const limit = by[field] ?? 0;
    if (!(limit > 0)) return [];
    const scope = layer === 'project' && repo !== undefined ? { scope: 'project' as const, repo } : { scope: 'user' as const };
    return [{ layer, rule, ...scope, period, unit, limit }];
  });
}

const amount = (unit: SpendCap['unit'], n: number) => (unit === 'tokens' ? `${Math.round(n).toLocaleString('en-US')} tokens` : `$${n.toFixed(2)}`);
const whose = (c: SpendCap) => (c.scope === 'project' ? `the ${c.period} of ${c.repo}` : `the user's ${c.period}`);

/** A cap's words, as a decision's why says it. */
export const spendCapWhy = (c: SpendCap): string => `Guardrail ${c.layer}/${c.rule} caps ${whose(c)} at ${amount(c.unit, c.limit)}.`;

/** The spend a cap counts: the user's whole, or the sum of the repositories its glob matches. */
function counted(c: SpendCap, s: Omit<DaySpend, 'day'>): TokenSpend {
  if (c.scope === 'user') return s.total;
  return Object.entries(s.repos).filter(([r]) => glob(c.repo!, r)).reduce((a, [, x]) => ({ tokens: a.tokens + x.tokens, costUsd: a.costUsd + x.costUsd }), { tokens: 0, costUsd: 0 });
}

/**
 * Why a waiting job of `repo` is held by a spend cap, or undefined: it is not. A project cap covers only the jobs of the
 * repositories it matches. A period not read holds nothing. The words do not change with the spend, so a held job is
 * held once, not again at each Decision.
 */
export function spendCapHold(caps: readonly SpendCap[], repo: string | undefined, spend: { day?: DaySpend | undefined; month?: MonthSpend | undefined }): string | undefined {
  for (const c of caps) {
    if (c.scope === 'project' && (repo === undefined || !glob(c.repo!, repo))) continue;
    const s = c.period === 'day' ? spend.day : spend.month;
    if (!s) continue;
    const used = counted(c, s), n = c.unit === 'tokens' ? used.tokens : used.costUsd;
    if (n < c.limit) continue;
    const when = 'day' in s ? `on ${s.day}` : `in ${s.month}`;
    return `Held by the routing policy: guardrail ${c.layer}/${c.rule} caps ${whose(c)} at ${amount(c.unit, c.limit)}, and ${c.scope === 'project' ? 'their' : 'the'} jobs used it ${when} (UTC). `
      + `No job it covers starts until the next UTC ${c.period}, or until an admin raises the cap.`;
  }
  return undefined;
}
