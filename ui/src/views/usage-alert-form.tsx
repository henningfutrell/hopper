// Settings → Usage alerts, the form editor (issue #3023 part 33, design.md "Usage alerts"): the rules of the list being
// edited as a table (issue #3501), one row each with its name, an Enabled switch, its severity, scope and condition, and
// Edit, which opens that one rule's fields below the table, with Remove. A search finds rules by any of those words. Add
// rule of a kind adds one and opens it. It edits the same list as the JSON editor: each edit writes the JSON, and the form
// reads it back. A field whose text does not parse yet changes nothing.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { FORM_CHOICES, newRule, ruleFields, withField, type RuleField } from '@/model/usage-alert-form';
import { ruleParts, searchRules } from '@/model/usage-alerts';
import type { UsageAlertRule } from '@/model/wire';

const LABEL: Record<string, string> = {
  id: 'Id', on: 'On', severity: 'Severity', scope: 'Scope', repo: 'Repository', cooldownMinutes: 'Cool-down (min)', dailyCap: 'Daily cap',
  thresholds: 'Thresholds (%)', metric: 'Metric', limit: 'Limit', windowMinutes: 'Window (min)', action: 'Action', per: 'Per', baselineDays: 'Baseline (days)',
  multiple: 'Multiple', minimum: 'Minimum', check: 'Check', share: 'Share (%)', days: 'Days', direction: 'Direction', allowedHosts: 'Allowed hosts',
  quietFrom: 'Quiet from', quietTo: 'Quiet to', quietTimeZone: 'Time zone',
};

const SELECT = 'h-8 rounded-md border bg-background px-2 text-xs';
const SEVERITY: Record<string, string> = { critical: 'text-bad', warning: 'text-warn' };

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

/** The rules as a table and one rule's fields. `rules` undefined: the JSON is not a list of rules yet, and the form says so. */
export function UsageAlertForm({ rules, disabled, onChange }: { rules: UsageAlertRule[] | undefined; disabled: boolean; onChange: (rules: UsageAlertRule[]) => void }) {
  const [kind, setKind] = useState<UsageAlertRule['kind']>('budget');
  const [query, setQuery] = useState('');
  // The rule open for editing, by its place in the list: editing its id keeps it open.
  const [open, setOpen] = useState<number | null>(null);
  if (!rules) return <p data-slot="usage-alert-form" className="text-xs text-muted-foreground">The form shows the rules once the JSON below is a list of rules.</p>;
  const put = (i: number, r: UsageAlertRule) => onChange(rules.map((x, j) => (j === i ? r : x)));
  const shown = searchRules(rules, query);
  const editing = open !== null ? rules[open] : undefined;
  return (
    <div data-slot="usage-alert-form" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Search the rules" placeholder="Search the rules" className="h-8 w-64 text-xs" value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="num text-xs text-muted-foreground">{shown.length} of {rules.length}</span>
        <div className="ml-auto flex gap-2">
          <select aria-label="New rule kind" value={kind} disabled={disabled} onChange={(e) => setKind(e.target.value as UsageAlertRule['kind'])} className={SELECT}>
            {FORM_CHOICES.kinds.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => { onChange([...rules, newRule(kind, rules)]); setOpen(rules.length); setQuery(''); }}>Add rule</Button>
        </div>
      </div>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="bg-muted/40 text-left text-[11px] text-muted-foreground">
            <tr><th className="px-2 py-1.5 font-medium">Name</th><th className="px-2 py-1.5 font-medium">Enabled</th><th className="px-2 py-1.5 font-medium">Severity</th>
              <th className="px-2 py-1.5 font-medium">Scope</th><th className="px-2 py-1.5 font-medium">Condition</th><th className="px-2 py-1.5"><span className="sr-only">Edit</span></th></tr>
          </thead>
          <tbody className="divide-y">
            {shown.map(({ rule: r, at }) => {
              const p = ruleParts(r);
              return (
                <tr key={at} data-slot="usage-alert-rule" data-rule={r.id} data-open={open === at ? '' : undefined} className={open === at ? 'bg-muted/30' : undefined}>
                  <td className="px-2 py-1.5 font-mono whitespace-nowrap">{r.id}</td>
                  <td className="px-2 py-1.5"><Switch aria-label={`${r.id}: enabled`} checked={r.on} disabled={disabled} onCheckedChange={(on) => put(at, { ...r, on })} /></td>
                  <td className={`px-2 py-1.5 ${SEVERITY[r.severity] ?? ''}`}>{r.severity}</td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{p.scope}</td>
                  <td className="min-w-64 px-2 py-1.5 text-muted-foreground" title={p.limits}>{p.condition}</td>
                  <td className="px-2 py-1.5 text-right"><Button size="xs" variant="ghost" onClick={() => setOpen(open === at ? null : at)}>Edit</Button></td>
                </tr>
              );
            })}
            {shown.length === 0 && <tr><td colSpan={6} className="px-2 py-3 text-center text-muted-foreground">{rules.length ? 'No rule matches the search.' : 'No rule: every alert is off.'}</td></tr>}
          </tbody>
        </table>
      </div>
      {editing && open !== null && (
        <fieldset data-slot="usage-alert-form-rule" className="rounded-md border p-3">
          <legend className="px-1 text-xs font-medium">Edit {editing.kind} rule <span className="font-mono">{editing.id}</span></legend>
          <div className="flex flex-wrap items-end gap-2">
            {ruleFields(editing).map((f) => <Field key={f.key} rule={editing} f={f} disabled={disabled} onChange={(next) => put(open, next)} />)}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">{ruleParts(editing).limits}</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setOpen(null)}>Done</Button>
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => { onChange(rules.filter((_, j) => j !== open)); setOpen(null); }}>Remove</Button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
