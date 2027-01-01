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
//
// The intake flow's outbound writes go back through the engine (part 2): a job's claim and end reports and a hand-off's
// resolution are outbound actions on the item's work item (`writeBack`), which the engine routes to this plugin's
// `executeOutbound`, and that tells the source as the sync loop did before — its labels, its GitHub outbox rows and
// its label mirror are the source's own. The action's payload names the job and what is told, never its text; the
// source's call itself and its answer stay in memory, by the action's idempotency key, as the listed item does. The
// engine keeps its work items in memory only, so after a restart it may hold none for a job that reports: the plugin
// then submits the work item again from the job and the item's approved text (`restored`), and writes back after.
import {
  bootstrapIntegrations, createWorkEngine, parseIntegrationConfig,
  type IntegrationConfig, type NormalizedEvent, type TrustLevel, type WorkEngine, type WorkItem,
} from '../../packages/work-engine/src/index.ts';
import type { Clock, JobSource, SourceHost, SourceItem, SourceReport, UserStore } from '../domain/ports.ts';
import { requestHash } from '../domain/intake-origin.ts';
import type { HandoffResolution, Job, JobSourceRef, ResolutionWrite } from '../domain/types.ts';
import { SourceError } from '../domain/ports.ts';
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
  /** Where the approved text of an item is, to restore its work item after a restart. */
  store: Pick<UserStore, 'itemSnapshots'>;
}

/** Offers one listed item of a pass; true when a job was made. */
export type OfferListed = (host: SourceHost, source: JobSource, item: SourceItem, existing: Job | undefined) => Promise<boolean>;

export interface EngineIntake {
  readonly engine: WorkEngine;
  /** The offer of one sync pass: a GitHub source's item through the engine, any other source's to the host at once. */
  pass(): OfferListed;
  /** Report a job's claim or end to its source: a GitHub source's through the engine's `writeBack`, any other's at once. */
  report(source: JobSource, report: SourceReport): Promise<Record<string, unknown>>;
  /** Tell a job's source a hand-off's resolution, as `report` does. */
  resolved(source: JobSource, job: Job, resolution: HandoffResolution): Promise<ResolutionWrite>;
}

interface Listed { host: SourceHost; source: JobSource; item: SourceItem; made?: boolean; error?: unknown }
/** An outbound write to carry out at the source, and what came of it. */
interface Outbound { run: () => Promise<unknown>; done?: { value: unknown }; error?: unknown }

/** What the canonical work item is made of: a listed item, or a job's source reference and its item's approved text. */
type ItemFacts = Pick<SourceItem, 'key' | 'title' | 'body' | 'url' | 'repo' | 'origin' | 'visibility'>;

const trustOf = (item: Pick<SourceItem, 'origin'>): { level: TrustLevel; reason: string } =>
  item.origin === 'trusted' ? { level: 'trusted', reason: 'a trusted origin' }
    : item.origin === 'approved' ? { level: 'approved', reason: 'a person approved its request card' }
      : { level: 'untrusted', reason: 'no trusted origin judged' };

/** The canonical work item of a listed GitHub item. Private unless GitHub said its repository is public. */
export function workItemOf(source: Pick<JobSource, 'name' | 'kind'>, item: ItemFacts, owner: string, receivedAt: string, state = 'listed'): WorkItem {
  return {
    id: item.key, tenant_id: owner, kind: 'issue', title: item.title, summary: item.body,
    content_hash: `sha256:${requestHash(item)}`, phase: state, detail_state: state,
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
  let passes = 0, writes = 0;
  const outbounds = new Map<string, Outbound>();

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
        plugin: {
          manifest: { id: GITHUB_INTAKE_PLUGIN, version: '1', capabilities: { webhooks: false, polling: true, twoWay: true, freeForm: false }, subscriptions: [] },
          executeOutbound: async (action) => {
            const w = outbounds.get(action.idempotency_key);
            if (!w) return { ok: false, detail: 'no write of the hopper under this key' };
            try {
              w.done = { value: await w.run() };
              return { ok: true };
            } catch (e) {
              w.error = e; // kept for the caller, which throws it as the source threw it
              throw e;
            }
          },
        },
        handler: () => undefined,
      },
    },
    consumers: { [HOPPER_INTAKE]: intake },
  });

  /** The job's work item, submitted again from the job when the engine holds none (after a restart). */
  async function held(source: JobSource, ref: JobSourceRef): Promise<void> {
    if (engine.workItem(ref.key)) return;
    const text = o.store.itemSnapshots.get(ref.key);
    const facts: ItemFacts = { key: ref.key, url: ref.url ?? ref.key, title: text?.title ?? ref.title ?? ref.key, body: text?.body ?? '', repo: ref.repo, origin: ref.origin, visibility: ref.visibility };
    const r = await engine.submitWork({ kind: 'work_item', source: source.name, source_kind: source.kind, source_event_key: `restore:${++writes}:${ref.key}`, work_item: workItemOf(source, facts, o.owner, o.clock.now().toISOString(), 'restored') });
    if (!r.ok) throw new SourceError(`the work engine refused ${ref.key}: ${r.error}`, false);
  }

  /** One outbound write of a job's item through the engine; `run` tells the source, and its answer or error comes back. */
  async function outbound<T>(source: JobSource, job: Job, actionType: string, payload: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
    const ref = job.source;
    if (!GITHUB_SOURCE_KINDS.includes(source.kind) || !ref) return run();
    await held(source, ref);
    const key = `${job.id}:${actionType}:${++writes}`;
    const w: Outbound = { run };
    outbounds.set(key, w);
    try {
      const r = await engine.writeBack({ kind: 'outbound', action: { plugin_id: GITHUB_INTAKE_PLUGIN, work_item_id: ref.key, action_type: actionType, idempotency_key: key, payload } });
      if (w.error !== undefined) throw w.error;
      if (!r.ok || !w.done) throw new SourceError(`the work engine did not write back for ${ref.key}: ${r.ok ? 'no write' : r.error}`, false);
      return w.done.value as T;
    } finally {
      outbounds.delete(key);
    }
  }

  return {
    engine,
    report: (source, report) => outbound(source, report.job, `report.${report.kind}`, { job_id: report.job.id, report: report.kind }, () => source.report(report)),
    resolved(source, job, resolution) {
      const told = source.resolved;
      if (!told) return Promise.reject(new SourceError(`${source.name} takes no resolution`, true));
      return outbound(source, job, 'resolution', { job_id: job.id, action: resolution.action }, () => told.call(source, job, resolution));
    },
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
