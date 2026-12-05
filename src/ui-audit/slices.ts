// Keeping an audit slice (issue #3232 parts 3 and 5, design.md "UI audit loop"): what `POST /ui/api/ui-audit/slices` does
// with a report, and what the runner does with the visits its explorer made. First the target's deploy check (part 5): when
// the target names a deploy monitor, that `monitor` plugin instance reads its deploy, and a new fingerprint marks every UI
// state changed before the visits fold in, so the next slices walk the whole app again; a read that fails changes nothing.
// Then, in one transaction, the visits fold into the UI graph and each UI finding is kept as a pending Signal, once per
// finding key, recorded as `ui_audit.slice_recorded` with counts only. Issue #3293: before the transaction, each advisor
// plugin the target asks reviews each UI state the slice visited (its last visit), and its findings are kept the same way, as
// UI findings of the `advisor` check; an advisor that cannot answer gives none, and the slice is kept all the same. Issue
// #3294 part 5: the findings of each visit are those of the `ui-check` plugins the target names; a check that cannot run,
// throws or answers out of bounds gives none, said in the log.
import { randomUUID } from 'node:crypto';
import type { UserStore } from '../domain/store.ts';
import { signalRuleFor } from '../domain/signal-rules.ts';
import type { IntakeSignal } from '../domain/signals.ts';
import { deployReadOf, deployVerdict, type DeployRead, type DeployVerdict } from '../domain/ui-audit-deploy.ts';
import type { AdvisorAnswer, AdvisorPass, AdvisorSubject } from '../domain/plugin-advisors.ts';
import { advisorFindingsOf, uiFindingSignalOf } from '../domain/ui-audit-findings.ts';
import { deployChanged, routeOf } from '../domain/ui-audit-graph.ts';
import type { UiAuditTarget } from '../domain/ui-audit-settings.ts';
import type { UiInspect } from '../domain/plugin-ui-checks.ts';
import { foldSlice, type UiVisit } from '../domain/ui-audit-slice.ts';

export interface SliceParts {
  store: UserStore;
  engine: { signalReceived(signal: IntakeSignal): void };
  /** What monitor plugin `name` reads of `target` now, unchecked; undefined: none of that name. Throws when it cannot read it. */
  watchMonitor(name: string, target: string): Promise<unknown>;
  /** Runs the `ui-check` plugins a target names on one visit (issue #3294 part 5). */
  inspectUiChecks: UiInspect;
  /** The answers of the advisor plugins (only `names`, when given) about one subject; absent: no advisor is asked. */
  askAdvisors?(subject: AdvisorSubject, names?: readonly string[]): Promise<AdvisorPass>;
  log?(line: string): void;
}

export interface SliceCounts {
  visited: number; discovered: number; changed: number; skipped: number; findings: number; newFindings: number;
  /** The deploy check, when the target names a deploy monitor. */
  deploy?: DeployVerdict;
}

/** Reads the target's deploy now; the verdict and the fingerprint to keep, if any. */
async function readDeploy(p: SliceParts, t: UiAuditTarget): Promise<{ verdict: DeployVerdict; fingerprint?: string } | undefined> {
  if (!t.deploy) return undefined;
  let read: DeployRead;
  try { read = deployReadOf(t.deploy.monitor, await p.watchMonitor(t.deploy.monitor, t.deploy.target)); } catch (e) { read = { problem: (e as Error).message }; }
  const verdict = deployVerdict(p.store.uiGraph.deploy(t.name)?.fingerprint, read);
  if ('problem' in read) p.log?.(`hopper: UI audit target ${t.name}: its deploy is not read: ${read.problem}`);
  return { verdict, ...('fingerprint' in read ? { fingerprint: read.fingerprint } : {}) };
}

/** A page an advisor is asked about: one that loaded (2xx or 3xx) on the target's origin. */
const advisable = (status: number): boolean => status >= 200 && status < 400;

/** Each advisor's answer about each UI state the slice visited, at its last visit, by state id. */
async function readAdvisors(p: SliceParts, t: UiAuditTarget, visits: readonly UiVisit[]): Promise<Map<string, AdvisorAnswer[]>> {
  const out = new Map<string, AdvisorAnswer[]>();
  if (!p.askAdvisors || t.advisors?.length === 0) return out;
  const last = new Map<string, UiVisit>();
  for (const v of visits) {
    const route = routeOf(v.observation.url, t.baseUrl);
    if (route !== undefined && advisable(v.observation.status)) last.set(route, v);
  }
  const problems = new Set<string>();
  for (const [route, v] of last) {
    const pass = await p.askAdvisors({ kind: 'ui-state', target: t.name, route, observation: v.observation }, t.advisors);
    for (const x of pass.problems) problems.add(x);
    if (pass.answers.length) out.set(route, pass.answers);
  }
  for (const x of problems) p.log?.(`hopper: UI audit target ${t.name}: no advisor finding: ${x}`);
  return out;
}

export async function recordSlice(p: SliceParts, t: UiAuditTarget, visits: readonly UiVisit[], by: string): Promise<SliceCounts> {
  const deploy = await readDeploy(p, t), answers = await readAdvisors(p, t, visits);
  const at = new Date().toISOString(), rules = p.store.settings.getSignalRules()?.rules ?? [];
  const kept = p.store.tx(() => {
    if (deploy?.fingerprint !== undefined && (deploy.verdict === 'first' || deploy.verdict === 'changed')) {
      if (deploy.verdict === 'changed') p.store.uiGraph.putStates(deployChanged(p.store.uiGraph.states(t.name)));
      p.store.uiGraph.putDeploy(t.name, deploy.fingerprint, at);
    }
    const fold = foldSlice(t, p.store.uiGraph.states(t.name), visits, at, p.inspectUiChecks);
    p.store.uiGraph.putStates(fold.states);
    for (const x of fold.transitions) p.store.uiGraph.putTransition(x);
    const advised = fold.states.flatMap((s) => (answers.has(s.id) ? advisorFindingsOf(t.name, s, answers.get(s.id)!) : []));
    const findings = [...fold.findings, ...advised];
    const fresh = findings.map((f) => {
      const draft = uiFindingSignalOf(f, t.baseUrl);
      if (signalRuleFor(rules, draft, 'hot')) draft.hot = true;
      return p.store.signals.record(draft, `sig_${randomUUID()}`, at);
    }).filter((r) => !r.replayed).map((r) => r.signal);
    const counts: SliceCounts = {
      visited: fold.visited, discovered: fold.discovered, changed: fold.changed, skipped: fold.skipped, findings: findings.length, newFindings: fresh.length,
      ...(deploy ? { deploy: deploy.verdict } : {}),
    };
    p.store.events.append({ type: 'ui_audit.slice_recorded', data: { by, target: t.name, ...counts } });
    return { counts, fresh, problems: fold.problems };
  });
  for (const x of kept.problems) p.log?.(`hopper: UI audit target ${t.name}: no finding of a check: ${x}`);
  for (const signal of kept.fresh) p.engine.signalReceived(signal);
  return kept.counts;
}
