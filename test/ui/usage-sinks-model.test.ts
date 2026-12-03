// The usage sinks in Settings → Usage pull (issue #3076 part 3): a sink and its last send in one line each, and the body the
// add form sends, or why its draft is refused.
import { describe, expect, it } from 'vitest';
import { emptySinkDraft, sinkDraftOf, usageSinkBody, usageSinkLastLine, usageSinkSummary } from '../../ui/src/model/usage-sinks.ts';
import type { UsageSink } from '../../ui/src/model/wire.ts';

const sink: UsageSink = { name: 'models', on: true, webhook: 'warehouse', read: 'stats', query: 'range=day&groupBy=model', format: 'csv', everyMinutes: 1440, retries: 3 };

describe('usage sinks model', () => {
  it('says what a sink does and how its last send went', () => {
    expect(usageSinkSummary(sink)).toBe('Sends the usage stats (range=day&groupBy=model) as CSV to warehouse each day at 00:00 UTC.');
    expect(usageSinkSummary({ ...sink, on: false, read: 'pull', query: '', everyMinutes: 15, quietHours: { from: '22:00', to: '06:00', timeZone: 'UTC' } }))
      .toBe('Off. Sends the new usage events as CSV to warehouse every 15 minutes, not 22:00 to 06:00 UTC.');
    expect(usageSinkLastLine(undefined)).toBe('Not sent yet.');
    expect(usageSinkLastLine({ at: '2026-12-03T10:00:04.000Z', ok: true, due: '2026-12-03T10:00:00.000Z', rows: 1, status: 200, watermark: '42' })).toBe('Sent 2026-12-03 10:00 UTC: 1 row, HTTP 200, watermark 42.');
    expect(usageSinkLastLine({ at: '2026-12-03T10:00:04.000Z', ok: false, due: '2026-12-03T10:00:00.000Z', error: 'HTTP 503' })).toBe('Failed 2026-12-03 10:00 UTC: HTTP 503.');
  });

  it('makes the body a save sends, or says why the draft is refused', () => {
    expect(usageSinkBody(sinkDraftOf(sink))).toEqual({ ok: true, body: sink });
    expect(usageSinkBody({ ...emptySinkDraft('warehouse'), name: 'daily', quietFrom: '22:00', quietTo: '06:00', query: '?range=day' })).toMatchObject({ ok: true, body: { query: 'range=day', quietHours: { from: '22:00', to: '06:00', timeZone: 'UTC' } } });
    expect(usageSinkBody(emptySinkDraft('warehouse'))).toMatchObject({ ok: false, error: expect.stringContaining('Name') });
    expect(usageSinkBody({ ...emptySinkDraft(), name: 'x' })).toMatchObject({ ok: false, error: expect.stringContaining('Webhook') });
    expect(usageSinkBody({ ...emptySinkDraft('w'), name: 'x', everyMinutes: '2' })).toMatchObject({ ok: false, error: expect.stringContaining('Every') });
    expect(usageSinkBody({ ...emptySinkDraft('w'), name: 'x', quietFrom: '22:00' })).toMatchObject({ ok: false, error: expect.stringContaining('Quiet hours') });
  });

  it('a financials sink, the scheduled summary, and a monthly sink (issue #3022 part 12)', () => {
    const fin: UsageSink = { ...sink, name: 'summary', read: 'financials', query: 'range=month&by=project', format: 'json', monthly: true };
    expect(usageSinkSummary(fin)).toBe('Sends the financials as they stood at each send (range=month&by=project) as JSON to warehouse on the first of each month at 00:00 UTC.');
    expect(usageSinkBody(sinkDraftOf(fin))).toEqual({ ok: true, body: fin });
    expect(usageSinkBody({ ...sinkDraftOf(fin), monthly: false })).toEqual({ ok: true, body: { ...fin, monthly: undefined } });
    expect(usageSinkBody({ ...sinkDraftOf(fin), format: 'ndjson' })).toMatchObject({ ok: false, error: expect.stringContaining('JSON or CSV') });
  });
});

