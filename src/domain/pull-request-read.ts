// The ledger's re-read of pull request states (issue #3406, design.md "The work-item ledger"): the fallback read reads, on
// GitHub, the pull request of each item the ledger-vs-GitHub watcher reads whose pull request the ledger holds in a state,
// and records GitHub's state where the ledger holds another (`work_item.pull_request_read`). So `pull_request_state`
// drift clears at the next start, the next read or a resync, as `issue_state` drift does (issue #3347). GitHub wins.
// Pure: no I/O, no clock.
import { asGitHub, inLedgerGitHubSample, RECENT_MS, type GitHubItemState } from './drift.ts';
import { isActive, type WorkItem } from './work-items.ts';

const GITHUB_PULL = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+$/;

/** A merge or a close on GitHub newer than this is not recorded yet: the hopper's own follow may not have seen it. The watcher's grace. */
export const PULL_REQUEST_READ_GRACE_MS = 10 * 60_000;

type Read = Pick<WorkItem, 'key' | 'state' | 'stateSince' | 'eventAt' | 'pullRequest' | 'pullRequestState'>;

/** Whether the re-read reads the item's pull request: the watcher reads the item, and a pull request open in the ledger is the follow's (`pr_open`). */
const readable = (i: Read, since: string): i is Read & { pullRequest: string } =>
  i.state !== 'pr_open' && i.pullRequestState !== undefined && i.pullRequest !== undefined && GITHUB_PULL.test(i.pullRequest) && inLedgerGitHubSample(i, since);

/**
 * The pull requests the fallback read reads now: of each item the watcher reads (`inLedgerGitHubSample`), not in `pr_open`,
 * with a GitHub pull request in a state, with no news for `quietMs` — no event moved it and the read did not read its pull
 * request —, the one read longest ago (never first, then the oldest news), at most `limit`.
 */
export function pullRequestReadPick(items: readonly Read[], lastRead: ReadonlyMap<string, string>, now: string, o: { quietMs: number; limit: number }): string[] {
  const before = new Date(Date.parse(now) - o.quietMs).toISOString();
  const since = new Date(Date.parse(now) - RECENT_MS).toISOString();
  const quiet = items.filter((i) => readable(i, since) && i.eventAt <= before && (lastRead.get(i.pullRequest) ?? '') <= before);
  const at = (i: Read) => lastRead.get(i.pullRequest!) ?? '';
  const urls = quiet.sort((a, b) => at(a).localeCompare(at(b)) || a.eventAt.localeCompare(b.eventAt)).map((i) => i.pullRequest!);
  return [...new Set(urls)].slice(0, o.limit);
}

/**
 * The event that records GitHub's state of the item's pull request; undefined when the ledger holds that state already
 * (an abandoned one is closed), a job or a person acts on the item, it is in `pr_open`, the read is of another pull request,
 * or GitHub's change is newer than `graceMs`.
 */
export function pullRequestReadEvent(item: Read, read: GitHubItemState, now: string, graceMs = PULL_REQUEST_READ_GRACE_MS):
  { type: 'work_item.pull_request_read'; data: Record<string, unknown> } | undefined {
  if (isActive(item.state) || item.state === 'pr_open' || item.pullRequestState === undefined) return undefined;
  if (item.pullRequest !== read.url || asGitHub(item.pullRequestState) === read.state) return undefined;
  if (read.changedAt !== undefined && Date.parse(read.changedAt) > Date.parse(now) - graceMs) return undefined;
  return { type: 'work_item.pull_request_read', data: { key: item.key, pullRequest: read.url, state: read.state, via: 'read' } };
}
