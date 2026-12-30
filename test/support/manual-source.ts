// A JobSource a test scripts by hand: items it offers, signals it raises, reports it receives.
// Integration tests pull every non-GitHub job through it (nothing pushes jobs to the hopper).
// Like the GitHub source's markers (hopper:done, hopper:failed, hopper:rejected), a reported finished, failed or rejected end
// stops the item being offered; add it again to re-run it, or run its job again (`rerun` offers it again and answers it).
// A hand-off's resolution (issue #551) is kept in `resolutions`. What an item's work shows (issue #621) is set by hand.
import type { JobSource, SourceItem, SourceReport, SourceSignal } from '../../src/domain/ports.ts';
import type { HandoffResolution, WorkPullRequest } from '../../src/domain/types.ts';

export interface ManualSource extends JobSource {
  /** Offer an item from the next sync on (replaces one with the same key). */
  add(item: SourceItem): void;
  remove(key: string): void;
  /** Stop offering the item, as a reported finished end does: `rerun` offers it again. A cancelled end alone does not stop it. */
  end(key: string): void;
  /** Raise a signal on the next sync's check. */
  signal(s: SourceSignal): void;
  /** Close the item at the source, as an issue closed on GitHub (issue #529): `workState` answers `closed`. */
  close(key: string): void;
  /** What the item's work shows (issue #621): its pull requests, and `done` once closed as completed. */
  setWork(key: string, work: { item?: 'open' | 'done'; pullRequests: WorkPullRequest[] }): void;
  readonly reports: SourceReport[];
  /** The hand-off resolutions it was told (issue #551), in order. */
  readonly resolutions: { jobId: string; resolution: HandoffResolution }[];
  /** A pull request of the item's own job is open (issue #630): `pullRequestOpen` answers true. */
  openPullRequest(key: string): void;
  /** From now on `pullRequestOpen` fails, as a source that is down. */
  failPullRequestLookups(): void;
  /**
   * An issue another item names ended (issue #3025): `endedWatched` answers it with `state` (`closed`, `merged`, `not_found`);
   * `merged` (issue #3555): a merged pull request closed it.
   */
  endWatched(repo: string, number: number, state: string, o?: { merged?: boolean }): void;
}

let counter = 0;

export function manualItem(o: Partial<SourceItem> = {}): SourceItem {
  const key = o.key ?? `manual:${++counter}:${Date.now()}`;
  return {
    key, url: `https://example.invalid/${encodeURIComponent(key)}`, title: `item ${key}`, body: 'body', prompt: 'prompt',
    env: {}, author: 'owner', priority: 50, priorityReason: 'default', labels: [],
    executor: 'scripted', ...o,
  };
}

export function createManualSource(name = 'manual'): ManualSource {
  const items = new Map<string, SourceItem>();
  const ended = new Map<string, SourceItem>();
  const closed = new Set<string>();
  const work = new Map<string, { item?: 'open' | 'done'; pullRequests: WorkPullRequest[] }>();
  const pullRequests = new Set<string>();
  let lookupsFail = false;
  const watchedEnds = new Map<string, { state: string; merged: boolean }>();
  let signals: SourceSignal[] = [];
  const reports: SourceReport[] = [];
  const resolutions: { jobId: string; resolution: HandoffResolution }[] = [];
  return {
    name,
    kind: 'manual',
    reports,
    resolutions,
    async resolved(job, resolution) { resolutions.push({ jobId: job.id, resolution }); return { state: 'written' }; },
    describe: () => ({ items: items.size }),
    add(item) { items.set(item.key, item); },
    remove(key) { items.delete(key); },
    end(key) { const item = items.get(key); if (item) ended.set(key, item); items.delete(key); },
    signal(s) { signals.push(s); },
    close(key) { closed.add(key); items.delete(key); },
    setWork(key, w) { work.set(key, w); },
    async workState(job) {
      const key = job.source!.key;
      const w = work.get(key);
      return { item: closed.has(key) ? 'closed' : w?.item ?? 'open', pullRequests: w?.pullRequests ?? [] };
    },
    openPullRequest(key) { pullRequests.add(key); },
    failPullRequestLookups() { lookupsFail = true; },
    endWatched(repo, number, state, o = {}) { watchedEnds.set(`${repo.toLowerCase()}#${number}`, { state, merged: o.merged === true }); },
    async endedWatched(refs) {
      return refs.flatMap((ref) => {
        const end = ref.kind === 'issue' ? watchedEnds.get(`${ref.repo.toLowerCase()}#${ref.number}`) : undefined;
        return end ? [{ ref, url: `https://github.com/${ref.repo}/issues/${ref.kind === 'issue' ? ref.number : ref.runId}`, state: end.state, ...(end.merged ? { merged: true as const } : {}) }] : [];
      });
    },
    async pullRequestOpen(job) {
      if (lookupsFail) throw new Error('the source is down');
      return pullRequests.has(job.source!.key);
    },
    async discover() { return [...items.values()]; },
    async check(active) {
      const ids = new Set(active.map((j) => j.id));
      const mine = signals.filter((s) => ids.has(s.jobId));
      signals = signals.filter((s) => !ids.has(s.jobId));
      return mine;
    },
    async rerun(job) {
      const key = job.source!.key;
      const item = ended.get(key) ?? items.get(key);
      if (!item) throw new Error(`no item ${key}`);
      items.set(key, item);
      return item;
    },
    async report(r) {
      reports.push(r);
      const key = r.job.source!.key;
      if (r.kind === 'finished' || r.kind === 'failed' || r.kind === 'rejected') {
        const item = items.get(key);
        if (item) ended.set(key, item);
        items.delete(key);
      }
      const prev = (r.job.sourceState?.source?.reported as string[] | undefined) ?? [];
      return { ...(r.job.sourceState?.source ?? {}), reported: [...prev, r.kind] };
    },
  };
}
