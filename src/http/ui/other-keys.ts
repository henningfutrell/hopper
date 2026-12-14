// The user's other keys (issue #3407 part 2, design.md "The key history"): each live key of the user's that is no grant or
// API token — the metrics token, the lane pool key the hopper issued them, the install's lane pool key (its user is the
// hopper's first user), and each signed webhook whose secret is set —, with who it belongs to, when it was made, by whom,
// and when and from where it was last used. Listed beside the grants and API tokens (`GET /api/api-tokens` `keys`), and
// what names one on its key history page. Never a key, a secret or a full hash: each is named by its id.
import type { CredentialSummary, CredentialUseRepository } from '../../domain/credential-uses.ts';
import type { InstanceStore } from '../../domain/ports.ts';
import { signalWebhookKeyId } from '../../domain/signal-webhook.ts';
import { metricsTokenId } from '../../domain/usage-metrics-token.ts';
import { lanePoolKeyId, lanePoolKeyIdOf, lanePoolUser } from '../../machines/lane-pool.ts';
import type { Tenants } from '../tenants.ts';

/** The user's live other keys, each with its last use. */
export type OtherKeys = (userId: string) => CredentialSummary[];

export function createOtherKeys(o: {
  tenants: Pick<Tenants, 'user'>; instance: Pick<InstanceStore, 'lanePoolKeys' | 'users'>; uses: Pick<CredentialUseRepository, 'lastUses'>;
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
    const last = o.uses.lastUses(userId);
    return keys.map((k) => {
      const u = last.get(k.id);
      return { ...k, userId, live: true, ...(u ? { lastUsedAt: u.at, ...(u.from ? { lastUsedFrom: u.from } : {}) } : {}) };
    });
  };
}
