// Issue #3595: the hopper's GitHub issue intake is the work engine's first plugin. A GitHub source's listed item goes
// through `submitWork` as a canonical work item, the internal dispatcher delivers its event to the hopper's intake
// subscriber, and that subscriber offers the item to the host as before. The central integration config names both.
// The same item twice in one pass is one event: the second is a duplicate, and the host is offered it once.
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkEngine, type NormalizedEvent } from '../../packages/work-engine/src/index.ts';
import { createEngineIntake, GITHUB_INTAKE_PLUGIN, HOPPER_INTAKE, HOPPER_INTEGRATIONS } from '../../src/sources/engine-intake.ts';
import { SourceError } from '../../src/domain/ports.ts';
import { requestHash } from '../../src/domain/intake-origin.ts';
import type { HandoffResolution, Job } from '../../src/domain/types.ts';
import type { SourceItem } from '../../src/domain/ports.ts';
import { createSourceSync } from '../../src/sources/sync.ts';
import { createFakeSource, createWorld, item, settle } from './sync-support.ts';

const POLL = 60 * 60_000;
const KEY = 'https://github.com/owner/repo/issues/7';
let sync: ReturnType<typeof createSourceSync> | undefined;
afterEach(async () => { await sync?.stop(); sync = undefined; });

async function setup(items: SourceItem[] = [], kind = 'github-account') {
  const world = createWorld();
  const source = createFakeSource('github');
  (source as { kind: string }).kind = kind;
  source.items = items;
  const engine = createWorkEngine();
  // An outside observer of the engine's events: it knows no producer, as the dispatcher promises.
  const seen: NormalizedEvent[] = [];
  engine.register({ manifest: { id: 'observer', version: '1', capabilities: { webhooks: false, polling: false, twoWay: false, freeForm: false }, subscriptions: [] } });
  engine.subscribe('observer', { event_type: 'work_item.*' }, (e) => { seen.push(e); });
  sync = createSourceSync({ sources: [source], host: world.host, clock: world.clock, pollMs: () => POLL, workEngine: engine, owner: 'user-1' });
  sync.start();
  await settle();
  return { world, source, engine, seen, sync };
}

describe('GitHub issue intake through the work engine (issue #3595)', () => {
  it('the central integration config names the GitHub intake plugin and the hopper intake subscriber', async () => {
    expect(HOPPER_INTEGRATIONS.integrations.map((i) => [i.id, i.kind])).toEqual([[GITHUB_INTAKE_PLUGIN, 'plugin'], [HOPPER_INTAKE, 'consumer']]);
    const { engine } = await setup();
    expect(engine.registry.get(GITHUB_INTAKE_PLUGIN)).toMatchObject({ capabilities: { polling: true } });
    expect(engine.registry.get(HOPPER_INTAKE)?.subscriptions).toEqual(HOPPER_INTEGRATIONS.integrations[1]?.subscriptions);
  });

  it('a listed issue is submitted, dispatched to the hopper intake subscriber, and becomes one job', async () => {
    const { world, engine, seen, sync } = await setup([item(KEY, { title: 'Fix it', body: 'the body', repo: 'owner/repo', number: 7, origin: 'trusted', visibility: 'public' })]);
    expect(world.calls.ingest.map((i) => i.key)).toEqual([KEY]);
    expect(world.jobs.size).toBe(1);
    expect(seen.map((e) => [e.event_type, e.source, e.source_kind, e.work_item_id, e.untrusted_content])).toEqual([['work_item.created', 'github', 'github-account', KEY, false]]);
    expect(engine.workItem(KEY)).toMatchObject({
      kind: 'issue', title: 'Fix it', private: false, repo_or_goal: { type: 'repo', repo: 'owner/repo' },
      provenance: { plugin_id: GITHUB_INTAKE_PLUGIN, source_url: KEY }, trust: { level: 'trusted' },
      source_identities: [{ source: 'github', source_kind: 'github-account', source_key: KEY }],
      attribution: { owner_user: 'user-1', app: 'hopper' },
    });
    expect(engine.workItem(KEY)?.content_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    // The next pass offers it again: the job that follows it is refreshed, and no second job is made.
    await sync.syncNow();
    expect(seen.map((e) => e.event_type)).toEqual(['work_item.created', 'work_item.updated']);
    expect(world.calls.refresh.map(([id]) => id)).toEqual(['job-1']);
    expect(world.jobs.size).toBe(1);
  });

  it('an issue not of a trusted origin is marked as untrusted text, and kept private when its visibility is unknown', async () => {
    const { engine, seen } = await setup([item(KEY)]);
    expect(seen[0]?.untrusted_content).toBe(true);
    expect(engine.workItem(KEY)).toMatchObject({ trust: { level: 'untrusted' }, private: true, repo_or_goal: { type: 'goal', goal: `title ${KEY}` } });
  });

  it('the same issue twice in one pass is one event: the duplicate is not offered again', async () => {
    const { world, seen } = await setup([item(KEY), item(KEY)]);
    expect(seen).toHaveLength(1);
    expect(world.calls.ingest).toHaveLength(1);
    expect(world.calls.refresh).toEqual([]);
  });

  it('a source of another kind does not go through the engine', async () => {
    const { world, engine, seen } = await setup([item(KEY)], 'gitlab-account');
    expect(world.jobs.size).toBe(1);
    expect(seen).toEqual([]);
    expect(engine.workItem(KEY)).toBeUndefined();
  });

  it('an intake that throws still fails the sync, with its own error', async () => {
    const { world, source, sync } = await setup();
    world.host.ingest = () => { throw new Error('the store is away'); };
    source.items = [item(KEY)];
    await sync.syncNow();
    expect(sync.statuses()[0]).toMatchObject({ state: 'error', lastError: expect.stringContaining('the store is away') });
  });
});

// Issue #3595 part 2: the intake flow's outbound writes go through the engine's `writeBack`, and the GitHub intake
// plugin's `executeOutbound` carries each out at the source, as the sync loop did before.
describe('GitHub intake write-backs through the work engine (issue #3595)', () => {
  const reportAction = (kind: string, jobId = 'job-1') => ({
    kind: 'outbound', action: { plugin_id: GITHUB_INTAKE_PLUGIN, work_item_id: KEY, action_type: `report.${kind}`, idempotency_key: expect.any(String), payload: { job_id: jobId, report: kind } },
  });

  it("a job's claim and end go to the source through writeBack and the plugin's executeOutbound", async () => {
    const { world, source, engine } = await setup([item(KEY)]);
    expect(source.reports.map((r) => r.kind)).toEqual(['claimed']);
    expect(engine.writeBacksOf(KEY)).toEqual([reportAction('claimed')]);
    world.patchJob('job-1', { status: 'finished' });
    world.emit('job.finished', 'job-1', { result: 'ok' });
    await settle();
    expect(source.reports.map((r) => r.kind)).toEqual(['claimed', 'finished']);
    expect(engine.writeBacksOf(KEY)).toEqual([reportAction('claimed'), reportAction('finished')]);
    // The source's own answer is still the job's source state.
    expect(world.jobs.get('job-1')?.sourceState?.source).toEqual({ n2: 'finished' });
  });

  it('a failed report keeps its kind: a permanent one is not tried again, a transient one is', async () => {
    const world = createWorld();
    const source = createFakeSource('github');
    (source as { kind: string }).kind = 'github';
    source.items = [item(KEY)];
    source.reportErrors = [new SourceError('gone', true, 404)];
    const engine = createWorkEngine();
    sync = createSourceSync({ sources: [source], host: world.host, clock: world.clock, pollMs: () => POLL, workEngine: engine });
    sync.start();
    await settle();
    expect(world.jobs.get('job-1')?.sourceState?.sync).toMatchObject({ claimReported: true, permanentErrors: [{ kind: 'claimed', message: 'gone' }] });
    source.reportErrors = [new SourceError('busy', false, 502)];
    world.patchJob('job-1', { status: 'finished' });
    world.emit('job.finished', 'job-1', {});
    await settle();
    expect(source.reports).toEqual([]);
    await sync.syncNow();
    expect(source.reports.map((r) => r.kind)).toEqual(['finished']);
    expect(engine.writeBacksOf(KEY)).toEqual([reportAction('finished')]);
  });

  it('after a restart the engine holds no item: the report restores it from the job and its snapshot first', async () => {
    const { world, source, engine, seen, sync } = await setup();
    (world.store as { itemSnapshots: unknown }).itemSnapshots = {
      get: (key: string) => (key === KEY ? { key, title: 'Fix it', body: 'the approved body', comments: [], hash: 'h', recordedAt: 'then', reason: 'intake' } : undefined),
    };
    world.jobs.set('job-1', {
      id: 'job-1', spec: { executor: 'test', payload: {} }, priority: 50, approved: false, attempts: 1, status: 'running',
      createdAt: 'then', updatedAt: 'then',
      source: { source: 'github', kind: 'github-account', key: KEY, url: KEY, title: 'Fix it', repo: 'owner/repo', origin: 'trusted', visibility: 'public' },
    } as Job);
    await sync.syncNow();
    expect(source.reports.map((r) => r.kind)).toEqual(['claimed']);
    expect(engine.workItem(KEY)).toMatchObject({
      title: 'Fix it', summary: 'the approved body', content_hash: `sha256:${requestHash({ title: 'Fix it', body: 'the approved body' })}`,
      trust: { level: 'trusted' }, private: false, repo_or_goal: { type: 'repo', repo: 'owner/repo' }, detail_state: 'restored',
    });
    expect(seen.map((e) => [e.event_type, e.source_event_key.startsWith('restore:')])).toEqual([['work_item.created', true]]);
    // A restore offers nothing to the host: the job is there already.
    expect(world.calls.ingest).toEqual([]);
    expect(engine.writeBacksOf(KEY)).toEqual([reportAction('claimed')]);
  });

  it("a hand-off's resolution goes to the source through writeBack, and its answer comes back", async () => {
    const engine = createWorkEngine();
    const intake = createEngineIntake({ clock: { now: () => new Date('2027-01-01T00:00:00Z') }, owner: 'user-1', engine, store: { itemSnapshots: { get: () => undefined, put: (s) => s } } });
    const source = createFakeSource('github');
    (source as { kind: string }).kind = 'github-app';
    const told: string[] = [];
    source.resolved = async (job, r) => { told.push(`${job.id} ${r.action}`); return { state: 'written' }; };
    const job = { id: 'job-3', source: { source: 'github', kind: 'github-app', key: KEY, title: 'Fix it' } } as Job;
    const resolution = { action: 'done_by_hand', by: 'someone', at: 'now' } as HandoffResolution;
    expect(await intake.resolved(source, job, resolution)).toEqual({ state: 'written' });
    expect(told).toEqual(['job-3 done_by_hand']);
    expect(engine.writeBacksOf(KEY)).toEqual([{
      kind: 'outbound', action: { plugin_id: GITHUB_INTAKE_PLUGIN, work_item_id: KEY, action_type: 'resolution', idempotency_key: expect.any(String), payload: { job_id: 'job-3', action: 'done_by_hand' } },
    }]);
    // A source of another kind is told directly, with no write-back on the engine.
    const other = createFakeSource('gitlab');
    other.resolved = async () => ({ state: 'pending', error: 'later' });
    expect(await intake.resolved(other, { ...job, id: 'job-4' }, resolution)).toEqual({ state: 'pending', error: 'later' });
    expect(engine.writeBacksOf(KEY)).toHaveLength(1);
  });
});
