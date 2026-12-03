// The metrics token (issue #3076 part 4), in Settings → Usage pull, an admin's: one read-only token a scraper sends to read
// the usage metrics, across the LAN too, with no session that ends. Shows when it was minted and by whom; Mint (or Replace)
// shows the new token once; Revoke removes it (POST /ui/api/usage-pull-settings/metrics-token, …/revoke).
import { KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { metricsTokenLine } from '@/model/usage-pull-settings';
import type { UsageMetricsTokenView } from '@/model/wire';
import { useHopper } from '@/store';

const refused = (e: unknown) => {
  if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
  toast.error(e instanceof RoleRefused ? 'Only an admin mints or revokes the metrics token' : (e as Error).message);
};

export function UsageMetricsToken() {
  const [view, setView] = useState<UsageMetricsTokenView | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { get<UsageMetricsTokenView>('/api/usage-pull-settings/metrics-token').then((v) => { if (v && 'token' in v) setView(v); }, () => {}); }, []);
  const act = async (path: string, done: (r: { token?: string | null; mintedAt?: string; by?: string }) => void) => {
    setBusy(true);
    try { done(await post<{ token?: string | null; mintedAt?: string; by?: string }>(path, {})); } catch (e) { refused(e); }
    setBusy(false);
  };
  const mint = () => act('/ui/api/usage-pull-settings/metrics-token', (r) => {
    if (typeof r.token === 'string' && r.mintedAt && r.by) { setShown(r.token); setView({ token: { mintedAt: r.mintedAt, by: r.by } }); }
  });
  const revoke = () => act('/ui/api/usage-pull-settings/metrics-token/revoke', () => { setShown(null); setView({ token: null }); toast.success('Metrics token revoked'); });
  return (
    <Panel title="Metrics token" icon={KeyRound} className="max-w-3xl">
      <div data-slot="usage-metrics-token" className="space-y-3 text-sm">
        <p className="font-medium">{view ? metricsTokenLine(view) : 'Loading…'}</p>
        <p className="text-xs text-muted-foreground">
          A scraper sends it as <code>Authorization: Bearer …</code> to read <code>/api/usage/metrics</code>, and nothing else. It does not expire. Mint a new one to replace it.
        </p>
        {shown && (
          <div className="space-y-1">
            <p className="text-xs">Copy it now. It is not shown again.</p>
            <code data-slot="usage-metrics-token-value" className="block break-all rounded-md border p-2 text-xs">{shown}</code>
          </div>
        )}
        <div className="flex gap-2">
          <Button size="sm" disabled={busy || !view} onClick={() => void mint()}>{view?.token ? 'Replace' : 'Mint'}</Button>
          {view?.token && <Button size="sm" variant="outline" disabled={busy} onClick={() => void revoke()}>Revoke</Button>}
        </div>
      </div>
    </Panel>
  );
}
