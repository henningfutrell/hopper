// The work engine's core (issue #3592): one plugin contract and the plugin registry. It imports no git, no GitHub
// and nothing of the hopper's `src/`: git plugins live outside it.
export type {
  Capabilities,
  Capability,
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
} from './contract.ts';
export { createPluginRegistry, matches, type ActiveSubscription, type PluginRegistry } from './registry.ts';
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
