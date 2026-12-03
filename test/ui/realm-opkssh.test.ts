// Settings → Sign-in: an OIDC realm's OpenPubkey ssh (issue #3149 part 9), the opt-in that makes the sign-in's ID token
// name a key, so a person's ssh calls carry a certificate a machine's opkssh checks. One switch.
import { describe, expect, it } from 'vitest';
import { loadSignInConfig } from '../../src/auth/config.ts';
import type { RealmType } from '../../src/domain/types.ts';

interface Field { path: string; kind: string }
// Browser code, type-checked by ui/tsconfig.json: imported by path.
const model = '../../ui/src/model/realms.ts';
const { REALM_FIELDS, draftOf, realmOf } = (await import(model)) as {
  REALM_FIELDS: Record<RealmType, Field[]>;
  draftOf: (r: { name: string; label: string; type: RealmType; settings: Record<string, unknown>; secrets: string[] }) => unknown;
  realmOf: (d: unknown) => Record<string, unknown>;
};

describe('an OIDC realm\'s OpenPubkey ssh', () => {
  it('is a switch on the OIDC realm only', () => {
    expect(REALM_FIELDS.oidc.find((f) => f.path === 'opkssh')?.kind).toBe('switch');
    expect(Object.entries(REALM_FIELDS).filter(([type, fields]) => type !== 'oidc' && fields.some((f) => f.path === 'opkssh'))).toEqual([]);
  });

  it('saves on and reads it back, as the sign-in config takes it', () => {
    const settings = { issuer: 'https://idp.example.com', clientId: 'hopper', opkssh: true };
    const saved = realmOf(draftOf({ name: 'corp', label: 'corp', type: 'oidc', secrets: [], settings }));
    expect(saved.opkssh).toBe(true);
    expect(loadSignInConfig({ version: 1, realms: [{ label: 'corp', ...saved }] }).realms[0]).toMatchObject({ opkssh: true });
  });
});
