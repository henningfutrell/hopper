// Issue #3232 part 4: the `ui-audit` job source, with its GitHub port faked. It lists its targets' UI findings as request
// cards; Approve writes one issue per finding — none when an issue, open or closed, already holds its marker —, and only
// then is the Signal approved; a GitHub failure leaves the card waiting. It makes no job itself.
import { describe, expect, it } from 'vitest';
import type { IntakeTrust } from '../../src/domain/intake.ts';
import type { IntakeSignal, SignalTrust } from '../../src/domain/signals.ts';
import { findingRequest, holdsFinding, type UiFindingIssues } from '../../src/domain/ui-audit-issues.ts';
import { createUiAuditSource } from '../../src/sources/ui-audit.ts';

const sig = (key: string, over: Partial<IntakeSignal> = {}): IntakeSignal => ({
  id: `sig_${key}`, key, sourceType: 'ui-audit', source: key.split(':')[1]!, summary: `UI audit: ${key}`, links: [],
  payload: { text: 'Check: console-error\nRoute: /cart\nFound: TypeError at 10.1.2.3' }, provenance: { author: 'ui-audit' },
  trust: 'pending', priority: 50, hot: false, wait: false, receivedAt: '2026-12-04T00:00:00.000Z', jobIds: [], ...over,
});

interface Filed { repo: string; title: string; body: string; labels: string[]; assignees: string[]; state: 'open' | 'closed'; number: number }

function setup(o: { signals: IntakeSignal[]; targets?: string[]; account?: string; failFile?: boolean }) {
  const kept = new Map(o.signals.map((s) => [s.key, { ...s }]));
  const filed: Filed[] = [];
  const events: { type: string; data: Record<string, unknown> }[] = [];
  const approved: string[] = [], declined: string[] = [];
  const issues: UiFindingIssues = {
    account: () => ('account' in o ? o.account : 'owner'),
    find: async (repo, key) => {
      const hit = filed.find((f) => f.repo === repo && holdsFinding(f.body, key));
      return hit ? { number: hit.number, url: `https://github.test/${repo}/issues/${hit.number}` } : undefined;
    },
    file: async (repo, issue) => {
      if (o.failFile) throw new Error('GitHub answered 502 to a new issue');
      const f = { repo, ...issue, state: 'open' as const, number: filed.length + 1 };
      filed.push(f);
      return { number: f.number, url: `https://github.test/${repo}/issues/${f.number}` };
    },
  };
  const source = createUiAuditSource({
    name: 'ui-findings', repo: 'octo/shop', label: 'hopper', targets: o.targets ?? [], issues,
    signals: {
      withPrefix: (prefix) => [...kept.values()].filter((s) => s.key.startsWith(prefix)),
      byKey: (key) => kept.get(key),
      setTrust: (key, trust: SignalTrust) => { const s = kept.get(key); if (s) s.trust = trust; },
    },
    trust: { approve: (_s: string, key: string) => approved.push(key), decline: (_s: string, key: string) => declined.push(key) } as unknown as IntakeTrust,
    intake: { record: (type, data) => events.push({ type, data }), requestOpened: (key) => events.some((e) => e.type === 'source.request_opened' && e.data.key === key) },
  });
  const act = (kind: 'approve' | 'decline', key: string, hash = findingRequest(kept.get(key)!).hash) =>
    source.intakeAction!({ kind, keys: [key], hash, acting: undefined } as never);
  return { source, kept, filed, events, approved, declined, act };
}

const A = 'ui-audit:shop:console-error:/cart:aaaaaaaaaaaaaaaa';
const B = 'ui-audit:docs:layout:/:bbbbbbbbbbbbbbbb';

describe('the ui-audit job source (issue #3232 part 4)', () => {
  it('lists its targets\' pending findings as request cards, once each, and makes no job', async () => {
    const t = setup({ signals: [sig(A), sig(B), sig('signed-webhook:alerts:1')], targets: ['shop'] });
    expect(await t.source.discover()).toEqual([]);
    expect(t.source.intake!()).toEqual([expect.objectContaining({ key: A, repo: 'octo/shop', action: 'approve', group: 'request' })]);
    await t.source.discover();
    expect(t.events.filter((e) => e.type === 'source.request_opened').map((e) => e.data.key)).toEqual([A]);
  });

  it('writes an approved finding as one issue with the label, assigned to the account, its text masked', async () => {
    const t = setup({ signals: [sig(A)] });
    expect(await t.act('approve', A)).toEqual({ done: [A], failed: {} });
    expect(t.filed).toHaveLength(1);
    expect(t.filed[0]).toMatchObject({ repo: 'octo/shop', labels: ['hopper', 'ui-audit'], assignees: ['owner'] });
    expect(t.filed[0]!.body).toContain('### System\n\nUI audit target: shop');
    expect(t.filed[0]!.body).not.toContain('10.1.2.3');
    expect(t.kept.get(A)!.trust).toBe('approved');
    expect(t.approved).toEqual([A]);
    expect(t.events.find((e) => e.type === 'ui_audit.finding_written')!.data).toEqual({ source: 'ui-findings', key: A, repo: 'octo/shop', number: 1, url: 'https://github.test/octo/shop/issues/1', existing: false });
    await t.source.discover();
    expect(t.source.intake!()).toEqual([]);
  });

  it('files nothing when an issue already holds the finding, open or closed', async () => {
    const t = setup({ signals: [sig(A)] });
    await t.act('approve', A);
    t.filed[0]!.state = 'closed';
    t.kept.get(A)!.trust = 'pending';
    expect(await t.act('approve', A)).toEqual({ done: [A], failed: {} });
    expect(t.filed).toHaveLength(1);
    expect(t.events.filter((e) => e.type === 'ui_audit.finding_written').map((e) => e.data.existing)).toEqual([false, true]);
  });

  it('leaves the card waiting when GitHub fails, no account is connected, or the text is not the text shown', async () => {
    const failing = setup({ signals: [sig(A)], failFile: true });
    expect((await failing.act('approve', A)).failed[A]).toContain('502');
    expect(failing.kept.get(A)!.trust).toBe('pending');
    expect(failing.approved).toEqual([]);
    const none = setup({ signals: [sig(A)], account: undefined });
    expect((await none.act('approve', A)).failed[A]).toContain('no GitHub account');
    const stale = setup({ signals: [sig(A)] });
    expect((await stale.act('approve', A, 'f'.repeat(64))).done).toEqual([]);
    expect(stale.filed).toEqual([]);
  });

  it('declines a finding without writing anything, and refuses another source\'s or target\'s key', async () => {
    const t = setup({ signals: [sig(A), sig(B)], targets: ['shop'] });
    expect(await t.act('decline', A)).toEqual({ done: [A], failed: {} });
    expect(t.kept.get(A)!.trust).toBe('declined');
    expect(t.filed).toEqual([]);
    expect((await t.act('approve', B)).failed[B]).toContain('no UI finding');
  });
});
