// The behavior taxonomy (issue #3294, design.md "The behavior taxonomy"): the names of the hopper's behaviors — each plugin
// role, and each behavior catalog (the UI audit checks, the Signal formats, the change kinds, the router's advice actions,
// the policy points, the gateway boundaries) with its entries. A plugin of the `taxonomy` role gives it; the bundled
// `default-taxonomy` plugin gives `DEFAULT_BEHAVIOR_TAXONOMY`, so a new hopper has names for every role and catalog. The core
// discovers its behaviors through it. Part 1: a taxonomy names every role and only behaviors the hopper implements
// (`IMPLEMENTED_BEHAVIORS`); it may leave a catalog entry out, and it gives each role and entry the title people read. Pure.
import type { ChangeKind } from './change-kinds.ts';
import type { GatewayBoundary } from './plugin-gateways.ts';
import type { PolicyPoint } from './plugin-policies.ts';
import { ROLES, type Role } from './plugins.ts';
import type { SignalFormatId } from './signal-formats.ts';
import type { AdviceAction } from './types.ts';
import type { UiAuditCheck } from './ui-audit-settings.ts';

/** The behavior catalogs a taxonomy names. A later part adds a catalog here when the core reads it through the taxonomy. */
export type BehaviorCatalog = 'ui-audit-check' | 'signal-format' | 'change-kind' | 'advice-action' | 'policy-point' | 'gateway-boundary';
export const BEHAVIOR_CATALOGS: readonly BehaviorCatalog[] = ['ui-audit-check', 'signal-format', 'change-kind', 'advice-action', 'policy-point', 'gateway-boundary'];

/** One role or catalog entry: its id, which the core and the plugins config use, and the title people read. */
export interface TaxonomyEntry { id: string; title: string }

/** A behavior taxonomy: the roles, in the order people see them, and each catalog's entries. */
export interface BehaviorTaxonomy {
  roles: TaxonomyEntry[];
  catalogs: Record<BehaviorCatalog, TaxonomyEntry[]>;
}

/** The port of the `taxonomy` role: the taxonomy it gives, read once when the instance is built. */
export interface TaxonomyPlugin { taxonomy(): BehaviorTaxonomy | Promise<BehaviorTaxonomy> }

const ROLE_TITLES: Record<Role, string> = {
  router: 'Router', 'queue-sorter': 'Queue sorter', 'escalation-level': 'Escalation levels', executor: 'Executors',
  'job-source': 'Job sources', 'machine-source': 'Machine sources', 'usage-source': 'Usage sources', notifier: 'Notifiers',
  'vault-backend': 'Vault backends', 'memory-backend': 'Memory backend', monitor: 'Monitors', 'browser-driver': 'Browser drivers',
  gateway: 'Gateways', policy: 'Policies', taxonomy: 'Behavior taxonomy', advisor: 'Advisors',
};

/** Each catalog's entries the hopper implements, with their default titles. A `Record` of each id type, so none is left out. */
const CATALOG_TITLES: { [C in BehaviorCatalog]: Record<string, string> } = {
  'ui-audit-check': {
    'console-error': 'Console errors', 'failed-request': 'Failed requests', 'broken-link': 'Broken links', 'dead-end': 'Dead ends',
    accessibility: 'Accessibility', layout: 'Layout overflow', 'slow-state': 'Slow states', 'never-enabled': 'Controls never enabled',
    'needs-role': 'Controls with no role',
  } satisfies Record<UiAuditCheck, string>,
  'signal-format': {
    hopper: 'Hopper', sentry: 'Sentry', pagerduty: 'PagerDuty', cloudwatch: 'CloudWatch', dynatrace: 'Dynatrace', slack: 'Slack',
    teams: 'Microsoft Teams', zoom: 'Zoom', transcript: 'Meeting notes',
  } satisfies Record<SignalFormatId, string>,
  'change-kind': { docs: 'Docs', tests: 'Tests', low_risk: 'Low risk', code: 'Code', sensitive: 'Sensitive' } satisfies Record<ChangeKind, string>,
  'advice-action': {
    proceed_full: 'Proceed', reuse_cache: 'Reuse the cache', stop_retry: 'Stop retrying', run_deterministic: 'Run a deterministic step',
    chat_only: 'Chat only', ask_human: 'Ask a person', allow_subagent: 'Allow a sub-agent', research_capped: 'Capped research',
  } satisfies Record<AdviceAction, string>,
  'policy-point': { a2a: 'A job\'s act on another job', 'mcp-relay': 'An MCP server call' } satisfies Record<PolicyPoint, string>,
  'gateway-boundary': { intake: 'Untrusted text of a job\'s prompt' } satisfies Record<GatewayBoundary, string>,
};

/** The ids of each catalog's entries the hopper implements now: a taxonomy names no other. */
export const IMPLEMENTED_BEHAVIORS = Object.fromEntries(BEHAVIOR_CATALOGS.map((c) => [c, Object.keys(CATALOG_TITLES[c])])) as unknown as Record<BehaviorCatalog, readonly string[]>;

const entries = (titles: Record<string, string>): TaxonomyEntry[] => Object.entries(titles).map(([id, title]) => ({ id, title }));

/** The taxonomy the bundled `default-taxonomy` plugin gives: every role and every behavior the hopper implements. */
export const DEFAULT_BEHAVIOR_TAXONOMY: Readonly<BehaviorTaxonomy> = {
  roles: ROLES.map((id) => ({ id, title: ROLE_TITLES[id] })),
  catalogs: Object.fromEntries(BEHAVIOR_CATALOGS.map((c) => [c, entries(CATALOG_TITLES[c])])) as BehaviorTaxonomy['catalogs'],
};

const MAX_TITLE = 80;
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Why `list` is no list of entries of `known` ids, each at most once, or undefined when it is one. */
function entriesProblem(where: string, list: unknown, known: readonly string[]): string | undefined {
  if (!Array.isArray(list)) return `${where} must be a list of entries`;
  const seen = new Set<string>();
  for (const e of list as unknown[]) {
    if (!isObject(e) || typeof e.id !== 'string') return `${where}: an entry has no id`;
    if (!known.includes(e.id)) return `${where}: ${e.id} is not one the hopper implements (${known.join(', ')})`;
    if (seen.has(e.id)) return `${where}: ${e.id} is named twice`;
    seen.add(e.id);
    if (typeof e.title !== 'string' || e.title.trim() === '' || e.title.length > MAX_TITLE) return `${where}: ${e.id} needs a title of 1-${MAX_TITLE} characters`;
    if (Object.keys(e).some((k) => k !== 'id' && k !== 'title')) return `${where}: ${e.id} has a field other than id and title`;
  }
  return undefined;
}

/** Why `x` is no taxonomy this hopper can run on, or undefined when it is one. */
export function taxonomyProblem(x: unknown): string | undefined {
  if (!isObject(x) || !isObject(x.catalogs)) return 'no behavior taxonomy: it must be an object with roles and catalogs';
  const roles = entriesProblem('roles', x.roles, ROLES);
  if (roles) return roles;
  const missing = ROLES.find((r) => !(x.roles as TaxonomyEntry[]).some((e) => e.id === r));
  if (missing) return `roles: role ${missing} is left out; a taxonomy names every role`;
  const catalogs = x.catalogs;
  const extra = Object.keys(catalogs).find((c) => !(BEHAVIOR_CATALOGS as readonly string[]).includes(c));
  if (extra) return `catalogs: ${extra} is no behavior catalog (${BEHAVIOR_CATALOGS.join(', ')})`;
  for (const c of BEHAVIOR_CATALOGS) {
    if (!(c in catalogs)) return `catalogs: ${c} is left out; name it, with no entries to turn them all off`;
    const p = entriesProblem(`catalogs.${c}`, catalogs[c], IMPLEMENTED_BEHAVIORS[c]);
    if (p) return p;
  }
  return undefined;
}

/** The title of `role` in `t`; its id when the taxonomy does not hold it. */
export const roleTitle = (t: BehaviorTaxonomy, role: Role): string => t.roles.find((r) => r.id === role)?.title ?? role;

/** The ids of the entries of `catalog` that `t` names, in its order. */
export const catalogIds = (t: BehaviorTaxonomy, catalog: BehaviorCatalog): string[] => t.catalogs[catalog].map((e) => e.id);
