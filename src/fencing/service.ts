// Tool-less fencing's sweep (issue #3176 part 2, design.md "Tool-less fencing"): over the user's waiting jobs, each one
// fencing holds and that is due (`fenceDue`) gets the tool-less step, one at a time, and its result is kept on the job
// (`fence`) and recorded (`job.fenced`). The step's answer is written only while the job's prompt is still the one it read.
// A prompt with no untrusted text gets a fence that changes nothing. Its lease: on two hosts on one database, only its
// holder runs the step. The security controls are read at each pass, so a change applies with no restart. With the prompt
// filters on (part 9), the untrusted text is filtered first: the step reads the filtered text, or, with fencing off, the
// filtered text is the job's prompt and no step runs. The gateway plugins (issue #3231 part 4) judge the filtered text next,
// each in turn; one that cannot judge it holds the job (fails closed), and the next pass tries again.
import { jobCallScope } from '../domain/agent-calls.ts'; import type { Clock } from '../domain/ports.ts';
import type { UserStore } from '../domain/store.ts';
import { fenceDue, fenceKeyOf, fencingOn, fencingRawOn, type Fence, type FenceProvenance, type FenceWriter } from '../domain/fencing.ts';
import { promptFiltersOn } from '../domain/prompt-filters.ts'; import type { GatewayRequest } from '../domain/plugin-gateways.ts';
import { soleLease, type SweepLease } from '../domain/leases.ts';
import type { Job } from '../domain/types.ts';
import { fencedPrompt, fencingPrompt, filteredPrompt, filterLines, filterUntrustedPart, keptLines, untrustedPartOf } from './text.ts';

/** How long one step may take. */
export const FENCE_TIMEOUT_MS = 120_000;
/** At most this many jobs are fenced per pass. */
const PER_PASS = 10;

export interface FencingsOptions {
  store: UserStore;
  clock: Clock;
  writer: FenceWriter;
  logger: { warn(line: string): void };
  sweepMs: number;
  lease?: SweepLease;
  /** The gateway plugins' pass (PluginHost.inspectGateways): undefined when none is configured; a throw holds the job. */
  gateways?: (request: GatewayRequest, keep: ReadonlySet<number>) => Promise<{ text: string; gateways: string[] } | undefined>;
  /** Told when a fence was written, so the engine decides again. */
  fenced?: () => void;
}

export interface Fencings { start(): void; stop(): Promise<void>; sweep(): Promise<void> }

const WAITING = ['queued', 'held'] as const;
const promptOf = (job: Job): string => job.spec.payload.prompt as string;

export function createFencings(o: FencingsOptions): Fencings {
  const { store } = o;
  const abort = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;
  let sweeping: Promise<void> | undefined;

  /** Keeps `fence` on the job while its prompt is still the one fenced; true when written. */
  function keep(jobId: string, of: string, make: (cur: Job) => Fence, event?: (cur: Job, f: Fence) => Record<string, unknown>): boolean {
    return store.tx(() => {
      const cur = store.jobs.get(jobId);
      if (!cur || typeof cur.spec.payload.prompt !== 'string' || fenceKeyOf(cur.spec.payload.prompt) !== of) return false;
      const f = make(cur);
      store.jobs.update(jobId, { fence: f });
      if (event) store.events.append({ type: 'job.fenced', jobId, data: event(cur, f) });
      return true;
    });
  }

  async function fence(job: Job): Promise<void> {
    const prompt = promptOf(job);
    const of = fenceKeyOf(prompt);
    const at = () => o.clock.now().toISOString();
    const part = untrustedPartOf(prompt);
    if (!part) {
      if (keep(job.id, of, () => ({ of, at: at() }))) o.fenced?.();
      return;
    }
    const controls = store.settings.getSecurityControls();
    const repo = job.source?.repo;
    const provenanceOf = (cur: Job): FenceProvenance => ({ source: cur.source?.kind ?? 'unknown', trust: store.jobs.trustLevel(cur) ?? 'none', id: cur.source?.key ?? cur.id });
    // The prompt filters (part 9) run first; with fencing off, their text is the job's prompt.
    let filtered: ReturnType<typeof filterUntrustedPart> | undefined = promptFiltersOn(controls, repo) ? filterUntrustedPart(part) : undefined;
    const hits = filtered?.hits ?? [];
    let gateways: string[] = [];
    if (filtered && o.gateways) {
      const f = filtered;
      const g = await o.gateways({ boundary: 'intake', text: f.part.untrusted, ...(repo ? { repo } : {}) }, keptLines(f.part.untrusted)).catch((e: unknown) => ({ error: (e as Error).message }));
      if (g && 'error' in g) { o.logger.warn(`hopper: the gateways could not judge job ${job.id}; it stays held: ${g.error}`); return; }
      if (g && g.gateways.length) { filtered = { part: { untrusted: g.text, rest: f.part.rest }, hits }; gateways = g.gateways; }
    }
    const marked = hits.length > 0 || gateways.length > 0;
    if (!fencingOn(controls, repo)) {
      if (!filtered) return;
      const written = keep(job.id, of, (cur) => ({
        of, at: at(), provenance: provenanceOf(cur), filtered: hits, filtersOnly: true, ...(gateways.length ? { gateways } : {}), ...(marked ? { prompt: filteredPrompt(filtered!.part, hits, gateways) } : {}),
      }), marked ? (_cur, f) => ({ source: f.provenance!.source, trust: f.provenance!.trust, filtered: hits, ...(gateways.length ? { gateways } : {}) }) : undefined);
      if (written) o.fenced?.();
      return;
    }
    const input = filtered?.part ?? part;
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(FENCE_TIMEOUT_MS)]);
    const answer = await o.writer(fencingPrompt(input.untrusted), signal, { scope: jobCallScope(job) }).catch((e: unknown) => ({ error: (e as Error).message }));
    if (abort.signal.aborted) return;
    if ('error' in answer) {
      const error = answer.error.slice(0, 300);
      keep(job.id, of, (cur) => ({ of, at: at(), error, tries: cur.fence?.of === of && cur.fence.error !== undefined ? (cur.fence.tries ?? 1) + 1 : 1 }),
        (_cur, f) => ({ error, tries: f.tries }));
      o.logger.warn(`hopper: tool-less fencing of job ${job.id} failed: ${error}`);
      o.fenced?.();
      return;
    }
    const raw = fencingRawOn(controls, repo);
    const written = keep(job.id, of, (cur) => {
      const provenance = provenanceOf(cur);
      const fenced = fencedPrompt({ summary: answer.summary, flags: answer.flags, provenance, part: input, raw });
      return {
        of, at: at(), provenance, raw, flags: answer.flags.length, ...(answer.model ? { model: answer.model } : {}), ...(filtered ? { filtered: hits } : {}), ...(gateways.length ? { gateways } : {}),
        prompt: marked ? `${filterLines(hits, gateways).join('\n')}\n${fenced}` : fenced,
      };
    }, (_cur, f) => ({ source: f.provenance!.source, trust: f.provenance!.trust, raw, flags: f.flags, ...(f.model ? { model: f.model } : {}), ...(hits.length ? { filtered: hits } : {}), ...(gateways.length ? { gateways } : {}) }));
    if (written) o.fenced?.();
  }

  async function pass(): Promise<void> {
    const controls = store.settings.getSecurityControls();
    const now = o.clock.now();
    // Oldest first: the list is newest first.
    const due = store.jobs.list({ status: [...WAITING] }).reverse().filter((j) => fenceDue(controls, j, now)).slice(0, PER_PASS);
    for (const job of due) {
      if (abort.signal.aborted) return;
      await fence(job);
    }
  }

  const lease = o.lease ?? soleLease();
  const sweep = (): Promise<void> => {
    if (!sweeping && !lease.hold().held) return Promise.resolve();
    sweeping ??= pass().catch((e: unknown) => o.logger.warn(`hopper: the fencing sweep failed: ${(e as Error).message}`)).finally(() => { sweeping = undefined; });
    return sweeping;
  };

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => { void sweep(); }, o.sweepMs);
      void sweep();
    },
    async stop() {
      if (timer) clearInterval(timer);
      abort.abort();
      await sweeping;
    },
    sweep,
  };
}
