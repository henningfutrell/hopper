// Settings → Sign-in: an OIDC realm's token exchange (issue #3149 part 7), the opt-in that gives a person's calls on a
// client target their identity provider's own token. Two fields: the audience (empty: off) and the token type.
import { describe, expect, it } from 'vitest';
import type { RealmType } from '../../src/domain/types.ts';

interface Field { path: string; placeholder?: string }
// Browser code, type-checked by ui/tsconfig.json: imported by path.
const model = '../../ui/src/model/realms.ts';
const { REALM_FIELDS, draftOf, realmOf } = (await import(model)) as {
  REALM_FIELDS: Record<RealmType, Field[]>;
  draftOf: (r: { name: string; label: string; type: RealmType; settings: Record<string, unknown>; secrets: string[] }) => unknown;
  realmOf: (d: unknown) => Record<string, unknown>;
};

describe('an OIDC realm\'s token exchange', () => {
  it('has a field for its audience and one for the token type, after the realm\'s own fields', () => {
    expect(REALM_FIELDS.oidc.map((f) => f.path).slice(-2)).toEqual(['tokenExchange.audience', 'tokenExchange.requestedTokenType']);
    expect(REALM_FIELDS.oidc.at(-1)!.placeholder).toBe('urn:ietf:params:oauth:token-type:access_token');
  });

  it('saves the token exchange and reads it back; left empty, the realm has none', () => {
    const settings = { issuer: 'https://idp.example.com', clientId: 'hopper', tokenExchange: { audience: 'hopper-machines', requestedTokenType: 'urn:ietf:params:oauth:token-type:jwt' } };
    expect(realmOf(draftOf({ name: 'corp', label: 'corp', type: 'oidc', secrets: [], settings }))).toEqual({ name: 'corp', type: 'oidc', ...settings });
    const off = realmOf(draftOf({ name: 'corp', label: 'corp', type: 'oidc', secrets: [], settings: { issuer: 'https://idp.example.com', clientId: 'hopper' } }));
    expect(off.tokenExchange).toBeUndefined();
  });
});
