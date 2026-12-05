// Issue #3294 part 1: the behavior taxonomy. It names the plugin roles and the behavior catalogs; the default one is bundled
// as the `default-taxonomy` plugin. A taxonomy names every role, and only the catalog entries the hopper implements; it may
// leave a catalog entry out, and it gives each role and entry the title people read.
import { describe, expect, it } from 'vitest';
import {
  BEHAVIOR_CATALOGS, DEFAULT_BEHAVIOR_TAXONOMY, IMPLEMENTED_BEHAVIORS, catalogIds, roleTitle, taxonomyProblem, type BehaviorTaxonomy,
} from '../../src/domain/behavior-taxonomy.ts';
import { ROLES } from '../../src/domain/plugins.ts';
import { UI_AUDIT_CHECKS } from '../../src/domain/ui-audit-settings.ts';
import { SIGNAL_FORMATS } from '../../src/domain/signal-formats.ts';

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

  it('is refused when it is no object, or leaves a role or a catalog out', () => {
    expect(taxonomyProblem(undefined)).toMatch(/no behavior taxonomy/);
    const noRole = copy();
    noRole.roles = noRole.roles.filter((r) => r.id !== 'router');
    expect(taxonomyProblem(noRole)).toMatch(/role router/);
    const noCatalog = copy() as unknown as { catalogs: Record<string, unknown> };
    delete noCatalog.catalogs['change-kind'];
    expect(taxonomyProblem(noCatalog)).toMatch(/change-kind/);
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
