// A monitor that makes a Signal (issue #3175 part 9, design.md "Wake-on-change monitors"). With the monitor setting `signals`
// on, a change that wakes a job is also kept as a **Signal** (issue #3164) about what the monitor watches, so Signal correlation
// sees it and a job that waits on that Signal (`on: signal pull-request:<owner>/<name>#<N>`) wakes too. One Signal per state:
// its dedupe key is the monitor's condition and the new fingerprint. It makes no job, and a wait on a Signal makes none (a loop).
// Pure.
import { conditionKey, type WaitCondition } from './wait-checks.ts';
import type { SignalDraft, SignalLink } from './signals.ts';

/** The monitor kind of a Signal a monitor made, as its `source`. */
const SOURCE: Partial<Record<WaitCondition['kind'], string>> = { pr_changed: 'pull_request', issue_changed: 'issue', branch_changed: 'branch', deployment_changed: 'deployment' };

/** What woke the job: the note it was told, the keys of its changes, and the new fingerprint. */
export interface MonitorWake { note: string; keys: readonly string[]; fingerprint: string }

/**
 * The Signal of a change that woke a job, from its wait's condition, at the job's `priority`; undefined for a condition that is
 * no monitor of an outside object. Links: the repository, and the pull request or the issue (a branch or an environment has no
 * link kind of its own). Trust `unjudged`: the summary is the hopper's text, but it names labels and checks others wrote.
 */
export function monitorSignalOf(c: WaitCondition, wake: MonitorWake, priority: number): SignalDraft | undefined {
  const source = SOURCE[c.kind];
  if (!source || !('repo' in c)) return undefined;
  const repo = c.repo.toLowerCase();
  const links: SignalLink[] = [{ kind: 'repo', ref: repo }];
  if (c.kind === 'pr_changed') links.push({ kind: 'pull-request', ref: `${repo}#${c.number}` });
  if (c.kind === 'issue_changed') links.push({ kind: 'issue', ref: `${repo}#${c.number}` });
  return {
    key: `monitor:${conditionKey(c)}@${wake.fingerprint}`, sourceType: 'monitor', source, summary: wake.note, links,
    payload: { repo }, provenance: { author: '' }, trust: 'unjudged', priority, hot: false, wait: false,
  };
}
