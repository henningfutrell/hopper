// The routing rules as the plugin host holds them (design.md "Routing rules (issue #18)"): the plugins
// config's `routing` (re-read with it, the last good list kept on an invalid config), what a rule may
// name, the report for GET /api/routing, and the UI's edit.
import type { ConfigRecords } from '../domain/ports.ts';
import type { RoutingEdit, RoutingEditOutcome, RoutingReport, RoutingRule } from '../domain/types.ts';
import { ruleProblem, skippedRules, type RoutingTargets } from '../routing/index.ts';
import { applyRoutingEdit } from './edit.ts';

const unique = (xs: string[]): string[] => [...new Set(xs)];

export interface RoutingConfigDeps {
  config: ConfigRecords;
  /** The rules the plugins config names now (none when absent). */
  rules(): RoutingRule[];
  /** What runs now: the machine ids and executor instances intake checks a rule against. */
  running(): RoutingTargets;
  /** What the plugins config configures now (it may differ from what runs until a restart). */
  configured(): RoutingTargets;
  version(): string;
  error(): string | undefined;
  /** Re-read the plugins config; resolves once the new rules are in place. */
  reload(): Promise<void>;
}

export function createRoutingConfig(d: RoutingConfigDeps) {
  /** A save may name what runs or what the plugins config configures. */
  const targets = (): RoutingTargets => {
    const r = d.running();
    const c = d.configured();
    return { machines: unique([...r.machines, ...c.machines]), executors: unique([...r.executors, ...c.executors]) };
  };
  const report = (): RoutingReport => {
    const t = targets();
    const error = d.error();
    return {
      version: d.version(), rules: d.rules(), ...(error ? { error } : {}),
      targets: { machines: [...t.machines], executors: [...t.executors] },
      skipped: skippedRules(d.rules(), d.running()),
    };
  };
  return {
    report,
    async edit(e: RoutingEdit): Promise<RoutingEditOutcome> {
      const known = targets();
      const r = applyRoutingEdit(e, d.config, (rules) => {
        for (const rule of rules) {
          const why = ruleProblem(rule, known);
          if (why) return `rule ${rule.name}: ${why}`;
        }
        return undefined;
      });
      if (!r.ok) return { ok: false, code: r.code === 'conflict' ? 'conflict' : 'invalid', error: r.error };
      await d.reload();
      return { ok: true, report: report() };
    },
  };
}
