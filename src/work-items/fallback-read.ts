// The work-item ledger's fallback read (issue #1067 part 3, design.md "The work-item ledger"). GitHub deliveries move an
// item when its issue closes or reopens; a hopper with no delivery set up, or one that missed a delivery, would never
// hear of it. So every `FALLBACK_READ_INTERVAL_MS` one user's ledger is sampled for items no job or person acts on and not
// done (`pr_open`, `partly_done`, `failed`, `dropped`, issue #1105), or whose job waits on something outside
// (`waiting_outside`, issue #1356: a batch run's merge closes its issue, and the close wakes the job), or that are done
// in the last week while the ledger holds their issue open (issue #3347: its issue closes later, by a person or a batch run
// whose delivery the hopper missed, and the ledger-vs-GitHub watcher reported drift; these at each read, issue #3438, so the close is
// in the ledger before the watcher's 10-minute grace ends), the others with no news for `FALLBACK_READ_QUIET_MS` — no event
// moved them and this read did not read them —, their issues are read on
// GitHub in one batched call (the component watchers' `states`, through the shared rate limiter), and a close or a reopen
// is recorded as the event a delivery records (`work_item.issue_closed`, `work_item.issue_reopened`, `via: read`). The
// item then moves in the event's transaction, as every ledger change does. A pull request's merge stays the follow's.
// The first read, `FALLBACK_READ_FIRST_MS` after the start, reads every such item, quiet or not and past the limit: the
// rows the ledger holds are reconciled with GitHub (issue #1105), which no migration can read.
// Each read also reads the pull request of each such item the ledger-vs-GitHub watcher reads, not in `pr_open`, whose
// pull request the ledger holds in a state (issue #3406, `pullRequestReadPick`), and records GitHub's state where the
// ledger holds another (`work_item.pull_request_read`): `pull_request_state` drift clears at the next start. `resync()`
// is the first read, now (`POST /ui/api/work-items/resync`, `hopper red resync`). A done item whose issue GitHub says is
// still open, and whose merge landed, has its issue closed by the hopper, with a comment naming the pull request
// (issue #3589, landed-close.ts).
// With no GitHub connection it reads nothing and logs why. When each item was read last lives in memory: a restart may
// read an item once more.
import type { GitHubStates } from '../component-watchers/github.ts';
import type { NewEvent } from '../domain/types.ts';
import { FALLBACK_READ_STATES, fallbackReadPick, isActive, issueChangeEvent, WORK_ITEM_STATES, type WorkItemLedger } from '../domain/work-items.ts';
import { pullRequestReadEvent, pullRequestReadPick } from '../domain/pull-request-read.ts';
import type { LandingBatchRepo } from '../domain/landing-batches.ts';
import { pullRequestOf } from '../domain/work-item-landing.ts';
import { closeLanded, landedCloseDue, type LandedCloseGitHub } from './landed-close.ts';

export { fallbackReadPick } from '../domain/work-items.ts';

/** How often it reads: every 5 minutes. */
export const FALLBACK_READ_INTERVAL_MS = 5 * 60_000;
/** How long an item has had no news before it is read: 30 minutes. */
export const FALLBACK_READ_QUIET_MS = 30 * 60_000;
/** How many items one read reads: one GraphQL call. */
export const FALLBACK_READ_LIMIT = 50;
/** The states of the items whose pull request it reads (issue #3406): no job or person acts on them, and not `pr_open`, the follow's. */
const PULL_REQUEST_READ_STATES = WORK_ITEM_STATES.filter((s) => !isActive(s) && s !== 'pr_open');
/** When the first read, of every item, runs after the start: once the daemon settled. */
export const FALLBACK_READ_FIRST_MS = 60_000;

export interface LedgerFallbackRead {
  /** One read now (`all`: every item not done, quiet or not, past the limit); how many events it recorded. One at a time. */
  readOnce(all?: boolean): Promise<number>;
  /** The first read, now (issue #3406): after the read under way, if one is; how many events it recorded. */
  resync(): Promise<number>;
  start(): void;
  stop(): Promise<void>;
}

export function createLedgerFallbackRead(o: {
  ledger: Pick<WorkItemLedger, 'list'>;
  events: { append(event: NewEvent): unknown };
  /** The user's own GitHub connection, or why there is none. */
  github(): GitHubStates | { problem: string };
  now(): string;
  log(line: string): void;
  /** The close of a done item's open issue once its merge landed (issue #3589, landed-close.ts), or why there is none; absent: no close. */
  landedClose?(): { github: LandedCloseGitHub; landing(repo: string): LandingBatchRepo | undefined } | { problem: string };
  intervalMs?: number;
  firstMs?: number;
  quietMs?: number;
  limit?: number;
}): LedgerFallbackRead {
  const lastRead = new Map<string, string>();
  let running: Promise<number> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = true;

  async function read(all: boolean): Promise<number> {
    const listed = [...o.ledger.list({ state: [...FALLBACK_READ_STATES] }), ...o.ledger.list({ state: ['done'], issueOpen: true })];
    const items = [...new Map(listed.map((i) => [i.key, i])).values()];
    const withPullRequest = o.ledger.list({ state: PULL_REQUEST_READ_STATES });
    const now = o.now();
    const pick = all ? { quietMs: 0, limit: Infinity } : { quietMs: o.quietMs ?? FALLBACK_READ_QUIET_MS, limit: o.limit ?? FALLBACK_READ_LIMIT };
    const issues = fallbackReadPick(items, lastRead, now, pick);
    const pullRequests = pullRequestReadPick(withPullRequest, lastRead, now, pick);
    const urls = [...issues, ...pullRequests];
    if (urls.length === 0) return 0;
    const github = o.github();
    if ('problem' in github) {
      o.log(`hopper: the work-item ledger's fallback read read nothing: ${github.problem}`);
      return 0;
    }
    const reads = await github.states(urls);
    for (const url of urls) lastRead.set(url, now);
    // An item no longer in the sample is forgotten: it is read again only once it is quiet in one of those states.
    const sampled = new Set([...items.map((i) => i.key), ...withPullRequest.flatMap((i) => (i.pullRequest ? [i.pullRequest] : []))]);
    for (const key of lastRead.keys()) if (!sampled.has(key)) lastRead.delete(key);
    let recorded = 0;
    for (const item of items) {
      const r = reads.get(item.key);
      const event = r && issues.includes(item.key) ? issueChangeEvent(item, { state: r.state, ...(r.stateReason ? { reason: r.stateReason } : {}) }, 'read') : undefined;
      if (!event) continue;
      o.events.append(event);
      recorded += 1;
    }
    // A done item GitHub says is still open, whose merge landed (issue #3589): the hopper closes its issue.
    const asked = o.landedClose?.();
    if (asked && 'problem' in asked) o.log(`hopper: the work-item ledger's fallback read closes no landed issue: ${asked.problem}`);
    const closer = asked && !('problem' in asked) ? asked : undefined;
    for (const item of closer ? items : []) {
      if (!closer || !issues.includes(item.key) || reads.get(item.key)?.state !== 'open' || !landedCloseDue(item, now)) continue;
      const repo = pullRequestOf(item.pullRequest)?.repo ?? '';
      const event = await closeLanded(closer.github, item, closer.landing(repo))
        .catch((e: unknown) => { o.log(`hopper: the close of ${item.key} after its merge failed, tried again at the next read: ${(e as Error).message}`); return undefined; });
      if (!event) continue;
      o.events.append(event);
      recorded += 1;
    }
    for (const item of withPullRequest) {
      const r = item.pullRequest !== undefined && pullRequests.includes(item.pullRequest) ? reads.get(item.pullRequest) : undefined;
      const event = r && pullRequestReadEvent(item, r, now);
      if (!event) continue;
      o.events.append(event);
      recorded += 1;
    }
    return recorded;
  }

  const readOnce = (all = false): Promise<number> => {
    running ??= read(all).finally(() => { running = undefined; });
    return running;
  };

  const next = (all = false) => {
    if (stopped) return;
    timer = setTimeout(() => {
      readOnce(all).catch((e: unknown) => { o.log(`hopper: the work-item ledger's fallback read failed, read again later: ${(e as Error).message}`); }).finally(() => next());
    }, all ? o.firstMs ?? FALLBACK_READ_FIRST_MS : o.intervalMs ?? FALLBACK_READ_INTERVAL_MS);
    timer.unref?.();
  };

  return {
    readOnce,
    async resync() {
      await running?.catch(() => undefined);
      return readOnce(true);
    },
    start() {
      if (!stopped) return;
      stopped = false;
      next(true);
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await running?.catch(() => undefined);
    },
  };
}
