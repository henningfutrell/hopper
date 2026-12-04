// Issue #3164 part 4: Signal rules — where a rule applies, what it matches, which rule wins, and the room's hot fast path.
import { describe, expect, it } from 'vitest';
import { ruleMatches, signalRuleFor, signalRulesProblem, type SignalRule } from '../../src/domain/signal-rules.ts';
import type { IntakeSignal } from '../../src/domain/signals.ts';
import { DEFAULT_WAITING_ROOM, roomHoldOf } from '../../src/domain/waiting-room.ts';
import type { Job } from '../../src/domain/types.ts';

const signal = (o: Partial<IntakeSignal> = {}): Pick<IntakeSignal, 'source' | 'payload' | 'links' | 'priority'> => ({
  source: 'alerts', payload: { labels: ['sev1'], repo: 'Octo/Shop' }, links: [{ kind: 'repo', ref: 'octo/shop' }, { kind: 'incident', ref: 'inc-7' }], priority: 60, ...o,
});
const rule = (o: Partial<SignalRule>): SignalRule => ({ name: 'r', approve: false, hot: true, ...o });

describe('Signal rules (issue #3164 part 4)', () => {
  it('matches by scope, labels, link kinds and least priority, each given condition', () => {
    expect(ruleMatches(rule({}), signal())).toBe(true);
    expect(ruleMatches(rule({ scope: 'source', target: 'Alerts' }), signal())).toBe(true);
    expect(ruleMatches(rule({ scope: 'source', target: 'other' }), signal())).toBe(false);
    expect(ruleMatches(rule({ scope: 'repo', target: 'octo/shop' }), signal())).toBe(true);
    expect(ruleMatches(rule({ scope: 'org', target: 'octo' }), signal())).toBe(true);
    expect(ruleMatches(rule({ scope: 'org', target: 'octo' }), signal({ payload: {}, links: [] }))).toBe(false);
    expect(ruleMatches(rule({ scope: 'repo', target: 'octo/shop' }), signal({ payload: {}, links: [{ kind: 'repo', ref: 'octo/shop' }] }))).toBe(true);
    expect(ruleMatches(rule({ labels: ['SEV1', 'sev2'] }), signal())).toBe(true);
    expect(ruleMatches(rule({ labels: ['sev2'] }), signal())).toBe(false);
    expect(ruleMatches(rule({ links: ['incident'] }), signal())).toBe(true);
    expect(ruleMatches(rule({ links: ['thread'] }), signal())).toBe(false);
    expect(ruleMatches(rule({ minPriority: 60 }), signal())).toBe(true);
    expect(ruleMatches(rule({ minPriority: 61 }), signal())).toBe(false);
    expect(ruleMatches(rule({ labels: ['sev1'], links: ['thread'] }), signal())).toBe(false);
  });

  it('takes the narrowest scope first, then the order kept, and only a rule that does the act', () => {
    const rules = [
      rule({ name: 'all', hot: true }),
      rule({ name: 'org', scope: 'org', target: 'octo', hot: true }),
      rule({ name: 'src-approve', scope: 'source', target: 'alerts', hot: false, approve: true }),
      rule({ name: 'repo', scope: 'repo', target: 'octo/shop', hot: true }),
    ];
    expect(signalRuleFor(rules, signal(), 'hot')?.name).toBe('repo');
    expect(signalRuleFor(rules, signal(), 'approve')?.name).toBe('src-approve');
    expect(signalRuleFor(rules, signal({ source: 'chat' }), 'approve')).toBeUndefined();
    expect(signalRuleFor(rules, signal({ payload: {}, links: [] }), 'hot')?.name).toBe('all');
  });

  it('refuses a rule that does nothing, a scope with no target, two of one name, and an approve rule with no limit', () => {
    expect(signalRulesProblem({ rules: [rule({ name: 'a' }), rule({ name: 'b', approve: true, scope: 'source', target: 'alerts' })] })).toBeUndefined();
    expect(signalRulesProblem({ rules: [rule({ hot: false })] })).toMatch(/does nothing/);
    expect(signalRulesProblem({ rules: [rule({ scope: 'repo' })] })).toMatch(/needs a target/);
    expect(signalRulesProblem({ rules: [rule({ scope: 'repo', target: 'shop' })] })).toMatch(/owner\/name/);
    expect(signalRulesProblem({ rules: [rule({ name: 'A' }), rule({ name: 'a' })] })).toMatch(/two rules/);
    expect(signalRulesProblem({ rules: [rule({ approve: true })] })).toMatch(/scope or a condition/);
    expect(signalRulesProblem({ rules: [rule({ approve: true, labels: ['sev1'] })] })).toBeUndefined();
    expect(signalRulesProblem({ rules: [rule({ minPriority: 101 })] })).toMatch(/0 to 100/);
  });

  it('a job a hot rule marked takes the fast path; a wait tag still holds it', () => {
    const job = (labels: string[]): Pick<Job, 'id' | 'source' | 'roomHot'> => ({ id: 'j1', source: { source: 'alerts', kind: 'signed-webhook', key: 'k', labels }, roomHot: 'sev1-hot' });
    expect(roomHoldOf(job([]), DEFAULT_WAITING_ROOM)).toBeUndefined();
    expect(roomHoldOf(job(['hopper:wait']), DEFAULT_WAITING_ROOM)).toMatchObject({ kind: 'wait-tag', reason: expect.stringContaining('Signal rule sev1-hot') });
    expect(roomHoldOf({ ...job([]), roomHot: undefined }, DEFAULT_WAITING_ROOM)).toMatchObject({ kind: 'default' });
  });
});
