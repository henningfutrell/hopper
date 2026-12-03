// The person mapped to a local OS user on a client target (issue #3149 part 8, design.md "The acting person on a
// machine"): the machine's HOPPER_CLIENT_ACTING_PERSON_MAP names which local user each person acts as, and a client
// takes only the calls of the people mapped to the user it runs as. Real keys and real signatures, as in acting-person.test.ts.
import { describe, expect, it } from 'vitest';
import { actingOnMachine, createActingPersonSigner } from '../../src/auth/acting-person.ts';
import { actingPersonSettingOf, createActingPersonGate, parseAllowRules, type ActingPerson, type PublicJwk } from '../../src/client/acting-person.ts';
import { localUserCheck, parseLocalUserMap } from '../../src/client/local-user.ts';
import { actingPersonSettings } from '../../src/client/main.ts';

const KEY = 'k'.repeat(43);
const T0 = Date.parse('2026-12-03T10:00:00Z');
const ada: ActingPerson = { iss: 'urn:hopper:instance:inst-1', sub: 'ada', email: 'ada@corp.example' };
const as = (sub: string, more: Partial<NonNullable<ActingPerson['act']>> = {}): ActingPerson => ({ ...ada, act: { sub, via: 'ui', ...more } });

describe('the local user map', () => {
  it('reads <rule>=<local user> entries, and refuses one it does not know', () => {
    expect(parseLocalUserMap(undefined)).toEqual([]);
    expect(parseLocalUserMap(' actor:alice@corp.example = alice , group:ops=ops, realm:corp-okta=corp, sub:ada=hopper ')).toEqual([
      { rule: { kind: 'actor', value: 'alice@corp.example' }, user: 'alice' },
      { rule: { kind: 'group', value: 'ops' }, user: 'ops' },
      { rule: { kind: 'realm', value: 'corp-okta' }, user: 'corp' },
      { rule: { kind: 'sub', value: 'ada' }, user: 'hopper' },
    ]);
    expect(() => parseLocalUserMap('actor:alice@corp.example')).toThrow(/HOPPER_CLIENT_ACTING_PERSON_MAP: "actor:alice@corp.example" is not an entry: write <rule>=<local user>/);
    expect(() => parseLocalUserMap('actor:alice@corp.example=../root')).toThrow(/is not a local user name/);
    expect(() => parseLocalUserMap('nobody=alice')).toThrow(/HOPPER_CLIENT_ACTING_PERSON_MAP: "nobody" is not a rule/);
  });

  it('maps an actor by the actor entries only, a job\'s own call by the user entries only, the first entry that matches', () => {
    const map = parseLocalUserMap('actor:alice@corp.example=alice, group:ops=ops, actor:*@corp.example=dev, sub:ada=hopper');
    expect(localUserCheck(map, 'alice', as('alice@corp.example', { groups: ['ops'] }))).toEqual({ ok: true, user: 'alice' });
    expect(localUserCheck(map, 'ops', as('bob@corp.example', { groups: ['OPS'] }))).toEqual({ ok: true, user: 'ops' });
    expect(localUserCheck(map, 'dev', as('carol@corp.example'))).toEqual({ ok: true, user: 'dev' });
    expect(localUserCheck(map, 'hopper', ada)).toEqual({ ok: true, user: 'hopper' });
    // Another local user than the one this client runs as: refused, so one client per local user takes only its people.
    expect(localUserCheck(map, 'dev', as('alice@corp.example'))).toEqual({ ok: false, why: 'alice@corp.example acts as the local user alice, and this client runs as dev (HOPPER_CLIENT_ACTING_PERSON_MAP)' });
    expect(localUserCheck(map, 'dev', as('eve@evil.example'))).toEqual({ ok: false, why: 'eve@evil.example maps to no local user on this machine (HOPPER_CLIENT_ACTING_PERSON_MAP)' });
    expect(localUserCheck(map, 'dev', { ...ada, sub: 'bob' })).toEqual({ ok: false, why: 'ada@corp.example maps to no local user on this machine (HOPPER_CLIENT_ACTING_PERSON_MAP)' });
  });

  it('with no entry for a kind of call, maps none of those calls and lets them through', () => {
    expect(localUserCheck(parseLocalUserMap('actor:*@corp.example=dev'), 'dev', ada)).toEqual({ ok: true });
    expect(localUserCheck(parseLocalUserMap('sub:ada=hopper'), 'hopper', as('alice@corp.example'))).toEqual({ ok: true });
    expect(localUserCheck([], 'hopper', as('alice@corp.example'))).toEqual({ ok: true });
  });

  it('is read from the machine\'s environment beside its other acting person settings', () => {
    expect(actingPersonSettings({ HOPPER_CLIENT_ACTING_PERSON: 'required', HOPPER_CLIENT_ACTING_PERSON_MAP: 'group:ops=ops' }).localUsers).toEqual([{ rule: { kind: 'group', value: 'ops' }, user: 'ops' }]);
    expect(actingPersonSettings({}).localUsers).toEqual([]);
  });

  it('a client says how many entries it has, never the entries', () => {
    expect(actingPersonSettingOf({ mode: 'required', rules: 1, localUsers: 3 })).toEqual({ mode: 'required', rules: 1, localUsers: 3 });
    expect(actingPersonSettingOf({ mode: 'required', rules: 1, localUsers: 0 })).toEqual({ mode: 'required', rules: 1 });
    expect(actingPersonSettingOf({ mode: 'required', rules: 1, localUsers: 'alice' })).toEqual({ mode: 'required', rules: 1 });
  });
});

describe('the gate with a local user map', () => {
  async function gate(mode: 'log' | 'required', map: string, runsAs: string) {
    const kept = new Map<string, string>();
    const s = createActingPersonSigner({
      secrets: { open: (n) => kept.get(n), keep: (n, v) => { kept.set(n, v); return { ok: true as const }; } },
      instanceId: () => 'inst-1', clock: { now: () => new Date(T0) }, logger: { warn: () => undefined },
    });
    const lines: string[] = [];
    const entries = parseLocalUserMap(map);
    const g = createActingPersonGate({ mode, allow: parseAllowRules(''), machineKey: KEY, readKeys: async () => (await s.jwks()).keys as PublicJwk[], localUser: (p) => localUserCheck(entries, runsAs, p), log: (l) => lines.push(l), now: () => T0 });
    const body = async () => JSON.stringify({ args: ['pane', 'list'], timeoutMs: 1000, actingPerson: await s.token(KEY, { user: 'ada', name: 'Ada', email: 'ada@corp.example' }) });
    const by = (person: string) => actingOnMachine({ person, via: 'ui' }, () => body());
    return { g, lines, by, body };
  }

  it('required: runs a person mapped to the user it runs as and logs that user; refuses a person mapped elsewhere or to none', async () => {
    const { g, lines, by, body } = await gate('required', 'actor:alice@corp.example=alice, actor:*@corp.example=dev', 'dev');
    expect(await g('/herdr', await by('bob@corp.example'))).toBeUndefined();
    expect(lines.at(-1)).toMatch(/^hopper-client: acting person bob@corp\.example via ui, local user dev, for ada <ada@corp\.example> \(Ada\) on \/herdr, issuer urn:hopper:instance:inst-1, token [0-9a-f-]{36}$/);
    expect(await g('/herdr', await by('alice@corp.example'))).toBe('refused: alice@corp.example acts as the local user alice, and this client runs as dev (HOPPER_CLIENT_ACTING_PERSON_MAP)');
    expect(await g('/herdr', await by('eve@evil.example'))).toBe('refused: eve@evil.example maps to no local user on this machine (HOPPER_CLIENT_ACTING_PERSON_MAP)');
    // A job's own call names no actor, and the map has no user entry: it runs.
    expect(await g('/herdr', await body())).toBeUndefined();
  });

  it('log: refuses nothing, and says what it would refuse', async () => {
    const { g, lines, by } = await gate('log', 'actor:alice@corp.example=alice', 'dev');
    expect(await g('/herdr', await by('alice@corp.example'))).toBeUndefined();
    expect(lines.at(-1)).toBe('hopper-client: would refuse /herdr: alice@corp.example acts as the local user alice, and this client runs as dev (HOPPER_CLIENT_ACTING_PERSON_MAP)');
  });
});
