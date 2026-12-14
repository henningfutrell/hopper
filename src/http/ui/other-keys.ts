// The user's other keys (issue #3407 part 2, design.md "The key history"): each live key of the user's that is no grant or
// API token — the metrics token, the lane pool key the hopper issued them, the install's lane pool key (its user is the
// hopper's first user), and each signed webhook whose secret is set —, with who it belongs to, when it was made, by whom,
// and when and from where it was last used. Listed beside the grants and API tokens (`GET /api/api-tokens` `keys`), and
// what names one on its key history page. Never a key, a secret or a full hash: each is named by its id. Part 3: each client
// target's machine key (made when its machine joined), and the proxy token of each job at work (made when the job started;
// honoured only while it is at work).
import { jobProxyKeyId, machineKeyId, type CredentialSummary, type CredentialUseRepository } from '../../domain/credential-uses.ts';
import type { JobStatus } from '../../domain/types.ts';
import type { InstanceStore } from '../../domain/ports.ts';
import { signalWebhookKeyId } from '../../domain/signal-webhook.ts';
import { metricsTokenId } from '../../domain/usage-metrics-token.ts';
import { lanePoolKeyId, lanePoolKeyIdOf, lanePoolUser } from '../../machines/lane-pool.ts';
import type { Tenants } from '../tenants.ts';

/** A job's proxy token is honoured only while its job is at work. */
const JOB_AT_WORK: readonly JobStatus[] = ['running', 'waiting_answer', 'waiting_on'];

/** The user's live other keys, each with its last use. */
export type OtherKeys = (userId: string) => CredentialSummary[];

export function createOtherKeys(o: {
  tenants: Pick<Tenants, 'user'>; instance: Pick<InstanceStore, 'lanePoolKeys' | 'users'>; uses: Pick<CredentialUseRepository, 'lastUses' | 'list'>;
  /** The install's lane pool key (issue #1284), read each time; undefined: none. */
  poolKey?: () => string | undefined;
}): OtherKeys {
  return (userId) => {
    const keys: Omit<CredentialSummary, 'userId' | 'live'>[] = [];
    const parts = o.tenants.user(userId);
    const metrics = parts?.store.settings.getUsageMetricsToken();
    if (metrics) keys.push({ id: metricsTokenId(metrics.hash), kind: 'metrics-token', label: 'metrics token', createdAt: metrics.mintedAt, madeBy: metrics.by });
    const issued = o.instance.lanePoolKeys.hashOf(userId), issuedAt = o.instance.lanePoolKeys.issuedAt(userId);
    if (issued !== undefined) keys.push({ id: lanePoolKeyId(issued), kind: 'lane-pool-key', label: 'lane pool key', ...(issuedAt ? { createdAt: issuedAt } : {}) });
    const installed = o.poolKey?.(), installedId = installed === undefined ? undefined : lanePoolKeyIdOf(installed);
    if (installedId !== undefined && lanePoolUser(o.instance.users) === userId) keys.push({ id: installedId, kind: 'lane-pool-key', label: 'lane pool key (install)' });
    for (const w of parts?.signalWebhooks.view().webhooks ?? []) {
      if (!w.secret.set) continue;
      keys.push({ id: signalWebhookKeyId(w.source), kind: 'signal-webhook', label: `signed webhook ${w.source}`, ...(w.secret.setAt ? { createdAt: w.secret.setAt } : {}), ...(w.secret.setBy ? { madeBy: w.secret.setBy } : {}) });
    }
    for (const m of parts?.machineLink.keys() ?? []) {
      const id = machineKeyId(m.key), joined = o.uses.list({ userId, id, route: 'machine_key.joined', limit: 1 })[0];
      keys.push({ id, kind: 'machine-key', label: `machine ${m.name}`, ...(joined ? { createdAt: joined.at } : {}) });
    }
    for (const j of parts?.store.jobs.list({ status: [...JOB_AT_WORK] }) ?? []) {
      keys.push({ id: jobProxyKeyId(j.id), kind: 'job-proxy-token', label: `job ${j.id}`, createdAt: j.startedAt ?? j.createdAt });
    }
    const last = o.uses.lastUses(userId);
    return keys.map((k) => {
      const u = last.get(k.id);
      return { ...k, userId, live: true, ...(u ? { lastUsedAt: u.at, ...(u.from ? { lastUsedFrom: u.from } : {}) } : {}) };
    });
  };
}
