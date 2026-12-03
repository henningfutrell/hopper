// The metrics token's record (issue #3076 part 4, design.md "Usage pull, part 4"), apart from settings.ts for its size: a user's
// key-value setting `usageMetricsToken`, the token's hash, when it was minted and by whom; never the token. Absent: no token.
import { metricsTokenRecordOf, type UsageMetricsTokenRecord } from '../domain/usage-metrics-token.ts';

export function usageMetricsTokenSettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void, remove: (key: string) => void): {
  getUsageMetricsToken(): UsageMetricsTokenRecord | undefined;
  setUsageMetricsToken(record: UsageMetricsTokenRecord | undefined): void;
} {
  return {
    getUsageMetricsToken() {
      const text = read('usageMetricsToken');
      return text === undefined ? undefined : metricsTokenRecordOf(JSON.parse(text));
    },
    setUsageMetricsToken: (r) => (r === undefined ? remove('usageMetricsToken') : write('usageMetricsToken', JSON.stringify({ hash: r.hash, mintedAt: r.mintedAt, by: r.by }))),
  };
}
