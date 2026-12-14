// Spend by caller and class (issue #3321, design.md "Spend by caller and class"): the token ledger's rows and the supporting
// agent-call records (issue #3317) read side by side. A ledger row is a job's own call (caller `job`, class `job`), unless its
// job is a helper run (a waiting room watcher run, a conductor turn, issue #3318): then it is its helper's supporting call.
// A supporting record outside the ledger — a question or review level, a TL;DR, a fence, triage, Jev, the gate router, a
// plugin's call — is a row of its own, its use as the record says; a record whose provider said no use (Jev) is unknown,
// never zero. A helper run's own record and every `job` record (a job's run, a model proxy call) are left out: the ledger
// counts their tokens already, so no call counts twice. Pure.
import type { AgentCallClass, AgentCallUse } from './agent-calls.ts';
import { CONDUCTOR_TURN_LABEL } from './conductors.ts';
import { WATCHER_RUN_LABEL } from './room-watcher-run.ts';
import type { TokenLedgerEntry, TokenTotals } from './token-usage.ts';
import type { Job } from './types.ts';

/** The caller of a job's own calls: its agent's. */
export const JOB_CALLER = 'job';
/** The caller of a waiting room watcher run (issue #3026). */
export const WATCHER_RUN_CALLER = 'room-watcher';
/** The caller of a conductor turn (issue #3177), without its conductor's id. */
export const CONDUCTOR_TURN_CALLER = 'conductor';

/** A subsystem whose runs are jobs: the ledger counts its spend by the run's job, never by its record. */
export const isHelperRunCaller = (subsystem: string): boolean => subsystem === WATCHER_RUN_CALLER || subsystem === CONDUCTOR_TURN_CALLER || subsystem.startsWith(`${CONDUCTOR_TURN_CALLER}:`);

/**
 * The caller of a helper run's job: the subsystem its record names (a conductor's `conductor:<id>`), else its helper's by its
 * label. Undefined: no helper run.
 */
export function helperCallerOf(job: Pick<Job, 'source'>, recorded?: string): string | undefined {
  const labels = job.source?.labels ?? [];
  if (labels.includes(WATCHER_RUN_LABEL)) return WATCHER_RUN_CALLER;
  if (labels.includes(CONDUCTOR_TURN_LABEL)) return recorded && isHelperRunCaller(recorded) ? recorded : CONDUCTOR_TURN_CALLER;
  return undefined;
}

/** A supporting record as the spend reads it: its id, caller, job, start, the model it named and its use. */
export interface SupportingSpend { id: string; subsystem: string; jobId?: string; startedAt: string; model?: string; use?: AgentCallUse }

/** A row's caller: a supporting call's own; a helper run's job's helper (`helperOf`); else `job`. */
export function callerOfRow(e: Pick<TokenLedgerEntry, 'jobId' | 'call'>, helperOf: (jobId: string) => string | undefined): string {
  return e.call?.caller ?? (e.jobId ? helperOf(e.jobId) : undefined) ?? JOB_CALLER;
}

/** A row's class: `supporting` for a supporting call and a helper run's job, else `job`. */
export function classOfRow(e: Pick<TokenLedgerEntry, 'jobId' | 'call'>, helperOf: (jobId: string) => string | undefined): AgentCallClass {
  return e.call || (e.jobId && helperOf(e.jobId)) ? 'supporting' : 'job';
}

/** A use with no tokens and no cost: the provider reported none. */
const noUse = (u: AgentCallUse | undefined): boolean => !u || (u.input + u.output + u.cacheRead + u.cacheWrite === 0 && u.costUsd === undefined);

/**
 * The supporting records as rows beside the ledger's: one row each, at its start, its model the one that served it (else
 * the one asked for), its tokens and its reported cost; `unknown` when it reported no use. A helper run's record is left out.
 */
export function supportingRows(records: readonly SupportingSpend[]): TokenLedgerEntry[] {
  return records.filter((r) => !isHelperRunCaller(r.subsystem)).map((r): TokenLedgerEntry => {
    const u = r.use, unknown = noUse(u);
    return {
      jobId: r.jobId ?? '', session: `call:${r.id}`, readAt: r.startedAt, first: r.startedAt, last: r.startedAt, model: r.model ?? '(none)', turns: unknown ? 0 : 1,
      input: u?.input ?? 0, output: u?.output ?? 0, cacheRead: u?.cacheRead ?? 0, cacheWrite: u?.cacheWrite ?? 0,
      call: { id: r.id, caller: r.subsystem, ...(u?.costUsd !== undefined ? { costUsd: u.costUsd } : {}), ...(unknown ? { unknown: true as const } : {}) },
    };
  });
}

/** Whether a group asks for the supporting records beside the ledger: `caller` and `class` do. */
export const callGroup = (g: string | undefined): boolean => g === 'caller' || g === 'class';

/** One supporting call made for a job, as its spend lists it: its record, caller, model, start, tokens and cost; `unknown`: its provider reported no use. */
export interface SupportingCallLine { id: string; caller: string; model: string; at: string; tokens: number; costUsd?: number; unknown?: true }

/**
 * A job's spend apart and together (issue #3321): `own`, its agent's calls (the ledger's rows; a helper run's job's are its
 * helper's, so `helper` names it); `supporting`, the supporting calls made for it, each listed, newest first; `together`, both.
 */
export interface JobCallSpend { own: TokenTotals; supporting: TokenTotals & { calls: SupportingCallLine[] }; together: TokenTotals; helper?: string }
