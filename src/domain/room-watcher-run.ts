// The waiting room watcher's runs (issue #3026 part 2, design.md "The waiting room watcher: its runs"): what starts a run —
// a change of what it reads (issue #3374), never the time —, the brief the run's job gets — the room, the jobs at work, what to garden and
// how to answer —, and the watcher acts read back from its result. The run is a look-only direct query; the hopper judges
// the acts it sends as it judges any run's (`recordWatcherRun`); and the trail of runs the room log shows (part 3). Pure.
import type { RoomEntry } from './waiting-room.ts';
import type { RelatedJobs } from './signals.ts';
import type { DomainEvent } from './types.ts';
import type { SessionAnswer } from './checkpoints.ts';
import { contextChanges, sameContext, type WatcherContext } from './room-watcher-context.ts';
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
 * The events that may change what a run reads (issue #3374: they name a run's cause, and count a skip when they changed
 * nothing): a new job, a merged pull request, a job that ended (a lane is free), a wait or hot tag that changed, the room's
 * or the watcher's setting, a dependency hold that ended, and a person's order, hold, release or join.
 */
export const WATCHER_TRIGGER_EVENTS = [
  'job.queued', 'job.pull_request_merged', 'job.finished', 'job.failed', 'job.cancelled',
  'job.room_held', 'job.room_released', 'job.room_returned', 'waiting_room.changed', 'job.dependency_ended',
  'waiting_room.ordered', 'waiting_room.watcher_changed', 'job.room_joined', 'job.room_unjoined',
] as const;
export type WatcherTriggerEvent = (typeof WATCHER_TRIGGER_EVENTS)[number];

/** Whether the watcher is on for some job: its level, or one override, is not off. */
export const watcherOn = (s: RoomWatcherSettings): boolean => s.level !== 'off' || s.overrides.some((o) => o.level !== 'off');

/** The last run, as the trail of runs keeps it. `endedAt` absent: it has not ended. */
export interface WatcherRunMark { jobId: string; startedAt: string; endedAt?: string }

/** A trigger event: its place in the event log, its type, its job, and who did it (`by`, when the event names one). */
export interface TriggerSeen { seq: number; type: string; jobId?: string; by?: string }

/** What a check decides: start a run (its cause and what changed), count a skip (the event that changed nothing), or nothing. */
export type WatcherDecision =
  | { start: { trigger: Extract<WatcherTrigger, 'event' | 'change'>; event?: string; changed: string[] } }
  | { skip: { event: string; events: number } }
  | undefined;

/**
 * Whether to start a run now (issue #3374): never while a run is at work (until it is stale), within the least gap after the
 * last start, or with nothing to garden. Else a run starts only when the context differs from `baseline`, the one the last
 * run left; its cause is the newest trigger event after `afterSeq` that is not the watcher's own (its runs' jobs, its own
 * acts), else `change`. With the context unchanged, such an event is a skip, counted once. Time alone starts nothing.
 */
export function nextRun(o: {
  settings: RoomWatcherSettings; last?: WatcherRunMark; baseline?: WatcherContext; context: WatcherContext; names: ReadonlyMap<string, string>;
  events: readonly TriggerSeen[]; afterSeq: number; ownJobs: ReadonlySet<string>; roomSize: number; now: Date; by: string; minGapMs?: number;
}): WatcherDecision {
  if (!watcherOn(o.settings) || o.roomSize === 0) return undefined;
  const now = o.now.getTime();
  const started = o.last ? Date.parse(o.last.startedAt) : -Infinity;
  if (o.last && !o.last.endedAt && now - started < RUN_STALE_MS) return undefined;
  if (now - started < (o.minGapMs ?? MIN_RUN_GAP_MS)) return undefined;
  const seen = o.events.filter((e) => e.seq > o.afterSeq && !(e.jobId && o.ownJobs.has(e.jobId)) && e.by !== o.by);
  const newest = seen.at(-1);
  if (o.baseline && sameContext(o.baseline, o.context)) return newest ? { skip: { event: newest.type, events: seen.length } } : undefined;
  const changed = contextChanges(o.baseline, o.context, o.names);
  return { start: newest ? { trigger: 'event', event: newest.type, changed } : { trigger: 'change', changed } };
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
export function watcherBrief(o: { room: readonly RoomEntry[]; atWork: readonly AtWork[]; related?: readonly RelatedJobs[]; trigger: WatcherTrigger; event?: string; changed?: readonly string[]; at: string; lead?: string }): string {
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
    `[how to answer] Always start your final message with a fenced block of type ${ACTS_FENCE}, one act per line, each a JSON object, at most ${MAX_RUN_ACTS} acts. Put the block first: a long answer is cut at its end. With nothing to do, send the block empty: the line \`\`\`${ACTS_FENCE}, then the line \`\`\`. An answer with no block counts as a failed run. Kinds: ${WATCHER_ACT_KINDS.join(', ')}. Each act has "kind" and a short "reason" (one sentence). promote, flag, hold and skip name "jobId"; link names "jobId" and "dependency" as owner/name#N; join names "jobId" and "into", the job it joins; reorder names "jobIds", the room order you want. For example:`,
    '```' + ACTS_FENCE,
    '{"kind":"link","jobId":"<job id>","dependency":"owner/name#12","reason":"its issue extends the API that #12 adds"}',
    '{"kind":"promote","jobId":"<job id>","reason":"ready, and no job at work touches its module"}',
    '```',
    'After the block, say in two or three lines what you saw.',
    '',
    ...(o.changed?.length ? ['[what changed since the last run] Look at these first.', ...o.changed.map((c) => `- ${c}`), ''] : []),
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
/** What a pane puts before a line of the answer: its indent, Claude's bullet, a tool result's corner, a quote. */
const LEAD = /^[\s●⎿│>]+/;
/** A line that starts an act when no block is found: a JSON object that names its kind. */
const ACT_START = /^\{\s*"kind"\s*:/;
/** A line that says, with no block, that the run has nothing to do (issue #3419): an explicit no-op. */
const NO_OP = /^(?:no acts|nothing to do)[.!]?$/i;

/** One act as JSON, or undefined when it is not one. */
function actOf(json: string): WatcherActInput | undefined {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return undefined; }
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

/** Whether `text` is a whole JSON object so far: its braces close outside strings. */
function closes(text: string): boolean {
  let depth = 0, inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) { if (ch === '\\') i++; else if (ch === '"') inString = false; }
    else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return true;
  }
  return false;
}

/**
 * The pieces of one act wrapped over lines, joined back. A wrap at a space lost the space: a piece with a space in it
 * broke at one, so it joins with a space; a piece with none broke inside one long word (an id), so it joins with none.
 * Each other way is tried too, so a wrong guess still reads.
 */
function joined(pieces: readonly string[]): WatcherActInput | undefined {
  const guess = pieces.reduce((t, p, i) => (i === 0 ? p : t + (/\s/.test(pieces[i - 1]!) ? ' ' : '') + p), '');
  return actOf(guess) ?? actOf(pieces.join('')) ?? actOf(pieces.join(' '));
}

/**
 * The candidate acts of `lines`, each an act or undefined: a line that starts an object takes the lines after it until its
 * braces close (a pane wrapped it); `every`: a line that starts no object is a candidate too (a block's line that is no act).
 */
function candidates(lines: readonly string[], every: boolean): (WatcherActInput | undefined)[] {
  const out: (WatcherActInput | undefined)[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const starts = every ? line.startsWith('{') : ACT_START.test(line);
    if (!starts) { if (every) out.push(undefined); continue; }
    const pieces = [line];
    while (!closes(pieces.join('')) && i + 1 < lines.length && !lines[i + 1]!.startsWith('{') && pieces.length < 20) pieces.push(lines[++i]!);
    out.push(joined(pieces));
  }
  return out;
}

/**
 * The acts of a run's answer, at most MAX_RUN_ACTS: each line of its first `watcher-acts` block that is a well-formed act,
 * an act a pane or a long line wrapped over lines joined back. With no block (a screen loses a fence, issue #3328), each
 * JSON object of the answer that starts a line and names its kind. `dropped`: the candidates that were no act, and those
 * past the most. `found`: the block was there, or acts were. A result its run marks `answerUnread` (its pane's text, not
 * its agent session's, issue #3328) is read as no answer.
 */
export function parseWatcherActs(result: unknown): { acts: WatcherActInput[]; dropped: number; found: boolean } {
  if (result && typeof result === 'object' && typeof (result as Record<string, unknown>).answerUnread === 'string') return { acts: [], dropped: 0, found: false };
  const text = resultText(result);
  const m = BLOCK.exec(text);
  const lines = (m ? m[1]! : text).split('\n').map((l) => l.replace(LEAD, '').trim()).filter((l) => l !== '');
  const read = candidates(lines, m !== null);
  const good = read.filter((a): a is WatcherActInput => a !== undefined);
  const acts = good.slice(0, MAX_RUN_ACTS);
  return { acts, dropped: read.length - acts.length, found: m !== null || acts.length > 0 || lines.some((l) => NO_OP.test(l)) };
}

/** The most of an unread answer the run's end keeps: enough to show an agent's own error. */
const ANSWER_SHOWN = 240;

/**
 * Why a run's answer gave no acts (issue #3419), for its end's `error`: why its agent session was not read, else what the
 * answer said, so an agent's own error (as "Not logged in") shows in place of one message for every such run.
 */
export function unreadWhy(result: unknown): string {
  const unread = result && typeof result === 'object' ? (result as Record<string, unknown>).answerUnread : undefined;
  if (typeof unread === 'string') return unread;
  const said = resultText(result).replace(/\s+/g, ' ').trim();
  if (!said) return 'its answer was empty';
  return `its answer had no ${ACTS_FENCE} block: ${said.length > ANSWER_SHOWN ? `${said.slice(0, ANSWER_SHOWN)}…` : said}`;
}

/** Claude's prompt with no credential: what its pane shows under the input box. */
const NOT_SIGNED_IN = /Not logged in · (?:Please )?run \/login/i;

/** Whether the job is a waiting room watcher run's. */
export const isWatcherRun = (job: { source?: { labels?: readonly string[] } }): boolean => job.source?.labels?.includes(WATCHER_RUN_LABEL) === true;

/**
 * A watcher run's outcome with its answer read from its agent session (issue #3328): a pane's result (it names its
 * `paneId`) gets the session's final answer as its `summary`, or, with none, `answerUnread` (why), so the pane's screen —
 * which loses the block's fence and wraps its lines — is never read for acts. Any other outcome is as it was: a print-mode
 * executor's result is the agent's own answer already.
 */
export function withSessionAnswer<O extends { kind: string; result?: unknown }>(outcome: O, read: SessionAnswer | undefined): O {
  if (outcome.kind !== 'finished' || !outcome.result || typeof outcome.result !== 'object' || !('paneId' in outcome.result)) return outcome;
  const result = outcome.result as Record<string, unknown>;
  if (read?.answer !== undefined) return { ...outcome, result: { ...result, summary: read.answer } };
  // An agent with no credential writes no session: its pane says so (issue #3419), and that is the run's real error.
  const why = typeof result.summary === 'string' && NOT_SIGNED_IN.test(result.summary)
    ? 'its agent is not logged in: its pane says "Not logged in · Run /login"'
    : read?.none ?? 'its agent session was not read';
  return { ...outcome, result: { ...result, answerUnread: why } };
}

export const RUN_STARTED = 'waiting_room.watcher_run_started';
export const RUN_ENDED = 'waiting_room.watcher_run_ended';
export const RUN_SKIPPED = 'waiting_room.watcher_run_skipped';
/** The routine check on a change (issue #3580): the clear acts it proposed, and whether a run was needed. */
export const RUN_CHECKED = 'waiting_room.watcher_checked';

/** The runs of these events (newest first), each start with its end, newest first; an end with no start among them is left out. */
export function watcherRunsOf(events: readonly DomainEvent[]): WatcherRunView[] {
  const ends = new Map(events.filter((e) => e.type === RUN_ENDED && e.jobId).map((e) => [e.jobId!, e]));
  return events.filter((e) => e.type === RUN_STARTED && e.jobId).map((s): WatcherRunView => {
    const d = s.data, end = ends.get(s.jobId!);
    const ed = end?.data;
    return {
      jobId: s.jobId!, startedAt: s.at, trigger: d.trigger as WatcherTrigger, ...(typeof d.event === 'string' ? { event: d.event } : {}), room: Number(d.room ?? 0), atWork: Number(d.atWork ?? 0),
      ...(typeof d.fingerprint === 'string' ? { fingerprint: d.fingerprint } : {}), ...(Array.isArray(d.changed) ? { changed: d.changed.filter((x): x is string => typeof x === 'string') } : {}),
      ...(end && ed ? { ended: { at: end.at, outcome: ed.outcome as NonNullable<WatcherRunView['ended']>['outcome'], acts: Number(ed.acts ?? 0), dropped: Number(ed.dropped ?? 0), ...(typeof ed.error === 'string' ? { error: ed.error } : {}) } } : {}),
    };
  });
}
