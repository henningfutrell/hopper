// Issue #3020 part 2: the routing policy in Settings and on the job page — the policy decision's lines (applied or advisory
// only, the rules that fired), the rules as JSON and what a save sends, an override's form and line, the versions with
// rollback, and a dry run's query and answer. Pure.
import { describe, expect, it } from 'vitest';
import type { PolicyDecision, PolicyDryRun, RoutingPolicyRecord } from '../../src/domain/routing-policy.ts';
import {
  decisionLines, dryRunLines, dryRunPath, overrideBody, overrideLine, rulesBody, rulesText, versionRows,
} from '../../ui/src/model/routing-policy.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const DECISION: PolicyDecision = {
  model: 'sonnet',
  effort: { value: 'medium', applied: false, why: 'Guardrail org/base caps high at medium; advisory only: the agent is started with no such setting yet.' },
  speed: { value: 'standard', applied: true, why: 'Preference user/mine.' },
  budget: { jobTokens: 0, jobCostUsd: 4 },
  why: ['Guardrail org/base: frontier models are off, so model sonnet, the efficient one.'],
  fired: [{ layer: 'org', rule: 'base', kind: 'guardrail' }, { layer: 'user', rule: 'mine', kind: 'preference' }, { layer: 'org', rule: 'docs-week', kind: 'override' }],
  versions: { org: 3, user: 1 },
};
const RULE = { name: 'base', layer: 'org' as const, on: true, match: {}, guard: { frontier: false } };
const RECORD: RoutingPolicyRecord = {
  version: 2, rules: [RULE], overrides: [],
  history: [
    { version: 1, at: '2026-12-01T09:30:00.000Z', by: 'ada', rules: [], overrides: [] },
    { version: 2, at: '2026-12-02T10:00:00.000Z', by: 'ada', rules: [RULE], overrides: [{ name: 'x', user: 'u1', widen: {}, reason: 'r', expires: '2026-12-03T00:00:00Z', by: 'ada', at: 'x' }] },
  ],
};

describe('the policy decision on the job page (issue #3020 part 2)', () => {
  it('says the model, each choice applied or advisory only with why, the caps, the rules that fired and the versions', () => {
    expect(decisionLines(DECISION)).toEqual({
      model: 'Routing policy: model sonnet',
      choices: [
        'Effort medium: advisory only. Guardrail org/base caps high at medium; advisory only: the agent is started with no such setting yet.',
        'Speed standard: applied. Preference user/mine.',
      ],
      why: DECISION.why,
      caps: 'Policy caps: $4.00 per job',
      fired: 'Rules that fired: org/base (guardrail) · user/mine (preference) · org/docs-week (override)',
      versions: 'Org record version 3 · user record version 1',
    });
    const bare = decisionLines({ ...DECISION, model: '', effort: undefined, speed: undefined, budget: { jobTokens: 2_000_000, jobCostUsd: 0 }, why: [], fired: [] });
    expect(bare).toMatchObject({ model: 'Routing policy: the agent\'s default model', choices: [], caps: 'Policy caps: 2.0M tokens per job', fired: 'Rules that fired: none' });
    expect(decisionLines({ ...DECISION, budget: { jobTokens: 0, jobCostUsd: 0 } }).caps).toBeUndefined();
    // part 5: the day and month caps, the user's or a project's
    const spend = decisionLines({ ...DECISION, budget: { jobTokens: 0, jobCostUsd: 20 }, spend: [
      { layer: 'org', rule: 'base', scope: 'user', period: 'day', unit: 'USD', limit: 5 },
      { layer: 'project', rule: 'shed', scope: 'project', repo: 'octo/*', period: 'month', unit: 'tokens', limit: 1_000_000 },
    ] });
    expect(spend.caps).toBe('Policy caps: $20.00 per job · $5.00 per day for the user · 1.0M tokens per month for octo/*');
  });

  it('says the strategy, applied or advisory only, and a shadow run\'s choice next to what ran (part 3)', () => {
    const l = decisionLines({
      ...DECISION,
      strategy: { name: 'escalation', side: 'efficient', needs: ['start'], applied: true, why: 'cheap first: a failure moves the item to the frontier model; this job starts on model sonnet.' },
      shadow: { strategy: 'fixed', model: 'opus', side: 'frontier', same: false, why: 'every job starts on the frontier model, model opus.' },
    });
    expect(l.strategy).toBe('Strategy escalation: applied at the job\'s start. cheap first: a failure moves the item to the frontier model; this job starts on model sonnet.');
    expect(l.shadow).toBe('Shadow run fixed: would have started on model opus, not model sonnet, which ran. Changes nothing.');
    const same = decisionLines({ ...DECISION, shadow: { strategy: 'tiered', model: 'sonnet', same: true, why: 'x' } });
    expect(same.shadow).toBe('Shadow run tiered: would have started on model sonnet too. Changes nothing.');
    const refused = decisionLines({ ...DECISION, shadow: { strategy: 'fixed', model: 'opus', same: false, refused: true, why: 'x' } });
    expect(refused.shadow).toBe('Shadow run fixed: model opus, which the guardrails refuse. Changes nothing.');
    const advisory = decisionLines({ ...DECISION, strategy: { name: 'tiered', needs: ['turn'], applied: false, why: 'x' } });
    expect(advisory.strategy).toBe('Strategy tiered: advisory only: this job takes no choice at each turn. x');
    expect(decisionLines(DECISION).strategy).toBeUndefined();
  });

  it('says whether a per-turn strategy\'s choice is applied at each turn, or advisory only and why (part 4)', () => {
    const stage = { sensitivity: 'balanced' as const, confidence: 0.7, priceRatio: 0.5, imageFrontier: true, models: { efficient: 'sonnet', frontier: 'opus' } };
    const base = { name: 'stage' as const, side: 'efficient' as const, needs: ['start' as const, 'resume' as const, 'turn' as const], applied: true, why: 'x', stage };
    const applied = decisionLines({ ...DECISION, strategy: { ...base, turn: { applied: true, why: 'executor codex starts each turn, so the model is chosen again before each one.' } } });
    expect(applied.strategy).toBe('Strategy stage: applied at the job\'s start or a resume. x Per-turn choice: applied at each turn: executor codex starts each turn, so the model is chosen again before each one. Sensitivity balanced, threshold 0.7, price ratio 0.5.');
    const pane = decisionLines({ ...DECISION, strategy: { ...base, turn: { applied: false, why: 'advisory only: executor herdr-claude takes a model only at a job\'s start (an interactive pane), and no pass-through proxy is on.' } } });
    expect(pane.strategy).toContain('Per-turn choice: advisory only: executor herdr-claude takes a model only at a job\'s start');
  });
});

describe('the routing policy in Settings (issue #3020 part 2)', () => {
  it('edits the rules as JSON, and sends them only when they changed', () => {
    const text = rulesText(RECORD.rules);
    expect(JSON.parse(text)).toEqual(RECORD.rules);
    expect(rulesBody(text, RECORD.rules)).toEqual({ ok: true, body: undefined });
    expect(rulesBody('[]', RECORD.rules)).toEqual({ ok: true, body: { rules: [] } });
    expect(rulesBody('[', RECORD.rules)).toEqual({ ok: false, error: 'Rules: not JSON' });
    expect(rulesBody('{"rules":[]}', RECORD.rules)).toEqual({ ok: false, error: 'Rules: a JSON list of rules' });
  });

  it('builds an override from its form, and refuses a bad one before the daemon does', () => {
    const draft = { name: ' docs-week ', target: 'repo' as const, who: 'octo/docs', reason: 'release week', expires: '2026-12-09T00:00', widen: '{"frontier":true}' };
    expect(overrideBody(draft, NOW)).toEqual({ ok: true, body: { name: 'docs-week', repo: 'octo/docs', reason: 'release week', expires: new Date('2026-12-09T00:00').toISOString(), widen: { frontier: true } } });
    expect(overrideBody({ ...draft, target: 'user', who: 'u1' }, NOW)).toMatchObject({ ok: true, body: { user: 'u1' } });
    expect(overrideBody({ ...draft, name: '' }, NOW)).toEqual({ ok: false, error: 'Name: required' });
    expect(overrideBody({ ...draft, who: ' ' }, NOW)).toEqual({ ok: false, error: 'Repository: required' });
    expect(overrideBody({ ...draft, reason: '' }, NOW)).toEqual({ ok: false, error: 'Reason: required' });
    expect(overrideBody({ ...draft, expires: 'soon' }, NOW)).toEqual({ ok: false, error: 'Expires: a date and time' });
    expect(overrideBody({ ...draft, expires: '2026-12-01T00:00:00Z' }, NOW)).toEqual({ ok: false, error: 'Expires: a time in the future' });
    expect(overrideBody({ ...draft, widen: '[]' }, NOW)).toEqual({ ok: false, error: 'Widen: a JSON object of guardrails' });
    expect(overrideBody({ ...draft, widen: '{' }, NOW)).toEqual({ ok: false, error: 'Widen: not JSON' });
  });

  it('says an override in one line, expired or not', () => {
    const o = { name: 'docs-week', repo: 'octo/docs', widen: { frontier: true, models: ['opus'] }, reason: 'release week', expires: '2026-12-09T00:00:00Z', by: 'ada', at: '2026-12-02T10:00:00Z' };
    expect(overrideLine(o, NOW)).toBe('docs-week · repository octo/docs · widens frontier, models · until 2026-12-09 00:00 UTC · release week · granted by ada');
    expect(overrideLine({ ...o, repo: undefined, user: 'u1', expires: '2026-12-01T00:00:00Z' }, NOW)).toBe('docs-week · user u1 · widens frontier, models · expired 2026-12-01 00:00 UTC · release week · granted by ada');
  });

  it('lists the versions newest first, the live one marked, each one that can be rolled back to', () => {
    expect(versionRows(RECORD)).toEqual([
      { version: 2, line: 'Version 2 · 2026-12-02 10:00 UTC · by ada · 1 rule, 1 override', current: true },
      { version: 1, line: 'Version 1 · 2026-12-01 09:30 UTC · by ada · 0 rules, 0 overrides', current: false },
    ]);
    expect(versionRows({ version: 0, rules: [], overrides: [], history: [] })).toEqual([]);
  });

  it('asks a dry run for the work its form names, and says its answer', () => {
    expect(dryRunPath({ repo: ' octo/shed ', labels: 'docs, hopper:effort-high', kind: '', executor: '', model: '', job: '' })).toBe('/api/routing-policy/dry-run?repo=octo%2Fshed&labels=docs%2C+hopper%3Aeffort-high');
    expect(dryRunPath({ repo: '', labels: '', kind: 'research', executor: 'claude', model: 'opus', job: '' })).toBe('/api/routing-policy/dry-run?kind=research&executor=claude&model=opus');
    expect(dryRunPath({ repo: '', labels: '', kind: '', executor: '', model: '', job: ' {"guard":{"frontier":false}} ' })).toBe('/api/routing-policy/dry-run?routingPolicy=%7B%22guard%22%3A%7B%22frontier%22%3Afalse%7D%7D');
    const base: PolicyDryRun = { effective: { guard: { models: [], frontier: true, maxEffort: {}, jobTokens: 0, jobCostUsd: 0, spend: [], promptRules: true, contentChecks: true, usageRetentionDays: 0, from: {} }, prefer: {}, preferFrom: {}, fired: [], versions: { org: 0, user: 0 } } };
    expect(dryRunLines(base)).toEqual(['No rule fires: the job starts as model routing chooses.']);
    expect(dryRunLines({ ...base, outcome: { ok: false, refused: 'Routing policy allows no model for this job.', fired: DECISION.fired } }))
      .toEqual(['Refused: Routing policy allows no model for this job.', 'Rules that fired: org/base (guardrail) · user/mine (preference) · org/docs-week (override)']);
    expect(dryRunLines({ ...base, modelRoute: { choice: 'strong', model: 'opus', why: 'w', budget: { jobTokens: 0, jobCostUsd: 0 }, rule: 'r' } as never, outcome: { ok: true, decision: DECISION } }))
      .toEqual(['Model routing: the strong model choice, opus.', 'Routing policy: model sonnet', ...DECISION.why, 'Effort medium: advisory only. Guardrail org/base caps high at medium; advisory only: the agent is started with no such setting yet.', 'Speed standard: applied. Preference user/mine.', 'Policy caps: $4.00 per job', 'Rules that fired: org/base (guardrail) · user/mine (preference) · org/docs-week (override)']);
  });
});
