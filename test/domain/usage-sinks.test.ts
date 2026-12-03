// Usage sinks (issue #3076 part 3): a sink's checks, its due times, its waits before a try again, its quiet hours, and a
// stored record read back.
import { describe, expect, it } from 'vitest';
import { sinkDue, sinkQuiet, sinkRetryMs, USAGE_SINK_RETRY_MAX_MS, usageSinkProblem, usageSinkSettingsOf, type UsageSink } from '../../src/domain/usage-sinks.ts';

const sink = (more: Partial<UsageSink> = {}): UsageSink => ({ name: 'models', on: true, webhook: 'warehouse', read: 'stats', query: 'range=day&groupBy=model', format: 'csv', everyMinutes: 60, retries: 3, ...more });

describe('usage sinks', () => {
  it('takes a good sink and says what is wrong with a bad one', () => {
    expect(usageSinkProblem(sink(), ['warehouse'])).toBeUndefined();
    expect(usageSinkProblem(sink({ read: 'pull', query: 'harness=codex&limit=50' }), ['warehouse'])).toBeUndefined();
    expect(usageSinkProblem(sink({ query: '' }), ['warehouse'])).toBeUndefined();
    expect(usageSinkProblem(sink(), [])).toContain('no webhook subscription');
    expect(usageSinkProblem(sink({ name: '-x' }), ['warehouse'])).toContain('name');
    expect(usageSinkProblem(sink({ query: 'cursor=4' }), ['warehouse'])).toContain('names cursor');
    expect(usageSinkProblem(sink({ query: 'groupBy=colour' }), ['warehouse'])).toContain('groupBy');
    expect(usageSinkProblem(sink({ query: 'range=day&from=2026-12-01' }), ['warehouse'])).toContain('give range or from');
    expect(usageSinkProblem(sink({ quietHours: { from: '22:00', to: '06:00', timeZone: 'Mars/Base' } }), ['warehouse'])).toContain('time zone');
  });

  it('is due at each multiple of its interval since 1970 UTC', () => {
    expect(sinkDue(60, new Date('2026-12-03T10:59:59.000Z'))).toBe('2026-12-03T10:00:00.000Z');
    expect(sinkDue(1440, new Date('2026-12-03T10:59:59.000Z'))).toBe('2026-12-03T00:00:00.000Z');
    expect(sinkDue(15, new Date('2026-12-03T10:44:00.000Z'))).toBe('2026-12-03T10:30:00.000Z');
  });

  it('waits twice as long before each try again, up to a cap', () => {
    expect([1, 2, 3].map(sinkRetryMs)).toEqual([30_000, 60_000, 120_000]);
    expect(sinkRetryMs(20)).toBe(USAGE_SINK_RETRY_MAX_MS);
  });

  it('is quiet in its quiet hours only', () => {
    const q = sink({ quietHours: { from: '22:00', to: '06:00', timeZone: 'UTC' } });
    expect(sinkQuiet(q, new Date('2026-12-03T23:00:00.000Z'))).toBe(true);
    expect(sinkQuiet(q, new Date('2026-12-03T12:00:00.000Z'))).toBe(false);
    expect(sinkQuiet(sink(), new Date('2026-12-03T23:00:00.000Z'))).toBe(false);
  });

  it('reads a stored record, leaving out what is not a sink', () => {
    expect(usageSinkSettingsOf(undefined)).toEqual({ sinks: [] });
    expect(usageSinkSettingsOf({ sinks: [sink(), { name: 'half' }, null] })).toEqual({ sinks: [sink()] });
  });
});
