// The waiting room view (issue #3025, design.md "The waiting room"): the words of each reason a job waits, the filters, the
// room order as a person moves rows, and the dependent chains among the room's jobs. Pure.
import type { PriorityLevel, RoomDisposition, RoomEntry, RoomOrder, RoomOverride, RoomScope, WaitingRoomSettings } from '../../../src/domain/waiting-room.ts';

export type RoomKind = RoomEntry['kind'];

/** Each reason's short words on a row and in the reason filter. A Record of every kind, so one added in the daemon and not here fails the UI typecheck. */
export const ROOM_KIND_LABEL: Record<RoomKind, string> = {
  held: 'held by a person', 'wait-tag': 'wait tag', flagged: 'flagged for a person', blocked: 'blocked', default: 'default hold', review: 'queue gate: review',
};

/** What a row shows of its state: ready to release, or blocked (a dependency is open, or it is flagged). */
export type RoomState = 'all' | 'ready' | 'blocked';

export interface RoomFilter { source: string; repo: string; kind: RoomKind | ''; state: RoomState; high: boolean; level: string }
export const NO_FILTER: RoomFilter = { source: '', repo: '', kind: '', state: 'all', high: false, level: '' };

/** The jobs `f` lets through, in their order. `highPriority`: the threshold at or above which a job is high priority; none until the queue answered one. */
export function filterRoom(jobs: readonly RoomEntry[], f: RoomFilter, highPriority: number | null): RoomEntry[] {
  return jobs.filter((j) => (!f.source || j.source === f.source) && (!f.repo || j.repo === f.repo) && (!f.kind || j.kind === f.kind)
    && (f.state === 'all' || (f.state === 'ready') === j.ready) && (!f.level || j.level === f.level) && (!f.high || (highPriority !== null && j.priority >= highPriority)));
}

/** The distinct values of one field among the jobs, sorted, for a filter's options. */
export const optionsOf = (jobs: readonly RoomEntry[], field: 'source' | 'repo' | 'level'): string[] =>
  [...new Set(jobs.map((j) => j[field]).filter((v): v is string => typeof v === 'string'))].sort();

/** The room order after a person moves `id` up, down or to the top: every job's id, in the new order. */
export function movedInRoom(ids: readonly string[], id: string, to: 'up' | 'down' | 'top'): string[] {
  const at = ids.indexOf(id);
  if (at < 0) return [...ids];
  const rest = ids.filter((x) => x !== id);
  const place = to === 'top' ? 0 : to === 'up' ? Math.max(0, at - 1) : Math.min(rest.length, at + 1);
  return [...rest.slice(0, place), id, ...rest.slice(place)];
}

const issueKey = (repo: string, number: number): string => `${repo.toLowerCase()}#${number}`;

/** One row of the chains: the job, how deep it is in its chain (0: it waits on no job in the room), and the jobs of the room it waits on. */
export interface ChainRow { job: RoomEntry; depth: number; after: string[] }

/**
 * The room's jobs grouped into dependent chains: each job that waits on no other job of the room starts a chain, in the
 * room's order, and each job that waits on one comes right after it, one step deeper. A job on a cycle, reached from no
 * start, starts a chain of its own. Each job shows once.
 */
export function chainsOf(jobs: readonly RoomEntry[]): ChainRow[] {
  const byIssue = new Map<string, RoomEntry>();
  for (const j of jobs) if (j.repo && j.number !== undefined) byIssue.set(issueKey(j.repo, j.number), j);
  const parents = new Map<string, RoomEntry[]>(jobs.map((j) => [j.jobId, j.dependsOn.filter((d) => d.state === 'open').map((d) => byIssue.get(issueKey(d.repo, d.number))).filter((p): p is RoomEntry => p !== undefined && p.jobId !== j.jobId)]));
  const children = new Map<string, RoomEntry[]>();
  for (const j of jobs) for (const p of parents.get(j.jobId)!) children.set(p.jobId, [...(children.get(p.jobId) ?? []), j]);
  const rows: ChainRow[] = [];
  const seen = new Set<string>();
  const visit = (j: RoomEntry, depth: number): void => {
    if (seen.has(j.jobId)) return;
    seen.add(j.jobId);
    rows.push({ job: j, depth, after: parents.get(j.jobId)!.map((p) => `${p.repo}#${p.number}`) });
    for (const c of children.get(j.jobId) ?? []) visit(c, depth + 1);
  };
  for (const j of jobs) if (parents.get(j.jobId)!.length === 0) visit(j, 0);
  for (const j of jobs) visit(j, 0);
  return rows;
}

/** A label list as a person types it: names apart by commas, trimmed, the empty ones dropped. */
export const labelsOf = (text: string): string[] => text.split(',').map((l) => l.trim()).filter((l) => l !== '');

/** The priority levels as a person types them: `name min`, apart by commas; or what is wrong with them. */
function levelsOf(text: string): { ok: true; levels: PriorityLevel[] } | { ok: false; error: string } {
  const levels: PriorityLevel[] = [];
  for (const part of text.split(',').map((p) => p.trim()).filter((p) => p !== '')) {
    const m = /^(.+?)\s+(\d+)$/.exec(part);
    const min = m ? Number(m[2]) : NaN;
    if (!m || min > 100) return { ok: false, error: `Each priority level is a name and its lowest priority, a whole number from 0 to 100: ${part}.` };
    const name = m[1]!.trim();
    if (levels.some((l) => l.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `Two priority levels are named ${name.toLowerCase()}.` };
    if (levels.some((l) => l.min === min)) return { ok: false, error: `Two priority levels start at ${min}.` };
    levels.push({ name, min });
  }
  return { ok: true, levels };
}

/** The settings form as a person edits it: the label lists and the priority levels as text. */
export interface RoomDraft {
  disposition: RoomDisposition; waitLabels: string; hotLabels: string; dependencyHolds: boolean; order: RoomOrder; priorityLevels: string;
  overrides: { scope: RoomScope; name: string; disposition: RoomDisposition | ''; waitLabels: string; hotLabels: string }[];
}

export const draftOf = (s: WaitingRoomSettings): RoomDraft => ({
  disposition: s.disposition, waitLabels: s.waitLabels.join(', '), hotLabels: s.hotLabels.join(', '), dependencyHolds: s.dependencyHolds,
  order: s.order, priorityLevels: s.priorityLevels.map((l) => `${l.name} ${l.min}`).join(', '),
  overrides: s.overrides.map((o) => ({ scope: o.scope, name: o.name, disposition: o.disposition ?? '', waitLabels: o.waitLabels?.join(', ') ?? '', hotLabels: o.hotLabels?.join(', ') ?? '' })),
});

/** The settings a draft sends, or what is wrong with it. An override's empty field is not set: the wider scope's applies. */
export function settingsOf(d: RoomDraft): { ok: true; settings: WaitingRoomSettings } | { ok: false; error: string } {
  const overrides: RoomOverride[] = [];
  const seen = new Set<string>();
  for (const o of d.overrides) {
    const name = o.name.trim();
    if (!name) return { ok: false, error: 'Each override needs a name: an organisation, a repository (owner/name) or a job source.' };
    const key = `${o.scope}:${name.toLowerCase()}`;
    if (seen.has(key)) return { ok: false, error: `Two overrides for the ${o.scope} ${name}.` };
    seen.add(key);
    if (o.scope === 'repo' && !/^[^/\s]+\/[^/\s]+$/.test(name)) return { ok: false, error: `A repository override names owner/name: ${name}.` };
    const wait = labelsOf(o.waitLabels);
    const hot = labelsOf(o.hotLabels);
    overrides.push({ scope: o.scope, name, ...(o.disposition ? { disposition: o.disposition } : {}), ...(wait.length ? { waitLabels: wait } : {}), ...(hot.length ? { hotLabels: hot } : {}) });
  }
  const levels = levelsOf(d.priorityLevels);
  if (!levels.ok) return levels;
  return { ok: true, settings: { disposition: d.disposition, waitLabels: labelsOf(d.waitLabels), hotLabels: labelsOf(d.hotLabels), dependencyHolds: d.dependencyHolds, overrides, order: d.order, priorityLevels: levels.levels } };
}
