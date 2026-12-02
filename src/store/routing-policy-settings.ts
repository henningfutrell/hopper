// The routing policy records (issue #3020, design.md "Routing policy"), apart from settings.ts for its size: one key-value
// setting, the same in a user's settings (the user layer) and in the instance's (the org and project layers and the
// overrides). Never set: no rule, version 0.
import { EMPTY_POLICY, type RoutingPolicyRecord } from '../domain/routing-policy.ts';

export function routingPolicySettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getRoutingPolicy(): RoutingPolicyRecord;
  setRoutingPolicy(record: RoutingPolicyRecord): void;
} {
  return {
    getRoutingPolicy() {
      const text = read('routingPolicy');
      return text === undefined ? EMPTY_POLICY : { ...EMPTY_POLICY, ...(JSON.parse(text) as Partial<RoutingPolicyRecord>) };
    },
    setRoutingPolicy: ({ version, rules, overrides, history }) => write('routingPolicy', JSON.stringify({ version, rules, overrides, history })),
  };
}
