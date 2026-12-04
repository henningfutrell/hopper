// Settings → UI audit (issue #3232 part 2), an admin's: the UI audit loop on or off, the Puppeteer and Selenium drivers, and
// the targets as JSON the daemon checks; and each target's coverage as a compact list of its routes (issue #2353): visits,
// last visit, changed, and the frontier of its next audit slice. Saved to the daemon, with no restart. Part 9: each target's
// login, granted or revoked by a person here.
import { Info, Radar } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useNow } from '@/hooks/use-now';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { ago } from '@/model/format';
import { coverageLine, loginLine, runLine, formatTargets, isUiAuditView, parseTargets, UI_AUDIT_NOTE, type UiAuditView } from '@/model/ui-audit';
import { useHopper } from '@/store';

/** Read when shown; an answer without its settings is refused, never read as the defaults. */
export function UiAuditPanel() {
  const [view, setView] = useState<UiAuditView | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const now = useNow();
  const show = (v: UiAuditView) => { setView(v); setText(formatTargets(v.settings)); };
  useEffect(() => { get<unknown>('/api/ui-audit').then((v) => { if (isUiAuditView(v)) show(v); }, () => {}); }, []);
  const save = async (next: unknown, path = '/ui/api/ui-audit', done = 'UI audit settings saved') => {
    setBusy(true);
    try {
      show(await post<UiAuditView>(path, next));
      toast.success(done);
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the UI audit loop' : (e as Error).message);
    }
    setBusy(false);
  };
  if (!view) return <Panel title="UI audit" icon={Radar} className="max-w-3xl"><p className="text-sm text-muted-foreground">Loading…</p></Panel>;
  const { settings } = view;
  const parsed = parseTargets(text);
  return (
    <Panel title="UI audit" icon={Radar} className="max-w-3xl">
      <div data-slot="ui-audit" className="space-y-3 text-sm">
        <p role="note" className="flex gap-2 rounded-md border p-3 text-xs text-muted-foreground"><Info className="size-4 shrink-0" />{UI_AUDIT_NOTE}</p>
        <div className="flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-2">
            <Switch checked={settings.on} disabled={busy} aria-label="The UI audit loop" onCheckedChange={(on) => void save({ ...settings, on })} />The loop on
          </label>
          {(['puppeteer', 'selenium'] as const).map((d) => (
            <label key={d} className="flex items-center gap-2">
              <Switch checked={settings.drivers[d]} disabled={busy} aria-label={`The ${d} driver`} onCheckedChange={(on) => void save({ ...settings, drivers: { ...settings.drivers, [d]: on } })} />
              {d === 'puppeteer' ? 'Puppeteer' : 'Selenium'} (Playwright is always on)
            </label>
          ))}
        </div>
        <label className="block space-y-1">
          <span className="font-medium">Targets</span>
          <span className="block text-xs text-muted-foreground">A JSON list, for example <code>{'[{ "name": "shop", "baseUrl": "https://shop.example.test", "everyMinutes": 60, "deny": ["archive"], "login": { "vaultItem": "SHOP_LOGIN" }, "deploy": { "monitor": "deploys", "target": "/version.json" } }]'}</code>. Defaults fill in the rest.</span>
          <Textarea aria-label="Targets" rows={8} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} className="font-mono text-xs" />
        </label>
        {'error' in parsed && <p role="alert" className="text-xs text-destructive">{parsed.error}</p>}
        <Button size="sm" disabled={busy || 'error' in parsed || text === formatTargets(settings)}
          onClick={() => { if (!('error' in parsed)) void save({ ...settings, targets: parsed.targets }); }}>Save the targets</Button>
        {(view.logins ?? []).map((l) => (
          <p key={l.target} data-slot="ui-audit-login" className="flex items-center gap-3 text-xs">
            <span className="min-w-0 flex-1">{loginLine(l)}</span>
            <Button size="sm" variant="outline" disabled={busy}
              onClick={() => void save({ target: l.target, action: l.grant ? 'revoke' : 'grant' }, '/ui/api/ui-audit/login-grants', l.grant ? 'Login grant revoked' : 'Login granted')}>
              {l.grant ? 'Revoke' : 'Grant'}
            </Button>
          </p>
        ))}
        {view.coverage.map((c) => (
          <section key={c.target} data-slot="ui-audit-coverage" className="space-y-1">
            <h3 className="font-medium">{coverageLine(c)}</h3>
            <p data-slot="ui-audit-run" className="text-xs text-muted-foreground">{runLine(c)}</p>
            {c.routes.length > 0 && (
              <ul className="divide-y rounded-md border text-xs">
                {c.routes.map((r) => (
                  <li key={r.route} className="flex items-center gap-3 px-2 py-1">
                    <code className="min-w-0 flex-1 truncate" title={r.title}>{r.route}</code>
                    {r.changed && <span className="text-amber-600">changed</span>}
                    {r.findings !== undefined && <span className="text-red-600">{r.findings} {r.findings === 1 ? 'finding' : 'findings'}</span>}
                    <span className="w-20 text-right text-muted-foreground">{r.visits} visits</span>
                    <span className="w-20 text-right text-muted-foreground">{ago(r.lastVisitedAt, now)}</span>
                  </li>
                ))}
              </ul>
            )}
            {c.more > 0 && <p className="text-xs text-muted-foreground">And {c.more} more routes.</p>}
          </section>
        ))}
      </div>
    </Panel>
  );
}
