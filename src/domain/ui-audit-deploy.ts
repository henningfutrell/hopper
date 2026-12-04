// The deploy fingerprint of a UI audit target (issue #3232 part 5, design.md "UI audit loop"): what a `monitor` plugin
// instance reads of the target's deploy (a version page, a release, a deployment; #3175, #3231), made into a fingerprint by
// the hopper, never by the plugin. The first read takes the mark only; another fingerprint than the kept one is a deploy,
// which marks every UI state changed (`deployChanged`), so the next audit slices walk the whole app again. A read that fails
// changes nothing. Pure.
import { observationProblem, pluginFingerprintOf, type MonitorObservation } from './plugin-monitors.ts';

/** A deploy read: its fingerprint, or why there is none now. */
export type DeployRead = { fingerprint: string } | { problem: string };

/** What a slice's deploy check found: the first mark, the same deploy, a new one, or no read. */
export type DeployVerdict = 'first' | 'same' | 'changed' | 'unread';

/** The kept deploy mark of a target: its fingerprint and when it was first seen. */
export interface UiDeployMark { fingerprint: string; seenAt: string }

/** The read of monitor `monitor`'s answer; undefined: no instance of that name is set. */
export function deployReadOf(monitor: string, answer: unknown): DeployRead {
  if (answer === undefined) return { problem: `no monitor plugin instance is named ${monitor}` };
  const problem = observationProblem(answer);
  if (problem) return { problem: `monitor ${monitor}: ${problem}` };
  return { fingerprint: pluginFingerprintOf({ monitor, fields: (answer as MonitorObservation).fields }) };
}

export function deployVerdict(kept: string | undefined, read: DeployRead): DeployVerdict {
  if ('problem' in read) return 'unread';
  if (kept === undefined) return 'first';
  return kept === read.fingerprint ? 'same' : 'changed';
}
