// Settings → Usage alerts (issue #3023 part 4, design.md "Usage alerts"): the usage alert rules, one line each, and the
// whole list as JSON, which an admin saves (POST /ui/api/usage-alerts/rules; the daemon checks each rule and records
// `usage_alert.rules_changed`). Read at GET /api/usage-alerts/rules: the stored list, else the defaults. Part 5: Preview
// replays the list being edited over the last 30 days (POST /ui/api/usage-alerts/preview), before a save, and saves nothing.
// Part 26: below them, the org layer (usage-alert-policy.tsx). Part 33: the form editor (usage-alert-form.tsx) above the JSON, on the same list.
import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { previewBody, previewLines, ruleLine, rulesBody, rulesText } from '@/model/usage-alerts';
import { formRules } from '@/model/usage-alert-form';
import type { UsageAlertPreview, UsageAlertSettings } from '@/model/wire';
import { useHopper } from '@/store';
import { UsageAlertForm } from '@/views/usage-alert-form';
import { UsageAlertPolicyView } from '@/views/usage-alert-policy';

function Editor({ settings, onSaved }: { settings: UsageAlertSettings; onSaved: (s: UsageAlertSettings) => void }) {
  const [text, setText] = useState(() => rulesText(settings.rules));
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<UsageAlertPreview | null>(null);
  const checked = rulesBody(text, settings.rules), previewing = previewBody(text);
  const runPreview = async (body: unknown) => {
    setBusy(true);
    try {
      setPreview(await post<UsageAlertPreview>('/ui/api/usage-alerts/preview', body));
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error((e as Error).message);
    }
    setBusy(false);
  };
  const save = async (body: unknown) => {
    setBusy(true);
    try {
      onSaved(await post<UsageAlertSettings>('/ui/api/usage-alerts/rules', body));
      toast.success('Usage alert rules saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the usage alert rules' : (e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="space-y-2">
      <UsageAlertForm rules={formRules(text)} disabled={busy} onChange={(rules) => setText(rulesText(rules))} />
      <Textarea aria-label="Usage alert rules (JSON)" className="min-h-60 font-mono text-xs" disabled={busy} value={text} onChange={(e) => setText(e.target.value)} />
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !checked.ok || !checked.body} onClick={() => checked.ok && checked.body && void save(checked.body)}>Save</Button>
        <Button size="sm" variant="outline" disabled={busy || !previewing.ok} onClick={() => previewing.ok && void runPreview(previewing.body)}>Preview</Button>
      </div>
      {preview && (
        <div data-slot="usage-alert-preview" className="space-y-1 text-xs">
          <p className="text-muted-foreground">What these rules would have raised, as if each were on. Nothing is saved or sent.{preview.truncated ? ' The runaway rules saw only the first 200,000 model calls.' : ''}</p>
          <ul className="space-y-1">
            {preview.rules.map((r) => {
              const l = previewLines(preview, r);
              return (
                <li key={r.rule}>
                  <span data-slot="usage-alert-preview-rule">{l.head}</span>
                  {l.alerts.length > 0 && <ul className="ml-4 text-muted-foreground">{l.alerts.map((a, i) => <li key={i}>{a}</li>)}</ul>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Read when shown; the editor is keyed by the saved list, so a save starts it from what the daemon kept. */
export function UsageAlertRules() {
  const [settings, setSettings] = useState<UsageAlertSettings | null>(null);
  useEffect(() => { get<UsageAlertSettings>('/api/usage-alerts/rules').then((s) => { if (Array.isArray(s?.rules)) setSettings(s); }, () => {}); }, []);
  return (
    <Panel title="Usage alerts" icon={BellRing} className="max-w-3xl">
      {!settings ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-4 text-sm">
          <p className="text-xs text-muted-foreground">
            Each rule raises a usage alert when its condition holds, once per cause, and clears it when the numbers go back under. Kinds: budget (shares of
            the token budget, before the pause or hold fires), runaway (one job&apos;s use in a short window; action notify, park or hold), and spike (the use in a
            window against the median of the same window on the days before; with per job, one job&apos;s use a minute against the usual minute of the repository&apos;s jobs). Each rule has on, severity (info, warning or critical), scope (all, or repo
            with repo), cooldownMinutes and dailyCap. Edit the rules in the form, or as JSON below it: both edit one list. An empty list turns every alert off. Needs you lists the open alerts; the Financials view and the job
            view list them with Acknowledge and Snooze.
          </p>
          <ul className="space-y-0.5 text-xs">{settings.rules.map((r) => <li key={r.id} data-slot="usage-alert-rule">{ruleLine(r)}</li>)}</ul>
          {settings.rules.length === 0 && <p className="text-xs text-muted-foreground">No rule: every alert is off.</p>}
          <Editor key={JSON.stringify(settings.rules)} settings={settings} onSaved={setSettings} />
        </div>
      )}
    </Panel>
  );
}

/** Settings → Usage alerts: the user's own rules, then the org layer (part 26). */
export function UsageAlertsSettings() {
  return (
    <div className="space-y-4">
      <UsageAlertRules />
      <UsageAlertPolicyView />
    </div>
  );
}
