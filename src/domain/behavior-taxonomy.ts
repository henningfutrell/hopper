// The behavior taxonomy (issue #3294, design.md "The behavior taxonomy"): the names of the hopper's behaviors — each plugin
// role, and each behavior catalog (the UI audit checks, the Signal formats, the change kinds, the router's advice actions,
// the policy points, the gateway boundaries) with its entries. A plugin of the `taxonomy` role gives it; the bundled
// `default-taxonomy` plugin gives `DEFAULT_BEHAVIOR_TAXONOMY`, so a new hopper has names for every role and catalog. The core
// discovers its behaviors through it. A taxonomy names only roles and behaviors the hopper implements
// (`IMPLEMENTED_BEHAVIORS`), and gives each role and entry the title people read. Part 2: a catalog entry it leaves out is off
// where the core uses it — a UI audit check is not run, a Signal format takes no delivery, a change kind's files are code, an
// advice action is read as `proceed_full`. It may not leave out a `REQUIRED_BEHAVIORS` entry. Part 3: the built-in skills (a
// skill left out is not offered to a job) and the UI audit's harmless actions (one left out needs the target's allow list);
// a catalog a taxonomy leaves out keeps every entry on (`withDefaultCatalogs`). Part 4: a role it leaves out is off (`roleOn`):
// the hopper builds none of its instances, and a role with one slot runs its built-in stand-in. It may not leave out a
// `REQUIRED_ROLES` role. Parts 5–7: the UI audit checks, the Signal formats and the change kinds' classification are plugin
// roles (`ui-check`, `signal-format`, `change-classifier`) with bundled defaults; their catalogs still turn an entry off. Pure.
import type { ChangeKind, ChangeRule } from './change-kinds.ts';
import { GATEWAY_BOUNDARIES, type GatewayBoundary } from './plugin-gateways.ts';
import { POLICY_POINTS, type PolicyPoint } from './plugin-policies.ts';
import { ROLES, type Role } from './plugins.ts';
import type { SignalFormatId } from './signal-formats.ts';
import type { AdviceAction } from './types.ts';
import type { UiAuditCheck, UiAuditSettings } from './ui-audit-settings.ts';
import { HARMLESS_ACTIONS } from './ui-audit-guard.ts';

/** The behavior catalogs a taxonomy names. A later part adds a catalog here when the core reads it through the taxonomy. */
export type BehaviorCatalog = 'ui-audit-check' | 'signal-format' | 'change-kind' | 'advice-action' | 'policy-point' | 'gateway-boundary'
  | 'skill' | 'ui-audit-harmless-action';
export const BEHAVIOR_CATALOGS: readonly BehaviorCatalog[] = [
  'ui-audit-check', 'signal-format', 'change-kind', 'advice-action', 'policy-point', 'gateway-boundary', 'skill', 'ui-audit-harmless-action',
];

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
  gateway: 'Gateways', policy: 'Policies', taxonomy: 'Behavior taxonomy', advisor: 'Advisors', 'ui-check': 'UI checks', 'signal-format': 'Signal formats',
  'change-classifier': 'Change classifiers',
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
  // The names of src/skills/catalog.ts `SKILL_NAMES`, which the domain does not import; a test keeps the two the same.
  skill: {
    github: 'GitHub', 'kube-diagnostics': 'Kubernetes diagnostics', 'aws-diagnostics': 'AWS diagnostics', sandbox: 'Sandbox',
    'sandbox-template': 'Sandbox template', artifacts: 'Artifacts', 'windows-step': 'Windows steps', 'box-step': 'Box steps',
    'need-step': 'Need steps', observability: 'Observability', database: 'Database reads', topology: 'Topology', park: 'Park',
    help: 'Help', work: 'Work',
  },
  'ui-audit-harmless-action': Object.fromEntries(HARMLESS_ACTIONS.map((a) => {
    const [verb, phrase] = a.split(':') as [string, string];
    return [a, `${verb === 'click' ? 'Click' : 'Fill'} "${phrase}"`];
  })),
};

/** The ids of each catalog's entries the hopper implements now: a taxonomy names no other. */
export const IMPLEMENTED_BEHAVIORS = Object.fromEntries(BEHAVIOR_CATALOGS.map((c) => [c, Object.keys(CATALOG_TITLES[c])])) as unknown as Record<BehaviorCatalog, readonly string[]>;

/**
 * The entries a taxonomy must name (part 2): a change kind that is never lighter than what was proved (`code`, `sensitive`),
 * the advice of no router (`proceed_full`), and each security point, which its own security control turns off, not the taxonomy.
 * Part 3: the `work` skill, which the job rules tell every job to load.
 */
export const REQUIRED_BEHAVIORS: Readonly<Record<BehaviorCatalog, readonly string[]>> = {
  'ui-audit-check': [], 'signal-format': [], 'change-kind': ['code', 'sensitive'] satisfies ChangeKind[], 'advice-action': ['proceed_full'] satisfies AdviceAction[],
  'policy-point': POLICY_POINTS, 'gateway-boundary': GATEWAY_BOUNDARIES, skill: ['work'], 'ui-audit-harmless-action': [],
};

/**
 * The roles a taxonomy must name (part 4): the executors, which run every job, and the taxonomy itself, which names the rest.
 * Any other role it may leave out, which turns that role off.
 */
export const REQUIRED_ROLES: readonly Role[] = ['executor', 'taxonomy'];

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
  const missing = REQUIRED_ROLES.find((r) => !(x.roles as TaxonomyEntry[]).some((e) => e.id === r));
  if (missing) return `roles: role ${missing} is required; a taxonomy cannot turn it off`;
  const catalogs = x.catalogs;
  const extra = Object.keys(catalogs).find((c) => !(BEHAVIOR_CATALOGS as readonly string[]).includes(c));
  if (extra) return `catalogs: ${extra} is no behavior catalog (${BEHAVIOR_CATALOGS.join(', ')})`;
  for (const c of BEHAVIOR_CATALOGS) {
    if (!(c in catalogs)) continue; // kept whole (withDefaultCatalogs)
    const p = entriesProblem(`catalogs.${c}`, catalogs[c], IMPLEMENTED_BEHAVIORS[c]);
    if (p) return p;
    const required = REQUIRED_BEHAVIORS[c].find((id) => !(catalogs[c] as TaxonomyEntry[]).some((e) => e.id === id));
    if (required) return `catalogs.${c}: ${required} is required; a taxonomy cannot turn it off`;
  }
  return undefined;
}

/**
 * `t` with each catalog it leaves out taken whole from the default taxonomy (part 3): a taxonomy written before a catalog was
 * added runs as it did, with every entry of the new catalog on. A catalog named with no entries stays empty: all off.
 */
export function withDefaultCatalogs(t: BehaviorTaxonomy): BehaviorTaxonomy {
  const given = t.catalogs as Partial<BehaviorTaxonomy['catalogs']>;
  if (BEHAVIOR_CATALOGS.every((c) => c in given)) return t;
  const catalogs = Object.fromEntries(BEHAVIOR_CATALOGS.map((c) => [c, given[c] ?? DEFAULT_BEHAVIOR_TAXONOMY.catalogs[c].map((e) => ({ ...e }))]));
  return { ...t, catalogs: catalogs as BehaviorTaxonomy['catalogs'] };
}

/** The title of `role` in `t`; its id when the taxonomy does not hold it. */
export const roleTitle = (t: BehaviorTaxonomy, role: Role): string => t.roles.find((r) => r.id === role)?.title ?? role;

/** Whether `t` names `role`: a role it leaves out is off (part 4). The hopper builds none of its instances. */
export const roleOn = (t: BehaviorTaxonomy, role: Role): boolean => t.roles.some((r) => r.id === role);

/** The roles `t` leaves out, in the order of `ROLES`: each is off. */
export const rolesOff = (t: BehaviorTaxonomy): Role[] => ROLES.filter((r) => !roleOn(t, r));

/** The ids of the entries of `catalog` that `t` names, in its order. */
export const catalogIds = (t: BehaviorTaxonomy, catalog: BehaviorCatalog): string[] => t.catalogs[catalog].map((e) => e.id);

/** Whether `t` names entry `id` of `catalog`: an entry it leaves out is off. */
export const behaviorOn = (t: BehaviorTaxonomy, catalog: BehaviorCatalog, id: string): boolean => t.catalogs[catalog].some((e) => e.id === id);

/**
 * The UI audit settings with each target's checks under `t`: a bundled check it leaves out is not run. A check of another name
 * is a UI check plugin of the admin's (part 5), which the `ui-check` role turns off, not the catalog.
 */
export function uiAuditUnder(s: UiAuditSettings, t: BehaviorTaxonomy): UiAuditSettings {
  const on = (c: string): boolean => !IMPLEMENTED_BEHAVIORS['ui-audit-check'].includes(c) || behaviorOn(t, 'ui-audit-check', c);
  if (s.targets.every((x) => x.checks.every(on))) return s;
  return { ...s, targets: s.targets.map((x) => ({ ...x, checks: x.checks.filter(on) })) };
}

/** `rule` with the change kinds `t` leaves out named `off`: a file of an off kind is code. None off: `rule` itself. */
export function changeRuleUnder(rule: ChangeRule, t: BehaviorTaxonomy): ChangeRule {
  const off = IMPLEMENTED_BEHAVIORS['change-kind'].filter((k) => !behaviorOn(t, 'change-kind', k)) as ChangeKind[];
  return off.length === 0 ? rule : { ...rule, off };
}
