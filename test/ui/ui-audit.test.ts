// Settings → UI audit in the UI (issue #3232 part 2), pure: the targets as JSON and back, the refusal of text it cannot read,
// and one target's coverage as one line.
import { describe, expect, it } from 'vitest';
import { coverageLine, formatTargets, isUiAuditView, parseTargets } from '../../ui/src/model/ui-audit.ts';
import { DEFAULT_UI_AUDIT_SETTINGS } from '../../src/domain/ui-audit-settings.ts';
import type { UiCoverage } from '../../src/domain/ui-audit-coverage.ts';

const coverage = (over: Partial<UiCoverage> = {}): UiCoverage => ({
  target: 'shop', baseUrl: 'https://shop.example.test', on: true, states: 0, visited: 0, changed: 0, findings: 0, routes: [], more: 0, frontier: ['/'], ...over,
});

describe('the UI audit panel', () => {
  it('writes the targets as JSON and reads them back', () => {
    expect(formatTargets(DEFAULT_UI_AUDIT_SETTINGS)).toBe('[]');
    expect(parseTargets('[{"name":"shop"}]')).toEqual({ targets: [{ name: 'shop' }] });
    expect(parseTargets('  ')).toEqual({ targets: [] });
    expect(parseTargets('{')).toEqual({ error: 'The targets are not JSON' });
    expect(parseTargets('{"name":"shop"}')).toMatchObject({ error: expect.stringContaining('a JSON list') });
  });

  it('says one target\'s coverage in one line', () => {
    expect(coverageLine(coverage())).toBe('shop: no page seen yet');
    expect(coverageLine(coverage({ on: false }))).toBe('shop: no page seen yet (off)');
    expect(coverageLine(coverage({ states: 5, visited: 3, changed: 1, frontier: ['/a', '/b', '/c', '/d'] })))
      .toBe('shop: 3 of 5 pages visited, 1 changed; next: /a, /b, /c');
    expect(coverageLine(coverage({ states: 2, visited: 2, findings: 1, frontier: ['/'] }))).toBe('shop: 2 of 2 pages visited, 1 open finding; next: /');
  });

  it('refuses an answer without its settings', () => {
    expect(isUiAuditView({})).toBe(false);
    expect(isUiAuditView({ settings: DEFAULT_UI_AUDIT_SETTINGS, coverage: [] })).toBe(true);
  });
});
