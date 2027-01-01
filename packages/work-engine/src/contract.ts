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

/**
 * Narrows the events a subscription matches. Each field holds when the event (or its work item) has one of the
 * values listed; an absent or empty field matches every event. `repo_or_goal` values are `repo:<owner/name>` or
 * `goal:<goal>`; it and `private_tags` look at the event's work item, so an event with none matches neither.
 */
export interface SubscriptionFilter {
  sources?: string[];
  source_kinds?: string[];
  work_item_ids?: string[];
  repo_or_goal?: string[];
  private_tags?: string[];
}

/** The events a plugin asks for: an event type (exact, `*` for every type, or `prefix.*`) and an optional filter. */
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
  | { kind: 'work_item'; source: string; source_kind: string; source_event_key: string; work_item: WorkItem }
  | { kind: 'event'; event: NormalizedEvent };

/** A subscriber that threw or rejected: its plugin and a short summary of the error. */
export interface DispatchFailure {
  plugin_id: string;
  error: string;
}

/** What the dispatch of one event did: how many subscribers took it, whether it was a duplicate, who failed. */
export interface DispatchResult {
  delivered: number;
  duplicate: boolean;
  failures: DispatchFailure[];
}

export type SubmitResult = { ok: true; work_item_id: string | null; dispatch: DispatchResult } | { ok: false; error: string };

/** What the dispatcher hands a subscriber with an event: the event's work item, when the engine holds it. */
export interface DispatchContext {
  work_item: WorkItem | null;
}

export type EventHandler = (event: NormalizedEvent, context: DispatchContext) => void | Promise<void>;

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

/** An outbound action's result is the owning plugin's `executeOutbound` answer. */
export type WriteBackResult = { ok: true; outbound?: OutboundResult } | { ok: false; error: string };

export type Registration = { ok: true } | { ok: false; error: 'duplicate_id' | 'invalid_manifest'; message: string };
export type Subscription = { ok: true; unsubscribe: () => void } | { ok: false; error: 'unknown_plugin'; message: string };

/**
 * The four-part handshake: the calls a plugin makes on the engine. `register` takes the plugin (its manifest and
 * the hooks it has); `subscribe` names the subscribing plugin; `submitWork` and `writeBack` name no other plugin
 * but the owner of an outbound action.
 */
export interface WorkEngineHost {
  register(plugin: WorkEnginePlugin): Registration;
  submitWork(input: WorkSubmission): Promise<SubmitResult>;
  subscribe(pluginId: string, declaration: SubscriptionDeclaration, handler: EventHandler): Subscription;
  writeBack(action: WriteBackAction): Promise<WriteBackResult>;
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
