// The red items read from a history (issue #3341, design.md "The health list"): the agent-call records, the waiting room
// watcher's runs, the landing batches and the self-update. Each history is a part's failures and the last time it worked:
// the failures after that time are red, grouped by their cause, one item with a count; the failures before it are one item
// cleared at that time. So an item clears itself once the part works again. Pure.
import { createHash } from 'node:crypto';
import type { AgentCallRecord } from '../domain/agent-calls.ts';
import { severityOf, type RedFix, type RedItem, type RedRelated, type RedSettings, type RedSource } from '../domain/red.ts';
import type { DomainEvent } from '../domain/types.ts';
import { normalise } from '../failures/signature.ts';

/** One failure of a part: when, the key of its cause (failures of one key are one item), what it says, and what it relates to. */
export interface RedFailure { at: string; key: string; cause: string; related: RedRelated }

/** How a part's items read: what failed, its fix, and whether a failure means the part is down (critical at once). */
export interface RedPart { source: RedSource; subsystem: string; what: string; fix: RedFix; down?: boolean }

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12);

/** An item's id: the same for the same source, part and cause. */
export const redIdOf = (source: RedSource, subsystem: string, key: string): string => `${source}:${subsystem}:${hashOf(key)}`;

/** The items of one part: `failures` newest first, `okAt` the last time it worked. A red item of a cause hides its cleared one. */
export function partItems(part: RedPart, failures: readonly RedFailure[], okAt: string | undefined, s: Pick<RedSettings, 'criticalAt'>): RedItem[] {
  const open = new Map<string, RedFailure[]>(), cleared = new Map<string, RedFailure[]>();
  for (const f of failures) {
    const into = okAt !== undefined && f.at <= okAt ? cleared : open;
    into.set(f.key, [...(into.get(f.key) ?? []), f]);
  }
  const itemOf = (key: string, fs: RedFailure[], clearedAt?: string): RedItem => {
    const newest = fs[0]!, oldest = fs[fs.length - 1]!;
    return {
      id: redIdOf(part.source, part.subsystem, key), source: part.source, subsystem: part.subsystem, severity: severityOf(fs.length, s, part.down),
      what: part.what, firstSeen: oldest.at, lastSeen: newest.at, count: fs.length, related: newest.related, cause: newest.cause, fix: part.fix,
      ...(clearedAt ? { clearedAt } : {}),
    };
  };
  return [
    ...[...open].map(([k, fs]) => itemOf(k, fs)),
    ...[...cleared].filter(([k]) => !open.has(k)).map(([k, fs]) => itemOf(k, fs, okAt)),
  ];
}

const AGENT_CALL_CAUSE: Record<string, string> = {
  timeout: 'The call did not end in time.',
  cut_off: 'The hopper stopped during the call (a restart), so the call has no answer.',
  cancelled: 'The call was cancelled.',
};

/** What an agent-call subsystem's fix is, by the part of the hopper that called. */
export function agentCallFix(subsystem: string): RedFix {
  if (subsystem === 'questions') return { text: 'Check the question levels: the machine, the harness and the model of each. A level that fails moves its question to the next level or to a person.', setting: '#settings/questions' };
  if (subsystem === 'room-watcher') return { text: 'Check the harness and the model of the waiting room watcher.', setting: '#settings/waiting-room', command: 'hopper waiting trail' };
  if (subsystem.startsWith('plugin:')) return { text: `Check the plugin ${subsystem.slice('plugin:'.length)}: its options, and the model or service it calls.`, setting: '#plugins' };
  return { text: `Check the model or agent that the ${subsystem} part calls, and the account it signs in with on Accounts.`, setting: '#machines/accounts' };
}

/**
 * The agent-call items: `failed`, the calls of the window that ended `error`, `timeout` or `cut_off`; `answered`, by
 * subsystem, when its newest answered call ended. Grouped by the caller's subsystem, then by outcome and normalised error.
 */
export function agentCallItems(failed: readonly AgentCallRecord[], answered: ReadonlyMap<string, string | undefined>, s: Pick<RedSettings, 'criticalAt'>): RedItem[] {
  const bySubsystem = new Map<string, AgentCallRecord[]>();
  for (const r of failed) bySubsystem.set(r.caller.subsystem, [...(bySubsystem.get(r.caller.subsystem) ?? []), r]);
  return [...bySubsystem].flatMap(([subsystem, records]) => {
    const failures = records.map((r): RedFailure => ({
      at: r.endedAt ?? r.startedAt,
      key: `${r.outcome}:${normalise(r.error ?? '').slice(0, 120)}`,
      cause: AGENT_CALL_CAUSE[r.outcome] ?? `The call failed: ${r.error ?? 'no error text'}`,
      related: { ...r.scope, agentCallId: r.id },
    })).sort((a, b) => b.at.localeCompare(a.at));
    return partItems({ source: 'agent-call', subsystem, what: `Agent calls of ${subsystem} fail`, fix: agentCallFix(subsystem) }, failures, answered.get(subsystem), s);
  });
}

/** The newest event of `types` in `events` (newest first), or undefined. */
const newestOf = (events: readonly DomainEvent[], types: readonly string[]): DomainEvent | undefined => events.find((e) => types.includes(e.type));

/** The watcher's run-ended events, newest first: `failed` and `unread` are red until a run's answer is recorded again. */
export function watcherItems(ended: readonly DomainEvent[], s: Pick<RedSettings, 'criticalAt'>): RedItem[] {
  const okAt = ended.find((e) => e.data.outcome === 'recorded')?.at;
  const failures = ended.filter((e) => e.data.outcome === 'failed' || e.data.outcome === 'unread').map((e): RedFailure => {
    const unread = e.data.outcome === 'unread', error = typeof e.data.error === 'string' ? e.data.error : 'no error text';
    return {
      at: e.at, key: unread ? 'unread' : `failed:${normalise(error).slice(0, 120)}`,
      cause: unread ? `The hopper read no act from the answer of the run: ${typeof e.data.error === 'string' ? e.data.error : 'it had no acts block'}.` : `The run failed: ${error}`,
      related: e.jobId ? { jobId: e.jobId } : {},
    };
  });
  return partItems({ source: 'room-watcher', subsystem: 'room-watcher', what: 'Waiting room watcher runs fail', fix: agentCallFix('room-watcher') }, failures, okAt, s);
}

/** A landing batch's red event, the events that end it, and how its item reads. */
const LANDING_PARTS: readonly { red: string; ok: readonly string[]; what: string; fix: RedFix; down?: boolean }[] = [
  {
    red: 'landing_batch.failed', ok: ['landing_batch.promoted'], what: 'Landing batch runs are red',
    fix: { text: 'Read the failing checks of the batch run\'s pull request. The batch runner finds the culprit and reverts it by itself; a batch that stays red needs a fix on the landing branch.', setting: '#settings/landing-batches' },
  },
  {
    red: 'landing_batch.revert_failed', ok: ['landing_batch.reverted', 'landing_batch.promoted'], what: 'The revert of a red batch\'s culprit failed', down: true,
    fix: { text: 'Revert the culprit on the landing branch by hand, or fix it forward: the hopper could not revert it. The item clears when a later batch of the repository is promoted.', setting: '#pull-requests' },
  },
  {
    red: 'landing_batch.back_merge_failed', ok: ['landing_batch.back_merged'], what: 'The back-merge of a batch failed', down: true,
    fix: { text: 'Merge the tested branch into the landing branch by hand, and resolve its merge conflicts.', setting: '#pull-requests' },
  },
];

/** The landing batch items: `events` of the window, newest first, read per repository. */
export function landingItems(events: readonly DomainEvent[], s: Pick<RedSettings, 'criticalAt'>): RedItem[] {
  const repos = [...new Set(events.flatMap((e) => (typeof e.data.repo === 'string' ? [e.data.repo] : [])))];
  return repos.flatMap((repo) => {
    const ofRepo = events.filter((e) => e.data.repo === repo);
    return LANDING_PARTS.flatMap((p) => {
      const failures = ofRepo.filter((e) => e.type === p.red).map((e): RedFailure => {
        const reason = typeof e.data.reason === 'string' ? e.data.reason : 'no reason given';
        return { at: e.at, key: `${p.red}:${normalise(reason).slice(0, 120)}`, cause: reason, related: { repo, ...(typeof e.data.url === 'string' ? { url: e.data.url } : {}) } };
      });
      return partItems({ source: 'landing-batch', subsystem: repo, what: p.what, fix: p.fix, ...(p.down ? { down: true } : {}) }, failures, newestOf(ofRepo, p.ok)?.at, s);
    });
  });
}

/** The self-update's items: `events` of the window, newest first; a failed update is red until an update is applied. */
export function updateItems(events: readonly DomainEvent[], s: Pick<RedSettings, 'criticalAt'>): RedItem[] {
  const failures = events.filter((e) => e.type === 'update.failed').map((e): RedFailure => {
    const error = typeof e.data.error === 'string' ? e.data.error : 'no error text';
    return { at: e.at, key: normalise(error).slice(0, 120), cause: `The update failed: ${error}`, related: {} };
  });
  return partItems({
    source: 'update', subsystem: 'self-update', what: 'The self-update failed', down: true,
    fix: { text: 'Read the update\'s error, fix its cause, then update again from Settings. The hopper still runs the version before.', setting: '#settings/version' },
  }, failures, newestOf(events, ['update.applied'])?.at, s);
}
