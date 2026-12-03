// How one user's ssh connections prove themselves (design.md "Target authentication"), with the acting person (issue
// #3149 part 5, "The acting person on a machine"): each connection asks for an acting person ssh certificate for its
// login user, naming the user and — when the connection is made inside `actingOnMachine`, a person's terminal read or
// input — that person, how they act and their realm. A job's own connections name the user only. A person who signed in
// through a realm with OpenPubkey ssh on (part 9) also has their OpenPubkey ssh certificate, offered first.
import { machineActor } from '../auth/acting-person.ts';
import type { OpksshToken } from '../auth/opkssh.ts';
import type { SshAuth } from '../executors/ssh.ts';
import type { SshCertificate, SshCertificateSubject } from '../executors/ssh-certificate.ts';

export function userSshAuth(o: {
  base: () => SshAuth;
  user: string;
  certificates?: { certificate(principal: string, who: SshCertificateSubject): SshCertificate | undefined };
  opkssh?: {
    tokens: { token(realm: string, person: string): OpksshToken | undefined };
    certificates: { certificate(principal: string, who: SshCertificateSubject, token: OpksshToken): SshCertificate | undefined };
  };
}): () => SshAuth {
  const { certificates: certs, opkssh } = o;
  if (!certs && !opkssh) return o.base;
  return () => ({
    ...o.base(),
    certificates: (principal) => {
      const a = machineActor();
      const who: SshCertificateSubject = { user: o.user, ...(a ? { actor: { person: a.person, via: a.via, ...(a.realm ? { realm: a.realm } : {}) } } : {}) };
      const token = a?.realm ? opkssh?.tokens.token(a.realm, a.person) : undefined;
      const opk = token ? opkssh!.certificates.certificate(principal, who, token) : undefined;
      const ca = certs?.certificate(principal, who);
      return [...(opk ? [opk] : []), ...(ca ? [ca] : [])];
    },
  });
}
