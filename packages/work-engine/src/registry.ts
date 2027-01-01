// The plugin registry (issue #3592): the registered plugins by their unique id, their manifests and capabilities,
// and the subscriptions in force — each manifest's declarations and the ones `subscribe` added with a handler.
import type {
  Capabilities,
  Capability,
  EventHandler,
  PluginManifest,
  Registration,
  Subscription,
  SubscriptionDeclaration,
} from './contract.ts';
import type { NormalizedEvent } from './types.ts';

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
  subscriptionsFor(event: NormalizedEvent): ActiveSubscription[];
}

export function matches(declaration: SubscriptionDeclaration, event: NormalizedEvent): boolean {
  if (declaration.event_type !== '*' && declaration.event_type !== event.event_type) return false;
  const { sources, work_item_ids } = declaration.filter ?? {};
  if (sources !== undefined && !sources.includes(event.source)) return false;
  if (work_item_ids !== undefined && (event.work_item_id === null || !work_item_ids.includes(event.work_item_id))) return false;
  return true;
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
    subscriptionsFor: (event) => [...subscriptions.values()].flat().filter((s) => matches(s, event)),
  };
}
