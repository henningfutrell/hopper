// How one user's ssh connections prove themselves (design.md "Target authentication"), with the acting person (issue
// #3149 part 5, "The acting person on a machine"): each connection asks for an acting person ssh certificate for its
// login user, naming the user and — when the connection is made inside `actingOnMachine`, a person's terminal read or
// input — that person, how they act and their realm. A job's own connections name the user only.
import { machineActor } from '../auth/acting-person.ts';
import type { SshAuth } from '../executors/ssh.ts';
import type { SshCertificate, SshCertificateSubject } from '../executors/ssh-certificate.ts';

export function userSshAuth(o: {
  base: () => SshAuth;
  user: string;
  certificates?: { certificate(principal: string, who: SshCertificateSubject): SshCertificate | undefined };
}): () => SshAuth {
  const certs = o.certificates;
  if (!certs) return o.base;
  return () => ({
    ...o.base(),
    certificate: (principal) => {
      const a = machineActor();
      return certs.certificate(principal, { user: o.user, ...(a ? { actor: { person: a.person, via: a.via, ...(a.realm ? { realm: a.realm } : {}) } } : {}) });
    },
  });
}
