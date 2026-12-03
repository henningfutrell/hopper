// The usage receiver's keep (issue #3019 part 4, design.md "Usage events"): the model calls a job's harness exported to the
// hopper (src/domain/otel-usage.ts), kept at once as the job's usage events, with the same job, session and id the session
// log gives them, so the log's read of the same call later is passed over. The token ledger is not touched here: the log
// stays its rollup. A harness an admin turned off, or whose export the receiver does not read now, keeps nothing.
import type { ReceivedCall } from '../domain/otel-usage.ts';
import type { Job } from '../domain/types.ts';
import { PROVIDER, requestedModelOf, retentionCut, usageEvent, usageEventSettingsOf } from '../domain/usage-events.ts';
import { machineOf } from './checkpoints.ts';
import { nowIso, type EngineContext } from './context.ts';

/** Keeps the calls of `job`: how many were new, and how many the settings refused. */
export function keepReceivedCalls(c: Pick<EngineContext, 'store' | 'clock'>, job: Job, calls: readonly ReceivedCall[]): { kept: number; refused: number } {
  const settings = usageEventSettingsOf(c.store.settings.getUsageEvents()), cut = retentionCut(settings, c.clock.now());
  const taken = calls.filter((r) => settings.receiver.includes(r.harness) && !settings.off.includes(r.harness));
  if (taken.length === 0) return { kept: 0, refused: calls.length };
  const machineId = machineOf(c, job), readAt = nowIso(c), requested = requestedModelOf(job);
  // The account is Claude's only, as for the session log: the hopper reads no other harness's sign-in yet.
  const account = c.store.lastAccounts.get(machineId, 'claude')?.identity;
  const events = taken.flatMap((r) => {
    const provider = PROVIDER[r.harness];
    return usageEvent(r.call, {
      jobId: job.id, session: r.session, harness: r.harness, source: 'otel', readAt, machineId, ...(provider ? { provider } : {}), ...(requested ? { requestedModel: requested } : {}),
      ...(r.effort ? { effort: r.effort } : {}), ...(r.speed ? { speed: r.speed } : {}), ...(account && r.harness === 'claude-code' ? { account } : {}),
    }) ?? [];
  }).filter((e) => (e.at ?? e.readAt) >= cut);
  return { kept: c.store.tx(() => c.store.usageEvents.add(events)), refused: calls.length - taken.length };
}
