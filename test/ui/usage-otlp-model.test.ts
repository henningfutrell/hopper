// The usage OTLP export in Settings (issue #3076 part 5): what is set in one sentence, and the change a save sends. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_USAGE_PULL_SETTINGS } from '../../src/domain/usage-pull-settings.ts';
import { usageOtlpDraft, usageOtlpPatch, usageOtlpSummary } from '../../ui/src/model/usage-otlp.ts';

const O = DEFAULT_USAGE_PULL_SETTINGS.otlp;

describe('the usage OTLP export form (issue #3076 part 5)', () => {
  it('says what is set', () => {
    expect(usageOtlpSummary(O)).toBe('The usage OTLP export is off.');
    expect(usageOtlpSummary({ ...O, on: true, url: 'http://c:4318', signals: ['logs'] }))
      .toBe('The hopper sends the usage events as log records to http://c:4318 every 60 seconds.');
  });

  it('sends only what changed, and refuses a draft that cannot be kept', () => {
    const d = usageOtlpDraft(O);
    expect(usageOtlpPatch(O, d)).toEqual({ ok: true, patch: undefined });
    expect(usageOtlpPatch(O, { ...d, on: true, url: ' http://c:4318/ ', logs: false, intervalSeconds: '300' }))
      .toEqual({ ok: true, patch: { otlp: { on: true, url: 'http://c:4318', signals: ['metrics'], intervalSeconds: 300 } } });
    expect(usageOtlpPatch(O, { ...d, on: true })).toEqual({ ok: false, error: 'URL: the export on needs an OTLP URL' });
    expect(usageOtlpPatch(O, { ...d, on: true, url: 'http://c', metrics: false, logs: false })).toEqual({ ok: false, error: 'Send: the export on needs metrics or logs' });
    expect(usageOtlpPatch(O, { ...d, intervalSeconds: '5' })).toEqual({ ok: false, error: 'Interval: a whole number from 10 to 86400' });
    expect(usageOtlpPatch(O, { ...d, batchSize: 'x' })).toEqual({ ok: false, error: 'Events a request: a whole number from 1 to 10000' });
  });
});
