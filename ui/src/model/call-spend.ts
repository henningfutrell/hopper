// The spend by caller and class in words (issue #3321, design.md "Spend by caller and class"): job calls and supporting calls
// apart, each caller (the part of the hopper or the plugin that made the call), and a supporting call whose provider reported
// no use, which reads "unknown", never zero. Pure.
import { tokenCount, tokensOf, usd } from './token-ledger.ts';
import type { JobCallSpend, SupportingCallLine, TokenRollupRow, TokenTotals } from './wire.ts';

/** How a person reads each class. */
export const CLASS_NAMES: Record<string, string> = { job: 'Job calls', supporting: 'Supporting calls' };

/** A caller as a person reads it: `job` is the job agents; the others as the hopper names them (`questions:<level>`, `plugin:<id>`). */
export const callerName = (key: string): string => (key === 'job' ? 'Job agents' : key);

/** The calls of a total whose use is unknown, in words; empty when there are none. */
export const unknownNote = (t: Pick<TokenTotals, 'unknownCalls'>): string =>
  t.unknownCalls ? `${t.unknownCalls} call${t.unknownCalls === 1 ? '' : 's'} with unknown use` : '';

/** A total's cost and tokens in one line: "unknown" when it holds only calls whose use is unknown, never $0.00. */
export function spendLine(t: TokenTotals): string {
  const known = tokensOf(t) > 0 || t.costUsd > 0;
  const note = unknownNote(t);
  if (!known && note) return `unknown · ${note}`;
  return [`${usd(t)}`, `${tokenCount(tokensOf(t))} tokens`, ...(note ? [note] : [])].join(' · ');
}

/** One supporting call made for a job, in one line: its caller, model, cost and tokens, or "unknown". */
export const supportingCallLine = (c: SupportingCallLine): string =>
  `${callerName(c.caller)} · ${c.model} · ${c.unknown ? 'unknown' : `${c.costUsd === undefined ? '~' : `$${c.costUsd.toFixed(2)}`} · ${tokenCount(c.tokens)} tokens`}`;

/** A job's spend apart and together, as its job view says it. */
export function jobCallLines(c: JobCallSpend): { own: string; supporting: string; together: string } {
  return {
    own: `${c.helper ? `Its own run (supporting calls of ${callerName(c.helper)})` : 'Its own calls'}: ${spendLine(c.own)}`,
    supporting: `Supporting calls made for it: ${spendLine(c.supporting)}`,
    together: `Together: ${spendLine(c.together)}`,
  };
}

/** The share of a class row in the total, as a percentage, rounded. */
export const shareOf = (row: Pick<TokenRollupRow, 'costUsd'>, total: Pick<TokenTotals, 'costUsd'>): string =>
  total.costUsd > 0 ? `${Math.round((row.costUsd / total.costUsd) * 100)}%` : '0%';
