// The waiting room watcher's runs (issue #3026 part 2, design.md "The waiting room watcher: its runs"): what starts a run —
// an event since the last run, or the sweep —, the brief the run's job gets — the room, the jobs at work, what to garden and
// how to answer —, and the watcher acts read back from its result. The run is a look-only direct query; the hopper judges
// the acts it sends as it judges any run's (`recordWatcherRun`); and the trail of runs the room log shows (part 3). Pure.
import type { RoomEntry } from './waiting-room.ts';
import type { RelatedJobs } from './signals.ts';
import type { DomainEvent } from './types.ts';
import { WATCHER_ACT_KINDS, watcherActProblem, type RoomWatcherSettings, type WatcherActInput, type WatcherActKind, type WatcherRunView, type WatcherTrigger } from './room-watcher.ts';

/** The routing label of every watcher run's job, beside the direct query's: a routing rule can send it to a seat. */
export const WATCHER_RUN_LABEL = 'hopper:room-watcher';
/** The fenced block a run's answer starts with: one act a line, as JSON. */
export const ACTS_FENCE = 'watcher-acts';
/** The most acts the hopper takes from one run; the rest are dropped. */
export const MAX_RUN_ACTS = 30;
/** The most jobs of the room, and of the jobs at work, a brief lists. */
export const BRIEF_ROOM = 80;
export const BRIEF_AT_WORK = 40;
/** The least time between the starts of two runs: a burst of events starts one run. */
export const MIN_RUN_GAP_MS = 60_000;
/** A run that has not ended after this long no longer holds the next one back. */
export const RUN_STALE_MS = 2 * 3_600_000;

/**
 * The events that start a run: a new job (it may arrive in the room), a merged pull request, a job that ended (a lane is
 * free), a wait or hot tag that changed, the room's setting, and a dependency hold that ended.
 */
export const WATCHER_TRIGGER_EVENTS = [
  'job.queued', 'job.pull_request_merged', 'job.finished', 'job.failed', 'job.cancelled',
  'job.room_held', 'job.room_released', 'job.room_returned', 'waiting_room.changed', 'job.dependency_ended',
] as const;
export type WatcherTriggerEvent = (typeof WATCHER_TRIGGER_EVENTS)[number];

/** Whether the watcher is on for some job: its level, or one override, is not off. */
export const watcherOn = (s: RoomWatcherSettings): boolean => s.level !== 'off' || s.overrides.some((o) => o.level !== 'off');

/** The last run, as the trail of runs keeps it. `endedAt` absent: it has not ended. */
export interface WatcherRunMark { jobId: string; startedAt: string; endedAt?: string }

/** A trigger event: its type, its job, and who did it (`by`, when the event names one). */
export interface TriggerSeen { type: string; at: string; jobId?: string; by?: string }

/**
 * Whether to start a run now, and why: undefined while a run is at work (until it is stale), within the least gap after the
 * last start, or with nothing to garden; else the first trigger event since the last start that is not the watcher's own
 * (its runs' jobs, its own releases), else the sweep when `sweepMinutes` passed.
 */
export function nextRun(o: {
  settings: RoomWatcherSettings; last?: WatcherRunMark; events: readonly TriggerSeen[]; ownJobs: ReadonlySet<string>; roomSize: number; now: Date; by: string; minGapMs?: number;
}): { trigger: Extract<WatcherTrigger, 'event' | 'sweep'>; event?: string } | undefined {
  if (!watcherOn(o.settings) || o.roomSize === 0) return undefined;
  const now = o.now.getTime();
  const started = o.last ? Date.parse(o.last.startedAt) : -Infinity;
  if (o.last && !o.last.endedAt && now - started < RUN_STALE_MS) return undefined;
  if (now - started < (o.minGapMs ?? MIN_RUN_GAP_MS)) return undefined;
  const seen = o.events.find((e) => Date.parse(e.at) > started && !(e.jobId && o.ownJobs.has(e.jobId)) && e.by !== o.by);
  if (seen) return { trigger: 'event', event: seen.type };
  return now - started >= o.settings.sweepMinutes * 60_000 ? { trigger: 'sweep' } : undefined;
}

/** A job at work, as the brief names it. */
export interface AtWork { jobId: string; title?: string; repo?: string; number?: number; status: string; labels?: string[] }

const lineOf = (e: RoomEntry): string => JSON.stringify({
  jobId: e.jobId, ...(e.repo ? { issue: `${e.repo}#${e.number ?? '?'}` } : {}), ...(e.title ? { title: e.title } : {}), ...(e.source ? { source: e.source } : {}),
  priority: e.priority, ...(e.level ? { level: e.level } : {}), held: e.kind, why: e.reason, ...(e.dependsOn.length ? { dependsOn: e.dependsOn.map((d) => `${d.repo}#${d.number} ${d.state}`) } : {}),
  ...(e.roomRank !== undefined ? { roomRank: e.roomRank } : {}), queuedAt: e.queuedAt,
});
const workLine = (w: AtWork): string => JSON.stringify({ jobId: w.jobId, ...(w.repo ? { issue: `${w.repo}#${w.number ?? '?'}` } : {}), ...(w.title ? { title: w.title } : {}), status: w.status, ...(w.labels?.length ? { labels: w.labels } : {}) });

/**
 * The brief of a run's job: what the watcher is and does, the room in its order and the jobs at work (each one JSON line),
 * and how to answer. `lead`: a line before it all (a test's scripted op).
 */
export function watcherBrief(o: { room: readonly RoomEntry[]; atWork: readonly AtWork[]; related?: readonly RelatedJobs[]; trigger: WatcherTrigger; event?: string; at: string; lead?: string }): string {
  const room = o.room.slice(0, BRIEF_ROOM), work = o.atWork.slice(0, BRIEF_AT_WORK), related = o.related ?? [];
  return [
    ...(o.lead ? [o.lead] : []),
    'You are the waiting room watcher of this hopper. The waiting room holds jobs that are not yet released to the queue. Garden it once, then end: read the room and the jobs at work, decide, and answer with your acts. The hopper judges each act against the autonomy level a person set: it applies it, keeps it as a suggestion for a person, or skips it. Look only: change nothing yourself.',
    '',
    `[waiting room] ${o.room.length} job(s)${o.room.length > room.length ? `, the first ${room.length} listed` : ''}, in the room order. "held" is what holds each: default (ready to release), wait-tag, flagged, blocked, held or review.`,
    ...room.map(lineOf),
    '',
    `[at work] ${o.atWork.length} job(s)${o.atWork.length > work.length ? `, the first ${work.length} listed` : ''}.`,
    ...work.map(workLine),
    '',
    ...(related.length ? [
      `[related triggers] ${related.length} group(s): the jobs whose Signals (their intake records) name one entity — a pull request, an issue, a thread, an incident or a service.`,
      ...related.map((g) => JSON.stringify({ link: `${g.link.kind}:${g.link.ref}`, jobIds: g.jobIds })), '',
    ] : []),
    '[what to garden] Read each issue and the recent pull requests of its repository through the hopper (sh "$HOPPER_GH" issue view, pr list) where it helps. Then:',
    '- Duplicates and overlap: flag a job that duplicates, overlaps or is superseded by another job, and name the other job in the reason.',
    '- Related triggers: join a job into another job (in the room or at work) when both are about one thing — they are in one related-triggers group, or their text says so —, so they are one work item, not two jobs. Join into the job that holds the most of the work.',
    '- Dependencies: link a dependency you can defend from the issue text, plan steps or recent pull requests (an issue that must merge first). Never link one the job lists already.',
    '- Conflicts: hold a job that likely touches the same files, module or area as a job at work, or as a job you promote now. Name the other job and the area in the reason.',
    '- Order: reorder the room so that the most useful and least blocked work is first, and a dependent chain runs in its order.',
    '- Thin or stale specs: flag a job whose issue is stale, says too little to act on, or needs a person to decide. It stays in the room.',
    '- Promotion: promote a ready job (held: default) that conflicts with no job at work. Never promote a job that is wait-tagged, flagged, blocked or held: the hopper refuses it.',
    '',
    `[how to answer] Start your final message with a fenced block of type ${ACTS_FENCE}, one act per line, each a JSON object, at most ${MAX_RUN_ACTS} acts. Put the block first: a long answer is cut at its end. Kinds: ${WATCHER_ACT_KINDS.join(', ')}. Each act has "kind" and a short "reason" (one sentence). promote, flag, hold and skip name "jobId"; link names "jobId" and "dependency" as owner/name#N; join names "jobId" and "into", the job it joins; reorder names "jobIds", the room order you want. For example:`,
    '```' + ACTS_FENCE,
    '{"kind":"link","jobId":"<job id>","dependency":"owner/name#12","reason":"its issue extends the API that #12 adds"}',
    '{"kind":"promote","jobId":"<job id>","reason":"ready, and no job at work touches its module"}',
    '```',
    'After the block, say in two or three lines what you saw. With nothing to do, answer an empty block.',
    '',
    `[run] trigger: ${o.trigger}${o.event ? ` (${o.event})` : ''} · at ${o.at}`,
  ].join('\n');
}

/** The text of a job's result: itself when text, else its text fields (an executor's `summary`, `answer`, a test's `echo`). */
export function resultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  return Object.values(result as Record<string, unknown>).filter((v): v is string => typeof v === 'string').join('\n');
}

const KINDS = new Set<string>(WATCHER_ACT_KINDS);
const BLOCK = new RegExp('```' + ACTS_FENCE + '[^\\n]*\\n([\\s\\S]*?)(?:```|$)');

/** One line of the block as an act, or undefined when it is not one. */
function actOf(line: string): WatcherActInput | undefined {
  let v: unknown;
  try { v = JSON.parse(line); } catch { return undefined; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.kind !== 'string' || !KINDS.has(r.kind) || typeof r.reason !== 'string') return undefined;
  const ids = Array.isArray(r.jobIds) && r.jobIds.every((x) => typeof x === 'string') ? (r.jobIds as string[]) : undefined;
  const act: WatcherActInput = {
    kind: r.kind as WatcherActKind, reason: r.reason.slice(0, 500),
    ...(typeof r.jobId === 'string' ? { jobId: r.jobId } : {}), ...(ids ? { jobIds: ids } : {}), ...(typeof r.dependency === 'string' ? { dependency: r.dependency } : {}),
    ...(typeof r.into === 'string' ? { into: r.into } : {}),
  };
  return watcherActProblem(act) === undefined ? act : undefined;
}

/**
 * The acts of a run's result: each line of its first `watcher-acts` block that is a well-formed act, at most MAX_RUN_ACTS.
 * `dropped`: the lines that were not, and those past the most. `found`: whether the result had the block.
 */
export function parseWatcherActs(result: unknown): { acts: WatcherActInput[]; dropped: number; found: boolean } {
  const m = BLOCK.exec(resultText(result));
  if (!m) return { acts: [], dropped: 0, found: false };
  const lines = m[1]!.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const read = lines.map(actOf);
  const good = read.filter((a): a is WatcherActInput => a !== undefined);
  const acts = good.slice(0, MAX_RUN_ACTS);
  return { acts, dropped: lines.length - acts.length, found: true };
}

export const RUN_STARTED = 'waiting_room.watcher_run_started';
export const RUN_ENDED = 'waiting_room.watcher_run_ended';

/** The runs of these events (newest first), each start with its end, newest first; an end with no start among them is left out. */
export function watcherRunsOf(events: readonly DomainEvent[]): WatcherRunView[] {
  const ends = new Map(events.filter((e) => e.type === RUN_ENDED && e.jobId).map((e) => [e.jobId!, e]));
  return events.filter((e) => e.type === RUN_STARTED && e.jobId).map((s): WatcherRunView => {
    const d = s.data, end = ends.get(s.jobId!);
    const ed = end?.data;
    return {
      jobId: s.jobId!, startedAt: s.at, trigger: d.trigger as WatcherTrigger, ...(typeof d.event === 'string' ? { event: d.event } : {}), room: Number(d.room ?? 0), atWork: Number(d.atWork ?? 0),
      ...(end && ed ? { ended: { at: end.at, outcome: ed.outcome as NonNullable<WatcherRunView['ended']>['outcome'], acts: Number(ed.acts ?? 0), dropped: Number(ed.dropped ?? 0), ...(typeof ed.error === 'string' ? { error: ed.error } : {}) } } : {}),
    };
  });
}
