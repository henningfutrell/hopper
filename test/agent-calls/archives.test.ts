// The transcript archives (issue #3320) over the real store: a job's archive, written as it ends, holds its agent session,
// its subagents and its supporting calls, with a manifest row each, and each entry reads as turns; a supporting call made
// after the job ended is added to it, and a record the agent-call retention removed stays in it; the checkpoint's cleanup
// leaves it; a watcher run that acted on the job is listed in it; the calls that named no job go into a daily archive;
// the sweep removes only the archives past their retention.
import { gzipSync } from 'node:zlib';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createTranscriptArchives, readArchive } from '../../src/agent-calls/archives.ts';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import type { AgentCallAsk } from '../../src/domain/agent-calls.ts';
import type { UserStore } from '../../src/domain/ports.ts';
import { entryTurns, jobArchiveId, type TranscriptArchiveManifest } from '../../src/domain/transcript-archives.ts';
import { fixedClock, spec, useTempStore } from '../store/helpers.ts';

const t = useTempStore();

const line = (o: object): string => JSON.stringify(o);
const sessionLog = (prompt: string, answer: string): string => [
  line({ type: 'user', timestamp: '2026-12-09T10:00:00.000Z', message: { content: prompt } }),
  line({ type: 'assistant', timestamp: '2026-12-09T10:00:01.000Z', message: { content: [{ type: 'text', text: answer }] } }),
].join('\n');
const subagentLog = line({ type: 'assistant', isSidechain: true, timestamp: '2026-12-09T10:00:02.000Z', message: { content: [{ type: 'text', text: 'Subagent found it.' }] } });
const gz = (text: string): Buffer => gzipSync(Buffer.from(text, 'utf8'));

const ask = (jobId: string | undefined, subsystem = 'tldr'): AgentCallAsk => ({
  class: 'supporting', caller: { subsystem, actor: { kind: 'hopper' } }, callee: { harness: 'claude-code', requestedModel: 'haiku' },
  ...(jobId ? { scope: { jobId } } : {}), prompt: `Sum up the card (${subsystem}).`,
});

function setup(at = '2026-12-09T10:00:00.000Z') {
  const clock = fixedClock(at), store = t.open(t.url(), clock);
  let n = 0;
  const calls = createAgentCalls({ repo: store.agentCalls, settings: () => store.settings.getAgentCalls(), clock, id: () => `call-${++n}`, warn: () => undefined });
  const archives = createTranscriptArchives({ store, clock, warn: () => undefined });
  return { store, clock, calls, archives };
}

const manifestOf = (zip: Buffer): TranscriptArchiveManifest => JSON.parse(strFromU8(unzipSync(zip)['manifest.json']!)) as TranscriptArchiveManifest;
const finish = (store: UserStore, id: string, at: string): void => {
  store.jobs.update(id, { status: 'finished', finishedAt: at });
  store.events.append({ type: 'job.finished', jobId: id, data: { result: 'done' } });
};

describe('a job\'s transcript archive', () => {
  it('holds its session, its subagents and its supporting calls when it ends, each with its manifest row, each read as turns', async () => {
    const { store, clock, calls, archives } = setup();
    const job = store.jobs.create(spec, 1);
    store.jobs.update(job.id, { status: 'running', startedAt: '2026-12-09T09:59:00.000Z' });
    store.checkpoints.put({ jobId: job.id, at: '2026-12-09T09:50:00.000Z', patch: gz(''), session: gz(sessionLog('Old prompt', 'Old answer')) });
    await calls.record(ask(job.id), async () => ({ value: 1, text: 'A short TL;DR.', use: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, costUsd: 0.001 } }));
    // As the run ends: the session read then is newer than the checkpoint's.
    clock.set('2026-12-09T10:05:00.000Z');
    const open = await archives.write(job.id, { session: gz(sessionLog('Fix the bug', 'Fixed.')), subagents: gz(subagentLog), readAt: '2026-12-09T10:05:00.000Z' });
    expect(open).toMatchObject({ kind: 'job', jobId: job.id, ended: false, entries: 3 });
    finish(store, job.id, '2026-12-09T10:06:00.000Z');
    clock.set('2026-12-09T10:06:00.000Z');
    expect((await archives.pass()).written).toBe(1);

    const kept = store.transcriptArchives.get(jobArchiveId(job.id))!;
    expect(kept).toMatchObject({ ended: true, at: '2026-12-09T10:06:00.000Z', callsThrough: '2026-12-09T10:00:00.000Z' });
    const zip = store.transcriptArchives.zip(kept.id)!;
    const files = unzipSync(zip);
    expect(Object.keys(files).sort()).toEqual(['calls/2026-12-09T10-00-00-000Z-tldr-call-1.json', 'job/session.jsonl', 'job/subagents.jsonl', 'manifest.json']);
    const m = manifestOf(zip);
    expect(m.entries.map((e) => [e.kind, e.class, e.caller.subsystem])).toEqual([['session', 'job', 'job'], ['subagents', 'job', 'job'], ['call', 'supporting', 'tldr']]);
    expect(m.entries[2]).toMatchObject({ callId: 'call-1', callee: { requestedModel: 'haiku' }, use: { input: 10, output: 2, costUsd: 0.001 }, startedAt: '2026-12-09T10:00:00.000Z', outcome: 'answered' });
    for (const e of m.entries) {
      const read = await readArchive(zip, e.path);
      expect(entryTurns(e, read.text!).length).toBeGreaterThan(0);
    }
    expect(entryTurns(m.entries[0]!, strFromU8(files['job/session.jsonl']!))[0]).toMatchObject({ prompt: 'Fix the bug', parts: [{ kind: 'text', text: 'Fixed.' }] });
    expect(entryTurns(m.entries[1]!, strFromU8(files['job/subagents.jsonl']!))[0]!.parts).toEqual([{ kind: 'text', text: 'Subagent found it.' }]);
    expect(entryTurns(m.entries[2]!, strFromU8(files[m.entries[2]!.path!]!))[0]).toMatchObject({ prompt: 'Sum up the card (tldr).', parts: [{ kind: 'text', text: 'A short TL;DR.' }] });
    store.close();
  });

  it('adds a supporting call made after the job ended, and keeps a record the agent-call retention removed', async () => {
    const { store, clock, calls, archives } = setup();
    const job = store.jobs.create(spec, 1);
    await calls.record(ask(job.id, 'fencing'), async () => ({ value: 1, text: 'Fenced.' }));
    finish(store, job.id, '2026-12-09T10:01:00.000Z');
    clock.set('2026-12-09T10:01:00.000Z');
    await archives.pass();
    expect(manifestOf(store.transcriptArchives.zip(jobArchiveId(job.id))!).entries.map((e) => e.caller.subsystem)).toEqual(['fencing']);

    // A completion model review of the ended job, later; meanwhile the fence's record went past the agent-call retention.
    clock.set('2026-12-09T12:00:00.000Z');
    await calls.record(ask(job.id, 'completion-review'), async () => ({ value: 1, text: 'Looks done.' }));
    store.agentCalls.prune('2026-12-09T11:00:00.000Z');
    expect(store.agentCalls.list({ jobId: job.id }).map((r) => r.caller.subsystem)).toEqual(['completion-review']);
    clock.set('2026-12-09T12:10:00.000Z');
    expect((await archives.pass()).written).toBe(1);
    expect(manifestOf(store.transcriptArchives.zip(jobArchiveId(job.id))!).entries.map((e) => e.caller.subsystem)).toEqual(['fencing', 'completion-review']);
    // Nothing new: the next pass writes it no more.
    clock.set('2026-12-09T12:20:00.000Z');
    expect((await archives.pass()).written).toBe(0);
    store.close();
  });

  it('stays when the checkpoint is removed, and a later write keeps the session it held', async () => {
    const { store, clock, archives } = setup();
    const job = store.jobs.create(spec, 1);
    store.checkpoints.put({ jobId: job.id, at: '2026-12-09T09:50:00.000Z', patch: gz(''), session: gz(sessionLog('Do it', 'Done.')) });
    finish(store, job.id, '2026-12-09T10:00:00.000Z');
    await archives.write(job.id);
    // Seven days on, the checkpoint cleanup removes the checkpoint.
    clock.set('2026-12-16T10:00:00.000Z');
    store.checkpoints.remove(job.id);
    await archives.write(job.id);
    const zip = store.transcriptArchives.zip(jobArchiveId(job.id))!;
    expect(strFromU8(unzipSync(zip)['job/session.jsonl']!)).toContain('Do it');
    expect(manifestOf(zip).entries).toEqual([expect.objectContaining({ kind: 'session', readAt: '2026-12-09T09:50:00.000Z' })]);
    store.close();
  });

  it('lists a watcher run that acted on the job, and the run job has an archive of its own', async () => {
    const { store, calls, archives } = setup();
    const job = store.jobs.create(spec, 1), run = store.jobs.create(spec, 1);
    store.watcherActs.keep({ id: 'act-1', runId: 'run-1', runJobId: run.id, at: '2026-12-09T09:55:00.000Z', trigger: 'sweep', level: 'advisory', kind: 'flag', reason: 'stale', jobId: job.id, outcome: 'suggested' });
    store.checkpoints.put({ jobId: run.id, at: '2026-12-09T09:56:00.000Z', patch: gz(''), session: gz(sessionLog('Garden the room', 'Flag it.')) });
    await calls.record(ask(job.id), async () => ({ value: 1, text: 'TL;DR.' }));
    finish(store, run.id, '2026-12-09T09:57:00.000Z');
    finish(store, job.id, '2026-12-09T10:00:00.000Z');
    await archives.pass();
    expect(manifestOf(store.transcriptArchives.zip(jobArchiveId(job.id))!).entries.filter((e) => e.kind === 'run')).toEqual([
      { kind: 'run', class: 'supporting', caller: { subsystem: 'room-watcher', actor: { kind: 'agent', id: run.id } }, callee: {}, startedAt: '2026-12-09T09:55:00.000Z', jobId: run.id },
    ]);
    expect(manifestOf(store.transcriptArchives.zip(jobArchiveId(run.id))!).entries.map((e) => e.kind)).toEqual(['session']);
    store.close();
  });

  it('puts the supporting calls that named no job into a daily archive once their day ended', async () => {
    const { store, clock, calls, archives } = setup('2026-12-08T15:00:00.000Z');
    await calls.record(ask(undefined, 'lane-count'), async () => ({ value: 1, text: 'Two lanes.' }));
    clock.set('2026-12-09T01:00:00.000Z');
    await archives.pass();
    const day = store.transcriptArchives.get('daily:2026-12-08')!;
    expect(day).toMatchObject({ kind: 'daily', day: '2026-12-08', at: '2026-12-09T00:00:00.000Z', entries: 1 });
    expect(manifestOf(store.transcriptArchives.zip(day.id)!).entries.map((e) => e.caller.subsystem)).toEqual(['lane-count']);
    store.close();
  });

  it('is removed by the sweep only once past its retention, which Settings sets', async () => {
    const { store, clock, archives } = setup();
    const old = store.jobs.create(spec, 1), recent = store.jobs.create(spec, 1);
    for (const [job, at] of [[old, '2026-10-01T10:00:00.000Z'], [recent, '2026-12-01T10:00:00.000Z']] as const) {
      store.checkpoints.put({ jobId: job.id, at, patch: gz(''), session: gz(sessionLog('Go', 'Gone.')) });
      store.jobs.update(job.id, { status: 'finished', finishedAt: at });
      await archives.write(job.id);
    }
    store.settings.setAgentCalls({ on: true, retentionDays: 30, maxRecordBytes: 1024 * 1024, archiveRetentionDays: 30, readLogRetentionDays: 365 });
    clock.set('2026-12-09T10:00:00.000Z');
    expect((await archives.pass()).pruned).toBe(1);
    expect(store.transcriptArchives.get(jobArchiveId(old.id))).toBeUndefined();
    expect(store.transcriptArchives.get(jobArchiveId(recent.id))).toBeDefined();
    store.close();
  });
});
