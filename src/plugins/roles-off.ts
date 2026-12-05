// A role the behavior taxonomy leaves out is off (issue #3294 part 4, design.md "The behavior taxonomy"): the host builds
// none of its instances. A list role runs none; a role with one slot runs its built-in stand-in — the router pass-through,
// the queue sorter priority, the memory backend the database. The plugins config keeps the instances it names, so a
// taxonomy that names the role again runs them again. The taxonomy role and the executors are required (`REQUIRED_ROLES`).
import { ROLES, type Role } from '../domain/plugins.ts';
import type { Configured } from './edit.ts';
import { DATABASE_MEMORY } from './memory-backend-slot.ts';

const PASS_THROUGH = { name: 'pass-through', plugin: 'pass-through' };
const PRIORITY = { name: 'priority', plugin: 'priority' };

/** `spec` as the host builds it while the roles `on` does not hold are off. All on: `spec` itself. */
export function specUnderRoles<C extends Configured>(spec: C, on: (role: Role) => boolean): C {
  const list = <T>(role: Role, specs: T[]): T[] => (on(role) ? specs : []);
  if (ROLES.every(on)) return spec;
  return {
    ...spec,
    router: on('router') ? spec.router : PASS_THROUGH,
    queueSorter: on('queue-sorter') ? spec.queueSorter : PRIORITY,
    memoryBackend: on('memory-backend') ? spec.memoryBackend : DATABASE_MEMORY,
    escalationLevels: list('escalation-level', spec.escalationLevels),
    jobSources: list('job-source', spec.jobSources),
    machines: list('machine-source', spec.machines),
    usageSources: list('usage-source', spec.usageSources),
    notifiers: list('notifier', spec.notifiers),
    vaultBackends: list('vault-backend', spec.vaultBackends),
    monitors: list('monitor', spec.monitors),
    browserDrivers: list('browser-driver', spec.browserDrivers),
    gateways: list('gateway', spec.gateways),
    policies: list('policy', spec.policies),
    advisors: list('advisor', spec.advisors),
    uiChecks: list('ui-check', spec.uiChecks),
    signalFormats: list('signal-format', spec.signalFormats),
    changeClassifiers: list('change-classifier', spec.changeClassifiers),
  };
}
