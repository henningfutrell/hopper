// Issue #3294 part 1: the behavior taxonomy. It names the plugin roles and the behavior catalogs; the default one is bundled
// as the `default-taxonomy` plugin. A taxonomy names every required role (a role it leaves out is off, part 4), and only the catalog entries the hopper implements; it may
// leave a catalog entry out, and it gives each role and entry the title people read.
import { describe, expect, it } from 'vitest';
import {
  BEHAVIOR_CATALOGS, DEFAULT_BEHAVIOR_TAXONOMY, IMPLEMENTED_BEHAVIORS, REQUIRED_BEHAVIORS, behaviorOn, catalogIds, REQUIRED_ROLES, roleOn, rolesOff, roleTitle, taxonomyProblem, type BehaviorTaxonomy,
} from '../../src/domain/behavior-taxonomy.ts';
import { ROLES } from '../../src/domain/plugins.ts';
import { UI_AUDIT_CHECKS } from '../../src/domain/ui-audit-settings.ts';
import { SIGNAL_FORMATS } from '../../src/domain/signal-formats.ts';
import { DEFAULT_CHANGE_RULE } from '../../src/domain/change-kinds.ts';
import { parseUiAuditSettings } from '../../src/domain/ui-audit-settings.ts';
import { changeRuleUnder, uiAuditUnder, withDefaultCatalogs } from '../../src/domain/behavior-taxonomy.ts';
import { HARMLESS_ACTIONS } from '../../src/domain/ui-audit-guard.ts';
import { SKILL_NAMES } from '../../src/skills/catalog.ts';

const copy = (): BehaviorTaxonomy => structuredClone(DEFAULT_BEHAVIOR_TAXONOMY) as BehaviorTaxonomy;

describe('the default behavior taxonomy', () => {
  it('names every plugin role once, the taxonomy role too, each with a title', () => {
    expect(DEFAULT_BEHAVIOR_TAXONOMY.roles.map((r) => r.id)).toEqual([...ROLES]);
    expect(ROLES).toContain('taxonomy');
    expect(DEFAULT_BEHAVIOR_TAXONOMY.roles.every((r) => r.title.length > 0)).toBe(true);
    expect(roleTitle(DEFAULT_BEHAVIOR_TAXONOMY, 'memory-backend')).toBe('Memory backend');
  });

  it('names every behavior the hopper implements, catalog by catalog', () => {
    expect(Object.keys(DEFAULT_BEHAVIOR_TAXONOMY.catalogs)).toEqual([...BEHAVIOR_CATALOGS]);
    for (const c of BEHAVIOR_CATALOGS) expect(catalogIds(DEFAULT_BEHAVIOR_TAXONOMY, c)).toEqual([...IMPLEMENTED_BEHAVIORS[c]]);
    expect(IMPLEMENTED_BEHAVIORS['ui-audit-check']).toEqual(UI_AUDIT_CHECKS);
    expect(IMPLEMENTED_BEHAVIORS['signal-format']).toEqual(SIGNAL_FORMATS);
    expect(IMPLEMENTED_BEHAVIORS.skill).toEqual(SKILL_NAMES);
    expect(IMPLEMENTED_BEHAVIORS['ui-audit-harmless-action']).toEqual(HARMLESS_ACTIONS);
  });

  it('is a taxonomy the checks keep', () => {
    expect(taxonomyProblem(DEFAULT_BEHAVIOR_TAXONOMY)).toBeUndefined();
  });
});

describe('a taxonomy a plugin gives', () => {
  it('may leave a catalog entry out, and rename a role or an entry', () => {
    const t = copy();
    t.catalogs['ui-audit-check'] = t.catalogs['ui-audit-check'].filter((e) => e.id !== 'layout');
    t.roles = t.roles.map((r) => (r.id === 'executor' ? { ...r, title: 'Agents' } : r));
    expect(taxonomyProblem(t)).toBeUndefined();
    expect(catalogIds(t, 'ui-audit-check')).not.toContain('layout');
    expect(roleTitle(t, 'executor')).toBe('Agents');
  });

  it('is refused when it is no object, or leaves a required role out', () => {
    expect(taxonomyProblem(undefined)).toMatch(/no behavior taxonomy/);
    for (const role of REQUIRED_ROLES) {
      const noRole = copy();
      noRole.roles = noRole.roles.filter((r) => r.id !== role);
      expect(taxonomyProblem(noRole)).toMatch(new RegExp(`role ${role} is required`));
    }
    expect(REQUIRED_ROLES).toEqual(['executor', 'taxonomy']);
  });

  // Part 4: a role it leaves out is off. The hopper builds no instance of it; a role with one slot runs its built-in stand-in.
  it('may leave a role out that is not required, which turns that role off', () => {
    const t = copy();
    t.roles = t.roles.filter((r) => r.id !== 'router' && r.id !== 'advisor');
    expect(taxonomyProblem(t)).toBeUndefined();
    expect(roleOn(t, 'router')).toBe(false);
    expect(roleOn(t, 'executor')).toBe(true);
    expect(rolesOff(t)).toEqual(['router', 'advisor']);
    expect(rolesOff(DEFAULT_BEHAVIOR_TAXONOMY)).toEqual([]);
  });

  // Part 3: a catalog it leaves out keeps every entry on, with its default titles, so a taxonomy written before a catalog
  // was added runs as it did. To turn a whole catalog off, it names the catalog with no entries.
  it('keeps a catalog it leaves out whole, with the default titles', () => {
    const noCatalog = copy() as unknown as { catalogs: Record<string, unknown> };
    delete noCatalog.catalogs['skill'];
    delete noCatalog.catalogs['change-kind'];
    expect(taxonomyProblem(noCatalog)).toBeUndefined();
    const whole = withDefaultCatalogs(noCatalog as unknown as BehaviorTaxonomy);
    expect(whole.catalogs.skill).toEqual(DEFAULT_BEHAVIOR_TAXONOMY.catalogs.skill);
    expect(whole.catalogs['change-kind']).toEqual(DEFAULT_BEHAVIOR_TAXONOMY.catalogs['change-kind']);
    const empty = copy();
    empty.catalogs['ui-audit-harmless-action'] = [];
    expect(taxonomyProblem(empty)).toBeUndefined();
    expect(withDefaultCatalogs(empty).catalogs['ui-audit-harmless-action']).toEqual([]);
  });

  it('is refused when it names a role or a behavior the hopper does not implement, or one twice', () => {
    const role = copy();
    role.roles.push({ id: 'advisor', title: 'Advisors' });
    expect(taxonomyProblem(role)).toMatch(/advisor/);
    const entry = copy();
    entry.catalogs['policy-point'].push({ id: 'push', title: 'Push' });
    expect(taxonomyProblem(entry)).toMatch(/policy-point.*push/);
    const twice = copy();
    twice.catalogs['signal-format'].push({ id: 'sentry', title: 'Sentry' });
    expect(taxonomyProblem(twice)).toMatch(/twice/);
  });

  it('is refused when a title is empty or too long', () => {
    const t = copy();
    t.roles[0] = { id: t.roles[0]!.id, title: '' };
    expect(taxonomyProblem(t)).toMatch(/title/);
    const long = copy();
    long.catalogs['advice-action'][0] = { id: 'proceed_full', title: 'x'.repeat(81) };
    expect(taxonomyProblem(long)).toMatch(/title/);
  });

  it('names a role it does not hold by its id', () => {
    const t = copy();
    t.roles = [];
    expect(roleTitle(t, 'gateway')).toBe('gateway');
  });
});

// Part 2: the core reads each catalog through the taxonomy, so an entry left out is off. A behavior that guards a merge or a
// security point cannot be turned off there: its own setting turns it off.
describe('what a taxonomy turns off', () => {
  it('turns off an entry it leaves out', () => {
    const t = copy();
    t.catalogs['signal-format'] = t.catalogs['signal-format'].filter((e) => e.id !== 'zoom');
    expect(behaviorOn(t, 'signal-format', 'zoom')).toBe(false);
    expect(behaviorOn(t, 'signal-format', 'slack')).toBe(true);
  });

  it('is refused when it leaves out a required behavior: code, sensitive, proceed, a policy point or a gateway boundary', () => {
    expect(REQUIRED_BEHAVIORS['change-kind']).toEqual(['code', 'sensitive']);
    expect(REQUIRED_BEHAVIORS['advice-action']).toEqual(['proceed_full']);
    expect(REQUIRED_BEHAVIORS.skill).toEqual(['work']);
    expect(REQUIRED_BEHAVIORS['policy-point']).toEqual([...IMPLEMENTED_BEHAVIORS['policy-point']]);
    expect(REQUIRED_BEHAVIORS['gateway-boundary']).toEqual([...IMPLEMENTED_BEHAVIORS['gateway-boundary']]);
    for (const [catalog, id] of [['change-kind', 'sensitive'], ['advice-action', 'proceed_full'], ['policy-point', 'a2a'], ['gateway-boundary', 'intake'], ['skill', 'work']] as const) {
      const t = copy();
      t.catalogs[catalog] = t.catalogs[catalog].filter((e) => e.id !== id);
      expect(taxonomyProblem(t)).toMatch(new RegExp(`catalogs.${catalog}: ${id} is required`));
    }
    const docsOff = copy();
    docsOff.catalogs['change-kind'] = docsOff.catalogs['change-kind'].filter((e) => e.id !== 'docs');
    expect(taxonomyProblem(docsOff)).toBeUndefined();
  });
});

describe('the catalogs the core reads through the taxonomy', () => {
  it('a UI audit target runs only the checks the taxonomy names', () => {
    const r = parseUiAuditSettings({ on: true, targets: [{ name: 'app', baseUrl: 'https://app.example.test', checks: ['layout', 'console-error'] }, { name: 'all', baseUrl: 'https://all.example.test' }] });
    if ('error' in r) throw new Error(r.error);
    const t = copy();
    t.catalogs['ui-audit-check'] = t.catalogs['ui-audit-check'].filter((e) => e.id !== 'layout');
    const under = uiAuditUnder(r.settings, t);
    expect(under.targets.map((x) => x.checks)).toEqual([['console-error'], r.settings.targets[1]!.checks.filter((c) => c !== 'layout')]);
    expect(uiAuditUnder(r.settings, DEFAULT_BEHAVIOR_TAXONOMY)).toEqual(r.settings);
  });

  it('a UI check of the admin\'s is not the catalog\'s: a taxonomy that leaves every bundled check out still runs it (part 5)', () => {
    const r = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: 'https://app.example.test', checks: ['layout', 'title'] }] });
    if ('error' in r) throw new Error(r.error);
    const t = copy();
    t.catalogs['ui-audit-check'] = [];
    expect(uiAuditUnder(r.settings, t).targets[0]!.checks).toEqual(['title']);
  });

  it('a change rule names the change kinds the taxonomy leaves out; with none left out it is the same rule', () => {
    const t = copy();
    t.catalogs['change-kind'] = t.catalogs['change-kind'].filter((e) => e.id !== 'docs' && e.id !== 'low_risk');
    expect(changeRuleUnder(DEFAULT_CHANGE_RULE, t).off).toEqual(['docs', 'low_risk']);
    expect(changeRuleUnder(DEFAULT_CHANGE_RULE, DEFAULT_BEHAVIOR_TAXONOMY)).toBe(DEFAULT_CHANGE_RULE);
  });
});
