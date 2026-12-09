// Issue #3026 part 2: the waiting room watcher's runs, the pure part — when a run starts (an event since the last start that
// is not the watcher's own, else the sweep; never while a run is at work, within the least gap, or with nothing to garden),
// the brief its job gets, and the acts read back from its result; and the trail of runs the room log shows (part 3).
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROOM_WATCHER, type RoomWatcherSettings } from '../../src/domain/room-watcher.ts';
import { MAX_RUN_ACTS, MIN_RUN_GAP_MS, nextRun, parseWatcherActs, RUN_STALE_MS, watcherBrief, watcherOn, watcherRunsOf, type TriggerSeen } from '../../src/domain/room-watcher-run.ts';
import type { RoomEntry } from '../../src/domain/waiting-room.ts';
import type { DomainEvent } from '../../src/domain/types.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const BY = 'waiting room watcher';
const next = (o: { settings?: RoomWatcherSettings; last?: { jobId: string; startedAt: string; endedAt?: string }; events?: TriggerSeen[]; own?: string[]; room?: number }) =>
  nextRun({ settings: o.settings ?? DEFAULT_ROOM_WATCHER, ...(o.last ? { last: o.last } : {}), events: o.events ?? [], ownJobs: new Set(o.own ?? []), roomSize: o.room ?? 1, now: NOW, by: BY });

describe('when a watcher run starts (issue #3026 part 2)', () => {
  it('sweeps at once with no run before, and again once sweepMinutes passed', () => {
    expect(next({})).toEqual({ trigger: 'sweep' });
    expect(next({ last: { jobId: 'r1', startedAt: ago(4 * 60_000), endedAt: ago(3 * 60_000) } })).toBeUndefined();
    expect(next({ last: { jobId: 'r1', startedAt: ago(5 * 60_000), endedAt: ago(4 * 60_000) } })).toEqual({ trigger: 'sweep' });
  });

  it('starts on an event since the last start, but not on its own runs\' jobs or its own releases', () => {
    const last = { jobId: 'r1', startedAt: ago(2 * 60_000), endedAt: ago(90_000) };
    expect(next({ last, events: [{ type: 'job.finished', at: ago(60_000), jobId: 'r1' }], own: ['r1'] })).toBeUndefined();
    expect(next({ last, events: [{ type: 'job.room_released', at: ago(60_000), jobId: 'j2', by: BY }] })).toBeUndefined();
    expect(next({ last, events: [{ type: 'job.queued', at: ago(3 * 60_000), jobId: 'j3' }] })).toBeUndefined();
    expect(next({ last, events: [{ type: 'job.pull_request_merged', at: ago(60_000), jobId: 'j4' }] })).toEqual({ trigger: 'event', event: 'job.pull_request_merged' });
  });

  it('starts nothing while a run is at work (until it is stale), within the least gap, with an empty room, or with the watcher off', () => {
    const events = [{ type: 'job.queued', at: ago(1000), jobId: 'j1' }];
    expect(next({ last: { jobId: 'r1', startedAt: ago(10 * 60_000) }, events })).toBeUndefined();
    expect(next({ last: { jobId: 'r1', startedAt: ago(RUN_STALE_MS) }, events })).toEqual({ trigger: 'event', event: 'job.queued' });
    expect(next({ last: { jobId: 'r1', startedAt: ago(MIN_RUN_GAP_MS - 1000), endedAt: ago(5000) }, events })).toBeUndefined();
    expect(next({ room: 0 })).toBeUndefined();
    expect(next({ settings: { ...DEFAULT_ROOM_WATCHER, level: 'off' } })).toBeUndefined();
  });

  it('is on when one override is not off', () => {
    const off = { ...DEFAULT_ROOM_WATCHER, level: 'off' as const };
    expect(watcherOn(off)).toBe(false);
    expect(watcherOn({ ...off, overrides: [{ scope: 'repo', name: 'octo/app', level: 'advisory' }] })).toBe(true);
  });
});

describe('a watcher run\'s brief and acts (issue #3026 part 2)', () => {
  const entry: RoomEntry = { jobId: 'j1', title: 'Add the API', repo: 'octo/app', number: 31, source: 'github', priority: 50, queuedAt: ago(1000), kind: 'default', reason: 'waiting room: waits for a person', ready: true, on: [], dependsOn: [{ repo: 'octo/app', number: 30, url: 'u', state: 'open' }] };

  it('lists the room and the jobs at work, and says how to answer', () => {
    const brief = watcherBrief({ room: [entry], atWork: [{ jobId: 'w1', title: 'Change the schema', repo: 'octo/app', number: 30, status: 'running' }], trigger: 'event', event: 'job.queued', at: NOW.toISOString(), lead: '{"op":"echo"}' });
    const lines = brief.split('\n');
    expect(lines[0]).toBe('{"op":"echo"}');
    expect(brief).toContain('"jobId":"j1","issue":"octo/app#31","title":"Add the API"');
    expect(brief).toContain('"dependsOn":["octo/app#30 open"]');
    expect(brief).toContain('{"jobId":"w1","issue":"octo/app#30","title":"Change the schema","status":"running"}');
    expect(brief).toContain('```watcher-acts');
    expect(brief).toContain('trigger: event (job.queued)');
    expect(brief).not.toContain('[related triggers]');
  });

  it('lists the related triggers, and says how to join them (issue #3164 part 2)', () => {
    const brief = watcherBrief({ room: [entry], atWork: [], related: [{ link: { kind: 'pull-request', ref: 'octo/app#9' }, jobIds: ['j1', 'w1'] }], trigger: 'sweep', at: NOW.toISOString() });
    expect(brief).toContain('[related triggers] 1 group(s)');
    expect(brief).toContain('{"link":"pull-request:octo/app#9","jobIds":["j1","w1"]}');
    expect(brief).toContain('join names "jobId" and "into"');
  });

  it('reads the acts of the block, drops what is no act, and takes at most the most', () => {
    const text = ['```watcher-acts',
      '{"kind":"promote","jobId":"j1","reason":"ready"}',
      '{"kind":"link","jobId":"j2","dependency":"octo/app#30","reason":"needs the schema"}',
      '{"kind":"link","jobId":"j2","dependency":"#30","reason":"bad ref"}',
      'not json',
      '{"kind":"reorder","jobIds":["j2","j1"],"reason":"chain"}',
      '{"kind":"join","jobId":"j3","into":"j1","reason":"the same pull request"}',
      '```', 'I promoted one job.'].join('\n');
    const got = parseWatcherActs({ summary: text, paneId: 'p' });
    expect(got).toMatchObject({ found: true, dropped: 2 });
    expect(got.acts).toEqual([
      { kind: 'promote', jobId: 'j1', reason: 'ready' },
      { kind: 'link', jobId: 'j2', dependency: 'octo/app#30', reason: 'needs the schema' },
      { kind: 'reorder', jobIds: ['j2', 'j1'], reason: 'chain' },
      { kind: 'join', jobId: 'j3', into: 'j1', reason: 'the same pull request' },
    ]);
    const many = ['```watcher-acts', ...Array.from({ length: MAX_RUN_ACTS + 2 }, (_, i) => JSON.stringify({ kind: 'flag', jobId: `j${i}`, reason: 'thin' }))].join('\n');
    expect(parseWatcherActs(many)).toMatchObject({ dropped: 2, acts: { length: MAX_RUN_ACTS } });
    expect(parseWatcherActs('no block here')).toEqual({ acts: [], dropped: 0, found: false });
    expect(parseWatcherActs(null)).toEqual({ acts: [], dropped: 0, found: false });
  });
});

describe('the trail of runs (issue #3026 part 3)', () => {
  const ev = (seq: number, type: string, jobId: string, at: string, data: Record<string, unknown>) => ({ seq, type, jobId, at, data }) as unknown as DomainEvent;
  it('pairs each start with its end, newest first; a run at work has no end', () => {
    const events = [
      ev(5, 'waiting_room.watcher_run_started', 'r3', ago(10_000), { trigger: 'event', event: 'job.queued', room: 3, atWork: 1 }),
      ev(4, 'waiting_room.watcher_run_ended', 'r2', ago(60_000), { outcome: 'failed', acts: 0, dropped: 0, error: 'cancelled' }),
      ev(3, 'waiting_room.watcher_run_started', 'r2', ago(120_000), { trigger: 'sweep', room: 2, atWork: 0 }),
      ev(2, 'waiting_room.watcher_run_ended', 'r1', ago(400_000), { outcome: 'recorded', acts: 2, dropped: 1 }),
      ev(1, 'waiting_room.watcher_run_started', 'r1', ago(500_000), { trigger: 'sweep', room: 2, atWork: 0 }),
      ev(0, 'waiting_room.watcher_run_ended', 'r0', ago(900_000), { outcome: 'recorded', acts: 0, dropped: 0 }),
    ];
    expect(watcherRunsOf(events)).toEqual([
      { jobId: 'r3', startedAt: ago(10_000), trigger: 'event', event: 'job.queued', room: 3, atWork: 1 },
      { jobId: 'r2', startedAt: ago(120_000), trigger: 'sweep', room: 2, atWork: 0, ended: { at: ago(60_000), outcome: 'failed', acts: 0, dropped: 0, error: 'cancelled' } },
      { jobId: 'r1', startedAt: ago(500_000), trigger: 'sweep', room: 2, atWork: 0, ended: { at: ago(400_000), outcome: 'recorded', acts: 2, dropped: 1 } },
    ]);
  });
});
