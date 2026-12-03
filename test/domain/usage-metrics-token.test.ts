// The metrics token (issue #3076 part 4): a new token and its kept hash, the token read from `Authorization`, the compare,
// a stored record read back, and what Settings says of it. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_USAGE_PULL_SETTINGS as S, usagePullSettingsOf } from '../../src/domain/usage-pull-settings.ts';
import { METRICS_TOKEN_PREFIX, hashMetricsToken, metricsTokenIn, metricsTokenMatches, metricsTokenRecordOf, metricsTokenView, mintMetricsToken } from '../../src/domain/usage-metrics-token.ts';
import { metricsTokenLine, usagePullSettingsDraft, usagePullSettingsPatch as formPatch, usagePullSettingsSummary } from '../../ui/src/model/usage-pull-settings.ts';

describe('the metrics token (issue #3076 part 4)', () => {
  it('mints a new token each time, and keeps only its hash', () => {
    const a = mintMetricsToken('2026-12-03T10:00:00.000Z', 'Pat'), b = mintMetricsToken('2026-12-03T10:00:00.000Z', 'Pat');
    expect(a.token.startsWith(METRICS_TOKEN_PREFIX)).toBe(true);
    expect(a.token).not.toBe(b.token);
    expect(a.record).toEqual({ hash: hashMetricsToken(a.token), mintedAt: '2026-12-03T10:00:00.000Z', by: 'Pat' });
    expect(JSON.stringify(a.record)).not.toContain(a.token.slice(METRICS_TOKEN_PREFIX.length));
  });

  it('reads the token from a Bearer header only, and matches only the kept one', () => {
    const { token, record } = mintMetricsToken('2026-12-03T10:00:00.000Z', 'Pat');
    expect(metricsTokenIn({ authorization: `Bearer ${token}` })).toBe(token);
    expect(metricsTokenIn({ authorization: `bearer  ${token} ` })).toBe(token);
    expect(metricsTokenIn({ authorization: 'Bearer hopper_at_abc' })).toBeUndefined();
    expect(metricsTokenIn({ authorization: `DPoP ${token}` })).toBeUndefined();
    expect(metricsTokenIn({})).toBeUndefined();
    expect(metricsTokenMatches(record, token)).toBe(true);
    expect(metricsTokenMatches(record, `${token}x`)).toBe(false);
    expect(metricsTokenMatches(undefined, token)).toBe(false);
    expect(metricsTokenMatches({ ...record, hash: 'not hex' }, token)).toBe(false);
  });

  it('reads a stored record of another shape as none, and never shows the hash', () => {
    const { record } = mintMetricsToken('2026-12-03T10:00:00.000Z', 'Pat');
    expect(metricsTokenRecordOf(JSON.parse(JSON.stringify(record)))).toEqual(record);
    expect(metricsTokenRecordOf({ hash: 1 })).toBeUndefined();
    expect(metricsTokenView(record)).toEqual({ token: { mintedAt: '2026-12-03T10:00:00.000Z', by: 'Pat' } });
    expect(metricsTokenView(undefined)).toEqual({ token: null });
    expect(metricsTokenLine(metricsTokenView(record))).toBe('A metrics token is set. Pat minted it at 2026-12-03 10:00 UTC.');
    expect(metricsTokenLine({ token: null })).toBe('No metrics token is set.');
  });

  it('the setting to need a token on loopback: off by default, read and sent by the form', () => {
    expect(S.metrics.tokenOnLoopback).toBe(false);
    expect(usagePullSettingsOf({ metrics: { tokenOnLoopback: true } }).metrics.tokenOnLoopback).toBe(true);
    expect(usagePullSettingsOf({ metrics: { tokenOnLoopback: 'yes' as unknown as boolean } }).metrics.tokenOnLoopback).toBe(false);
    const d = usagePullSettingsDraft(S);
    expect(formPatch(S, { ...d, metricsTokenOnLoopback: true })).toEqual({ ok: true, patch: { metrics: { tokenOnLoopback: true } } });
    expect(usagePullSettingsSummary({ ...S, metrics: { ...S.metrics, tokenOnLoopback: true } })).toBe('Usage stats read the last 7 days by day, 1000 rows a page. The usage metrics are on loopback only and sum the last 24 hours. On loopback they need a token too.');
  });
});
