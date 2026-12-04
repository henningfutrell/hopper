// Keeping an audit slice (issue #3232 parts 3 and 5, design.md "UI audit loop"): what `POST /ui/api/ui-audit/slices` does
// with a report, and what the runner does with the visits its explorer made. First the target's deploy check (part 5): when
// the target names a deploy monitor, that `monitor` plugin instance reads its deploy, and a new fingerprint marks every UI
// state changed before the visits fold in, so the next slices walk the whole app again; a read that fails changes nothing.
// Then, in one transaction, the visits fold into the UI graph and each UI finding is kept as a pending Signal, once per
// finding key, recorded as `ui_audit.slice_recorded` with counts only.
import { randomUUID } from 'node:crypto';
import type { UserStore } from '../domain/store.ts';
import { signalRuleFor } from '../domain/signal-rules.ts';
import type { IntakeSignal } from '../domain/signals.ts';
import { deployReadOf, deployVerdict, type DeployRead, type DeployVerdict } from '../domain/ui-audit-deploy.ts';
import { uiFindingSignalOf } from '../domain/ui-audit-findings.ts';
import { deployChanged } from '../domain/ui-audit-graph.ts';
import type { UiAuditTarget } from '../domain/ui-audit-settings.ts';
import { foldSlice, type UiVisit } from '../domain/ui-audit-slice.ts';

export interface SliceParts {
  store: UserStore;
  engine: { signalReceived(signal: IntakeSignal): void };
  /** What monitor plugin `name` reads of `target` now, unchecked; undefined: none of that name. Throws when it cannot read it. */
  watchMonitor(name: string, target: string): Promise<unknown>;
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

export async function recordSlice(p: SliceParts, t: UiAuditTarget, visits: readonly UiVisit[], by: string): Promise<SliceCounts> {
  const deploy = await readDeploy(p, t);
  const at = new Date().toISOString(), rules = p.store.settings.getSignalRules()?.rules ?? [];
  const kept = p.store.tx(() => {
    if (deploy?.fingerprint !== undefined && (deploy.verdict === 'first' || deploy.verdict === 'changed')) {
      if (deploy.verdict === 'changed') p.store.uiGraph.putStates(deployChanged(p.store.uiGraph.states(t.name)));
      p.store.uiGraph.putDeploy(t.name, deploy.fingerprint, at);
    }
    const fold = foldSlice(t, p.store.uiGraph.states(t.name), visits, at);
    p.store.uiGraph.putStates(fold.states);
    for (const x of fold.transitions) p.store.uiGraph.putTransition(x);
    const fresh = fold.findings.map((f) => {
      const draft = uiFindingSignalOf(f, t.baseUrl);
      if (signalRuleFor(rules, draft, 'hot')) draft.hot = true;
      return p.store.signals.record(draft, `sig_${randomUUID()}`, at);
    }).filter((r) => !r.replayed).map((r) => r.signal);
    const counts: SliceCounts = {
      visited: fold.visited, discovered: fold.discovered, changed: fold.changed, skipped: fold.skipped, findings: fold.findings.length, newFindings: fresh.length,
      ...(deploy ? { deploy: deploy.verdict } : {}),
    };
    p.store.events.append({ type: 'ui_audit.slice_recorded', data: { by, target: t.name, ...counts } });
    return { counts, fresh };
  });
  for (const signal of kept.fresh) p.engine.signalReceived(signal);
  return kept.counts;
}
