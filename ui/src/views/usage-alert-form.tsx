// Settings → Usage alerts, the form editor (issue #3023 part 33, design.md "Usage alerts"): each rule of the list being
// edited as a row of fields, Remove on each, and Add rule of a kind. It edits the same list as the JSON editor below it:
// each edit writes the JSON, and the form reads it back. A field whose text does not parse yet changes nothing.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { FORM_CHOICES, newRule, ruleFields, withField, type RuleField } from '@/model/usage-alert-form';
import type { UsageAlertRule } from '@/model/wire';

const LABEL: Record<string, string> = {
  id: 'Id', on: 'On', severity: 'Severity', scope: 'Scope', repo: 'Repository', cooldownMinutes: 'Cool-down (min)', dailyCap: 'Daily cap',
  thresholds: 'Thresholds (%)', metric: 'Metric', limit: 'Limit', windowMinutes: 'Window (min)', action: 'Action', per: 'Per', baselineDays: 'Baseline (days)',
  multiple: 'Multiple', minimum: 'Minimum', check: 'Check', share: 'Share (%)', days: 'Days', direction: 'Direction', allowedHosts: 'Allowed hosts',
  quietFrom: 'Quiet from', quietTo: 'Quiet to', quietTimeZone: 'Time zone',
};

const SELECT = 'h-8 rounded-md border bg-background px-2 text-xs';

function Field({ rule, f, disabled, onChange }: { rule: UsageAlertRule; f: RuleField; disabled: boolean; onChange: (r: UsageAlertRule) => void }) {
  // The text being typed, kept while the rule's value is the one it was typed against; a change from elsewhere (the JSON) shows.
  const [draft, setDraft] = useState<{ against: string; text: string } | null>(null);
  const shown = draft && draft.against === f.value ? draft.text : f.value;
  const label = `${rule.id}: ${f.key}`;
  const set = (raw: string) => {
    const next = withField(rule, f.key, raw);
    setDraft({ against: next ? (ruleFields(next).find((x) => x.key === f.key)?.value ?? '') : f.value, text: raw });
    if (next) onChange(next);
  };
  const control = f.kind === 'switch'
    ? <Switch aria-label={label} checked={f.value === 'true'} disabled={disabled} onCheckedChange={(on) => set(String(on))} />
    : f.kind === 'choice'
      ? <select aria-label={label} value={f.value} disabled={disabled} onChange={(e) => set(e.target.value)} className={SELECT}>{f.options!.map((o) => <option key={o} value={o}>{o}</option>)}</select>
      : <Input aria-label={label} className={f.kind === 'number' ? 'w-28 text-xs' : 'w-40 text-xs'} inputMode={f.kind === 'number' ? 'decimal' : undefined} value={shown} disabled={disabled} onChange={(e) => set(e.target.value)} />;
  return <label className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">{LABEL[f.key] ?? f.key}{control}</label>;
}

/** The rules as a form. `rules` undefined: the JSON is not a list of rules yet, and the form says so. */
export function UsageAlertForm({ rules, disabled, onChange }: { rules: UsageAlertRule[] | undefined; disabled: boolean; onChange: (rules: UsageAlertRule[]) => void }) {
  const [kind, setKind] = useState<UsageAlertRule['kind']>('budget');
  if (!rules) return <p data-slot="usage-alert-form" className="text-xs text-muted-foreground">The form shows the rules once the JSON below is a list of rules.</p>;
  const put = (i: number, r: UsageAlertRule) => onChange(rules.map((x, j) => (j === i ? r : x)));
  return (
    <div data-slot="usage-alert-form" className="space-y-2">
      {rules.map((r, i) => (
        // Keyed by place, not id: editing the id keeps the row and its focus.
        <fieldset key={i} data-slot="usage-alert-form-rule" className="rounded-md border p-2">
          <legend className="px-1 text-xs font-medium">{r.kind} rule</legend>
          <div className="flex flex-wrap items-end gap-2">
            {ruleFields(r).map((f) => <Field key={f.key} rule={r} f={f} disabled={disabled} onChange={(next) => put(i, next)} />)}
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => onChange(rules.filter((_, j) => j !== i))}>Remove</Button>
          </div>
        </fieldset>
      ))}
      <div className="flex gap-2">
        <select aria-label="New rule kind" value={kind} disabled={disabled} onChange={(e) => setKind(e.target.value as UsageAlertRule['kind'])} className={SELECT}>
          {FORM_CHOICES.kinds.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onChange([...rules, newRule(kind, rules)])}>Add rule</Button>
      </div>
    </div>
  );
}
