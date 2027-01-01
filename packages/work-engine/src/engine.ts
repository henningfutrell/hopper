// The work engine (issue #3593): the four-part handshake over the plugin registry and the internal dispatcher.
// It keeps, in memory, the canonical work items submitted and the write-backs recorded on them; the ledger in
// Postgres is a later stage. A write-back's outbound action goes to the `executeOutbound` of the plugin it names.
import type {
  OutboundResult,
  Registration,
  SubmitResult,
  WorkEngineHost,
  WorkEnginePlugin,
  WorkSubmission,
  WriteBackAction,
  WriteBackResult,
} from './contract.ts';
import { createDispatcher, DEFAULT_REMEMBERED_KEYS, duplicateResult, type DispatcherOptions } from './dispatcher.ts';
import { createPluginRegistry, type PluginRegistry } from './registry.ts';
import type { NormalizedEvent, WorkItem } from './types.ts';

export interface WorkEngine extends WorkEngineHost {
  unregister(pluginId: string): boolean;
  workItem(id: string): WorkItem | undefined;
  writeBacksOf(workItemId: string): WriteBackAction[];
  readonly registry: PluginRegistry;
}

const blank = (s: string): boolean => s.trim() === '';

/** The event a submitted work item makes: `work_item.created` the first time, `work_item.updated` after. */
function itemEvent(input: Extract<WorkSubmission, { kind: 'work_item' }>, known: boolean): NormalizedEvent {
  const item = input.work_item;
  return {
    source: input.source,
    source_kind: input.source_kind,
    source_event_key: input.source_event_key,
    work_item_id: item.id,
    event_type: known ? 'work_item.updated' : 'work_item.created',
    occurred_at: item.provenance.received_at,
    actor: { kind: 'app', id: item.provenance.plugin_id },
    payload: {},
    untrusted_content: item.trust.level === 'quarantined' || item.trust.level === 'untrusted',
  };
}

function refusal(input: WorkSubmission): string | null {
  const [source, key] = input.kind === 'event' ? [input.event.source, input.event.source_event_key] : [input.source, input.source_event_key];
  if (blank(source) || blank(key)) return 'a submission needs a source and a source_event_key';
  if (input.kind === 'event') return null;
  const { id, attribution } = input.work_item;
  if (blank(id)) return 'a work item needs an id';
  if (blank(attribution.owner_user) || blank(attribution.app)) return 'a work item needs its whole attribution: owner_user and app';
  return null;
}

export function createWorkEngine(options: DispatcherOptions = {}): WorkEngine {
  const registry = createPluginRegistry();
  const dispatcher = createDispatcher(registry, options);
  const plugins = new Map<string, WorkEnginePlugin>();
  const items = new Map<string, WorkItem>();
  const writeBacks = new Map<string, WriteBackAction[]>();
  // Each outbound result, by its plugin and idempotency key: at most `rememberKeys`, the oldest forgotten first (issue
  // #3595), as a producer that keys each write anew would else grow it without end.
  const outboundDone = new Map<string, OutboundResult>();
  const rememberOutbound = Math.max(1, options.rememberKeys ?? DEFAULT_REMEMBERED_KEYS);

  const record = (action: WriteBackAction, workItemId: string): void => {
    const list = writeBacks.get(workItemId) ?? [];
    list.push(structuredClone(action));
    writeBacks.set(workItemId, list);
  };

  async function outbound(action: Extract<WriteBackAction, { kind: 'outbound' }>): Promise<WriteBackResult> {
    const { plugin_id, idempotency_key } = action.action;
    const key = JSON.stringify([plugin_id, idempotency_key]);
    const earlier = outboundDone.get(key);
    if (earlier !== undefined) return { ok: true, outbound: { ...earlier } };
    const execute = plugins.get(plugin_id)?.executeOutbound;
    if (execute === undefined) return { ok: false, error: `no registered plugin "${plugin_id}" with executeOutbound` };
    try {
      const result = await execute(structuredClone(action.action));
      outboundDone.set(key, { ...result });
      if (outboundDone.size > rememberOutbound) outboundDone.delete(outboundDone.keys().next().value as string);
      record(action, action.action.work_item_id);
      return { ok: true, outbound: result };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    registry,
    register(plugin: WorkEnginePlugin): Registration {
      const r = registry.register(plugin.manifest);
      if (r.ok) plugins.set(plugin.manifest.id, plugin);
      return r;
    },
    unregister(pluginId) {
      plugins.delete(pluginId);
      return registry.unregister(pluginId);
    },
    subscribe: (pluginId, declaration, handler) => registry.subscribe(pluginId, declaration, handler),
    async submitWork(input): Promise<SubmitResult> {
      const refused = refusal(input);
      if (refused !== null) return { ok: false, error: refused };
      if (input.kind === 'event') {
        const event = structuredClone(input.event);
        if (!dispatcher.admit(event)) return { ok: true, work_item_id: event.work_item_id, dispatch: duplicateResult() };
        const item = event.work_item_id === null ? undefined : items.get(event.work_item_id);
        const dispatch = await dispatcher.deliver(event, { work_item: item === undefined ? null : structuredClone(item) });
        return { ok: true, work_item_id: event.work_item_id, dispatch };
      }
      const item = structuredClone(input.work_item);
      const event = itemEvent(input, items.has(item.id));
      // A duplicate changes no item. Admit, keep and queue run in one turn, so no other submission comes between.
      if (!dispatcher.admit(event)) return { ok: true, work_item_id: item.id, dispatch: duplicateResult() };
      items.set(item.id, structuredClone(item));
      const dispatch = await dispatcher.deliver(event, { work_item: item });
      return { ok: true, work_item_id: item.id, dispatch };
    },
    async writeBack(action): Promise<WriteBackResult> {
      const workItemId = action.kind === 'outbound' ? action.action.work_item_id : action.work_item_id;
      if (!items.has(workItemId)) return { ok: false, error: `no work item "${workItemId}"` };
      if (action.kind === 'outbound') return outbound(action);
      record(action, workItemId);
      return { ok: true };
    },
    workItem(id) {
      const item = items.get(id);
      return item === undefined ? undefined : structuredClone(item);
    },
    writeBacksOf: (workItemId) => structuredClone(writeBacks.get(workItemId) ?? []),
  };
}
