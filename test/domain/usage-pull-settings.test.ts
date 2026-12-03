// The usage pull settings and the usage metrics (issue #3076 part 2): a stored record read with its defaults, a change
// applied field by field, the Settings form's draft and patch, and the stats of one range as Prometheus text. Pure.
import { describe, expect, it } from 'vitest';
import { usageMetricsText } from '../../src/domain/usage-metrics.ts';
import { DEFAULT_USAGE_PULL_SETTINGS, usageOtlpProblem, usagePullSettingsOf, usagePullSettingsPatch } from '../../src/domain/usage-pull-settings.ts';
import type { UsageStat } from '../../src/domain/usage-stats.ts';
import { usagePullSettingsDraft, usagePullSettingsPatch as formPatch, usagePullSettingsSummary } from '../../ui/src/model/usage-pull-settings.ts';

const S = DEFAULT_USAGE_PULL_SETTINGS;

describe('the usage pull settings (issue #3076 part 2)', () => {
  it('reads a stored record with its defaults: a bad value reads as its default, a page size above the cap as the cap', () => {
    expect(usagePullSettingsOf(undefined)).toEqual(S);
    expect(usagePullSettingsOf({ defaultGrain: 'hour', pageSize: 0, followSeconds: 99_999, metrics: { lan: true } })).toEqual({ ...S, defaultGrain: 'hour', metrics: { ...S.metrics, lan: true } });
    expect(usagePullSettingsOf({ pageSize: 500, pageMax: 100 })).toMatchObject({ pageSize: 100, pageMax: 100 });
    expect(usagePullSettingsPatch(S, { metrics: { range: 'hour' }, pageSize: undefined })).toEqual({ ...S, metrics: { ...S.metrics, range: 'hour' } });
  });

  it('the Settings form says what is set, sends only what changed, and refuses a bad value', () => {
    expect(usagePullSettingsSummary(S)).toBe('Usage stats read the last 7 days by day, 1000 rows a page. The usage metrics are on loopback only and sum the last 24 hours.');
    expect(usagePullSettingsSummary({ ...S, metrics: { ...S.metrics, loopback: false } })).toBe('Usage stats read the last 7 days by day, 1000 rows a page. The usage metrics are off.');
    const d = usagePullSettingsDraft(S);
    expect(formPatch(S, d)).toEqual({ ok: true, patch: undefined });
    expect(formPatch(S, { ...d, defaultGrain: 'hour', pageSize: ' 50 ', metricsLan: true })).toEqual({ ok: true, patch: { defaultGrain: 'hour', pageSize: 50, metrics: { lan: true } } });
    expect(formPatch(S, { ...d, followSeconds: '0' })).toEqual({ ok: false, error: 'Follow interval: a whole number from 1 to 3600' });
    expect(formPatch(S, { ...d, pageSize: '20000' })).toEqual({ ok: false, error: 'Page size: not more than the most rows a read may ask for' });
  });
});

describe('the usage metrics (issue #3076 part 2)', () => {
  it('prints each group as labelled gauges, escapes label values, and leaves out a value it does not have', () => {
    const row: UsageStat = {
      bucket: 'b', group: { harness: 'codex', model: 'm"1', user: 'pat', project: '(none)', machine: 'local' },
      tokens: { input: 10, output: 20, cacheRead: 5, cacheWrite: 0, reasoning: 0, total: 35 }, requests: { calls: 2, turns: 1, jobs: 1 },
      latency: { timedCalls: 1, meanMs: 100, p50Ms: 100, p95Ms: 100, p99Ms: 100 }, errors: { errors: 1, errorRate: 0.5, retriedCalls: 0, retryRate: 0, retries: 0 },
      cache: { cacheHitRate: 1 / 3 }, cost: { equivalentUsd: 0.25, billedUsd: 0, subscriptionUsd: 0.25, unpricedCalls: 0 },
    };
    const text = usageMetricsText([row], 86_400);
    const l = 'harness="codex",model="m\\"1",user="pat",project="(none)",machine="local"';
    expect(text).toContain('# TYPE hopper_usage_calls gauge\n');
    expect(text).toContain('hopper_usage_window_seconds 86400\n');
    expect(text).toContain(`hopper_usage_tokens{${l},kind="input"} 10\n`);
    expect(text).toContain(`hopper_usage_calls{${l}} 2\n`);
    expect(text).toContain(`hopper_usage_latency_milliseconds{${l},quantile="0.95"} 100\n`);
    expect(text).toContain(`hopper_usage_error_ratio{${l}} 0.5\n`);
    expect(text).toContain(`hopper_usage_cost_usd{${l},kind="subscription"} 0.25\n`);
    expect(text).not.toContain('hopper_usage_cache_write_ratio{');
    expect(usageMetricsText([], 60)).not.toMatch(/^hopper_usage_calls/m);
  });
});

describe('the usage OTLP export settings (issue #3076 part 5)', () => {
  it('is off by default; a stored URL that is no OTLP base URL reads as none, and on with no URL or no signal reads as off', () => {
    expect(S.otlp).toEqual({ on: false, url: '', signals: ['metrics', 'logs'], intervalSeconds: 60, batchSize: 1000 });
    expect(usagePullSettingsOf({ otlp: { on: true, url: ' http://collector:4318/ ', signals: ['logs', 'metrics'], intervalSeconds: 5, batchSize: 0 } }).otlp)
      .toEqual({ on: true, url: 'http://collector:4318', signals: ['metrics', 'logs'], intervalSeconds: 60, batchSize: 1000 });
    expect(usagePullSettingsOf({ otlp: { on: true, url: 'http://user:pw@collector:4318' } }).otlp).toMatchObject({ on: false, url: '' });
    expect(usagePullSettingsOf({ otlp: { on: true, url: 'http://collector:4318', signals: [] } }).otlp).toMatchObject({ on: false, url: 'http://collector:4318' });
    expect(usagePullSettingsPatch(S, { otlp: { url: 'https://otel.example:4318', intervalSeconds: 300 } }).otlp).toEqual({ ...S.otlp, url: 'https://otel.example:4318', intervalSeconds: 300 });
  });

  it('says why an export cannot be kept', () => {
    const o = S.otlp;
    expect(usageOtlpProblem(o)).toBeUndefined();
    expect(usageOtlpProblem({ ...o, on: true })).toBe('the usage OTLP export on needs a URL');
    expect(usageOtlpProblem({ ...o, on: true, url: 'http://c:4318', signals: [] })).toBe('the usage OTLP export on needs a signal: metrics or logs');
    for (const bad of ['ftp://c', 'http://c:4318?k=v', 'http://u:p@c:4318', 'collector']) expect(usageOtlpProblem({ ...o, url: bad }), bad).toContain('the OTLP URL');
    expect(usageOtlpProblem({ ...o, on: true, url: 'http://c:4318' })).toBeUndefined();
  });
});

describe('the usage collectors settings (issue #3076 part 6)', () => {
  it('has none on by default; a stored name that is no instance name is dropped, a bad number reads as its default', () => {
    expect(S.collectors).toEqual({ on: [], intervalSeconds: 300, lookbackDays: 30 });
    expect(usagePullSettingsOf({ collectors: { on: ['billing', 'billing', 'has space', 7 as unknown as string], intervalSeconds: 5, lookbackDays: 0 } }).collectors)
      .toEqual({ on: ['billing'], intervalSeconds: 300, lookbackDays: 30 });
    expect(usagePullSettingsPatch(S, { collectors: { on: ['a'], lookbackDays: 7 } }).collectors).toEqual({ on: ['a'], intervalSeconds: 300, lookbackDays: 7 });
    expect(usagePullSettingsPatch({ ...S, collectors: { ...S.collectors, on: ['a'] } }, { collectors: { intervalSeconds: 60 } }).collectors.on).toEqual(['a']);
  });
});
