// Tool-less fencing (issue #3176 part 2): when it holds a job, when its step is due, and which prompt the job's agent is
// given. Off when the `fencing` control is off: then nothing here holds a job or changes a prompt. Pure.
import { describe, expect, it } from 'vitest';
import { agentPromptOf, currentFence, FENCE_FAILED, FENCE_PENDING, FENCE_RETRY_MS, FENCE_RETRYING, fenceDue, FILTER_PENDING, fenceHold, fenceKeyOf, fencingOn, fencingRawOn, type Fence } from '../../src/domain/fencing.ts';
import { NO_SECURITY_CONTROLS, type SecurityControlsSettings } from '../../src/domain/security-controls.ts';
import type { Job, JobSourceRef } from '../../src/domain/types.ts';
import { resolvePayload } from '../../src/executors/herdr/payload.ts';
import { job } from '../decider/support.ts';

const PROMPT = 'the issue text and its context';
const github = (over: Partial<JobSourceRef> = {}): JobSourceRef => ({ source: 'github', kind: 'github-account', key: 'https://github.com/octo/tools/issues/1', repo: 'octo/tools', number: 1, ...over });
const sourced = (over: Partial<Job> = {}): Job => job('a', { source: github(), spec: { executor: 'test', payload: { prompt: PROMPT } }, ...over });
const on = (over: Partial<SecurityControlsSettings> = {}): SecurityControlsSettings => ({ ...NO_SECURITY_CONTROLS, repos: { 'octo/tools': { fencing: true } }, ...over });
const now = new Date('2026-12-03T12:00:00Z');
const fence = (over: Partial<Fence> = {}): Fence => ({ of: fenceKeyOf(PROMPT), at: now.toISOString(), ...over });

describe('whether fencing applies', () => {
  it('is off when never set', () => {
    expect(fencingOn(NO_SECURITY_CONTROLS, 'octo/tools')).toBe(false);
    expect(fenceHold(NO_SECURITY_CONTROLS, sourced())).toBeUndefined();
    expect(fenceDue(NO_SECURITY_CONTROLS, sourced(), now)).toBe(false);
  });

  it('is on for the repository, its org, all work, or any machine', () => {
    expect(fencingOn(on(), 'Octo/Tools')).toBe(true);
    expect(fencingOn({ ...NO_SECURITY_CONTROLS, orgs: { octo: { fencing: true } } }, 'octo/tools')).toBe(true);
    expect(fencingOn({ ...NO_SECURITY_CONTROLS, all: { fencing: true } }, undefined)).toBe(true);
    expect(fencingOn({ ...NO_SECURITY_CONTROLS, machines: { m1: { fencing: true } } }, 'octo/tools')).toBe(true);
    expect(fencingOn(on({ orgs: { octo: { fencing: true } }, repos: { 'octo/tools': { fencing: false } } }), 'octo/tools')).toBe(false);
  });

  it('offers the raw text only with fencingRaw and fencing both on', () => {
    expect(fencingRawOn(on(), 'octo/tools')).toBe(false);
    expect(fencingRawOn(on({ repos: { 'octo/tools': { fencing: true, fencingRaw: true } } }), 'octo/tools')).toBe(true);
    expect(fencingRawOn({ ...NO_SECURITY_CONTROLS, repos: { 'octo/tools': { fencingRaw: true } } }, 'octo/tools')).toBe(false);
  });
});

describe('the hold and the step', () => {
  it('holds a job of a job source with no fence, and the step is due', () => {
    expect(fenceHold(on(), sourced())).toBe(FENCE_PENDING);
    expect(fenceDue(on(), sourced(), now)).toBe(true);
  });

  it('holds no job without a source, and none that resumes its session', () => {
    expect(fenceHold(on(), sourced({ source: undefined }))).toBeUndefined();
    expect(fenceHold(on(), sourced({ pendingAnswer: 'yes' }))).toBeUndefined();
  });

  it('does not run the step while a person must approve the origin or the text', () => {
    expect(fenceDue(on(), sourced({ originPending: true }), now)).toBe(false);
    expect(fenceDue(on(), sourced({ textChange: {} as unknown as Job['textChange'] }), now)).toBe(false);
  });

  it('lets the job start once its prompt is fenced; a new prompt is fenced again', () => {
    expect(fenceHold(on(), sourced({ fence: fence({ prompt: 'fenced' }) }))).toBeUndefined();
    expect(fenceHold(on(), sourced({ fence: fence() }))).toBeUndefined();
    expect(fenceDue(on(), sourced({ fence: fence({ prompt: 'fenced' }) }), now)).toBe(false);
    const other = sourced({ fence: fence({ of: fenceKeyOf('an older text'), prompt: 'fenced' }) });
    expect(currentFence(other)).toBeUndefined();
    expect(fenceHold(on(), other)).toBe(FENCE_PENDING);
  });

  it('keeps a failed job held, tries again after the wait, and stops after three tries', () => {
    const failed = (tries: number, at = now) => sourced({ fence: fence({ error: 'timeout', tries, at: at.toISOString() }) });
    expect(fenceHold(on(), failed(1))).toBe(`${FENCE_RETRYING}: timeout`);
    expect(fenceDue(on(), failed(1), now)).toBe(false);
    expect(fenceDue(on(), failed(1, new Date(now.getTime() - FENCE_RETRY_MS)), now)).toBe(true);
    expect(fenceHold(on(), failed(3))).toBe(`${FENCE_FAILED}: timeout`);
    expect(fenceDue(on(), failed(3, new Date(0)), now)).toBe(false);
  });

  it('lets the job go when fencing is turned off, failed or not', () => {
    expect(fenceHold(NO_SECURITY_CONTROLS, sourced({ fence: fence({ error: 'timeout', tries: 3 }) }))).toBeUndefined();
  });
});

describe('with the prompt filters (part 9)', () => {
  const filters = (over: Record<string, boolean> = {}): SecurityControlsSettings => ({ ...NO_SECURITY_CONTROLS, repos: { 'octo/tools': { promptFilters: true, ...over } } });
  const provenance = { source: 'github', trust: 'untrusted' as const, id: 'k' };

  it('holds a job for the filters alone, and the pass is due', () => {
    expect(fenceHold(filters(), sourced())).toBe(FILTER_PENDING);
    expect(fenceDue(filters(), sourced(), now)).toBe(true);
    expect(fenceHold(filters({ fencing: true }), sourced())).toBe(FENCE_PENDING);
  });

  it('lets the job start on a fence the filters made', () => {
    const job = sourced({ fence: fence({ provenance, filtered: ['hidden-comment'], filtersOnly: true, prompt: 'filtered' }) });
    expect(fenceHold(filters(), job)).toBeUndefined();
    expect(fenceDue(filters(), job, now)).toBe(false);
    expect(agentPromptOf(job, PROMPT)).toBe('filtered');
  });

  it('runs again when fencing is turned on after the filters alone, or the filters after fencing alone', () => {
    const filtered = sourced({ fence: fence({ provenance, filtered: [], filtersOnly: true }) });
    expect(fenceHold(filters({ fencing: true }), filtered)).toBe(FENCE_PENDING);
    expect(fenceDue(filters({ fencing: true }), filtered, now)).toBe(true);
    const summarized = sourced({ fence: fence({ provenance, prompt: 'fenced' }) });
    expect(fenceHold(on(), summarized)).toBeUndefined();
    expect(fenceHold(filters({ fencing: true }), summarized)).toBe(FENCE_PENDING);
    expect(fenceHold(filters({ fencing: true }), sourced({ fence: fence({ provenance, prompt: 'fenced', filtered: [] }) }))).toBeUndefined();
  });

  it('runs the filters again when fencing failed and was turned off', () => {
    const failed = sourced({ fence: fence({ error: 'timeout', tries: 3 }) });
    expect(fenceHold(filters(), failed)).toBe(FILTER_PENDING);
    expect(fenceDue(filters(), failed, now)).toBe(true);
  });
});

describe('the prompt the agent is given', () => {
  it('is the fenced prompt of a fence of this prompt, else the prompt', () => {
    expect(agentPromptOf(sourced({ fence: fence({ prompt: 'fenced' }) }), PROMPT)).toBe('fenced');
    expect(agentPromptOf(sourced({ fence: fence() }), PROMPT)).toBe(PROMPT);
    expect(agentPromptOf(sourced({ fence: fence({ of: 'other', prompt: 'fenced' }) }), PROMPT)).toBe(PROMPT);
    expect(agentPromptOf(sourced(), PROMPT)).toBe(PROMPT);
  });

  it('is what the herdr and print executors resolve', () => {
    const machine = { id: 'm1', workTree: '~/jobs' };
    expect(resolvePayload(sourced({ fence: fence({ prompt: 'fenced' }) }), machine).prompt).toBe('fenced');
    expect(resolvePayload(sourced(), machine).prompt).toBe(PROMPT);
  });
});
