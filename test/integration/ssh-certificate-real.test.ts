// Issue #3149 parts 5 and 9 against a real OpenSSH server (a throwaway alpine container): a machine whose authorized_keys
// trusts the hopper's acting person ssh CA (`cert-authority,restrict`, no root needed) lets in a certificate the hopper
// signs, and its sshd log names the person who acts (the certificate's key id). A certificate for another login user is
// refused. A machine that does not trust the CA still lets the hopper in with its own key. A person's OpenPubkey ssh
// certificate (part 9) gets in where the line opkssh prints names its key, and the CA's still gets in after it where
// only the CA is trusted (design.md "The acting person on a machine").
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCic, pkToken, type OpksshToken } from '../../src/auth/opkssh.ts';
import { createOpksshCertificates } from '../../src/executors/opkssh-certificate.ts';
import { createActingPersonSshCa, createSshCertificates, type SshCertificate } from '../../src/executors/ssh-certificate.ts';
import { sshArgv, type SshAuth } from '../../src/executors/ssh.ts';
import { waitFor } from '../support/wait.ts';

const CONTAINER = `jh-it-sshd-cert-${process.pid}`;
const ALIAS = `jh-real-sshd-cert-${process.pid}`;
const OTHER_ALIAS = `jh-real-sshd-cert-other-${process.pid}`;
const OPK_ALIAS = `jh-real-sshd-cert-opk-${process.pid}`;
let dir: string;
let knownHosts: string;
let certs: ReturnType<typeof createSshCertificates>;
let opkCerts: ReturnType<typeof createOpksshCertificates>;
let opkToken: OpksshToken;
const grace = { user: 'ada', actor: { person: 'grace@corp.example', via: 'ui', realm: 'corp' } };

/** A PK token whose ID token names a fresh key (part 9); its issuer's signature is opkssh's to check, not sshd's. */
function opksshTokenOf(): OpksshToken {
  const cic = createCic();
  const seg = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const idToken = `${seg({ alg: 'RS256', typ: 'JWT' })}.${seg({ iss: 'https://idp.corp.example', aud: 'hopper', sub: 's-1', email: 'grace@corp.example', nonce: cic.nonce })}.c2ln`;
  return { privateKey: cic.privateKey, pkToken: pkToken(idToken, cic) };
}

const keygen = (file: string): string => {
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', file]);
  return readFileSync(`${file}.pub`, 'utf8').trim();
};

function ssh(target: string, auth: SshAuth, command: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile('ssh', sshArgv({ target, auth: () => auth }, command), { encoding: 'utf8', timeout: 20000 }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? -1) : 0, stdout, stderr });
    });
  });
}

const serverLog = (): string => execFileSync('sh', ['-c', `docker logs ${CONTAINER} 2>&1`], { encoding: 'utf8' });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jh-sshd-cert-'));
  const ownKey = keygen(join(dir, 'own'));
  const ca = createActingPersonSshCa({
    secrets: (() => { const kept = new Map<string, string>(); return { open: (n: string) => kept.get(n), keep: (n: string, v: string) => { kept.set(n, v); return { ok: true as const }; } }; })(),
    dir: join(dir, 'ca'), instanceId: () => 'inst-1', logger: { warn: () => undefined },
  });
  certs = createSshCertificates({ ca, dir: join(dir, 'acting'), logger: { warn: () => undefined } });
  certs.certificate('hopper', { user: 'ada' }); // makes the CA
  opkCerts = createOpksshCertificates({ dir: join(dir, 'opkssh'), instanceId: () => 'inst-1', logger: { warn: () => undefined } });
  opkToken = opksshTokenOf();
  const opkKey = readFileSync(`${opkCerts.certificate('opk', grace, opkToken)!.identityFile}.pub`, 'utf8').trim();
  // `hopper` trusts the CA only; `other` trusts the hopper's own key only; `opk` the line opkssh's AuthorizedKeysCommand
  // prints for a certificate it verified (`cert-authority,principals="<principals>" <its signing key>`).
  const script = [
    'apk add --no-cache openssh >/dev/null',
    'ssh-keygen -A >/dev/null',
    // A locked account gets no ssh login: each has a password, which the hopper never sends.
    'for u in hopper other opk; do adduser -D -s /bin/sh $u && echo $u:secret | chpasswd && mkdir -p /home/$u/.ssh; done',
    'printf "cert-authority,restrict %s\\n" "$CA" > /home/hopper/.ssh/authorized_keys',
    'printf "restrict %s\\n" "$OWN" > /home/other/.ssh/authorized_keys',
    'printf "cert-authority,principals=\\"opk\\" %s\\n" "$OPK" > /home/opk/.ssh/authorized_keys',
    'for u in hopper other opk; do chown -R $u /home/$u/.ssh && chmod 700 /home/$u/.ssh && chmod 600 /home/$u/.ssh/authorized_keys; done',
    'exec /usr/sbin/sshd -D -e -o LogLevel=VERBOSE',
  ].join(' && ');
  execFileSync('docker', ['run', '-d', '--rm', '--name', CONTAINER, '-e', `CA=${ca.publicKey()!}`, '-e', `OWN=${ownKey}`, '-e', `OPK=${opkKey}`, '-p', '127.0.0.1::22', 'alpine:latest', 'sh', '-c', script]);
  const port = execFileSync('docker', ['port', CONTAINER, '22/tcp'], { encoding: 'utf8' }).trim().split(':').at(-1)!;
  const hostKey = await waitFor(async () => {
    try {
      const key = execFileSync('docker', ['exec', CONTAINER, 'cat', '/etc/ssh/ssh_host_ed25519_key.pub'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(' ').slice(0, 2).join(' ');
      return /Server listening/.test(serverLog()) ? key : undefined;
    } catch { return undefined; }
  }, { timeoutMs: 90000, what: 'sshd in the container' });
  knownHosts = join(dir, 'known_hosts');
  writeFileSync(knownHosts, `${ALIAS} ${hostKey}\n${OTHER_ALIAS} ${hostKey}\n${OPK_ALIAS} ${hostKey}\n`, { mode: 0o600 });
  mkdirSync(join(homedir(), '.ssh'), { recursive: true, mode: 0o700 });
  writeFileSync(join(homedir(), '.ssh', 'config'),
    `Host ${ALIAS}\n  HostName 127.0.0.1\n  Port ${port}\n  User hopper\nHost ${OTHER_ALIAS}\n  HostName 127.0.0.1\n  Port ${port}\n  User other\n`
    + `Host ${OPK_ALIAS}\n  HostName 127.0.0.1\n  Port ${port}\n  User opk\n`, { mode: 0o600, flag: 'a' });
}, 120000);

afterAll(() => {
  try { execFileSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' }); } catch { /* gone */ }
  rmSync(dir, { recursive: true, force: true });
});

const withCert = (c: SshCertificate | undefined, own = false): SshAuth => ({ ...(own ? { ownKey: join(dir, 'own') } : {}), knownHostsFile: knownHosts, certificates: () => (c ? [c] : []) });

describe('an acting person ssh certificate on a real target (issue #3149 part 5)', () => {
  it('a machine that trusts the CA lets the certificate in, and its log names the person who acts', async () => {
    const before = serverLog();
    const c = certs.certificate('hopper', { user: 'ada', actor: { person: 'grace@corp.example', via: 'ui' } });
    const r = await ssh(ALIAS, withCert(c), 'echo "in as $(id -un)"');
    expect(r).toMatchObject({ code: 0, stdout: 'in as hopper\n' });
    const log = serverLog().slice(before.length);
    expect(log).toMatch(/Accepted publickey for hopper .*ED25519-CERT .* ID hopper inst-1 user ada actor grace@corp.example via ui \(serial \d+\)/);
  }, 30000);

  it('a certificate for another login user is refused', async () => {
    const c = certs.certificate('root', { user: 'ada', actor: { person: 'grace@corp.example', via: 'ui' } });
    const r = await ssh(ALIAS, withCert(c), 'true');
    expect(r.code).toBe(255);
    expect(r.stderr).toMatch(/Permission denied \(publickey/);
  }, 30000);

  it('a machine that does not trust the CA lets the hopper in with its own key', async () => {
    const c = certs.certificate('other', { user: 'ada' });
    const r = await ssh(OTHER_ALIAS, withCert(c, true), 'echo "in as $(id -un)"');
    expect(r).toMatchObject({ code: 0, stdout: 'in as other\n' });
  }, 30000);
});

describe('an OpenPubkey ssh certificate on a real target (issue #3149 part 9)', () => {
  const both = (principal: string): SshAuth => ({
    knownHostsFile: knownHosts,
    certificates: () => [opkCerts.certificate(principal, grace, opkToken)!, certs.certificate(principal, grace)!],
  });

  it('a machine whose opkssh verified it lets the certificate in, and its log names the person who acts', async () => {
    const before = serverLog();
    const r = await ssh(OPK_ALIAS, both('opk'), 'echo "in as $(id -un)"');
    expect(r).toMatchObject({ code: 0, stdout: 'in as opk\n' });
    expect(serverLog().slice(before.length)).toMatch(/Accepted publickey for opk .*ECDSA-CERT .* ID hopper inst-1 user ada actor grace@corp.example via ui realm corp \(serial \d+\)/);
  }, 30000);

  it('a machine that trusts only the CA lets the acting person certificate in after it', async () => {
    const before = serverLog();
    const r = await ssh(ALIAS, both('hopper'), 'echo "in as $(id -un)"');
    expect(r).toMatchObject({ code: 0, stdout: 'in as hopper\n' });
    expect(serverLog().slice(before.length)).toMatch(/Accepted publickey for hopper .*ED25519-CERT .* ID hopper inst-1 user ada actor grace@corp.example via ui realm corp/);
  }, 30000);
});
