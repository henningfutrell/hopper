// The health list's collector (issue #3341, design.md "The health list"): at each ask it reads each part's own records and
// state — the failed agent-call records of the window, the waiting room watcher's runs, the landing batch and self-update
// events, the job sources, the plugins, the lanes, the component watchers and the Failures page's open problems and
// hand-offs — and makes the one list. It keeps nothing of its own, so an item clears itself when the part's record or state
// says the problem is gone. Each source is read apart: one that cannot be read is skipped, never the whole list.
import type { AgentCallOutcome, AgentCallRecord } from '../domain/agent-calls.ts';
import type { ComponentWatcherView } from '../domain/drift.ts';
import type { IndexRefreshView } from '../domain/index-refresh.ts';
import type { McpCheck } from '../domain/mcp-health.ts';
import type { UnhealthyLane } from '../domain/machines.ts';
import { redListOf, redSettingsOf, redWindowStart, type RedItem, type RedList, type RedSettings, type RedSource } from '../domain/red.ts';
import { RUN_ENDED } from '../domain/room-watcher-run.ts';
import type { SourceStatus } from '../domain/sources.ts';
import type { UserStore } from '../domain/store.ts';
import type { DomainEvent, EventType } from '../domain/types.ts';
import { agentCallItems, landingItems, updateItems, watcherItems } from './history.ts';
import { failureItems, indexRefreshItems, laneItems, mcpServerItems, pluginItems, sourceItems, watcherStateItems } from './state.ts';

/** What the collector reads: the user's store, and the parts that keep their state in memory. */
export interface RedReads {
  store: Pick<UserStore, 'agentCalls' | 'events' | 'problems' | 'handoffs' | 'settings'>;
  sources(): readonly SourceStatus[];
  pluginErrors(): readonly { path: string; error: string }[];
  unhealthyLanes(): Promise<readonly UnhealthyLane[]>;
  componentWatchers(): readonly ComponentWatcherView[];
  failingMcpServers(): readonly McpCheck[]; failedIndexRefreshes(): readonly IndexRefreshView[];
}

const FAILED: readonly AgentCallOutcome[] = ['error', 'timeout', 'cut_off'];
/** The most failed records of one outcome read in a window: more are one item with this count at least. */
const MOST_CALLS = 500;
const LANDING: readonly EventType[] = ['landing_batch.failed', 'landing_batch.promoted', 'landing_batch.revert_failed', 'landing_batch.reverted', 'landing_batch.back_merge_failed', 'landing_batch.back_merged'];
const UPDATE: readonly EventType[] = ['update.failed', 'update.applied'];

/** The settings as kept. */
export const redSettingsIn = (store: Pick<UserStore, 'settings'>): RedSettings => redSettingsOf(store.settings.getRed());

/** The events of `types` since `since`, newest first. */
const newestFirst = (store: RedReads['store'], types: readonly EventType[], since: string): DomainEvent[] => store.events.between(types, since).reverse();

function agentCalls(store: RedReads['store'], since: string, s: RedSettings): RedItem[] {
  // The supporting calls only: a job agent's run that failed is its job's failure, which the job's own signals say (issue #3319 part 3).
  const failed: AgentCallRecord[] = FAILED.flatMap((outcome) => store.agentCalls.list({ outcome, since, class: 'supporting', limit: MOST_CALLS }));
  const answered = new Map<string, string | undefined>();
  for (const sub of new Set(failed.map((r) => r.caller.subsystem))) {
    const ok = store.agentCalls.list({ subsystem: sub, outcome: 'answered', class: 'supporting', limit: 1 })[0];
    answered.set(sub, ok ? ok.endedAt ?? ok.startedAt : undefined);
  }
  return agentCallItems(failed, answered, s);
}

/** The health list now, by the user's settings. */
export async function collectRed(r: RedReads, now: Date): Promise<RedList> {
  const s = redSettingsIn(r.store), since = redWindowStart(s, now), at = now.toISOString();
  const read = async (source: RedSource, fn: () => RedItem[] | Promise<RedItem[]>): Promise<RedItem[]> => {
    if (s.off.includes(source)) return [];
    try { return await fn(); } catch { return []; }
  };
  const parts = await Promise.all([
    read('agent-call', () => agentCalls(r.store, since, s)),
    read('room-watcher', () => watcherItems(newestFirst(r.store, [RUN_ENDED], since), s)),
    read('landing-batch', () => landingItems(newestFirst(r.store, LANDING, since), s)),
    read('update', () => updateItems(newestFirst(r.store, UPDATE, since), s)),
    read('source-sync', () => sourceItems(r.sources(), s, at).filter((i) => i.source === 'source-sync')),
    read('outbox', () => sourceItems(r.sources(), s, at).filter((i) => i.source === 'outbox')),
    read('plugin', () => pluginItems(r.pluginErrors(), s, at)),
    read('lane', async () => laneItems(await r.unhealthyLanes(), s, at)),
    read('component-watcher', () => watcherStateItems(r.componentWatchers(), s, at)),
    read('job-failure', () => failureItems(r.store.problems.list({ status: 'open' }), r.store.handoffs.list({ status: 'open' }), s)),
    read('mcp-server', () => mcpServerItems(r.failingMcpServers(), s)),
    read('mcp-server', () => indexRefreshItems(r.failedIndexRefreshes(), s, at)),
  ]);
  return redListOf(parts.flat(), s, now);
}
