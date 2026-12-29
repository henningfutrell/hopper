// Usage: every usage reading by source, and what usage does to each machine's lanes now (design.md "Usage and accounts
// (issue #18)"); the usage limits on their graph (issue #522), an admin's to set, with each machine's lanes under it (issue
// #3501: the Lane effect panel joined it). The open alerts, grouped by rule (issue #3501, usage-alerts.tsx). Each panel folds,
// and stays folded over a reload (issue #2353). Job and supporting calls apart, and each caller (issue #3321, usage-callers.tsx).
// The accounts each part acts as are on Machines, Accounts; the history retention, the Analytics API key and the memory
// alert are in Settings, Usage data (issue #3501).
import { useEffect, useState } from 'react';
import { Gauge as GaugeIcon, SlidersHorizontal } from 'lucide-react';
import { UsageLimitsGraph } from '@/charts/usage-limits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get } from '@/lib/api';
import { allows } from '@/model/roles';
import { Empty, Panel } from '@/components/panel';
import { ReadingGauge } from '@/components/reading';
import { StatusBadge, type Tone } from '@/components/status';
import { useNow } from '@/hooks/use-now';
import { usePoll } from '@/hooks/use-poll';
import { executorEffectLines, laneEffectText, noUsageLimits, orderReadings, sourceLine, throttleText, usedText } from '@/model/usage';
import { bandAt, capAt, limitsProblem, throttleLine, windowLines, type LimitBand } from '@/model/usage-limits';
import type { MachineLaneEffect, UsageHistory, UsageLimitPair, UsageReport } from '@/model/wire';
import { act, refreshUsage, useHopper } from '@/store';
import { AccountLedgerView, useAccountDays } from './usage-account-ledger'; import { MeterOption } from './usage-meter';
import { DailyUsageView, readsDailyUsage } from './usage-daily'; import { MachinesResourcesPanel } from './machine-resources'; import { UsageCallersPanel } from './usage-callers';
import { UsageOpenAlerts } from './usage-alerts';

const pct = (f: number) => `${Math.round(f * 100)}%`;
const lanes = (n: number) => `${n} ${n === 1 ? 'lane' : 'lanes'}`;
const softLanes = (n: number) => `${n} soft ${n === 1 ? 'lane' : 'lanes'}`;
/** A machine's own usage limits (issue #1860), and its own soft lanes when it names them (issue #2091). */
const ownLimits = (l: UsageLimitPair) => `${pct(l.soft)} / ${pct(l.hard)}${l.softLanes === undefined ? '' : `, ${softLanes(l.softLanes)}`}`;
const BAND_TONE: Record<MachineLaneEffect['band'], Tone> = { free: 'ok', soft: 'warn', hard: 'bad', offline: 'muted', unknown: 'warn' };

function Sources({ usage }: { usage: UsageReport }) {
  const now = useNow();
  // A source with no usage limits shows its account's token ledger in place of its windows (issue #2966).
  // The claude-analytics source shows its daily usage in their place (issue #2966).
  const ledger = useAccountDays(usage.sources.some((s) => !readsDailyUsage(s) && noUsageLimits(s, usage.readings)));
  if (!usage.sources.length) return <Panel title="Usage" icon={GaugeIcon}><Empty>no usage sources: lanes are capped by machines only</Empty></Panel>;
  return (
    <>
      {usage.sources.map((s) => {
        const line = sourceLine(s, now);
        const readings = orderReadings(usage.readings.filter((r) => r.source === s.name));
        return (
          <Panel key={s.name} title={s.name} icon={GaugeIcon} fold={`usage.source.${s.name}`} count={readings.length || ''} bodyClassName="space-y-3">
            <div className={`text-xs break-words ${line.problem ? 'text-warn' : 'text-muted-foreground'}`}>{line.text}</div>
            <MeterOption source={s} />
            {readsDailyUsage(s) ? <DailyUsageView source={s} /> : readings.length ? <div className="flex flex-wrap justify-around gap-x-2 gap-y-4">{readings.map((r) => <ReadingGauge key={`${r.window ?? ''}|${r.machineId ?? ''}`} r={r} now={now} />)}</div>
              : noUsageLimits(s, usage.readings) ? <AccountLedgerView account={s.account?.identity} {...ledger} /> : <Empty>no readings now</Empty>}
          </Panel>
        );
      })}
    </>
  );
}

const bandSays = (band: LimitBand, n: number) =>
  (band === 'free' ? 'every lane open' : band === 'soft' ? `${lanes(n)} per machine` : 'nothing new starts');
const BAND_TEXT: Record<LimitBand, string> = { free: 'text-ok', soft: 'text-warn', hard: 'text-bad' };
type Limits = Required<UsageLimitPair>;
const same = (a: Limits, b: Limits) => a.soft === b.soft && a.hard === b.hard && a.softLanes === b.softLanes;
const DAY_MS = 86_400_000;

function LimitInput({ id, label, value, disabled, onChange }: { id: string; label: string; value: number; disabled: boolean; onChange: (f: number) => void }) {
  return (
    <label htmlFor={id} className="flex items-center gap-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <Input id={id} type="number" min={0} max={100} step={1} inputMode="numeric" className="num h-8 w-[4.5rem]" disabled={disabled}
        value={Number.isFinite(value) ? Math.round(value * 100) : ''} onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value) / 100)} />
      <span className="text-muted-foreground">%</span>
    </label>
  );
}

/** The soft lanes (issue #2091): how many lanes each machine keeps from the soft limit to the hard limit. */
function SoftLanesInput({ value, disabled, onChange }: { value: number; disabled: boolean; onChange: (n: number) => void }) {
  return (
    <label htmlFor="usage-soft-lanes" className="flex items-center gap-1.5 text-sm">
      <span className="text-muted-foreground">Soft lanes</span>
      <Input id="usage-soft-lanes" type="number" min={0} step={1} inputMode="numeric" className="num h-8 w-[4.5rem]" disabled={disabled}
        value={Number.isFinite(value) ? value : ''} onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))} />
    </label>
  );
}

/**
 * The usage limits (issue #522): usage now and over the last day against the free, soft and hard bands; an admin
 * drags a limit (or types it) and sees the bands, the line's colours and each machine's lane cap follow before
 * saving. A soft limit at or above the hard one is refused here, before the daemon is asked.
 */
function UsageLimits({ usage }: { usage: UsageReport }) {
  const canSet = useHopper((s) => allows(s.user, 'admin'));
  const recorded = useHopper((s) => s.recorded.usage);
  const clock = useNow();
  const saved = usage.limits;
  // The daemon's limits, until the admin starts an edit.
  const [edited, setEdited] = useState<Limits | null>(null);
  const draft = edited ?? { soft: saved.soft, hard: saved.hard, softLanes: saved.softLanes };
  const [history, setHistory] = useState<UsageHistory | null>(null);
  useEffect(() => { get<UsageHistory>('/api/usage/history?range=24h').then(setHistory, () => {}); }, [recorded]);
  const edit = (l: Limits) => setEdited(l);
  const problem = limitsProblem(draft);
  const shown = problem ? { soft: saved.soft, hard: saved.hard, softLanes: saved.softLanes } : draft;
  const online = usage.machines.filter((m) => m.online);
  // The most used online machine whose usage is read, and the window that throttles it (issue #2169). A machine with no
  // reading is unknown, never 0% (issue #2919).
  const read = online.filter((m) => m.band !== 'unknown');
  const unknown = online.length - read.length;
  const top = read.reduce<(typeof read)[number] | undefined>((a, b) => (!a || b.usedFrac > a.usedFrac ? b : a), undefined);
  const now = top?.usedFrac ?? 0;
  const band = bandAt(now, shown, top?.throttle?.burning);
  const half = (history?.stepMs ?? 0) / 2;
  const points = history ? throttleLine(history.series).map((p) => ({ t: p.t + half, v: p.v })) : [];
  const windows = history ? windowLines(history.series).map((w) => ({ ...w, points: w.points.map((p) => ({ t: p.t + half, v: p.v })) })) : [];
  const dirty = !same(draft, saved);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem || !dirty) return;
    if (await act('/ui/api/usage/limits', draft, `Usage limits saved: soft ${pct(draft.soft)}, hard ${pct(draft.hard)}, ${softLanes(draft.softLanes)}`)) {
      await refreshUsage().catch(() => {});
      setEdited(null);
    }
  };
  return (
    <Panel title="Usage limits and lanes" icon={SlidersHorizontal} fold="usage.limits" bodyClassName="space-y-3">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
        <div>
          <div className="num text-3xl font-semibold tracking-tight" data-slot="usage-now-value">{top || !unknown ? pct(now) : 'unknown'}</div>
          <div className="text-xs text-muted-foreground" data-slot="usage-now-throttle">
            {top || !unknown ? <>used now, the highest throttling reading{top?.throttle ? `: ${throttleText(top.throttle)}` : ''}</> : 'no usage reading now'}
            {unknown > 0 && <span className="text-warn" data-slot="usage-now-unknown">{top || !unknown ? '; ' : ': '}usage unknown on {unknown} {unknown === 1 ? 'machine' : 'machines'}</span>}
          </div>
        </div>
        {(top || !unknown) && <div className={`text-sm font-medium ${BAND_TEXT[band]}`} data-slot="usage-band">{band}: {bandSays(band, shown.softLanes)}</div>}
      </div>
      <UsageLimitsGraph points={points} windows={windows} now={now} from={history ? Date.parse(history.from) : clock - DAY_MS} to={clock} limits={shown}
        {...(canSet ? { onChange: (l: UsageLimitPair) => edit({ ...draft, soft: l.soft, hard: l.hard }) } : {})} />
      <form className="flex flex-wrap items-center gap-x-4 gap-y-2" onSubmit={save}>
        <LimitInput id="usage-soft-limit" label="Soft" value={draft.soft} disabled={!canSet} onChange={(soft) => edit({ ...draft, soft })} />
        <LimitInput id="usage-hard-limit" label="Hard" value={draft.hard} disabled={!canSet} onChange={(hard) => edit({ ...draft, hard })} />
        <SoftLanesInput value={draft.softLanes} disabled={!canSet} onChange={(n) => edit({ ...draft, softLanes: n })} />
        {canSet && (
          <div className="ml-auto flex items-center gap-2">
            {!same(draft, saved.defaults) && (
              <Button type="button" size="sm" variant="ghost" onClick={() => edit({ ...saved.defaults })}>Defaults ({pct(saved.defaults.soft)} / {pct(saved.defaults.hard)}, {softLanes(saved.defaults.softLanes)})</Button>
            )}
            {dirty && <Button type="button" size="sm" variant="ghost" onClick={() => setEdited(null)}>Undo</Button>}
            <Button type="submit" size="sm" disabled={!!problem || !dirty}>Save</Button>
          </div>
        )}
      </form>
      {problem && <p role="alert" className="text-xs text-bad" data-slot="usage-limits-problem">{problem}</p>}
      {online.length > 0 && (
        <ul className="grid gap-x-6 gap-y-3 md:grid-cols-2 2xl:grid-cols-3" aria-label="Lanes per machine at these limits">
          {online.map((m) => {
            // A machine with its own usage limits (issue #1860) keeps them whatever the user's are; with no soft lanes of its own, the user's apply.
            // With no reading (issue #2919) the cap is the soft lanes whatever the limits: none to preview.
            const cap = m.band === 'unknown' ? Math.min(m.maxLanes, m.usageLimits?.softLanes ?? shown.softLanes)
              : capAt(m.maxLanes, m.usedFrac, m.usageLimits ? { softLanes: shown.softLanes, ...m.usageLimits } : shown, m.throttle?.burning);
            const marks = m.usageLimits ? [m.usageLimits.soft, m.usageLimits.hard] : [shown.soft, shown.hard];
            return (
              <li key={m.machineId} className="min-w-0 space-y-1" data-slot="usage-machine">
                <div className="flex flex-wrap items-center gap-2">
                  <span data-machine-cap={m.machineId} className="num text-sm">
                    <span className="font-medium">{m.label || m.machineId}</span>{' '}
                    {cap !== m.cap && <span className="text-muted-foreground line-through">{m.cap}</span>}{cap !== m.cap && ' '}
                    <span className="font-semibold">{cap}</span>/{m.maxLanes} lanes
                    {m.usageLimits && <span className="text-muted-foreground"> · own limits {ownLimits(m.usageLimits)}</span>}
                  </span>
                  <StatusBadge status={m.band} tone={BAND_TONE[m.band]} className="ml-auto" />
                </div>
                <div className="relative h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${m.label}: ${usedText(m)}`}>
                  <div className={`h-full rounded-full ${m.band === 'hard' ? 'bg-bad' : m.band === 'soft' ? 'bg-warn' : 'bg-ok'}`} style={{ width: pct(Math.min(1, m.usedFrac)) }} />
                  {marks.map((x) => <div key={x} className="absolute top-0 h-full w-0.5 bg-background" style={{ left: pct(x) }} />)}
                </div>
                <div className={`num text-xs ${m.band === 'unknown' ? 'text-warn' : 'text-muted-foreground'}`} data-used={m.machineId}>{usedText(m)} · {laneEffectText(m)}</div>
                {m.throttle && <div className="num text-xs text-muted-foreground" data-throttle={m.machineId}>throttled by {throttleText(m.throttle)}</div>}
                {m.usageLimits && <div className="num text-xs text-muted-foreground" data-own-limits={m.machineId}>its own usage limits: {ownLimits(m.usageLimits)}</div>}
                {executorEffectLines(m).map((line) => <div key={line} className="num text-xs text-muted-foreground">{line}</div>)}
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        Below the soft limit every lane is open; from the soft limit to the hard limit each machine keeps only the soft lanes (at most its own lanes); at the hard limit nothing new starts.
        Informational readings never throttle. {saved.set
          ? 'Set here, these win over the HOPPER_SOFT_LIMIT and HOPPER_HARD_LIMIT settings of the environment, and apply at once.'
          : 'Until saved here, they come from HOPPER_SOFT_LIMIT and HOPPER_HARD_LIMIT in the environment.'}
      </p>
    </Panel>
  );
}

/**
 * Usage (issue #3501): the usage limits with each machine's lanes on top, then the open alerts, then the machines'
 * resources, then each usage source and the job and supporting calls. Each card is as tall as what it holds.
 */
export function Usage() {
  const usage = useHopper((s) => s.usage);
  usePoll(refreshUsage, 30_000);
  return (
    <div className="space-y-3">
      {usage ? <UsageLimits usage={usage} /> : <Panel title="Usage" icon={GaugeIcon}><Empty>loading</Empty></Panel>}
      <UsageOpenAlerts />
      <MachinesResourcesPanel />
      <div data-slot="usage-cards" className="grid items-start gap-3 lg:grid-cols-2 [&>[data-slot=card]]:h-auto">
        {usage && <Sources usage={usage} />}
        <UsageCallersPanel />
      </div>
    </div>
  );
}
