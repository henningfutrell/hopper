// Issue #3232 part 4: a UI finding's request card, the issue an approved one is, and the marker that makes one finding one
// issue, open or closed.
import { describe, expect, it } from 'vitest';
import { findingIssue, findingMarkerId, findingMarkerLine, findingOutcome, findingRequest, holdsFinding, targetOfFinding } from '../../src/domain/ui-audit-issues.ts';
import type { IntakeSignal } from '../../src/domain/signals.ts';

const KEY = 'ui-audit:shop:console-error:/cart:0123456789abcdef';
const signal = (over: Partial<IntakeSignal> = {}): IntakeSignal => ({
  id: 'sig_1', key: KEY, sourceType: 'ui-audit', source: 'shop', summary: 'UI audit: console-error on /cart', url: 'https://shop.example.test/cart',
  links: [{ kind: 'service', ref: 'ui:shop' }], payload: { labels: ['ui-audit'], text: 'Check: console-error\nRoute: /cart\nFound: TypeError' },
  provenance: { author: 'ui-audit' }, trust: 'pending', priority: 50, hot: false, wait: false, receivedAt: '2026-12-04T00:00:00.000Z', jobIds: [], ...over,
});

describe('UI findings as issues (issue #3232 part 4)', () => {
  it('reads the target from a finding key, and nothing from another key', () => {
    expect(targetOfFinding(KEY)).toBe('shop');
    expect(targetOfFinding('signed-webhook:alerts:1')).toBeUndefined();
    expect(targetOfFinding('ui-audit:')).toBeUndefined();
  });

  it('marks an issue with a hash of the key, never the key, and finds only the whole line', () => {
    expect(findingMarkerId(KEY)).toMatch(/^[0-9a-f]{16}$/);
    expect(findingMarkerLine(KEY)).not.toContain('/cart');
    expect(holdsFinding(`text\n${findingMarkerLine(KEY)}\n`, KEY)).toBe(true);
    expect(holdsFinding(`see ${findingMarkerId(KEY)} here`, KEY)).toBe(false);
    expect(holdsFinding(findingMarkerLine(`${KEY}x`), KEY)).toBe(false);
  });

  it('shows a pending finding as a request card and a declined one as declined; an approved one is not shown', () => {
    expect(findingOutcome(signal(), 'octo/shop')).toMatchObject({ key: KEY, repo: 'octo/shop', action: 'approve', group: 'request', request: { title: 'UI audit: console-error on /cart', hash: findingRequest(signal()).hash } });
    expect(findingOutcome(signal({ trust: 'declined' }), 'octo/shop')).toMatchObject({ group: 'declined' });
    expect(findingOutcome(signal({ trust: 'approved' }), 'octo/shop')).toBeUndefined();
  });

  it('writes the finding and a System line only, then a note that names no person and the marker', () => {
    const issue = findingIssue(signal(), { title: 'UI audit: console-error on /cart', body: signal().payload.text! }, 'shop');
    expect(issue.title).toBe('UI audit: console-error on /cart');
    expect(issue.body).toContain('### Finding\n\nCheck: console-error\nRoute: /cart\nFound: TypeError');
    expect(issue.body).toContain('### System\n\nUI audit target: shop\n');
    expect(issue.body).not.toContain('shop.example.test');
    expect(holdsFinding(issue.body, KEY)).toBe(true);
    expect(findingIssue(signal(), { title: 'x'.repeat(300), body: '' }, 'shop').title).toHaveLength(256);
  });
});
