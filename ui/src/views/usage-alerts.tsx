// The Alerts panel (issue #3023 part 4, design.md "Usage alerts"): the usage alerts the rules raised on the job view, the
// job's own (hidden when it has none), open ones first, each with its severity,
// its words, its state and its rule, and a job's linked to its job view. Acknowledge and Snooze send the act (POST
// /ui/api/usage-alerts/:id, least role operator) and show the answer. Read again after each `usage_alert.` event. The Usage view's Open alerts (issue #3501): the open alerts
// that wait on a person, grouped by their rule (model/alert-groups.ts), Acknowledge and Snooze acting on each alert of a group.
import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { jobHref } from '@/model/job';
import { alertGroups, groupLine, type AlertGroup } from '@/model/alert-groups';
import { alertActions, alertLines, alertState, jobAlertsPath, OPEN_ALERTS_PATH, severityWord, SNOOZES } from '@/model/usage-alerts';
import type { UsageAlert } from '@/model/wire';
import { useHopper } from '@/store';
import { setPolled, useUsageAlerts } from '@/store/polled';
import { useServerNow } from '@/store/selectors';

const TONE: Record<string, string> = { critical: 'text-bad', warning: 'text-warn' };

/** The alerts at `path`, read again after an alert's event; undefined until the first answer. */
function useAlerts(path: string): [UsageAlert[] | undefined, (a: UsageAlert) => void] {
  const lastChange = useHopper((s) => s.events.find((e) => e.type.startsWith('usage_alert.'))?.id);
  const [read, setRead] = useState<{ path: string; alerts: UsageAlert[] } | null>(null);
  useEffect(() => {
    let gone = false;
    get<{ alerts: UsageAlert[] }>(path).then((v) => { if (!gone) setRead({ path, alerts: Array.isArray(v?.alerts) ? v.alerts : [] }); }, () => {});
    return () => { gone = true; };
  }, [path, lastChange]);
  const replace = (a: UsageAlert) => setRead((r) => (r ? { ...r, alerts: r.alerts.map((x) => (x.id === a.id ? a : x)) } : r));
  return [read?.path === path ? read.alerts : undefined, replace];
}

function AlertRow({ alert, now, onChanged, showJob }: { alert: UsageAlert; now: number; onChanged: (a: UsageAlert) => void; showJob: boolean }) {
  const [busy, setBusy] = useState(false);
  const can = alertActions(alert, now);
  const send = async (body: unknown, done: string) => {
    setBusy(true);
    try {
      onChanged(await post<UsageAlert>(`/ui/api/usage-alerts/${encodeURIComponent(alert.id)}`, body));
      toast.success(done);
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'An operator acknowledges or snoozes a usage alert' : (e as Error).message);
    }
    setBusy(false);
  };
  const tone = alert.clearedAt ? 'text-muted-foreground' : alert.severity === 'critical' ? 'text-bad' : alert.severity === 'warning' ? 'text-warn' : undefined;
  return (
    <li data-slot="usage-alert" data-open={!alert.clearedAt} className="space-y-0.5 border-t pt-1.5 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span data-slot="usage-alert-severity" className={`text-[11px] font-medium uppercase ${tone ?? ''}`}>{severityWord(alert.severity)}</span>
        <span data-slot="usage-alert-text" className={alert.clearedAt ? 'text-muted-foreground' : undefined}>{alert.text}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span data-slot="usage-alert-state">{alertState(alert, now)}</span>
        <span>· rule {alert.rule}</span>
        {showJob && alert.jobId && <a href={jobHref(alert.jobId)} className="hover:underline">· its job</a>}
        {can.acknowledge && <Button size="xs" variant="outline" disabled={busy} onClick={() => void send({ action: 'acknowledge' }, 'Alert acknowledged')}>Acknowledge</Button>}
        {can.snooze && SNOOZES.map((s) => (
          <Button key={s.minutes} size="xs" variant="ghost" disabled={busy} onClick={() => void send({ action: 'snooze', minutes: s.minutes }, `Alert snoozed for ${s.label}`)}>Snooze {s.label}</Button>
        ))}
      </div>
    </li>
  );
}

function UsageAlertsPanel({ path, hideEmpty, showJob, note }: { path: string; hideEmpty: boolean; showJob: boolean; note: string }) {
  const [alerts, replace] = useAlerts(path);
  const now = useServerNow();
  if (alerts === undefined || (hideEmpty && alerts.length === 0)) return null;
  const open = alerts.filter((a) => !a.clearedAt).length;
  return (
    <Panel title="Alerts" icon={BellRing} count={open || undefined} bodyClassName="p-3 text-sm">
      <div data-slot="usage-alerts" className="space-y-2">
        <p className="text-xs text-muted-foreground">{note}</p>
        {alerts.length === 0 ? <Empty>No usage alert was raised.</Empty> : (
          <ul className="space-y-1.5">{alertLines(alerts).map((a) => <AlertRow key={a.id} alert={a} now={now} onChanged={replace} showJob={showJob} />)}</ul>
        )}
      </div>
    </Panel>
  );
}

/** The job view's: the job's own alerts; nothing when it has none. */
export function JobUsageAlerts({ jobId }: { jobId: string }) {
  return <UsageAlertsPanel path={jobAlertsPath(jobId)} hideEmpty showJob={false} note="The usage alerts of this job. An alert clears by itself when the numbers go back under its rule." />;
}

/** The Usage view's (issue #3501): the open alerts that wait on a person, one row per rule, with Acknowledge and Snooze for all of the row's alerts. */
export function UsageOpenAlerts() {
  const view = useUsageAlerts();
  const now = useServerNow();
  const [busy, setBusy] = useState<string | null>(null);
  const groups = alertGroups(view, now);
  const send = async (g: AlertGroup, ids: string[], body: unknown, done: string) => {
    setBusy(g.rule);
    try {
      for (const id of ids) await post<UsageAlert>(`/ui/api/usage-alerts/${encodeURIComponent(id)}`, body);
      toast.success(done);
      setPolled(OPEN_ALERTS_PATH, await get<{ alerts: UsageAlert[] }>(OPEN_ALERTS_PATH));
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'An operator acknowledges or snoozes a usage alert' : (e as Error).message);
    }
    setBusy(null);
  };
  const plural = (n: number) => (n === 1 ? 'alert' : `${n} alerts`);
  return (
    <Panel title="Open alerts" icon={BellRing} fold="usage.alerts" count={groups.reduce((n, g) => n + g.count, 0) || ''}
      action={<a href="#settings/usage-alerts" className="text-xs text-muted-foreground hover:underline">Rules</a>}>
      {view === undefined ? <Empty>loading</Empty> : groups.length === 0 ? <p data-slot="usage-alerts-none" className="text-sm text-muted-foreground">No open alerts.</p> : (
        <ul data-slot="usage-alert-groups" className="divide-y">
          {groups.map((g) => (
            <li key={g.rule} data-slot="usage-alert-group" data-rule={g.rule} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1 basis-80 space-y-0.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className={`text-[11px] font-medium uppercase ${TONE[g.severity] ?? ''}`}>{severityWord(g.severity)}</span>
                  <span className="font-mono text-xs">{g.rule}</span>
                  <span data-slot="usage-alert-group-text" className="min-w-0 break-words text-sm">{g.text}</span>
                </div>
                <div data-slot="usage-alert-group-line" className="num text-xs text-muted-foreground">
                  {groupLine(g)}
                  {g.jobIds.length > 0 && g.jobIds.length <= 3 && g.jobIds.map((id) => <a key={id} href={jobHref(id)} className="ml-2 hover:underline">job {id.slice(0, 8)}</a>)}
                </div>
              </div>
              <div className="flex flex-wrap gap-1">
                {g.acknowledge.length > 0 && (
                  <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => void send(g, g.acknowledge, { action: 'acknowledge' }, `${g.rule}: ${plural(g.acknowledge.length)} acknowledged`)}>Acknowledge</Button>
                )}
                {g.snooze.length > 0 && SNOOZES.map((s) => (
                  <Button key={s.minutes} size="xs" variant="ghost" disabled={busy !== null}
                    onClick={() => void send(g, g.snooze, { action: 'snooze', minutes: s.minutes }, `${g.rule}: ${plural(g.snooze.length)} snoozed for ${s.label}`)}>Snooze {s.label}</Button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
