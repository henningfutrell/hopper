// The spend by caller and class of a user's store (issue #3321, src/domain/call-spend.ts): which jobs are helper runs, and
// of which helper, and the supporting agent-call records as rows beside the token ledger's. The token ledger's, the
// financials' and the usage events' reads use it, so all three name callers the same way. Read only.
import { CONDUCTOR_TURN_CALLER, helperCallerOf, supportingRows, type JobCallSpend, type SupportingCallLine } from '../domain/call-spend.ts';
import type { UserStore } from '../domain/ports.ts';
import { sumTokenUse, type TokenLedgerEntry } from '../domain/token-usage.ts';
import type { Pricing } from '../domain/price-book.ts';
import type { Job } from '../domain/types.ts';

/**
 * The caller of a helper run's job, else undefined. A conductor turn's names its conductor, as its record says (one read for
 * each such job); a watcher run's needs no read.
 */
export function helperCallers(store: Pick<UserStore, 'agentCalls'>): (job: Pick<Job, 'id' | 'source'>) => string | undefined {
  return (job) => {
    const helper = helperCallerOf(job);
    if (helper !== CONDUCTOR_TURN_CALLER) return helper;
    return helperCallerOf(job, store.agentCalls.spend({ jobIds: [job.id] }).find((r) => r.subsystem.startsWith(`${CONDUCTOR_TURN_CALLER}:`))?.subsystem);
  };
}

/** The supporting records as rows (`supportingRows`): of the range from `since` to `before`, or of the jobs `jobIds` names. */
export function supportingRowsOf(store: Pick<UserStore, 'agentCalls'>, q: { since?: string; before?: string; jobIds?: readonly string[] }): TokenLedgerEntry[] {
  return supportingRows(store.agentCalls.spend(q));
}

/** A job's spend apart and together (`JobCallSpend`), from its ledger rows and the supporting records that name it. */
export function jobCallSpend(store: Pick<UserStore, 'agentCalls'>, job: Pick<Job, 'id' | 'source'>, ledger: readonly TokenLedgerEntry[], pricing: Pricing): JobCallSpend {
  const rows = supportingRowsOf(store, { jobIds: [job.id] }), helper = helperCallers(store)(job);
  const calls = rows.map((e): SupportingCallLine => {
    const t = sumTokenUse([e], pricing);
    return {
      id: e.call!.id, caller: e.call!.caller, model: e.model, at: e.readAt, tokens: t.input + t.output + t.cacheRead + t.cacheWrite,
      ...(e.call!.unknown ? { unknown: true as const } : t.costKnown ? { costUsd: t.costUsd } : {}),
    };
  }).reverse();
  return { own: sumTokenUse(ledger, pricing), supporting: { ...sumTokenUse(rows, pricing), calls }, together: sumTokenUse([...ledger, ...rows], pricing), ...(helper ? { helper } : {}) };
}
