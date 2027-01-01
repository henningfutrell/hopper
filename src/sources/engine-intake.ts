// The hopper's GitHub issue intake as the work engine's first plugin (issue #3595, work engine spec sections 5.1, 5.7
// and 10, Stage 1). Each item a GitHub source lists in a sync pass is submitted as a canonical work item by the
// `github-intake` plugin; the internal dispatcher delivers its `work_item.created` or `work_item.updated` event to the
// `hopper-intake` subscriber, which offers the item to the host as the sync loop did before (`offer`). The central
// integration config below names both, and what the subscriber listens to; `bootstrapIntegrations` wires them.
//
// What the intake judged stays the source's: its label match, assignee check, origin and trust, untrusted prompt
// framing and text snapshot are all in the `SourceItem` it listed. The item itself never goes into an engine event,
// which a webhook may carry out: the plugin keeps it in memory for the one dispatch, by the event's idempotency key, and
// the subscriber takes it from there. Its key is `<pass>:<item key>`: a new pass offers every item again, as before,
// and the same item twice in one pass is a duplicate the dispatcher drops.
import {
  bootstrapIntegrations, createWorkEngine, parseIntegrationConfig,
  type IntegrationConfig, type NormalizedEvent, type TrustLevel, type WorkEngine, type WorkItem,
} from '../../packages/work-engine/src/index.ts';
import type { Clock, JobSource, SourceHost, SourceItem } from '../domain/ports.ts';
import { requestHash } from '../domain/intake-origin.ts';
import type { Job } from '../domain/types.ts';
import { offer } from './item-text.ts';

export const GITHUB_INTAKE_PLUGIN = 'github-intake';
export const HOPPER_INTAKE = 'hopper-intake';
/** The source kinds of the hopper's GitHub sources: their intake goes through the engine. */
export const GITHUB_SOURCE_KINDS: readonly string[] = ['github', 'github-account', 'github-app'];

/** The hopper's central integration config: built in, as it names no endpoint and holds nothing of the machine. */
export const HOPPER_INTEGRATIONS: IntegrationConfig = parseIntegrationConfig({
  version: 1,
  integrations: [
    { id: GITHUB_INTAKE_PLUGIN, kind: 'plugin', subscriptions: [] },
    { id: HOPPER_INTAKE, kind: 'consumer', subscriptions: [{ event_type: 'work_item.*', filter: { source_kinds: [...GITHUB_SOURCE_KINDS] } }] },
  ],
}, () => undefined);

export interface EngineIntakeOptions {
  clock: Clock;
  /** The user whose intake it is: the owner of every work item it submits. */
  owner: string;
  /** The engine to submit through; a new one when absent. */
  engine?: WorkEngine;
}

/** Offers one listed item of a pass; true when a job was made. */
export type OfferListed = (host: SourceHost, source: JobSource, item: SourceItem, existing: Job | undefined) => Promise<boolean>;

export interface EngineIntake {
  readonly engine: WorkEngine;
  /** The offer of one sync pass: a GitHub source's item through the engine, any other source's to the host at once. */
  pass(): OfferListed;
}

interface Listed { host: SourceHost; source: JobSource; item: SourceItem; made?: boolean; error?: unknown }

const trustOf = (item: SourceItem): { level: TrustLevel; reason: string } =>
  item.origin === 'trusted' ? { level: 'trusted', reason: 'a trusted origin' }
    : item.origin === 'approved' ? { level: 'approved', reason: 'a person approved its request card' }
      : { level: 'untrusted', reason: 'no trusted origin judged' };

/** The canonical work item of a listed GitHub item. Private unless GitHub said its repository is public. */
export function workItemOf(source: JobSource, item: SourceItem, owner: string, receivedAt: string): WorkItem {
  return {
    id: item.key, tenant_id: owner, kind: 'issue', title: item.title, summary: item.body,
    content_hash: `sha256:${requestHash(item)}`, phase: 'listed', detail_state: 'listed',
    provenance: { plugin_id: GITHUB_INTAKE_PLUGIN, received_at: receivedAt, source_url: item.url },
    trust: trustOf(item), private: item.visibility !== 'public', private_tags: [],
    repo_or_goal: item.repo ? { type: 'repo', repo: item.repo } : { type: 'goal', goal: item.title },
    source_identities: [{ source: source.name, source_kind: source.kind, source_key: item.key }],
    attribution: { owner_user: owner, app: 'hopper' },
  };
}

export function createEngineIntake(o: EngineIntakeOptions): EngineIntake {
  const engine = o.engine ?? createWorkEngine();
  const listed = new Map<string, Listed>();
  const keyOf = (e: Pick<NormalizedEvent, 'source' | 'source_event_key'>) => JSON.stringify([e.source, e.source_event_key]);
  let passes = 0;

  async function intake(event: NormalizedEvent): Promise<void> {
    const l = listed.get(keyOf(event));
    if (!l) return; // another producer's event of a GitHub kind: nothing the hopper listed
    try {
      l.made = await offer(l.host, l.source, l.item, l.host.store.jobs.getBySourceKey(l.item.key));
    } catch (e) {
      l.error = e; // kept for the pass, which fails as it did before the engine
      throw e;
    }
  }

  bootstrapIntegrations(engine, HOPPER_INTEGRATIONS, {
    resolveSecret: () => undefined,
    plugins: {
      [GITHUB_INTAKE_PLUGIN]: {
        plugin: { manifest: { id: GITHUB_INTAKE_PLUGIN, version: '1', capabilities: { webhooks: false, polling: true, twoWay: false, freeForm: false }, subscriptions: [] } },
        handler: () => undefined,
      },
    },
    consumers: { [HOPPER_INTAKE]: intake },
  });

  return {
    engine,
    pass() {
      const pass = ++passes;
      return async (host, source, item, existing) => {
        if (!GITHUB_SOURCE_KINDS.includes(source.kind)) return offer(host, source, item, existing);
        const submission = { kind: 'work_item' as const, source: source.name, source_kind: source.kind, source_event_key: `${pass}:${item.key}`, work_item: workItemOf(source, item, o.owner, o.clock.now().toISOString()) };
        const key = keyOf(submission);
        const l: Listed = { host, source, item };
        listed.set(key, l);
        try {
          const r = await engine.submitWork(submission);
          if (!r.ok) throw new Error(`the work engine refused ${item.key}: ${r.error}`);
          if (l.error !== undefined) throw l.error;
          return l.made === true;
        } finally {
          listed.delete(key);
        }
      };
    },
  };
}
