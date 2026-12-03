// A user's ssh connections carry the acting person (issue #3149 part 5): a connection made inside `actingOnMachine` — a
// terminal read or input — gets a certificate naming that person; a job's own connection one naming the user only. A
// person with a PK token of their realm (part 9) also gets their OpenPubkey ssh certificate, offered first.
import { describe, expect, it } from 'vitest';
import { actingOnMachine } from '../../src/auth/acting-person.ts';
import type { OpksshToken } from '../../src/auth/opkssh.ts';
import type { SshCertificateSubject } from '../../src/executors/ssh-certificate.ts';
import { userSshAuth } from '../../src/users/ssh-auth.ts';

const CA = { identityFile: '/k', certificateFile: '/k-cert.pub', tag: 't' };
const OPK = { identityFile: '/o', certificateFile: '/o-cert.pub', tag: 'o' };
const TOKEN: OpksshToken = { privateKey: 'key', pkToken: 'p:h:s:c:x' };
const grace = { person: 'grace@corp.example', via: 'ui' as const, realm: 'corp-okta', groups: ['ops'] };

describe('a user\'s ssh auth', () => {
  const setUp = (o: { opkssh?: boolean } = {}) => {
    const asked: { principal: string; who: SshCertificateSubject }[] = [];
    const opk: { principal: string; who: SshCertificateSubject; token: OpksshToken }[] = [];
    const tokensAsked: string[] = [];
    const auth = userSshAuth({
      base: () => ({ knownHostsFile: '/kh' }), user: 'ada',
      certificates: { certificate: (principal, who) => { asked.push({ principal, who }); return CA; } },
      ...(o.opkssh ? {
        opkssh: {
          tokens: { token: (realm: string, person: string) => { tokensAsked.push(`${realm} ${person}`); return person === grace.person ? TOKEN : undefined; } },
          certificates: { certificate: (principal: string, who: SshCertificateSubject, token: OpksshToken) => { opk.push({ principal, who, token }); return OPK; } },
        },
      } : {}),
    });
    return { auth, asked, opk, tokensAsked };
  };

  it('a job\'s own connection: a certificate for the user only', () => {
    const { auth, asked } = setUp();
    expect(auth().certificates!('hopper')).toEqual([CA]);
    expect(asked).toEqual([{ principal: 'hopper', who: { user: 'ada' } }]);
  });

  it('a person\'s call: a certificate naming them, how they act and their realm, read when the connection is made', async () => {
    const { auth, asked } = setUp();
    const a = auth();
    await actingOnMachine(grace, async () => { a.certificates!('hopper'); });
    expect(asked).toEqual([{ principal: 'hopper', who: { user: 'ada', actor: { person: 'grace@corp.example', via: 'ui', realm: 'corp-okta' } } }]);
  });

  it('a person with a PK token of their realm: their OpenPubkey ssh certificate first, then the acting person one', async () => {
    const { auth, opk, tokensAsked } = setUp({ opkssh: true });
    const a = auth();
    let got: unknown;
    await actingOnMachine(grace, async () => { got = a.certificates!('hopper'); });
    expect(got).toEqual([OPK, CA]);
    expect(tokensAsked).toEqual(['corp-okta grace@corp.example']);
    expect(opk).toEqual([{ principal: 'hopper', who: { user: 'ada', actor: { person: 'grace@corp.example', via: 'ui', realm: 'corp-okta' } }, token: TOKEN }]);
  });

  it('no OpenPubkey ssh certificate for a job\'s own call, a person with no realm or a person with no PK token', async () => {
    const { auth, opk, tokensAsked } = setUp({ opkssh: true });
    const a = auth();
    expect(a.certificates!('hopper')).toEqual([CA]);
    let noRealm: unknown, noToken: unknown;
    await actingOnMachine({ person: 'grace@corp.example', via: 'ui' }, async () => { noRealm = a.certificates!('hopper'); });
    await actingOnMachine({ ...grace, person: 'linus@corp.example' }, async () => { noToken = a.certificates!('hopper'); });
    expect(noRealm).toEqual([CA]);
    expect(noToken).toEqual([CA]);
    expect(tokensAsked).toEqual(['corp-okta linus@corp.example']);
    expect(opk).toEqual([]);
  });

  it('no certificates: the base auth unchanged', () => {
    expect(userSshAuth({ base: () => ({ knownHostsFile: '/kh' }), user: 'ada' })()).toEqual({ knownHostsFile: '/kh' });
  });
});
