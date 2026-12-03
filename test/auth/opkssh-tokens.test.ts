// A user's PK tokens for OpenPubkey ssh (issue #3149 part 9): kept at sign-in as a system secret of the user's vault,
// named by the realm and a hash of the person, opened once and held after. The vault's system scope is a map at its seam.
import { describe, expect, it } from 'vitest';
import { createOpksshTokens, opksshSecret } from '../../src/auth/opkssh-tokens.ts';
import { systemSecretKind } from '../../src/domain/vault.ts';

function setUp(o: { keepFails?: boolean; openThrows?: boolean } = {}) {
  const kept = new Map<string, string>();
  const keeps: { name: string; by: string; how: unknown }[] = [];
  let opens = 0;
  const warned: string[] = [];
  const tokens = createOpksshTokens({
    secrets: {
      open: (n) => { opens += 1; if (o.openThrows) throw new Error('sealed under another key'); return kept.get(n); },
      keep: (n, v, by, how) => { if (o.keepFails) return { ok: false, code: 'unavailable', error: 'no master key' }; kept.set(n, v); keeps.push({ name: n, by, how }); return { ok: true }; },
    },
    logger: { warn: (l) => warned.push(l) },
  });
  return { tokens, kept, keeps, warned, opens: () => opens };
}

const token = { privateKey: '-----BEGIN PRIVATE KEY-----\nk\n-----END PRIVATE KEY-----\n', pkToken: 'p:h:s:c:x' };

describe('the PK tokens of a user', () => {
  it('keeps one per realm and person, named by a hash of the person, with no last 4', () => {
    const { tokens, kept, keeps } = setUp();
    tokens.keep('corp', 'grace@corp.example', token);
    const name = opksshSecret('corp', 'grace@corp.example');
    expect(name).toMatch(/^opkssh\.corp\.[0-9a-f]{32}$/);
    expect(name).not.toContain('grace');
    expect(systemSecretKind(name)).toBe('opkssh');
    expect(JSON.parse(kept.get(name)!)).toEqual(token);
    expect(keeps).toEqual([{ name, by: 'hopper (sign-in OpenPubkey ssh)', how: { rotated: true, noLast4: true } }]);
  });

  it('answers it, opened once; a new sign-in takes its place', () => {
    const { tokens, opens } = setUp();
    expect(tokens.token('corp', 'grace@corp.example')).toBeUndefined();
    tokens.keep('corp', 'grace@corp.example', token);
    expect(tokens.token('corp', 'grace@corp.example')).toEqual(token);
    expect(tokens.token('corp', 'grace@corp.example')).toEqual(token);
    expect(opens()).toBe(2);
    const next = { ...token, pkToken: 'p2:h:s:c:x' };
    tokens.keep('corp', 'grace@corp.example', next);
    expect(tokens.token('corp', 'grace@corp.example')).toEqual(next);
    expect(tokens.token('corp', 'linus@corp.example')).toBeUndefined();
    expect(tokens.token('other', 'grace@corp.example')).toBeUndefined();
  });

  it('none when it cannot be kept or opened, said once, never with the token', () => {
    const k = setUp({ keepFails: true });
    k.tokens.keep('corp', 'grace@corp.example', token);
    expect(k.warned).toEqual(['hopper: no OpenPubkey ssh certificate for a call through realm corp: the PK token cannot be kept: no master key']);
    const o = setUp({ openThrows: true });
    expect(o.tokens.token('corp', 'grace@corp.example')).toBeUndefined();
    expect(o.tokens.token('corp', 'grace@corp.example')).toBeUndefined();
    expect(o.warned).toEqual(['hopper: no OpenPubkey ssh certificate for a call through realm corp: its PK token cannot be opened: sealed under another key']);
  });
});
