// The form editor of the usage alert rules (issue #3023 part 33, design.md "Usage alerts"): each rule's fields as a person
// edits them in Settings — the common ones, its kind's own, then its quiet hours —, what an edit makes of the rule, and a
// new rule of each kind. The form and the JSON editor edit one list; the daemon checks each rule when it is saved. The
// choices copy the daemon's (browser code imports no runtime value of src/); test/ui/usage-alert-form.test.ts holds them
// equal and checks that each new rule passes the daemon's rule checks. Pure.
import type { UsageAlertRule } from './wire.ts';

type Kind = UsageAlertRule['kind'];

export const FORM_CHOICES = {
  kinds: ['budget', 'runaway', 'spike', 'drift', 'prompt', 'reconcile', 'content'],
  severities: ['info', 'warning', 'critical'],
  runawayMetrics: ['tokens', 'costUsd', 'calls', 'retries', 'repeats', 'noPush', 'cacheWrites'],
  actions: ['notify', 'park', 'hold'],
  spikeMetrics: ['tokens', 'costUsd'],
  driftChecks: ['policy', 'unpriced', 'served'],
  promptChecks: ['bloat', 'growth', 'reasoning', 'size', 'new', 'tier', 'repeat'],
  directions: ['above', 'either'],
  contentChecks: ['secret', 'override', 'url'],
} as const satisfies Record<string, readonly string[]>;

/** One field of a rule: its key, how it is edited, and its value as text. */
export interface RuleField { key: string; kind: 'text' | 'number' | 'list' | 'choice' | 'switch'; value: string; options?: readonly string[] }

const BASE = { on: true, severity: 'info', scope: { kind: 'all' }, cooldownMinutes: 60, dailyCap: 20 } as const;

/** A new rule of each kind, as the daemon's defaults set it. A content rule starts off: only then is no prompt exported. */
const TEMPLATES: { [K in Kind]: Extract<UsageAlertRule, { kind: K }> } = {
  budget: { ...BASE, id: '', kind: 'budget', thresholds: [50, 80, 100] },
  runaway: { ...BASE, id: '', kind: 'runaway', metric: 'calls', limit: 200, windowMinutes: 10, action: 'notify' },
  spike: { ...BASE, id: '', kind: 'spike', metric: 'tokens', windowMinutes: 60, baselineDays: 14, multiple: 3, minimum: 2_000_000 },
  drift: { ...BASE, id: '', kind: 'drift', check: 'policy', windowMinutes: 60 },
  prompt: { ...BASE, id: '', kind: 'prompt', check: 'bloat', windowMinutes: 60, limit: 20, minimum: 1_000_000 },
  reconcile: { ...BASE, id: '', kind: 'reconcile', share: 10, minimum: 1, days: 7, direction: 'above' },
  content: { ...BASE, id: '', kind: 'content', on: false, check: 'secret' },
};

/** A new rule of a kind, with the first id `<kind>`, `<kind>-2`, … that no rule of the list has. */
export function newRule(kind: Kind, rules: readonly UsageAlertRule[]): UsageAlertRule {
  const taken = new Set(rules.map((r) => r.id));
  let id: string = kind;
  for (let n = 2; taken.has(id); n++) id = `${kind}-${n}`;
  return { ...structuredClone(TEMPLATES[kind]), id };
}

/** The checks of a rogue prompt rule that read a baseline of the days before. */
const BASELINE_CHECKS: readonly string[] = ['reasoning', 'size', 'new'];

const text = (key: string, value: unknown): RuleField => ({ key, kind: 'text', value: value === undefined ? '' : String(value) });
const num = (key: string, value: number | undefined): RuleField => ({ key, kind: 'number', value: value === undefined ? '' : String(value) });
const choice = (key: string, value: string, options: readonly string[]): RuleField => ({ key, kind: 'choice', value, options });
const list = (key: string, value: readonly (string | number)[] | undefined): RuleField => ({ key, kind: 'list', value: (value ?? []).join(', ') });

function kindFields(r: UsageAlertRule): RuleField[] {
  switch (r.kind) {
    case 'budget': return [list('thresholds', r.thresholds)];
    case 'runaway': return [choice('metric', r.metric, FORM_CHOICES.runawayMetrics), num('limit', r.limit), num('windowMinutes', r.windowMinutes), choice('action', r.action, FORM_CHOICES.actions)];
    case 'spike': return [choice('per', r.per ?? 'scope', ['scope', 'job']), choice('metric', r.metric, FORM_CHOICES.spikeMetrics), num('windowMinutes', r.windowMinutes),
      num('baselineDays', r.baselineDays), num('multiple', r.multiple), num('minimum', r.minimum)];
    case 'drift': return [choice('check', r.check, FORM_CHOICES.driftChecks), num('windowMinutes', r.windowMinutes)];
    case 'prompt': return [choice('check', r.check, FORM_CHOICES.promptChecks), num('windowMinutes', r.windowMinutes), num('limit', r.limit), num('minimum', r.minimum),
      ...(BASELINE_CHECKS.includes(r.check) ? [num('baselineDays', r.baselineDays)] : [])];
    case 'reconcile': return [num('share', r.share), num('minimum', r.minimum), num('days', r.days), choice('direction', r.direction, FORM_CHOICES.directions)];
    case 'content': return [choice('check', r.check, FORM_CHOICES.contentChecks), ...(r.check === 'url' ? [list('allowedHosts', r.allowedHosts)] : [])];
  }
}

/** A rule's fields: id, on, severity, scope (and its repository), cool-down and daily cap; the kind's own; the quiet hours. */
export function ruleFields(r: UsageAlertRule): RuleField[] {
  // A reconciliation rule looks at every job, as an account's report counts all of its use: no scope to choose.
  const scope = r.kind === 'reconcile' ? [] : [choice('scope', r.scope.kind, ['all', 'repo']), ...(r.scope.kind === 'repo' ? [text('repo', r.scope.repo)] : [])];
  return [text('id', r.id), { key: 'on', kind: 'switch', value: String(r.on) }, choice('severity', r.severity, FORM_CHOICES.severities), ...scope,
    num('cooldownMinutes', r.cooldownMinutes), num('dailyCap', r.dailyCap), ...kindFields(r),
    text('quietFrom', r.quietHours?.from), text('quietTo', r.quietHours?.to), text('quietTimeZone', r.quietHours?.timeZone)];
}

const NUMBER = /^-?\d+(\.\d+)?$/;
const parts = (raw: string): string[] => raw.split(',').map((p) => p.trim()).filter((p) => p !== '');

/** The value a field's text gives, or undefined when it does not parse. */
function parsed(f: RuleField, raw: string): unknown {
  if (f.kind === 'number') return NUMBER.test(raw.trim()) ? Number(raw) : undefined;
  if (f.kind === 'switch') return raw === 'true';
  if (f.kind === 'choice') return f.options?.includes(raw) ? raw : undefined;
  if (f.key === 'thresholds') { const ns = parts(raw); return ns.every((n) => NUMBER.test(n)) ? ns.map(Number) : undefined; }
  if (f.kind === 'list') return parts(raw);
  return raw.trim();
}

type Editable = Record<string, unknown> & { quietHours?: { from: string; to: string; timeZone: string } };

/** The rule with one field set from its text, or undefined when the text does not parse. The rule itself is not changed. */
export function withField(r: UsageAlertRule, key: string, raw: string): UsageAlertRule | undefined {
  const f = ruleFields(r).find((x) => x.key === key);
  if (!f) return undefined;
  const v = parsed(f, raw);
  if (v === undefined) return undefined;
  const next = structuredClone(r) as unknown as Editable;
  if (key === 'scope') next.scope = v === 'repo' ? { kind: 'repo', repo: '' } : { kind: 'all' };
  else if (key === 'repo') next.scope = { kind: 'repo', repo: v };
  else if (key.startsWith('quiet')) {
    const q = { from: r.quietHours?.from ?? '', to: r.quietHours?.to ?? '', timeZone: r.quietHours?.timeZone ?? '', [key === 'quietFrom' ? 'from' : key === 'quietTo' ? 'to' : 'timeZone']: v };
    if (q.from === '' && q.to === '' && q.timeZone === '') delete next.quietHours;
    else next.quietHours = { ...q, timeZone: q.timeZone || 'UTC' };
  } else if (key === 'per') {
    if (v === 'job') next.per = 'job'; else delete next.per;
  } else next[key] = v;
  if (r.kind === 'prompt' && key === 'check') {
    if (!BASELINE_CHECKS.includes(v as string)) delete next.baselineDays;
    else if (next.baselineDays === undefined) next.baselineDays = 14;
  }
  if (r.kind === 'content' && key === 'check' && v !== 'url') delete next.allowedHosts;
  return next as unknown as UsageAlertRule;
}

/** The rules the JSON editor holds, when it holds a list of rules of known kinds; else undefined, and the form waits. */
export function formRules(json: string): UsageAlertRule[] | undefined {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return undefined; }
  if (!Array.isArray(v)) return undefined;
  const known = (x: unknown): boolean => typeof x === 'object' && x !== null && (FORM_CHOICES.kinds as readonly unknown[]).includes((x as { kind?: unknown }).kind);
  return v.every(known) ? (v as UsageAlertRule[]) : undefined;
}
