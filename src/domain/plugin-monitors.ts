// A wake-on-change monitor kept by a plugin (issue #3231 part 2, design.md "One plugin model", "Wake-on-change monitors"): the
// `monitor` role. A job waits with `on: monitor <instance> <target>`; each check asks that monitor instance to read the target
// (`Monitor.watch`), and the hopper makes the fingerprint of what it answered (monitors.ts `hash`, the hopper's, never the
// plugin's or a model's). The same fingerprint: the job stays parked. A field that changed wakes the job once; the first check
// only takes the mark. `ended`: the target is gone or done, which always wakes the job. Pure.
import { hash, type MonitorMark, type MonitorOutcome } from './monitors.ts';

/** One field of what a monitor observed: a short value. Never a secret, and never long text: its hash. */
export type MonitorField = string | number | boolean | null;

/**
 * What a monitor plugin read of one target. `fields`: what its fingerprint is made of; a change of one field is a change.
 * `url`: where a person sees it (absent: the target). `ended`: the target is gone or done, in a few words; it wakes the job.
 */
export interface MonitorObservation {
  fields: Record<string, MonitorField>;
  url?: string;
  ended?: string;
}

/** The port of the `monitor` role: reads one target. A throw: it cannot read it now, and the check is tried again later. */
export interface Monitor {
  name: string;
  /** Why `target` is not one this monitor reads; undefined: it is. Absent: any target. */
  check?(target: string): string | undefined;
  watch(target: string): Promise<MonitorObservation>;
}

/** What a check observed: the monitor instance and the fields. */
export interface PluginObserved { monitor: string; fields: Record<string, MonitorField> }

export const isPluginObserved = (o: object | undefined): o is PluginObserved => o !== undefined && 'monitor' in o && 'fields' in o;

/** The most fields an observation has, and the longest field name and value: a plugin's answer is bounded. */
export const MAX_FIELDS = 32;
export const MAX_NAME = 64;
export const MAX_VALUE = 200;
/** The longest target a job names. */
export const MAX_TARGET = 500;

/** Why `o` is no observation a check can keep; undefined: it is one. */
export function observationProblem(o: unknown): string | undefined {
  if (typeof o !== 'object' || o === null) return 'the monitor answered no observation';
  const { fields, url, ended } = o as Partial<MonitorObservation>;
  if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) return 'the observation has no fields';
  const entries = Object.entries(fields);
  if (entries.length > MAX_FIELDS) return `the observation has more than ${MAX_FIELDS} fields`;
  for (const [k, v] of entries) {
    if (k.length === 0 || k.length > MAX_NAME) return `a field name is 1-${MAX_NAME} characters (got ${k.length})`;
    if (!(v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= MAX_VALUE))) {
      return `field ${k} is no short value: a string of at most ${MAX_VALUE} characters, a finite number, a boolean or null`;
    }
  }
  if (url !== undefined && (typeof url !== 'string' || url.length > MAX_TARGET)) return `the url is a string of at most ${MAX_TARGET} characters`;
  if (ended !== undefined && (typeof ended !== 'string' || ended.length > MAX_VALUE)) return `ended is a string of at most ${MAX_VALUE} characters`;
  return undefined;
}

/** The fingerprint of `o`: a hash of its fields, sorted by name. The same fields, the same fingerprint, in any order. */
export function pluginFingerprintOf(o: PluginObserved): string {
  return hash(['monitor', o.monitor, Object.entries(o.fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);
}

const shown = (v: MonitorField | undefined): string => (v === undefined ? '(none)' : JSON.stringify(v));

/** The fields that changed from `was` to `now`, by name, each with its old and new value. */
export function changedFields(was: PluginObserved, now: PluginObserved): string[] {
  const names = [...new Set([...Object.keys(was.fields), ...Object.keys(now.fields)])].sort();
  return names.filter((k) => was.fields[k] !== now.fields[k]).map((k) => `${k} ${shown(was.fields[k])} → ${shown(now.fields[k])}`);
}

/**
 * A check of a monitor plugin's target, at `nowMs`, with the mark it kept and what the monitor answered. Not an observation:
 * not met, and broken. Ended: met. The same fingerprint: not met. No mark: the mark is taken, not met (what changed before the
 * wait cannot be told from what changed after it). Else met, with the fields that changed.
 */
export function pluginMonitorOutcome(monitor: string, target: string, answer: unknown, mark: MonitorMark | undefined, nowMs: number): MonitorOutcome {
  const problem = observationProblem(answer);
  if (problem) return { met: false, result: `monitor ${monitor} cannot read ${target}: ${problem}`, broken: true };
  const o = answer as MonitorObservation;
  const at = o.url ?? `${target} (monitor ${monitor})`;
  const now: PluginObserved = { monitor, fields: o.fields };
  const fingerprint = pluginFingerprintOf(now);
  const next: MonitorMark = { fingerprint, observed: now, observedAt: new Date(nowMs).toISOString() };
  if (o.ended) return { met: true, note: `${at} ended: ${o.ended}`, mark: next };
  if (mark?.fingerprint === fingerprint) return { met: false, result: `${at} did not change (fingerprint ${fingerprint})` };
  const was = isPluginObserved(mark?.observed) ? mark.observed : undefined;
  if (!was) return { met: false, result: `${at} observed (fingerprint ${fingerprint})`, mark: next };
  return { met: true, note: `${at} changed: ${changedFields(was, now).join('; ')}`, mark: next };
}
