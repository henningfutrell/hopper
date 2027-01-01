// The work engine's core (issues #3592, #3593, #3594): one plugin contract, the plugin registry, the internal
// dispatcher, the engine over them, engine webhooks and the central integration config. It imports no git, no
// GitHub and nothing of the hopper's `src/`: git plugins live outside it.
export type {
  Capabilities,
  Capability,
  DispatchContext,
  DispatchFailure,
  DispatchResult,
  EventHandler,
  OutboundAction,
  OutboundResult,
  PluginManifest,
  Registration,
  SubmitResult,
  Subscription,
  SubscriptionDeclaration,
  SubscriptionFilter,
  SyncBudget,
  WorkEngineHost,
  WorkEnginePlugin,
  WorkSubmission,
  WriteBackAction,
  WriteBackResult,
} from './contract.ts';
export { bootstrapIntegrations, type BootstrapOptions, type GivenPlugin, type RunningIntegrations } from './bootstrap.ts';
export {
  DEFAULT_RETRY,
  DEFAULT_TIMEOUT_MS,
  IntegrationConfigError,
  loadIntegrationConfig,
  parseIntegrationConfig,
  type ConsumerIntegration,
  type Integration,
  type IntegrationConfig,
  type PluginIntegration,
  type RetryPolicy,
  type SecretResolver,
  type WebhookIntegration,
} from './integration-config.ts';
export {
  DELIVERY_HEADER,
  deliveryId,
  EVENT_HEADER,
  isWorkStateEvent,
  signature,
  SIGNATURE_HEADER,
  verifySignature,
  WORK_STATE_EVENT_TYPES,
  type WorkStateEventType,
} from './webhook-signing.ts';
export { createWebhookEmitter, type DeliveryOutcome, type PublicWorkItem, type WebhookBody, type WebhookEmitter, type WebhookEmitterOptions } from './webhooks.ts';
export { createDispatcher, DEFAULT_REMEMBERED_KEYS, type Dispatcher, type DispatcherOptions } from './dispatcher.ts';
export { createWorkEngine, type WorkEngine } from './engine.ts';
export { createPluginRegistry, matches, repoOrGoalKey, typeMatches, type ActiveSubscription, type PluginRegistry } from './registry.ts';
export {
  TRUST_LEVELS,
  type Attribution,
  type EventActor,
  type NormalizedEvent,
  type Provenance,
  type RepoOrGoal,
  type SourceIdentity,
  type Trust,
  type TrustLevel,
  type WorkItem,
} from './types.ts';
