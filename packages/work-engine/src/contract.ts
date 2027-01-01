// The work engine's one plugin contract (issue #3592). No layer taxonomy: a plugin may produce work, consume it,
// write results back, or all three. The handshake is four calls a plugin makes on the engine (`WorkEngineHost`);
// the provider sync hooks are optional calls the engine makes on the plugin (`WorkEnginePlugin`).
import type { NormalizedEvent, WorkItem } from './types.ts';

/** What a plugin can do with its source. */
export interface Capabilities {
  webhooks: boolean;
  polling: boolean;
  twoWay: boolean;
  freeForm: boolean;
}
export type Capability = keyof Capabilities;

/** Narrows the events a subscription matches; an absent field matches every event. */
export interface SubscriptionFilter {
  sources?: string[];
  work_item_ids?: string[];
}

/** The events a plugin asks for: an event type (`*` for every type) and an optional filter. */
export interface SubscriptionDeclaration {
  event_type: string;
  filter?: SubscriptionFilter;
}

export interface PluginManifest {
  id: string;
  version: string;
  capabilities: Capabilities;
  subscriptions: SubscriptionDeclaration[];
}

/** What `submitWork` takes: a canonical work item or a normalized event, keyed by `(source, source_event_key)`. */
export type WorkSubmission =
  | { kind: 'work_item'; source: string; source_event_key: string; work_item: WorkItem }
  | { kind: 'event'; event: NormalizedEvent };

export type SubmitResult = { ok: true; work_item_id: string | null; duplicate: boolean } | { ok: false; error: string };

export type EventHandler = (event: NormalizedEvent) => void | Promise<void>;

/** An outbound write to a provider, carried out later by a plugin's `executeOutbound`. */
export interface OutboundAction {
  plugin_id: string;
  work_item_id: string;
  action_type: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
}

/** What `writeBack` takes: a typed output, an artifact, or an outbound action to enqueue. */
export type WriteBackAction =
  | { kind: 'output'; work_item_id: string; name: string; value: unknown }
  | { kind: 'artifact'; work_item_id: string; name: string; media_type: string; uri: string }
  | { kind: 'outbound'; action: OutboundAction };

export type Registration = { ok: true } | { ok: false; error: 'duplicate_id' | 'invalid_manifest'; message: string };
export type Subscription = { ok: true; unsubscribe: () => void } | { ok: false; error: 'unknown_plugin'; message: string };

/** The four-part handshake: the calls a plugin makes on the engine. */
export interface WorkEngineHost {
  register(manifest: PluginManifest): Registration;
  submitWork(input: WorkSubmission): Promise<SubmitResult>;
  subscribe(filter: SubscriptionDeclaration, handler: EventHandler): Subscription;
  writeBack(action: WriteBackAction): Promise<{ ok: true } | { ok: false; error: string }>;
}

export interface SyncBudget {
  max_events: number;
  deadline_ms: number;
}

export interface OutboundResult {
  ok: boolean;
  detail?: string;
}

/** A plugin: its manifest, and the provider sync hooks it has. */
export interface WorkEnginePlugin {
  manifest: PluginManifest;
  ingestWebhook?(rawBody: string, headers: Record<string, string | undefined>): Promise<NormalizedEvent[]>;
  sync?(cursor: string | null, budget: SyncBudget): Promise<{ events: NormalizedEvent[]; cursor: string | null }>;
  backfill?(scope: string, limit: number): Promise<NormalizedEvent[]>;
  executeOutbound?(action: OutboundAction): Promise<OutboundResult>;
}
