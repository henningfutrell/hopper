// The "would have fired" preview of the rogue prompt checks that read a baseline (issue #3023, part 30): `reasoning`,
// `size` and `new`, replayed at each model call of a job as the live rule is, each against the calls of the `baselineDays`
// before its window — of the jobs of the job's repository, every job's when it has none —, from the calls the preview read.
// Pure.
import { describe, expect, it } from 'vitest';
import { medianOf, promptBaselinesOf } from '../../src/domain/usage-alert-preview-baseline.ts';
import { previewedPrompt, previewPrompt, PREVIEWED_PROMPT_CHECKS } from '../../src/domain/usage-alert-preview.ts';
import { PROMPT_CHECKS, type PromptAlertRule } from '../../src/domain/usage-alert-prompt.ts';
import type { ReplayCall } from '../../src/domain/usage-events.ts';

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const MIN = 60_000, DAY = 1440;
const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * MIN).toISOString();
const range = (minutes: number) => ({ from: iso(minutes), to: iso(0) });
const on = (): boolean => true;
const noRepo = (): undefined => undefined;

let n = 0;
const call = (jobId: string, ago: number, over: Partial<ReplayCall> = {}): ReplayCall =>
  ({ jobId, id: `c${++n}`, at: iso(ago), model: 'claude-opus-5-5', harness: 'claude-code', reasoning: 0, tokens: 10, costUsd: 0.01, retries: 0, input: 5, output: 5, cacheRead: 0, cacheWrite: 0, ...over });
/** The calls in the order the preview reads them: by job, then time, then id. */
const ordered = (calls: ReplayCall[]): ReplayCall[] => [...calls].sort((a, b) => a.jobId.localeCompare(b.jobId) || Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));

const BASE = { kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, windowMinutes: 10, baselineDays: 1, cooldownMinutes: 0, dailyCap: 20 } as const;
const REASONING: PromptAlertRule = { ...BASE, id: 'prompt-reasoning', check: 'reasoning', limit: 2, minimum: 100 };
const SIZE: PromptAlertRule = { ...BASE, id: 'prompt-size', check: 'size', limit: 4, minimum: 1000 };
const NEW: PromptAlertRule = { ...BASE, id: 'prompt-new', check: 'new', limit: 2, minimum: 10 };

describe('medianOf', () => {
  it('takes the middle value, or the mean of the two middle values, as percentile_cont(0.5) does', () => {
    expect(medianOf([])).toBe(0);
    expect(medianOf([7])).toBe(7);
    expect(medianOf([1, 3, 10])).toBe(3);
    expect(medianOf([1, 3, 10, 20])).toBe(6.5);
  });
});

describe('promptBaselinesOf', () => {
  it('reads the calls at or after the window\'s start less the baseline days and before the window\'s start, of the job\'s repository', () => {
    const calls = ordered([
      call('a1', DAY + 21, { input: 100 }), call('a1', DAY + 5, { input: 100 }), call('a1', 15, { input: 200 }), call('a1', 10, { input: 300 }), call('a1', 9, { input: 900 }),
      call('b1', 15, { input: 5000, model: 'gpt-5.5', harness: 'codex' }),
    ]);
    const repoOf = (id: string): string => (id.startsWith('a') ? 'owner/a' : 'owner/b');
    const at = promptBaselinesOf(SIZE, calls, repoOf);
    // The window of a call now starts 10 minutes ago: the baseline is [1 day and 10 minutes ago, 10 minutes ago).
    expect(at('a1', NOW, [{ id: 'x', input: 1, output: 0, cacheRead: 0, cacheWrite: 0, readAt: iso(0) }]).usual).toEqual({ calls: 2, median: 150 });
    const seen = promptBaselinesOf(NEW, calls, noRepo)('a1', NOW, [{ id: 'x', input: 1, output: 0, cacheRead: 0, cacheWrite: 0, readAt: iso(0) }]).seen!;
    expect(seen.calls).toBe(3);
    expect([...seen.models].sort()).toEqual(['claude-opus-5-5', 'gpt-5.5']);
    expect([...seen.harnesses].sort()).toEqual(['claude-code', 'codex']);
  });

  it('reads nothing for an empty window', () => {
    expect(promptBaselinesOf(SIZE, [call('a1', 30)], noRepo)('a1', NOW, [])).toEqual({});
  });
});

describe('the preview of a reasoning rule (issue #3023, parts 16 and 30)', () => {
  it('raises one alert per model whose reasoning tokens are new against its baseline, and clears it when the window no longer holds them', () => {
    const calls = ordered([
      call('j0', 300), call('j0', 200), call('j0', 100, { model: 'claude-sonnet-5-5', reasoning: 50 }),
      call('j1', 50, { reasoning: 150 }), call('j1', 49, { model: 'claude-sonnet-5-5', reasoning: 500 }), call('j1', 30),
    ]);
    const p = previewPrompt(REASONING, calls, noRepo, on, range(60));
    expect(p).toMatchObject({ rule: 'prompt-reasoning', kind: 'prompt', previewed: true, raised: 1 });
    expect(p.alerts[0]).toMatchObject({ jobId: 'j1', raisedAt: iso(50), used: 150, unit: 'tokens', clearedAt: iso(30), cleared: 'under' });
    expect(p.alerts[0]!.text).toBe('The job\'s calls of model claude-opus-5-5 used 150 reasoning tokens in 10 minutes; its 2 calls in the 1 days before used none.');
  });

  it('raises nothing for a job whose routing policy turns rogue prompt rules off', () => {
    const calls = ordered([call('j0', 300), call('j0', 200), call('j1', 50, { reasoning: 150 })]);
    expect(previewPrompt(REASONING, calls, noRepo, (id) => id !== 'j1', range(60)).raised).toBe(0);
  });
});

describe('the preview of a size rule (issue #3023, parts 17 and 30)', () => {
  it('raises an alert at the call far above the usual size, with 20 baseline calls at least', () => {
    const usual = Array.from({ length: 20 }, (_, i) => call('j0', 600 - i, { input: 100 + i }));
    const calls = ordered([...usual, call('j1', 50, { input: 2000 }), call('j1', 30, { input: 100 })]);
    const p = previewPrompt(SIZE, calls, noRepo, on, range(60));
    expect(p).toMatchObject({ rule: 'prompt-size', previewed: true, raised: 1 });
    expect(p.alerts[0]).toMatchObject({ jobId: 'j1', raisedAt: iso(50), used: 18.3, unit: 'ratio', clearedAt: iso(30), cleared: 'under' });
    // With 19 calls in the baseline, there is no usual size.
    expect(previewPrompt(SIZE, ordered([...usual.slice(1), call('j1', 50, { input: 2000 })]), noRepo, on, range(60)).raised).toBe(0);
  });
});

describe('the preview of a new model or harness rule (issue #3023, parts 18 and 30)', () => {
  it('raises one alert per harness or model the baseline never used, and only in the job\'s repository\'s baseline', () => {
    const calls = ordered([
      call('a0', 300), call('a0', 200), call('b0', 300, { model: 'gpt-5.5', harness: 'codex' }),
      call('a1', 50, { model: 'gpt-5.5', harness: 'codex' }), call('a1', 30),
    ]);
    const repoOf = (id: string): string => (id.startsWith('a') ? 'owner/a' : 'owner/b');
    const p = previewPrompt(NEW, calls, repoOf, on, range(60));
    expect(p).toMatchObject({ rule: 'prompt-new', previewed: true, raised: 2 });
    expect(p.alerts.map((a) => [a.raisedAt, a.clearedAt, a.text])).toEqual([
      [iso(50), iso(30), 'The job ran model gpt-5.5 for 10 tokens in 10 minutes; the 2 calls of its repository\'s jobs in the 1 days before never used it.'],
      [iso(50), iso(30), 'The job ran harness codex for 10 tokens in 10 minutes; the 2 calls of its repository\'s jobs in the 1 days before never used it.'],
    ]);
    // Every job's baseline, when the job has no repository: codex was seen.
    expect(previewPrompt(NEW, calls, noRepo, on, range(60)).raised).toBe(0);
  });
});

describe('the prompt checks the preview replays (part 30)', () => {
  it('are every rogue prompt check', () => {
    expect([...PREVIEWED_PROMPT_CHECKS].sort()).toEqual([...PROMPT_CHECKS].sort());
    for (const check of PROMPT_CHECKS) expect(previewedPrompt({ ...SIZE, check })).toBe(true);
  });
});
