// The plugin registry (issue #3592): the registered plugins by their unique id, their manifests and capabilities,
// and the subscriptions in force — each manifest's declarations and the ones `subscribe` added with a handler.
import type {
  Capabilities,
  Capability,
  DispatchContext,
  EventHandler,
  PluginManifest,
  Registration,
  Subscription,
  SubscriptionDeclaration,
} from './contract.ts';
import type { NormalizedEvent, RepoOrGoal } from './types.ts';

/** A subscription in force: a plugin's declaration, with its handler when `subscribe` added it. */
export interface ActiveSubscription extends SubscriptionDeclaration {
  plugin_id: string;
  handler?: EventHandler;
}

export interface PluginRegistry {
  register(manifest: PluginManifest): Registration;
  unregister(id: string): boolean;
  list(): PluginManifest[];
  get(id: string): PluginManifest | undefined;
  capabilitiesOf(id: string): Capabilities | undefined;
  withCapability(capability: Capability): PluginManifest[];
  subscribe(pluginId: string, declaration: SubscriptionDeclaration, handler: EventHandler): Subscription;
  subscriptionsFor(event: NormalizedEvent, context: DispatchContext): ActiveSubscription[];
}

/** A work item's `repo_or_goal` as a filter value: `repo:<owner/name>` or `goal:<goal>`. */
export function repoOrGoalKey(value: RepoOrGoal): string {
  return value.type === 'repo' ? `repo:${value.repo}` : `goal:${value.goal}`;
}

/** An event type pattern: exact, `*` for every type, or `prefix.*` for every type under `prefix.`. */
export function typeMatches(pattern: string, type: string): boolean {
  if (pattern === '*' || pattern === type) return true;
  return pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1));
}

/** An absent or empty list holds for every value; else one of the values must be in it. */
function holds(list: string[] | undefined, values: readonly string[]): boolean {
  return list === undefined || list.length === 0 || values.some((v) => list.includes(v));
}

export function matches(declaration: SubscriptionDeclaration, event: NormalizedEvent, context: DispatchContext): boolean {
  if (!typeMatches(declaration.event_type, event.event_type)) return false;
  const f = declaration.filter ?? {};
  const item = context.work_item;
  return (
    holds(f.sources, [event.source]) &&
    holds(f.source_kinds, [event.source_kind]) &&
    holds(f.work_item_ids, event.work_item_id === null ? [] : [event.work_item_id]) &&
    holds(f.repo_or_goal, item === null ? [] : [repoOrGoalKey(item.repo_or_goal)]) &&
    holds(f.private_tags, item?.private_tags ?? [])
  );
}

export function createPluginRegistry(): PluginRegistry {
  const manifests = new Map<string, PluginManifest>();
  const subscriptions = new Map<string, ActiveSubscription[]>();

  return {
    register(manifest) {
      if (manifest.id.trim() === '' || manifest.version.trim() === '') {
        return { ok: false, error: 'invalid_manifest', message: 'a plugin manifest needs an id and a version' };
      }
      if (manifests.has(manifest.id)) {
        return { ok: false, error: 'duplicate_id', message: `a plugin with id "${manifest.id}" is registered already` };
      }
      const kept = structuredClone(manifest);
      manifests.set(kept.id, kept);
      subscriptions.set(kept.id, kept.subscriptions.map((s) => ({ ...structuredClone(s), plugin_id: kept.id })));
      return { ok: true };
    },
    unregister(id) {
      subscriptions.delete(id);
      return manifests.delete(id);
    },
    list: () => [...manifests.values()].map((m) => structuredClone(m)),
    get(id) {
      const m = manifests.get(id);
      return m === undefined ? undefined : structuredClone(m);
    },
    capabilitiesOf(id) {
      const m = manifests.get(id);
      return m === undefined ? undefined : { ...m.capabilities };
    },
    withCapability: (capability) => [...manifests.values()].filter((m) => m.capabilities[capability]).map((m) => structuredClone(m)),
    subscribe(pluginId, declaration, handler) {
      const own = subscriptions.get(pluginId);
      if (own === undefined) return { ok: false, error: 'unknown_plugin', message: `no plugin with id "${pluginId}" is registered` };
      const active: ActiveSubscription = { ...structuredClone(declaration), plugin_id: pluginId, handler };
      own.push(active);
      return {
        ok: true,
        unsubscribe: () => {
          const now = subscriptions.get(pluginId);
          const at = now?.indexOf(active) ?? -1;
          if (now !== undefined && at >= 0) now.splice(at, 1);
        },
      };
    },
    subscriptionsFor: (event, context) => [...subscriptions.values()].flat().filter((s) => matches(s, event, context)),
  };
}
