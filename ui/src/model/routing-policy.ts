// The routing policy's words and forms (issue #3020 part 2, design.md "Routing policy"): a job's policy decision as its job
// page says it — its model, each choice applied or advisory only with why, its caps, the rules that fired and the record
// versions —; in Settings, a record's rules as JSON and what a save sends, an override's form and its line, the versions
// to roll back to, and a dry run's query and answer. The daemon checks every body again. Pure.
import { tokenCount } from './token-ledger.ts';
import type { AdvisoryChoice, FiredRule, Guardrails, PolicyDecision, PolicyDryRun, PolicyOverride, PolicyRule, RoutingPolicyRecord } from './wire.ts';

type Checked<T> = { ok: true; body: T } | { ok: false; error: string };

const modelName = (m: string): string => (m === '' ? 'the agent\'s default model' : `model ${m}`);
const choiceLine = (what: string, c: AdvisoryChoice<string>): string => `${what} ${c.value}: ${c.applied ? 'applied' : 'advisory only'}. ${c.why}`;
/** An ISO time as a person reads it, the same in every browser: `2026-12-09 00:00 UTC`. */
const utc = (iso: string): string => `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The rules that fired, in one line. */
export const firedLine = (fired: readonly FiredRule[]): string =>
  `Rules that fired: ${fired.length === 0 ? 'none' : fired.map((f) => `${f.layer}/${f.rule} (${f.kind})`).join(' · ')}`;

/** A policy decision's caps in one line: per job, then each day and month cap (part 5); undefined: it caps nothing. */
function capsLine(d: Pick<PolicyDecision, 'budget' | 'spend'>): string | undefined {
  const b = d.budget, amount = (unit: string, n: number) => (unit === 'USD' ? `$${n.toFixed(2)}` : `${tokenCount(n)} tokens`);
  const job = [b.jobCostUsd > 0 ? amount('USD', b.jobCostUsd) : '', b.jobTokens > 0 ? amount('tokens', b.jobTokens) : ''].filter(Boolean);
  const caps = [job.length > 0 ? `${job.join(' and ')} per job` : '',
    ...(d.spend ?? []).map((c) => `${amount(c.unit, c.limit)} per ${c.period} for ${c.scope === 'project' ? c.repo : 'the user'}`)].filter(Boolean);
  return caps.length > 0 ? `Policy caps: ${caps.join(' · ')}` : undefined;
}

export interface DecisionLines { model: string; choices: string[]; why: string[]; caps?: string; fired: string; versions: string; strategy?: string; shadow?: string }

const POINT_WORDS: Record<string, string> = { start: 'the job\'s start', resume: 'a resume', turn: 'each turn' };

/** The strategy a preference named (part 3): applied at the job's start, or advisory only and why. */
function strategyLine(s: NonNullable<PolicyDecision['strategy']>): string {
  const where = (s.turn ? s.needs.filter((p) => p !== 'turn') : s.needs).map((p) => POINT_WORDS[p] ?? p).join(' or ');
  const head = `Strategy ${s.name}: ${s.applied ? `applied at ${where}.` : `advisory only: this job takes no choice at ${where}.`} ${s.why}`;
  // A strategy that chooses at each turn (part 4): applied, or advisory only and why.
  if (!s.turn) return head;
  const knobs = s.stage ? ` Sensitivity ${s.stage.sensitivity}, threshold ${s.stage.confidence}, price ratio ${s.stage.priceRatio}.` : '';
  return `${head} Per-turn choice: ${s.turn.applied ? `applied at ${POINT_WORDS.turn}: ` : ''}${s.turn.why}${knobs}`;
}

/** A shadow run's choice next to the model that ran (part 3). */
function shadowLine(s: NonNullable<PolicyDecision['shadow']>, ran: string): string {
  const would = s.refused ? `${modelName(s.model)}, which the guardrails refuse.`
    : s.same ? `would have started on ${modelName(s.model)} too.` : `would have started on ${modelName(s.model)}, not ${modelName(ran)}, which ran.`;
  return `Shadow run ${s.strategy}: ${would} Changes nothing.`;
}

/** A job's policy decision as its job page says it. */
export function decisionLines(d: PolicyDecision): DecisionLines {
  const caps = capsLine(d);
  return {
    model: `Routing policy: ${modelName(d.model)}`,
    choices: [d.effort ? choiceLine('Effort', d.effort) : '', d.speed ? choiceLine('Speed', d.speed) : ''].filter(Boolean),
    why: d.why, ...(caps ? { caps } : {}), fired: firedLine(d.fired),
    versions: `Org record version ${d.versions.org} · user record version ${d.versions.user}`,
    ...(d.strategy ? { strategy: strategyLine(d.strategy) } : {}), ...(d.shadow ? { shadow: shadowLine(d.shadow, d.model) } : {}),
  };
}

/** A record's rules as a person edits them. */
export const rulesText = (rules: readonly PolicyRule[]): string => JSON.stringify(rules, null, 2);

/** What a save of the rules sends: the whole list, or nothing when it did not change. */
export function rulesBody(text: string, was: readonly PolicyRule[]): Checked<{ rules: unknown[] } | undefined> {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return { ok: false, error: 'Rules: not JSON' }; }
  if (!Array.isArray(v)) return { ok: false, error: 'Rules: a JSON list of rules' };
  return { ok: true, body: JSON.stringify(v) === JSON.stringify(was) ? undefined : { rules: v } };
}

/** An override as a person fills its form: `expires` as a date-time input gives it (local time) or an ISO time. */
export interface OverrideDraft { name: string; target: 'user' | 'repo'; who: string; reason: string; expires: string; widen: string }
export const EMPTY_OVERRIDE: OverrideDraft = { name: '', target: 'repo', who: '', reason: '', expires: '', widen: '{}' };

/** The override a grant sends, or what is wrong with the form. */
export function overrideBody(d: OverrideDraft, now: Date): Checked<{ name: string; user?: string; repo?: string; reason: string; expires: string; widen: Guardrails }> {
  const name = d.name.trim(), who = d.who.trim(), reason = d.reason.trim();
  if (!name) return { ok: false, error: 'Name: required' };
  if (!who) return { ok: false, error: `${d.target === 'user' ? 'User' : 'Repository'}: required` };
  if (!reason) return { ok: false, error: 'Reason: required' };
  const at = Date.parse(d.expires);
  if (!Number.isFinite(at)) return { ok: false, error: 'Expires: a date and time' };
  if (at <= now.getTime()) return { ok: false, error: 'Expires: a time in the future' };
  let widen: unknown;
  try { widen = JSON.parse(d.widen); } catch { return { ok: false, error: 'Widen: not JSON' }; }
  if (typeof widen !== 'object' || widen === null || Array.isArray(widen)) return { ok: false, error: 'Widen: a JSON object of guardrails' };
  return { ok: true, body: { name, ...(d.target === 'user' ? { user: who } : { repo: who }), reason, expires: new Date(at).toISOString(), widen: widen as Guardrails } };
}

/** An override in one line: whom it widens for, which guardrails, until when (or that it expired), why and who granted it. */
export function overrideLine(o: PolicyOverride, now: Date): string {
  const target = o.user !== undefined ? `user ${o.user}` : `repository ${o.repo ?? ''}`;
  const fields = Object.keys(o.widen);
  const until = `${Date.parse(o.expires) > now.getTime() ? 'until' : 'expired'} ${utc(o.expires)}`;
  return [o.name, target, fields.length > 0 ? `widens ${fields.join(', ')}` : 'widens nothing', until, o.reason, `granted by ${o.by}`].join(' · ');
}

export interface VersionRow { version: number; line: string; current: boolean }

/** A record's kept versions, newest first; the live one marked: each other one can be rolled back to. */
export const versionRows = (r: RoutingPolicyRecord): VersionRow[] => [...r.history].reverse().map((h) => ({
  version: h.version, current: h.version === r.version,
  line: `Version ${h.version} · ${utc(h.at)} · by ${h.by} · ${plural(h.rules.length, 'rule')}, ${plural(h.overrides.length, 'override')}`,
}));

/** The work a dry run is for, as a person types it. */
/** `job`: a job's own rule as JSON (part 9), as a direct job takes it; the daemon checks it. */
export interface DryRunDraft { repo: string; labels: string; kind: string; executor: string; model: string; job: string }
export const EMPTY_DRY_RUN: DryRunDraft = { repo: '', labels: '', kind: '', executor: '', model: '', job: '' };

/** The dry run's path: only the fields typed. */
export function dryRunPath(d: DryRunDraft): string {
  const q = new URLSearchParams();
  for (const k of ['repo', 'labels', 'kind', 'executor', 'model'] as const) if (d[k].trim()) q.set(k, d[k].trim());
  if (d.job.trim()) q.set('routingPolicy', d.job.trim());
  return q.size > 0 ? `/api/routing-policy/dry-run?${q}` : '/api/routing-policy/dry-run';
}

/** A dry run's answer in lines: model routing's choice, then the policy's model, why, choices, caps and rules, or its refusal. */
export function dryRunLines(r: PolicyDryRun): string[] {
  const route = r.modelRoute ? [`Model routing: the ${r.modelRoute.choice} model choice, ${r.modelRoute.model || 'the agent\'s default'}.`] : [];
  if (!r.outcome) return [...route, 'No rule fires: the job starts as model routing chooses.'];
  if (!r.outcome.ok) return [...route, `Refused: ${r.outcome.refused}`, firedLine(r.outcome.fired)];
  const l = decisionLines(r.outcome.decision);
  return [...route, l.model, ...l.why, ...(l.strategy ? [l.strategy] : []), ...l.choices, ...(l.caps ? [l.caps] : []), ...(l.shadow ? [l.shadow] : []), l.fired];
}
