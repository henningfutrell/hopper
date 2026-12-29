import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVENT_SCHEMA_VERSIONS, EVENT_TYPES, type DomainEvent, type EventType } from '../../src/domain/types.ts';
import { ENVELOPE_SCHEMA, EVENT_SCHEMAS, LEGACY_EVENT_SCHEMAS, exportJsonSchemas, validateEvent } from '../../src/events/index.ts';
import { INVALID_DATA, VALID_DATA } from './samples.ts'; import { EVENT_EXAMPLES } from '../../src/events/examples.ts';

const APP = join(import.meta.dirname, '..', '..');

function event(type: EventType, data: Record<string, unknown>, over: Partial<DomainEvent> = {}): DomainEvent {
  return {
    schemaVersion: EVENT_SCHEMA_VERSIONS[type], seq: 1, id: '6f1c0e0e-2d0b-4f7e-9a53-0d9d3a1b2c3d', type,
    at: '2026-10-02T00:00:00.000Z', data, ...over,
  };
}

describe('event schemas', () => {
  it('every event type has a schema and a version', () => {
    for (const t of EVENT_TYPES) {
      expect(EVENT_SCHEMAS[t], t).toBeDefined();
      expect(EVENT_SCHEMA_VERSIONS[t], t).toBeGreaterThanOrEqual(1);
      expect(VALID_DATA[t], `sample for ${t}`).toBeDefined();
    }
    expect(Object.keys(EVENT_SCHEMAS).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it.each(EVENT_TYPES)('%s: valid sample passes', (t) => {
    expect(validateEvent(event(t, VALID_DATA[t]!))).toEqual({ ok: true });
  });

  it.each(EVENT_TYPES)('%s: unknown key in data fails (strict)', (t) => {
    const r = validateEvent(event(t, { ...VALID_DATA[t]!, undeclared: 1 }));
    expect(r.ok).toBe(false);
  });

  it.each(EVENT_TYPES.filter((t) => INVALID_DATA[t]))('%s: invalid sample fails', (t) => {
    const r = validateEvent(event(t, INVALID_DATA[t]!));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.length).toBeGreaterThan(0);
  });

  it('envelope: optional subject ids pass, bad ones fail', () => {
    const ok = event('job.held', { reason: 'r' }, { jobId: 'j', laneId: 'l', machineId: 'm', decisionId: 'd', questionId: 'q' });
    expect(validateEvent(ok)).toEqual({ ok: true });
    expect(ENVELOPE_SCHEMA.safeParse({ ...ok, id: 'not-a-uuid' }).success).toBe(false);
    expect(validateEvent(event('job.held', { reason: 'r' }, { at: 'yesterday' })).ok).toBe(false);
    expect(validateEvent(event('job.held', { reason: 'r' }, { jobId: 5 as unknown as string })).ok).toBe(false);
  });

  it('envelope: schemaVersion must equal the type version', () => {
    const r = validateEvent(event('job.held', { reason: 'r' }, { schemaVersion: 2 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.join(' ')).toMatch(/schemaVersion/);
  });

  it('unknown type fails', () => {
    expect(validateEvent({ ...event('job.held', { reason: 'r' }), type: 'job.nope' as EventType }).ok).toBe(false);
  });

  it('job.progressed accepts message undefined (in-memory emitters)', () => {
    expect(validateEvent(event('job.progressed', { message: undefined, tasks: { done: 1, total: 1 } })).ok).toBe(true);
  });

  // Issue #794: progress is a task count, never a fraction of time; a stored v1 event still reads.
  it('job.progressed is v2: a task count, done of total, and no fraction', () => {
    expect(EVENT_SCHEMA_VERSIONS['job.progressed']).toBe(2);
    expect(validateEvent(event('job.progressed', { tasks: { done: 0, total: 3 } })).ok).toBe(true);
    expect(validateEvent(event('job.progressed', { message: 'Reading files' })).ok).toBe(true);
    expect(validateEvent(event('job.progressed', { progress: 0.5 })).ok).toBe(false);
    expect(validateEvent(event('job.progressed', { tasks: { done: 1, total: 0 } })).ok).toBe(false);
    expect(validateEvent({ ...event('job.progressed', { progress: 0.5, message: 'half' }), schemaVersion: 1 }).ok).toBe(true);
  });
});

describe('superseded payload versions (stored events are never rewritten)', () => {
  const v1Advice = { action: 'proceed_full', reason: 'ok', jevUsed: true, details: {}, source: 'fake', at: '2026-10-02T00:00:00.000Z' };
  const old = (type: string, data: Record<string, unknown>) => ({ ...event('job.held', data), type: type as EventType, schemaVersion: 1 });

  it('no router mode: job.prioritized and decision.made are v3, router.mode_changed is retired; remote_access.changed v1 kept (issue #968)', () => {
    expect(EVENT_SCHEMA_VERSIONS['job.prioritized']).toBe(3);
    expect(EVENT_SCHEMA_VERSIONS['decision.made']).toBe(3);
    expect(EVENT_TYPES).not.toContain('router.mode_changed');
    expect(EVENT_TYPES).not.toContain('jev.mode_changed');
    expect(Object.keys(LEGACY_EVENT_SCHEMAS).sort()).toEqual([
      'decision.made.v1', 'decision.made.v2', 'financials.settings_changed.v1', 'jev.mode_changed.v1', 'job.budget_set.v1', 'job.prioritized.v1', 'job.prioritized.v2', 'job.progressed.v1',
      'job.queued.v1', 'job.turn_routed.v1', 'model_routing.settings_changed.v1', 'proposal.escalated.v1', 'proposal.submitted.v1', 'question.answered.v1', 'question.escalated.v1',
      'remote_access.changed.v1', 'router.mode_changed.v1', 'routing_policy.changed.v1', 'token_budget.settings_changed.v1', 'usage_alert.policy_changed.v1', 'usage_alert.quiet_ended.v1',
      'usage_alert.raised.v1', 'usage_alert.rules_changed.v1', 'usage_pricing.settings_changed.v1',
    ]);
  });

  it('no prices (issue #3499): a stored v1 event with a cost field still validates; v2 has none, and the price book event is retired', () => {
    const env = (type: string, schemaVersion: number, data: Record<string, unknown>) => ({ schemaVersion, seq: 1, id: '00000000-0000-4000-8000-000000000000', type, at: '2026-12-01T00:00:00.000Z', data });
    const budget = (jobCostUsd?: number) => ({ to: { jobTokens: 100, ...(jobCostUsd !== undefined ? { jobCostUsd } : {}) }, by: 'admin' });
    expect(validateEvent(env('job.budget_set', 1, budget(5)))).toEqual({ ok: true });
    expect(validateEvent(env('job.budget_set', 2, budget(5))).ok).toBe(false);
    expect(validateEvent(env('job.budget_set', 2, budget()))).toEqual({ ok: true });
    expect(validateEvent(env('job.turn_routed', 1, { ...EVENT_EXAMPLES['job.turn_routed'], signal: 'price' }))).toEqual({ ok: true });
    expect(validateEvent(env('job.turn_routed', 2, { ...EVENT_EXAMPLES['job.turn_routed'], signal: 'price' })).ok).toBe(false);
    expect(EVENT_TYPES).not.toContain('usage_pricing.settings_changed');
    expect(validateEvent(env('usage_pricing.settings_changed', 1, { from: { prices: [], accounts: [] }, to: { prices: [], accounts: [] }, by: 'admin' }))).toEqual({ ok: true });
  });

  it('a proposal\'s events before paths (v1, its goal as headline) still validate; v2 names its TL;DR (issue #651)', () => {
    const at = '2026-10-01T00:00:00.000Z';
    const env = (type: string, schemaVersion: number, data: Record<string, unknown>) => ({ schemaVersion, seq: 1, id: '00000000-0000-4000-8000-000000000000', type, at, data });
    expect(validateEvent(env('proposal.submitted', 1, { proposalId: 'p', version: 1, goal: 'paint it', missing: ['effort'] }))).toEqual({ ok: true });
    expect(validateEvent(env('proposal.escalated', 1, { proposalId: 'p', version: 1, target: 'human', reason: 'r', goal: 'paint it' }))).toEqual({ ok: true });
    expect(validateEvent(env('proposal.submitted', 2, { proposalId: 'p', version: 1, tldr: 'paint it', missing: ['context'], paths: 3 }))).toEqual({ ok: true });
    expect(validateEvent(env('proposal.submitted', 2, { proposalId: 'p', version: 1, goal: 'paint it', missing: [] })).ok).toBe(false);
  });

  it('a stored v2 job.prioritized, v2 decision.made and router.mode_changed still validate; v3 carries no mode', () => {
    const advice = { action: 'proceed_full', reason: 'ok', details: {}, source: 'fake', at: '2026-10-02T00:00:00.000Z' };
    const v2 = (type: string, data: Record<string, unknown>) => ({ ...old(type, data), schemaVersion: 2 });
    expect(validateEvent(v2('job.prioritized', { advice, mode: 'shadow', statusAtAdvice: 'queued' }))).toEqual({ ok: true });
    expect(validateEvent(v2('decision.made', {
      decisionId: 'd', trigger: 't', routerMode: 'active', starts: [], holds: [], lanes: [], divergences: [],
    }))).toEqual({ ok: true });
    expect(validateEvent(old('router.mode_changed', { from: 'shadow', to: 'active' }))).toEqual({ ok: true });
    expect(validateEvent({ ...old('job.prioritized', { advice, mode: 'active', statusAtAdvice: 'queued' }), schemaVersion: 3 }).ok).toBe(false);
    expect(validateEvent({ ...old('job.prioritized', { advice, statusAtAdvice: 'queued' }), schemaVersion: 3 })).toEqual({ ok: true });
  });

  it('a stored v1 job.prioritized, decision.made and jev.mode_changed validate against their v1 schemas', () => {
    expect(validateEvent(old('job.prioritized', { advice: v1Advice, mode: 'shadow', statusAtAdvice: 'queued' }))).toEqual({ ok: true });
    expect(validateEvent(old('decision.made', {
      decisionId: 'd', trigger: 't', jevMode: 'active', starts: [], holds: [], lanes: [],
      divergences: [{ jobId: 'j', advice: 'ask_human', native: 'start', withJev: 'hold', note: 'n' }],
    }))).toEqual({ ok: true });
    expect(validateEvent(old('jev.mode_changed', { from: 'shadow', to: 'active' }))).toEqual({ ok: true });
  });

  it('a v1 payload under the current version, or a v2 payload under v1, fails', () => {
    expect(validateEvent({ ...old('job.prioritized', { advice: v1Advice, mode: 'shadow', statusAtAdvice: 'queued' }), schemaVersion: 2 }).ok).toBe(false);
    expect(validateEvent(old('job.prioritized', { advice: { ...v1Advice, jevUsed: undefined }, mode: 'shadow', statusAtAdvice: 'queued' })).ok).toBe(false);
    expect(validateEvent({ ...old('jev.mode_changed', { from: 'shadow', to: 'active' }), schemaVersion: 2 }).ok).toBe(false);
  });
});

describe('exported JSON Schema', () => {
  const fresh = exportJsonSchemas();

  it('has the envelope and one file per type at its version', () => {
    const want = [
      'envelope.v1.json', ...EVENT_TYPES.map((t) => `${t}.v${EVENT_SCHEMA_VERSIONS[t]}.json`),
      ...Object.keys(LEGACY_EVENT_SCHEMAS).map((k) => `${k}.json`),
    ];
    expect(Object.keys(fresh).sort()).toEqual(want.sort());
  });

  it('committed docs/schemas files equal a fresh export (run `npm run schemas`)', () => {
    for (const [name, schema] of Object.entries(fresh)) {
      const file = join(APP, 'docs', 'schemas', name);
      expect(existsSync(file), name).toBe(true);
      expect(JSON.parse(readFileSync(file, 'utf8')), name).toEqual(JSON.parse(JSON.stringify(schema)));
    }
  });

  it('docs/events.md mentions every type and the pre-phase-3 note', () => {
    const md = readFileSync(join(APP, 'docs', 'events.md'), 'utf8');
    for (const t of EVENT_TYPES) expect(md, t).toContain(`\`${t}\``);
    expect(md).toMatch(/before phase 3/i);
  });
});

describe('question events name stages by instance (slice 2)', () => {
  const old = (type: EventType, data: Record<string, unknown>) => event(type, data, { schemaVersion: 1 });
  const escalated = { questionId: 'q1', reason: 'r', text: 't', jobId: 'j' };

  it('question.escalated and question.answered are v2: target and by are any instance name', () => {
    expect(EVENT_SCHEMA_VERSIONS['question.escalated']).toBe(2);
    expect(EVENT_SCHEMA_VERSIONS['question.answered']).toBe(2);
    expect(validateEvent(event('question.escalated', { ...escalated, target: 'my-level' }))).toEqual({ ok: true });
    expect(validateEvent(event('question.answered', { questionId: 'q1', by: 'sonnet', answer: 'a' }))).toEqual({ ok: true });
  });

  it('stored v1 events (target and by from opus | fable | human) still validate against v1', () => {
    for (const target of ['opus', 'fable', 'human']) expect(validateEvent(old('question.escalated', { ...escalated, target }))).toEqual({ ok: true });
    expect(validateEvent(old('question.answered', { questionId: 'q1', by: 'fable', answer: 'a' }))).toEqual({ ok: true });
    expect(validateEvent(old('question.escalated', { ...escalated, target: 'my-level' })).ok).toBe(false);
  });
});
