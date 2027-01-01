// The bootstrap of the central integration config (issue #3594): it registers every integration the config lists
// in the plugin registry, with the config's subscriptions in place of any a manifest declared, and subscribes each
// to the internal dispatcher — a plugin with the handler it was given, a consumer with its handler when it was given
// one, a webhook endpoint with the engine webhook emitter. The config is the one place that says who listens to what:
// a plugin it does not list, or one it lists that was not given, is refused before anything is registered.
import type { EventHandler, WorkEnginePlugin } from './contract.ts';
import type { WorkEngine } from './engine.ts';
import type { IntegrationConfig, SecretResolver } from './integration-config.ts';
import { createWebhookEmitter, type DeliveryOutcome } from './webhooks.ts';

export interface GivenPlugin {
  plugin: WorkEnginePlugin;
  handler: EventHandler;
}

export interface BootstrapOptions {
  resolveSecret: SecretResolver;
  /** The in-process plugins, by the id the config lists them under. */
  plugins?: Record<string, GivenPlugin>;
  /** The handlers of consumers that take events in-process; a consumer with none only declares what it listens to. */
  consumers?: Record<string, EventHandler>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onOutcome?: (outcome: DeliveryOutcome) => void;
}

export interface RunningIntegrations {
  /** Resolves once every queued webhook delivery ended. */
  idle(): Promise<void>;
  /** Unregisters every integration the bootstrap registered. Queued deliveries still end. */
  stop(): void;
}

const NO_CAPABILITIES = { webhooks: false, polling: false, twoWay: false, freeForm: false };

function refusals(engine: WorkEngine, config: IntegrationConfig, options: BootstrapOptions): string[] {
  const plugins = options.plugins ?? {};
  const listed = new Map(config.integrations.map((i) => [i.id, i.kind]));
  const out: string[] = [];
  for (const i of config.integrations) {
    if (engine.registry.get(i.id) !== undefined) out.push(`"${i.id}" is registered already`);
    if (i.kind !== 'plugin') continue;
    const given = plugins[i.id];
    if (given === undefined) out.push(`"${i.id}" is configured, but no such plugin was given`);
    else if (given.plugin.manifest.id !== i.id) out.push(`"${i.id}" was given a plugin whose manifest id is "${given.plugin.manifest.id}"`);
  }
  for (const id of Object.keys(plugins)) if (listed.get(id) !== 'plugin') out.push(`plugin "${id}" was given, but the integration config does not list it`);
  for (const id of Object.keys(options.consumers ?? {})) if (listed.get(id) !== 'consumer') out.push(`consumer "${id}" was given, but the integration config does not list it`);
  return out;
}

export function bootstrapIntegrations(engine: WorkEngine, config: IntegrationConfig, options: BootstrapOptions): RunningIntegrations {
  const refused = refusals(engine, config, options);
  if (refused.length > 0) throw new Error(`the integrations cannot start: ${refused.join('; ')}`);
  const emitter = createWebhookEmitter(options);
  const registered: string[] = [];
  const subscribe = (id: string, handler: EventHandler, subscriptions: IntegrationConfig['integrations'][number]['subscriptions']) => {
    for (const s of subscriptions) {
      const r = engine.subscribe(id, s, handler);
      if (!r.ok) throw new Error(r.message);
    }
  };
  const register = (plugin: WorkEnginePlugin) => {
    const r = engine.register(plugin);
    if (!r.ok) throw new Error(`"${plugin.manifest.id}" cannot register: ${r.message}`);
    registered.push(plugin.manifest.id);
  };
  try {
    for (const i of config.integrations) {
      if (i.kind === 'plugin') {
        const given = options.plugins?.[i.id] as GivenPlugin;
        register({ ...given.plugin, manifest: { ...given.plugin.manifest, subscriptions: i.subscriptions } });
        subscribe(i.id, given.handler, i.subscriptions);
      } else if (i.kind === 'consumer') {
        register({ manifest: { id: i.id, version: 'config', capabilities: NO_CAPABILITIES, subscriptions: i.subscriptions } });
        const handler = options.consumers?.[i.id];
        if (handler !== undefined) subscribe(i.id, handler, i.subscriptions);
      } else {
        register({ manifest: { id: i.id, version: 'config', capabilities: { ...NO_CAPABILITIES, webhooks: true }, subscriptions: i.subscriptions } });
        subscribe(i.id, emitter.handlerFor(i), i.subscriptions);
      }
    }
  } catch (error) {
    for (const id of registered) engine.unregister(id);
    throw error;
  }
  return {
    idle: () => emitter.idle(),
    stop() {
      for (const id of registered.splice(0)) engine.unregister(id);
    },
  };
}
