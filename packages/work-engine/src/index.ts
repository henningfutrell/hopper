// The work engine's core (issues #3592, #3593): one plugin contract, the plugin registry, the internal dispatcher
// and the engine over them. It imports no git, no GitHub and nothing of the hopper's `src/`: git plugins live
// outside it.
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
export { createDispatcher, type Dispatcher } from './dispatcher.ts';
export { createWorkEngine, type WorkEngine } from './engine.ts';
export { createPluginRegistry, matches, repoOrGoalKey, type ActiveSubscription, type PluginRegistry } from './registry.ts';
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
