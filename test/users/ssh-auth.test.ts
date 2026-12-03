// A user's ssh connections carry the acting person (issue #3149 part 5): a connection made inside `actingOnMachine` — a
// terminal read or input — gets a certificate naming that person; a job's own connection one naming the user only.
import { describe, expect, it } from 'vitest';
import { actingOnMachine } from '../../src/auth/acting-person.ts';
import type { SshCertificateSubject } from '../../src/executors/ssh-certificate.ts';
import { userSshAuth } from '../../src/users/ssh-auth.ts';

describe('a user\'s ssh auth', () => {
  const setUp = () => {
    const asked: { principal: string; who: SshCertificateSubject }[] = [];
    const auth = userSshAuth({
      base: () => ({ knownHostsFile: '/kh' }), user: 'ada',
      certificates: { certificate: (principal, who) => { asked.push({ principal, who }); return { identityFile: '/k', certificateFile: '/k-cert.pub', tag: 't' }; } },
    });
    return { auth, asked };
  };

  it('a job\'s own connection: a certificate for the user only', () => {
    const { auth, asked } = setUp();
    expect(auth().certificate!('hopper')).toEqual({ identityFile: '/k', certificateFile: '/k-cert.pub', tag: 't' });
    expect(asked).toEqual([{ principal: 'hopper', who: { user: 'ada' } }]);
  });

  it('a person\'s call: a certificate naming them, how they act and their realm, read when the connection is made', async () => {
    const { auth, asked } = setUp();
    const a = auth();
    await actingOnMachine({ person: 'grace@corp.example', via: 'ui', realm: 'corp-okta', groups: ['ops'] }, async () => { a.certificate!('hopper'); });
    expect(asked).toEqual([{ principal: 'hopper', who: { user: 'ada', actor: { person: 'grace@corp.example', via: 'ui', realm: 'corp-okta' } } }]);
  });

  it('no certificates: the base auth unchanged', () => {
    expect(userSshAuth({ base: () => ({ knownHostsFile: '/kh' }), user: 'ada' })()).toEqual({ knownHostsFile: '/kh' });
  });
});
