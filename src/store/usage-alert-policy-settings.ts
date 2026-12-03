// The org layer of the usage alert rules (issue #3023 part 25, design.md "Usage alerts"), apart from settings.ts for its
// size: one key-value setting of the instance's, `usageAlertPolicy`. Never set: no rule, every action, no override.
import { alertPolicyOf, type UsageAlertPolicy } from '../domain/usage-alert-policy.ts';

export function usageAlertPolicySettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getUsageAlertPolicy(): UsageAlertPolicy;
  setUsageAlertPolicy(policy: UsageAlertPolicy): void;
} {
  return {
    getUsageAlertPolicy() {
      const text = read('usageAlertPolicy');
      return alertPolicyOf(text === undefined ? undefined : JSON.parse(text) as Partial<UsageAlertPolicy>);
    },
    setUsageAlertPolicy: ({ rules, actions, overrides }) => write('usageAlertPolicy', JSON.stringify({ rules, actions, overrides })),
  };
}
