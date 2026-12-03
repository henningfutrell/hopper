// The acting person token (issue #3149, design.md "The acting person on a machine"): the hopper signs it (jose,
// src/auth/acting-person.ts); the client checks it with node:crypto alone (src/client/acting-person.ts). Real keys and
// real signatures on both ends; the vault is a map at its seam.
import { describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { SignJWT } from 'jose';
import { ACTING_PERSON_KEY, actingOnMachine, createActingPersonSigner, machineActor } from '../../src/auth/acting-person.ts';
import { ACTOR_GROUPS_MAX_CHARS, actingPersonAudience, actingPersonSettingOf, allowed, checkActingPersonToken, createActingPersonGate, modeOf, parseAllowRules, type PublicJwk } from '../../src/client/acting-person.ts';
import { createKeyOf } from '../../src/client/once.ts';

const KEY = 'k'.repeat(43);
const OTHER = 'o'.repeat(43);
const T0 = Date.parse('2026-12-03T10:00:00Z');

function vault(o: { keepFails?: boolean } = {}) {
  const kept = new Map<string, string>();
  const keeps: { name: string; how: unknown }[] = [];
  return {
    kept, keeps,
    open: (name: string) => kept.get(name),
    keep: (name: string, value: string, _by: string, how?: unknown) => {
      if (o.keepFails) return { ok: false as const, code: 'unavailable' as const, error: 'no master key' };
      kept.set(name, value); keeps.push({ name, how }); return { ok: true as const };
    },
  };
}

function signer(at = { ms: T0 }, secrets = vault()) {
  const warned: string[] = [];
  const s = createActingPersonSigner({ secrets, instanceId: () => 'inst-1', clock: { now: () => new Date(at.ms) }, logger: { warn: (l) => warned.push(l) } });
  return { s, secrets, warned, at };
}

const person = { user: 'ada', name: 'Ada', email: 'ada@corp.example' };

describe('the acting person token', () => {
  it('is signed by a key the hopper makes once and keeps; the client checks it against the keys published', async () => {
    const { s, secrets } = signer();
    expect((await s.jwks()).keys).toEqual([]);
    const token = await s.token(KEY, person);
    const again = await s.token(KEY, person);
    expect(secrets.keeps).toEqual([{ name: ACTING_PERSON_KEY, how: { rotated: true, noLast4: true } }]);
    const { keys } = await s.jwks();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA', use: 'sig' });
    expect(keys[0]).not.toHaveProperty('d');
    const c = checkActingPersonToken(token, keys, actingPersonAudience(KEY), T0);
    expect(c).toEqual({ ok: true, person: { iss: 'urn:hopper:instance:inst-1', sub: 'ada', name: 'Ada', email: 'ada@corp.example', jti: expect.any(String) } });
    expect(checkActingPersonToken(again, keys, actingPersonAudience(KEY), T0).ok).toBe(true);
  });

  it('names the person who attached a terminal as its actor (act, RFC 8693), only inside their call (issue #3149 part 2)', async () => {
    const { s } = signer();
    const alice = { person: 'alice@corp.example', via: 'ui' as const };
    const [inside, outside] = await Promise.all([actingOnMachine(alice, async () => { await Promise.resolve(); return s.token(KEY, person); }), s.token(KEY, person)]);
    expect(machineActor()).toBeUndefined();
    const { keys } = await s.jwks();
    expect(checkActingPersonToken(inside, keys, actingPersonAudience(KEY), T0)).toEqual({ ok: true, person: {
      iss: 'urn:hopper:instance:inst-1', sub: 'ada', name: 'Ada', email: 'ada@corp.example', jti: expect.any(String), act: { sub: 'alice@corp.example', via: 'ui' },
    } });
    expect(checkActingPersonToken(outside, keys, actingPersonAudience(KEY), T0)).toMatchObject({ ok: true, person: { sub: 'ada' } });
    expect((checkActingPersonToken(outside, keys, actingPersonAudience(KEY), T0) as { person: object }).person).not.toHaveProperty('act');
  });

  it('a hopper started again signs with the key it kept', async () => {
    const first = signer();
    const token = await first.s.token(KEY, person);
    const second = signer({ ms: T0 }, first.secrets);
    expect(checkActingPersonToken(token, (await second.s.jwks()).keys, actingPersonAudience(KEY), T0).ok).toBe(true);
  });

  it('two first calls at once make one key', async () => {
    const { s, secrets } = signer();
    const [a, b] = await Promise.all([s.token(KEY, person), s.token(KEY, person)]);
    expect(secrets.keeps).toHaveLength(1);
    const { keys } = await s.jwks();
    for (const t of [a, b]) expect(checkActingPersonToken(t, keys, actingPersonAudience(KEY), T0).ok).toBe(true);
  });

  it('with no master key no key is kept and no token is signed, and the hopper says why once', async () => {
    const { s, warned } = signer({ ms: T0 }, vault({ keepFails: true }));
    expect(await s.token(KEY, person)).toBeUndefined();
    expect(await s.token(KEY, person)).toBeUndefined();
    expect(warned).toEqual(['hopper: no acting person token is signed: acting-person.key cannot be kept: no master key']);
  });

  it('is refused for another machine, after it expired, by a key not published, and with another algorithm', async () => {
    const { s, at } = signer();
    const token = (await s.token(KEY, person))!;
    const { keys } = await s.jwks();
    expect(checkActingPersonToken(token, keys, actingPersonAudience(OTHER), T0)).toMatchObject({ ok: false, why: 'the acting person token is for another machine (aud)' });
    expect(checkActingPersonToken(token, keys, actingPersonAudience(KEY), T0 + 91_000)).toMatchObject({ ok: false, why: 'the acting person token has expired' });
    expect(checkActingPersonToken(token, [], actingPersonAudience(KEY), T0)).toMatchObject({ ok: false, unknownKey: true });
    // Another Ed25519 key published under the same id: the signature is not the hopper's.
    const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' });
    expect(checkActingPersonToken(token, [{ ...keys[0]!, x: String(other.x) }], actingPersonAudience(KEY), T0)).toMatchObject({ ok: false, why: 'the acting person token\'s signature is not the hopper\'s' });
    // alg none, or HS256 with the public key as its secret: never taken.
    const [, p] = token.split('.');
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', kid: keys[0]!.kid })).toString('base64url')}.${p}.`;
    expect(checkActingPersonToken(none, keys, actingPersonAudience(KEY), T0).ok).toBe(false);
    const hs = await new SignJWT({}).setProtectedHeader({ alg: 'HS256', kid: keys[0]!.kid! }).setIssuer('urn:hopper:instance:x').setAudience(actingPersonAudience(KEY)).setSubject('eve').setExpirationTime(T0 / 1000 + 60).sign(Buffer.from(keys[0]!.x!));
    expect(checkActingPersonToken(hs, keys, actingPersonAudience(KEY), T0)).toMatchObject({ ok: false, why: 'the acting person token is signed with "HS256", not EdDSA' });
    expect(checkActingPersonToken('not a token', keys, actingPersonAudience(KEY), T0).ok).toBe(false);
    at.ms = T0;
  });
});

describe('the machine\'s settings', () => {
  it('reads the mode and the allow rules, and refuses a word it does not know', () => {
    expect(modeOf(undefined)).toBe('off');
    expect(modeOf('required')).toBe('required');
    expect(() => modeOf('on')).toThrow(/off, log, required/);
    const rules = parseAllowRules('email:Ada@Corp.example, email:*@ops.example,sub:bob');
    expect(rules).toEqual([{ kind: 'email', value: 'ada@corp.example' }, { kind: 'email-domain', value: 'ops.example' }, { kind: 'sub', value: 'bob' }]);
    expect(() => parseAllowRules('team:ops')).toThrow(/is not a rule/);
    const p = (sub: string, email?: string) => ({ iss: 'urn:hopper:instance:i', sub, ...(email ? { email } : {}) });
    expect(allowed([], p('x'))).toBe(true);
    expect(allowed(rules, p('x', 'ada@corp.example'))).toBe(true);
    expect(allowed(rules, p('x', 'eve@ops.example'))).toBe(true);
    expect(allowed(rules, p('bob'))).toBe(true);
    expect(allowed(rules, p('x', 'eve@evil.example'))).toBe(false);
    expect(allowed(rules, p('x', 'eve@notops.example'))).toBe(false);
  });

  it('actor rules judge the person who attached, and only a call that names one (issue #3149 part 2)', () => {
    const rules = parseAllowRules('sub:ada, actor:Alice@Corp.example, actor:*@ops.example');
    expect(rules).toEqual([{ kind: 'sub', value: 'ada' }, { kind: 'actor', value: 'alice@corp.example' }, { kind: 'actor-domain', value: 'ops.example' }]);
    expect(() => parseAllowRules('actor:')).toThrow(/is not a rule/);
    const p = (sub: string, act?: string) => ({ iss: 'urn:hopper:instance:i', sub, ...(act ? { act: { sub: act, via: 'ui' } } : {}) });
    // A job's own call names no actor: the user rules alone judge it.
    expect(allowed(rules, p('ada'))).toBe(true);
    expect(allowed(rules, p('bob'))).toBe(false);
    expect(allowed(rules, p('ada', 'alice@corp.example'))).toBe(true);
    expect(allowed(rules, p('ada', 'eve@ops.example'))).toBe(true);
    expect(allowed(rules, p('ada', 'eve@evil.example'))).toBe(false);
    // The user rules still judge a call with an actor.
    expect(allowed(rules, p('bob', 'alice@corp.example'))).toBe(false);
    // Actor rules alone: every user, only these actors.
    const only = parseAllowRules('actor:alice@corp.example');
    expect(allowed(only, p('bob'))).toBe(true);
    expect(allowed(only, p('bob', 'eve@corp.example'))).toBe(false);
  });
});

describe('the actor\'s realm and groups (issue #3149 part 3)', () => {
  it('are in the actor claim; the client reads them', async () => {
    const { s } = signer();
    const alice = { person: 'alice@corp.example', via: 'ui' as const, realm: 'okta', groups: ['ops', 'dev'] };
    const token = await actingOnMachine(alice, () => s.token(KEY, person));
    const { keys } = await s.jwks();
    expect(checkActingPersonToken(token, keys, actingPersonAudience(KEY), T0)).toMatchObject({ ok: true, person: {
      sub: 'ada', act: { sub: 'alice@corp.example', via: 'ui', realm: 'okta', groups: ['ops', 'dev'] },
    } });
  });

  it('keep the groups in their order up to ACTOR_GROUPS_MAX_CHARS, and the token stays one the client takes', async () => {
    const { s } = signer();
    const groups = Array.from({ length: 400 }, (_, i) => `cn=group-${i},ou=groups,dc=corp,dc=example`);
    const token = await actingOnMachine({ person: 'alice@corp.example', via: 'ui', realm: 'ldap', groups }, () => s.token(KEY, person));
    const { keys } = await s.jwks();
    const c = checkActingPersonToken(token, keys, actingPersonAudience(KEY), T0);
    if (!c.ok) throw new Error(c.why);
    const kept = c.person.act!.groups!;
    expect(kept.length).toBeGreaterThan(10);
    expect(kept).toEqual(groups.slice(0, kept.length));
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(ACTOR_GROUPS_MAX_CHARS);
  });

  it('group and realm rules judge the actor; realm rules must also pass beside the other actor rules', () => {
    const rules = parseAllowRules('group:Ops, actor:*@corp.example, realm:okta');
    expect(rules).toEqual([{ kind: 'group', value: 'ops' }, { kind: 'actor-domain', value: 'corp.example' }, { kind: 'realm', value: 'okta' }]);
    expect(() => parseAllowRules('group:')).toThrow(/group:<name>/);
    expect(() => parseAllowRules('realm:')).toThrow(/realm:<name>/);
    const p = (act?: { sub: string; realm?: string; groups?: string[] }) => ({ iss: 'urn:hopper:instance:i', sub: 'ada', ...(act ? { act: { via: 'ui', ...act } } : {}) });
    // A job's own call names no actor: no actor rule judges it.
    expect(allowed(rules, p())).toBe(true);
    expect(allowed(rules, p({ sub: 'bob@else.example', realm: 'okta', groups: ['OPS'] }))).toBe(true);
    expect(allowed(rules, p({ sub: 'alice@corp.example', realm: 'okta', groups: [] }))).toBe(true);
    expect(allowed(rules, p({ sub: 'bob@else.example', realm: 'okta', groups: ['dev'] }))).toBe(false);
    // The right group or domain from another realm is refused.
    expect(allowed(rules, p({ sub: 'alice@corp.example', realm: 'github', groups: ['ops'] }))).toBe(false);
    expect(allowed(rules, p({ sub: 'alice@corp.example' }))).toBe(false);
    // Realm rules alone: every actor of that realm.
    expect(allowed(parseAllowRules('realm:okta'), p({ sub: 'x', realm: 'okta' }))).toBe(true);
    expect(allowed(parseAllowRules('realm:okta'), p({ sub: 'x', realm: 'local' }))).toBe(false);
  });

  it('the gate refuses an actor of a group it does not allow, and logs the actor\'s realm', async () => {
    const { s } = signer();
    const lines: string[] = [];
    const g = createActingPersonGate({ mode: 'required', allow: parseAllowRules('group:ops'), machineKey: KEY, readKeys: async () => (await s.jwks()).keys as PublicJwk[], log: (l) => lines.push(l), now: () => T0 });
    const as = async (groups: string[]) => JSON.stringify({ args: ['pane', 'list'], actingPerson: await actingOnMachine({ person: 'alice@corp.example', via: 'ui', realm: 'okta', groups }, () => s.token(KEY, person)) });
    expect(await g('/herdr', await as(['ops']))).toBeUndefined();
    expect(lines.at(-1)).toMatch(/^hopper-client: acting person alice@corp\.example via ui, realm okta, for ada <ada@corp\.example> \(Ada\) on \/herdr, /);
    expect(await g('/herdr', await as(['dev']))).toBe('refused: alice@corp.example is not allowed on this machine (HOPPER_CLIENT_ACTING_PERSON_ALLOW)');
  });
});

describe('the machine\'s gate', () => {
  async function gate(mode: 'log' | 'required', allow = '') {
    const { s } = signer();
    const lines: string[] = [];
    let reads = 0;
    const g = createActingPersonGate({ mode, allow: parseAllowRules(allow), machineKey: KEY, readKeys: async () => { reads++; return (await s.jwks()).keys as PublicJwk[]; }, log: (l) => lines.push(l), now: () => T0 });
    const body = async (p = person) => JSON.stringify({ args: ['pane', 'list'], timeoutMs: 1000, actingPerson: await s.token(KEY, p) });
    return { g, lines, body, reads: () => reads };
  }

  it('required: refuses a call with no token, or one not allowed; lets a valid one through and logs who acted once', async () => {
    const { g, lines, body, reads } = await gate('required', 'email:*@corp.example');
    expect(await g('/herdr', JSON.stringify({ args: ['pane', 'list'] }))).toMatch(/^refused: no acting person token: this machine requires one/);
    expect(await g('/herdr', await body())).toBeUndefined();
    expect(await g('/herdr', await body())).toBeUndefined();
    expect(await g('/herdr', await body({ ...person, email: 'eve@evil.example' }))).toBe('refused: eve@evil.example is not allowed on this machine (HOPPER_CLIENT_ACTING_PERSON_ALLOW)');
    // The keys are read once, then used for five minutes.
    expect(reads()).toBe(1);
    const acted = lines.filter((l) => l.includes('acting person ada'));
    expect(acted).toHaveLength(1);
    expect(acted[0]).toMatch(/^hopper-client: acting person ada <ada@corp\.example> \(Ada\) on \/herdr, issuer urn:hopper:instance:inst-1, token [0-9a-f-]{36}$/);
    expect(lines.filter((l) => l.startsWith('hopper-client: refused'))).toHaveLength(2);
    // A call that carries no token by design is not gated.
    expect(await g('/release', '{}')).toBeUndefined();
  });

  it('logs the person who attached a terminal, and refuses one the actor rules do not allow (issue #3149 part 2)', async () => {
    const { g, lines, body } = await gate('required', 'actor:*@corp.example');
    const as = (who: string) => actingOnMachine({ person: who, via: 'ui' }, () => body());
    expect(await g('/herdr', await as('alice@corp.example'))).toBeUndefined();
    expect(lines.at(-1)).toMatch(/^hopper-client: acting person alice@corp\.example via ui, for ada <ada@corp\.example> \(Ada\) on \/herdr, issuer urn:hopper:instance:inst-1, token [0-9a-f-]{36}$/);
    expect(await g('/herdr', await as('eve@evil.example'))).toBe('refused: eve@evil.example is not allowed on this machine (HOPPER_CLIENT_ACTING_PERSON_ALLOW)');
    expect(await g('/herdr', await body())).toBeUndefined();
  });

  it('log: lets every call through, and says what it would refuse', async () => {
    const { g, lines } = await gate('log');
    expect(await g('/turn', JSON.stringify({ script: 'true', timeoutMs: 1000 }))).toBeUndefined();
    expect(lines).toEqual(['hopper-client: would refuse /turn: no acting person token: this machine asks for one (HOPPER_CLIENT_ACTING_PERSON=log)']);
  });
});

describe('a create sent again with a new token', () => {
  it('is the same create', () => {
    const call = { args: ['tab', 'create', '--workspace', 'w', '--label', 'jh-a'], timeoutMs: 1000 };
    expect(createKeyOf('/herdr', JSON.stringify({ ...call, actingPerson: 'a.b.c' }))).toBe(createKeyOf('/herdr', JSON.stringify({ ...call, actingPerson: 'd.e.f' })));
    expect(createKeyOf('/herdr', JSON.stringify({ ...call, actingPerson: 'a.b.c' }))).toBe(createKeyOf('/herdr', JSON.stringify(call)));
  });
});

describe('the acting person setting a client says (issue #3149 part 4)', () => {
  it('takes a known mode and a count of allow rules; anything else is no setting', () => {
    expect(actingPersonSettingOf({ mode: 'required', rules: 2 })).toEqual({ mode: 'required', rules: 2 });
    expect(actingPersonSettingOf({ mode: 'off', rules: 0 })).toEqual({ mode: 'off', rules: 0 });
    // A client older than this says none.
    expect(actingPersonSettingOf(undefined)).toBeUndefined();
    expect(actingPersonSettingOf({ mode: 'strict', rules: 1 })).toBeUndefined();
    expect(actingPersonSettingOf({ mode: 'log', rules: -1 })).toBeUndefined();
    expect(actingPersonSettingOf({ mode: 'log', rules: 1.5 })).toBeUndefined();
    expect(actingPersonSettingOf({ mode: 'log', rules: 100_000 })).toBeUndefined();
    expect(actingPersonSettingOf({ mode: 'log' })).toBeUndefined();
    // Only the two fields: nothing else the client said is kept.
    expect(actingPersonSettingOf({ mode: 'log', rules: 1, allow: ['email:ada@corp.example'] })).toEqual({ mode: 'log', rules: 1 });
  });
});
