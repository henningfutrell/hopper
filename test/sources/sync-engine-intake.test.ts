// Issue #3595: the hopper's GitHub issue intake is the work engine's first plugin. A GitHub source's listed item goes
// through `submitWork` as a canonical work item, the internal dispatcher delivers its event to the hopper's intake
// subscriber, and that subscriber offers the item to the host as before. The central integration config names both.
// The same item twice in one pass is one event: the second is a duplicate, and the host is offered it once.
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkEngine, type NormalizedEvent } from '../../packages/work-engine/src/index.ts';
import { GITHUB_INTAKE_PLUGIN, HOPPER_INTAKE, HOPPER_INTEGRATIONS } from '../../src/sources/engine-intake.ts';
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
