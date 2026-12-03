// The financials settings (issue #3022 part 4), in Settings, an admin's: the range the Financials view opens on, its
// forecast method, when a job counts as oversized, when a drop of the cache read ratio counts as a cache shift, the columns
// of the rows and the decimals of money; part 6, when a subscription seat is idle or heavy; part 7, when a rise of the
// reasoning share is a reasoning shift; part 9, the currency of money and its rate; part 11, the work units. Saved to the daemon (POST /ui/api/financials-settings) and read at each read of the
// financials, without a restart.
import { Landmark } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { COLUMNS } from '@/model/financials';
import {
  FORECAST_CHOICES, RANGE_CHOICES, RANGE_WORDS, SIZE_CHOICES, financialsSettingsDraft, financialsSettingsPatch, financialsSettingsSummary, type FinancialsSettingsDraft,
} from '@/model/financials-settings';
import type { FinancialsSettings } from '@/model/wire';
import { useHopper } from '@/store';

const FORECAST_WORDS: Record<FinancialsSettings['forecast'], string> = { run_rate: 'Run rate', trailing_average: 'Trailing average' };

function Form({ view, onSaved }: { view: FinancialsSettings; onSaved: (v: FinancialsSettings) => void }) {
  const [draft, setDraft] = useState<FinancialsSettingsDraft>(() => financialsSettingsDraft(view));
  const [busy, setBusy] = useState(false);
  const checked = financialsSettingsPatch(view, draft);
  const save = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    try {
      onSaved(await post<FinancialsSettings>('/ui/api/financials-settings', checked.patch));
      toast.success('Financials settings saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the financials settings' : (e as Error).message);
    }
    setBusy(false);
  };
  const number = (key: 'currencyCode' | 'currencyRate' | 'trailingDays' | 'decimals' | 'oversizedMaxTokens' | 'cacheDropPercent' | 'cacheMinPercent' | 'cacheMinTokens' | 'idleSeatPercent' | 'heavySeatPercent' | 'reasoningRiseFactor' | 'reasoningMinPercent' | 'reasoningMinTokens', label: string, unit: string) => (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-56">{label}</span>
      <Input className="h-8 w-32" inputMode="decimal" aria-label={label} disabled={busy} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
      <span className="text-xs text-muted-foreground">{unit}</span>
    </label>
  );
  const choice = <T extends string>(label: string, options: readonly T[], value: T, name: (v: T) => string, pick: (v: T) => void) => (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      <span className="min-w-56">{label}</span>
      {options.map((o) => <Button key={o} size="sm" variant={o === value ? 'default' : 'outline'} aria-pressed={o === value} disabled={busy} onClick={() => pick(o)}>{name(o)}</Button>)}
    </div>
  );
  const ticks = <T extends string>(label: string, options: readonly { value: T; name: string }[], picked: readonly T[], pick: (v: T[]) => void) => (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" role="group" aria-label={label}>
      <span className="min-w-56">{label}</span>
      {options.map((o) => (
        <label key={o.value} className="flex items-center gap-1 text-xs">
          <input type="checkbox" disabled={busy} checked={picked.includes(o.value)} onChange={(e) => pick(e.target.checked ? [...picked, o.value] : picked.filter((v) => v !== o.value))} />
          {o.name}
        </label>
      ))}
    </div>
  );
  return (
    <div data-slot="financials-settings" className="space-y-3 text-sm">
      <p data-slot="financials-settings-summary" className="font-medium">{financialsSettingsSummary(view)}</p>
      {choice('Opens on', RANGE_CHOICES, draft.defaultRange, (r) => RANGE_WORDS[r], (defaultRange) => setDraft({ ...draft, defaultRange }))}
      {choice('Forecast', FORECAST_CHOICES, draft.forecast, (f) => FORECAST_WORDS[f], (forecast) => setDraft({ ...draft, forecast }))}
      <p className="text-xs text-muted-foreground">
        The run rate takes what was spent so far in the range and spreads it over the whole range. The trailing average adds the average
        day of the last days to what was spent, for each day left. Hover a forecast in Financials to see its inputs.
      </p>
      {number('trailingDays', 'Trailing days', 'days, 1 to 90')}
      {ticks('Columns', COLUMNS.map((c) => ({ value: c.col, name: c.label })), draft.columns, (columns) => setDraft({ ...draft, columns }))}
      {number('decimals', 'Decimals of money', '0 to 4')}
      <p className="text-xs text-muted-foreground">
        The currency the view shows money in, and how many of it one US dollar is. You set the rate: the hopper does not fetch one. The API, the
        exports and the CLI still answer US dollars.
      </p>
      {number('currencyCode', 'Currency', 'a three-letter code, such as EUR')}
      {number('currencyRate', 'Currency rate', 'of it to one US dollar')}
      <p className="text-xs text-muted-foreground">
        An oversized job ran on the strong tier, its work is of a size you tick, and it used at most the tokens you name (0: any number).
      </p>
      {ticks('Oversized job sizes', SIZE_CHOICES.map((s) => ({ value: s, name: s })), draft.oversizedSizes, (oversizedSizes) => setDraft({ ...draft, oversizedSizes }))}
      {number('oversizedMaxTokens', 'Oversized job, most tokens', 'tokens')}
      <p className="text-xs text-muted-foreground">
        A cache shift is a row whose cache read ratio fell to at most the share you name of the period before&apos;s, which was at least
        the ratio you name, with at least the tokens you name in each period.
      </p>
      {number('cacheDropPercent', 'Cache shift: falls to at most', 'percent of before')}
      {number('cacheMinPercent', 'Cache shift: read before at least', 'percent')}
      {number('cacheMinTokens', 'Cache shift: at least', 'tokens in each period')}
      <p className="text-xs text-muted-foreground">
        A subscription seat is idle when its list-price equivalent is under the percent of its seat fee you name, at the month&apos;s pace,
        and heavy at the second percent or more. Set seat fees in Settings, Prices and billing.
      </p>
      {number('idleSeatPercent', 'Idle seat: under', 'percent of the seat fee')}
      {number('heavySeatPercent', 'Heavy seat: at least', 'percent of the seat fee')}
      <p className="text-xs text-muted-foreground">
        A reasoning shift: a model&apos;s reasoning tokens, as a share of its output tokens, rose sharply against the period before. The usage events count them.
      </p>
      {number('reasoningRiseFactor', 'Reasoning shift: rises to at least', 'times the share before')}
      {number('reasoningMinPercent', 'Reasoning shift: share at least', 'percent of the output')}
      {number('reasoningMinTokens', 'Reasoning shift: at least', 'output tokens in each period')}
      <p className="text-xs text-muted-foreground">
        Work units: the units of work Financials costs, one a line, at most 10, as name=outcome. The outcome is pull_request_merged,
        job_finished or issue_closed. Add :code, :research, :proposal or :tend (join two with +) to count only a unit done by jobs of that
        kind of work. For example: Reports=job_finished:research+proposal.
      </p>
      <Textarea aria-label="Work units" className="min-h-20 font-mono text-xs" disabled={busy} value={draft.workUnits} placeholder="Merged=pull_request_merged" onChange={(e) => setDraft({ ...draft, workUnits: e.target.value })} />
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void save()}>Save</Button>
    </div>
  );
}

/** Read when shown; keyed by the saved values, so a save starts the form from them. */
export function FinancialsSettingsView() {
  const [view, setView] = useState<FinancialsSettings | null>(null);
  useEffect(() => { get<FinancialsSettings>('/api/financials-settings').then((v) => { if (Array.isArray(v?.columns)) setView(v); }, () => {}); }, []);
  return (
    <Panel title="Financials" icon={Landmark} className="max-w-3xl">
      {view ? <Form key={JSON.stringify(view)} view={view} onSaved={setView} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
