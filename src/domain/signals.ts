// Signals (issue #3164, design.md "Signals"): a **Signal** is the durable intake record of one work trigger — today each item
// a job source offers —, kept once per dedupe key, with the entity links it names, so the waiting room can see which triggers
// are about the same thing (**Signal correlation**). Not `SourceSignal` (src/sources/sync-signals.ts): that one is a cancel,
// finish or assignment drift of a job already taken. The record, the record of a source item, and the groups. Pure.
import type { JobSourceRef } from './types.ts';
import { awaitsOrigin } from './trust-stamp.ts';

/** What an entity link names: a repository, an issue, a pull request or merge request, a service, a thread, an incident. */
export type SignalLinkKind = 'repo' | 'issue' | 'pull-request' | 'merge-request' | 'service' | 'thread' | 'incident';
export const SIGNAL_LINK_KINDS: readonly SignalLinkKind[] = ['repo', 'issue', 'pull-request', 'merge-request', 'service', 'thread', 'incident'];

/** One entity a Signal is about. `ref`: lower case; `owner/name#N` for an issue or pull request, `group/project!N` for a merge request. */
export interface SignalLink { kind: SignalLinkKind; ref: string }

/**
 * Where its work came from, as the waiting room reads it: `trusted` and `approved` as a job's origin (issue #652); `pending`:
 * its source judges origins and has not yet (a request card may open); `unjudged`: its source does not judge origins;
 * `declined`: a person declined its request card (part 3, a signed webhook's Signal).
 */
export type SignalTrust = 'trusted' | 'approved' | 'pending' | 'unjudged' | 'declined';

/** A Signal as kept. `id`: `sig_…`; `key`: its dedupe key, unique; `jobIds`: each job it made, oldest first. */
export interface IntakeSignal {
  id: string;
  key: string;
  /** The kind of the source that produced it (its adapter, e.g. `github-account`), and the source's name. */
  sourceType: string;
  source: string;
  summary: string;
  url?: string;
  links: SignalLink[];
  /**
   * The normalized payload: its labels, and the account it was taken for. A source item's text stays in its item snapshot;
   * a delivery's (part 3, `text`, and the repository it names) is kept here, as no item holds it before its job.
   */
  payload: { labels?: string[]; assignee?: string; text?: string; repo?: string };
  provenance: { author: string };
  trust: SignalTrust;
  priority: number;
  /** Whether it carries the room's hot tag or wait tag, by the label names that apply to it. */
  hot: boolean;
  wait: boolean;
  receivedAt: string;
  jobIds: string[];
}

/** A Signal before it is kept: no id, time or jobs. */
export type SignalDraft = Omit<IntakeSignal, 'id' | 'receivedAt' | 'jobIds'>;

/** Signals that share one entity link: the first such link, and the Signals, in the order read. */
export interface SignalGroup { link: SignalLink; signalIds: string[] }

/** The kept Signals. `record` keeps a draft once per key: the same key again is a no-op, answered the kept one (`replayed`). */
export interface SignalRepository {
  record(draft: SignalDraft, id: string, at: string): { signal: IntakeSignal; replayed: boolean };
  /** Add a job to the Signal of `key`; a job it lists already, or no such Signal, changes nothing. */
  linkJob(key: string, jobId: string): void;
  byKey(key: string): IntakeSignal | undefined;
  /** Part 3: each Signal whose key starts with `prefix` (one signal source's), oldest first, at most `limit` (default 500). */
  withPrefix(prefix: string, limit?: number): IntakeSignal[];
  /** Part 3: a person's decision on the Signal of `key` (its request card approved or declined); no such Signal changes nothing. */
  setTrust(key: string, trust: SignalTrust): void;
  /** Newest first; with `link`, only the Signals that name it; with `kind` (issue #3177 part 4), only those that name a link of that kind. */
  list(q?: { link?: SignalLink; kind?: SignalLinkKind; limit?: number }): IntakeSignal[];
}

const linkKey = (l: SignalLink): string => `${l.kind}:${l.ref}`;

/** Parse `kind:ref` (a read's filter), or undefined when the kind is not one of `SIGNAL_LINK_KINDS` or the ref is empty. */
export function parseSignalLink(text: string): SignalLink | undefined {
  const at = text.indexOf(':');
  const kind = text.slice(0, at) as SignalLinkKind, ref = text.slice(at + 1).trim().toLowerCase();
  return at > 0 && ref && SIGNAL_LINK_KINDS.includes(kind) ? { kind, ref } : undefined;
}

/** The repository and the issue, pull request or merge request a GitHub or GitLab URL names; none for any other URL. */
export function linksOfUrl(url: string | undefined): SignalLink[] {
  let path: string;
  try {
    path = new URL(url ?? '').pathname.toLowerCase().replace(/\/+$/, '');
  } catch {
    return [];
  }
  const gitlab = /^\/(.+?)\/-\/(issues|merge_requests)\/(\d+)$/.exec(path);
  if (gitlab) {
    const [, repo, what, n] = gitlab as unknown as [string, string, string, string];
    return [{ kind: 'repo', ref: repo }, what === 'issues' ? { kind: 'issue', ref: `${repo}#${n}` } : { kind: 'merge-request', ref: `${repo}!${n}` }];
  }
  const github = /^\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)$/.exec(path);
  if (!github) return [];
  const [, repo, what, n] = github as unknown as [string, string, string, string];
  return [{ kind: 'repo', ref: repo }, { kind: what === 'issues' ? 'issue' : 'pull-request', ref: `${repo}#${n}` }];
}

const has = (labels: readonly string[], names: readonly string[]): boolean => labels.some((l) => names.some((n) => n.toLowerCase() === l.toLowerCase()));

/** The Signal a source item makes, as its job's source ref says, at `priority`, by the room label names that apply to it. */
export function signalOfItem(ref: JobSourceRef, priority: number, room: { waitLabels: readonly string[]; hotLabels: readonly string[] }): SignalDraft {
  const seen = new Set<string>(), links: SignalLink[] = [];
  const add = (l: SignalLink) => {
    if (!seen.has(linkKey(l))) { seen.add(linkKey(l)); links.push(l); }
  };
  linksOfUrl(ref.url ?? ref.key).forEach(add);
  if (ref.repo) add({ kind: 'repo', ref: ref.repo.toLowerCase() });
  for (const p of ref.linkedPulls ?? []) linksOfUrl(p.url).filter((l) => l.kind !== 'repo').forEach(add);
  const labels = ref.labels ?? [];
  return {
    key: ref.key, sourceType: ref.kind, source: ref.source, summary: ref.title ?? ref.key, ...(ref.url ? { url: ref.url } : {}),
    links: [...links.filter((l) => l.kind === 'repo'), ...links.filter((l) => l.kind !== 'repo')],
    payload: { labels: [...labels], ...(ref.assignee ? { assignee: ref.assignee } : {}) }, provenance: { author: ref.author ?? '' },
    trust: ref.origin ?? (awaitsOrigin({ source: ref }) ? 'pending' : 'unjudged'),
    priority, hot: has(labels, room.hotLabels), wait: has(labels, room.waitLabels),
  };
}

/**
 * Signal correlation: the groups of two or more Signals joined by shared entity links, a chain counted (a shares with b, b
 * with c: one group). A repository link joins nothing: a repository is too wide to say two triggers are about one thing.
 */
export function signalGroupsOf(signals: readonly IntakeSignal[]): SignalGroup[] {
  const parent = signals.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  const firstOf = new Map<string, number>(), linkOf = new Map<number, SignalLink>();
  signals.forEach((s, i) => {
    for (const l of s.links) {
      if (l.kind === 'repo') continue;
      const j = firstOf.get(linkKey(l));
      if (j === undefined) { firstOf.set(linkKey(l), i); continue; }
      const [a, b] = [root(j), root(i)];
      if (a === b) continue;
      parent[Math.max(a, b)] = Math.min(a, b);
      if (!linkOf.has(Math.min(a, b))) linkOf.set(Math.min(a, b), linkOf.get(Math.max(a, b)) ?? l);
    }
  });
  const members = new Map<number, string[]>();
  signals.forEach((s, i) => members.set(root(i), [...(members.get(root(i)) ?? []), s.id]));
  return [...members.entries()].filter(([, ids]) => ids.length > 1).sort(([a], [b]) => a - b).map(([r, signalIds]) => ({ link: linkOf.get(r)!, signalIds }));
}

/** The jobs of one Signal group: the shared link, and the jobs its Signals made, in the order asked. */
export interface RelatedJobs { link: SignalLink; jobIds: string[] }

/**
 * Signal correlation as jobs (part 2, for the waiting room watcher): each group of `signals` named by the jobs among `jobIds`
 * its Signals made, in the order of `jobIds`; a group with fewer than two such jobs is left out.
 */
export function relatedJobsOf(signals: readonly IntakeSignal[], jobIds: readonly string[]): RelatedJobs[] {
  const byId = new Map(signals.map((s) => [s.id, s]));
  return signalGroupsOf(signals).map((g) => {
    const made = new Set(g.signalIds.flatMap((id) => byId.get(id)?.jobIds ?? []));
    return { link: g.link, jobIds: jobIds.filter((id) => made.has(id)) };
  }).filter((g) => new Set(g.jobIds).size > 1);
}
