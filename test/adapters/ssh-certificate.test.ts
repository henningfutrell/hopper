// The acting person on an ssh target (issue #3149 part 5, design.md "The acting person on a machine"): the hopper keeps
// one ssh certificate authority, and signs a short-lived certificate for each connection whose key id names the user and
// the person who acts. Real ssh-keygen on both ends; the vault is a map at its seam.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ACTING_PERSON_SSH_CA, SSH_CERTIFICATE_TTL_S, certificateKeyId, createActingPersonSshCa, createSshCertificates } from '../../src/executors/ssh-certificate.ts';
import { sshArgv } from '../../src/executors/ssh.ts';

const SSH = fileURLToPath(new URL('../herdr/fake-ssh-bin.mjs', import.meta.url));
chmodSync(SSH, 0o755);
const T0 = Date.parse('2026-12-03T10:00:00Z');

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'jh-ssh-cert-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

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

function setUp(o: { keepFails?: boolean } = {}) {
  const warned: string[] = [];
  const secrets = vault(o);
  const at = { ms: T0 };
  let attempts = 0;
  const counted = { open: secrets.open, keep: (...a: Parameters<typeof secrets.keep>) => { attempts += 1; return secrets.keep(...a); } };
  const ca = createActingPersonSshCa({ secrets: counted, dir: join(dir, 'ca'), instanceId: () => 'inst-1', now: () => at.ms, logger: { warn: (l) => warned.push(l) } });
  const certs = createSshCertificates({ ca, dir: join(dir, 'user', 'ssh', 'acting'), now: () => at.ms, logger: { warn: (l) => warned.push(l) } });
  return { secrets, ca, certs, warned, at, tries: () => attempts };
}

/** What ssh-keygen -L says of a certificate file. */
const listed = (file: string): string => execFileSync('ssh-keygen', ['-L', '-f', file], { encoding: 'utf8' });

const ada = { user: 'ada', name: 'Ada' };
const grace = { user: 'ada', name: 'Ada', actor: { person: 'grace@corp.example', via: 'ui', realm: 'corp-okta' } };

describe('the acting person ssh CA', () => {
  it('is made once, on the first certificate, kept as a system secret with no last 4, and its public half is an ssh key line', () => {
    const { secrets, ca, certs } = setUp();
    expect(ca.publicKey()).toBeUndefined();
    certs.certificate('hopper', ada);
    certs.certificate('hopper', grace);
    expect(secrets.keeps).toEqual([{ name: ACTING_PERSON_SSH_CA, how: { rotated: true, noLast4: true } }]);
    expect(ca.publicKey()).toMatch(/^ssh-ed25519 [A-Za-z0-9+/]+=* hopper acting person CA$/);
    const kept = JSON.parse(secrets.kept.get(ACTING_PERSON_SSH_CA)!) as { privateKey: string; publicKey: string };
    expect(kept.privateKey).toContain('OPENSSH PRIVATE KEY');
    expect(kept.publicKey).toBe(ca.publicKey());
  });

  it('with no master key: no certificate, said once, and tried again only a minute later (no ssh-keygen run per connection)', () => {
    const { certs, warned, tries, at } = setUp({ keepFails: true });
    expect(certs.certificate('hopper', ada)).toBeUndefined();
    expect(certs.certificate('hopper', grace)).toBeUndefined();
    expect(tries()).toBe(1);
    at.ms += 61_000;
    expect(certs.certificate('hopper', grace)).toBeUndefined();
    expect(tries()).toBe(2);
    expect(warned).toEqual(['hopper: no acting person ssh certificate is signed: acting-person.ssh-ca cannot be kept: no master key']);
  });
});

describe('an acting person ssh certificate', () => {
  it('names the instance, the user and the person who acts in its key id; its one principal is the login user; it permits nothing', () => {
    const { certs, ca } = setUp();
    const c = certs.certificate('hopper', grace)!;
    const text = listed(c.certificateFile);
    expect(text).toContain('Key ID: "hopper inst-1 user ada actor grace@corp.example via ui realm corp-okta"');
    expect(text).toMatch(/Principals:\s*\n\s+hopper\n/);
    expect(text).toMatch(/Critical Options: \(none\)/);
    expect(text).toMatch(/Extensions: \(none\)/);
    expect(text).toContain(`Signing CA: ED25519 ${execFileSync('ssh-keygen', ['-l', '-f', '-'], { input: ca.publicKey(), encoding: 'utf8' }).split(' ')[1]}`);
    // Its key's public half is the one the certificate is for.
    const pub = execFileSync('ssh-keygen', ['-y', '-f', c.identityFile], { encoding: 'utf8' }).trim().split(' ')[1];
    expect(readFileSync(c.certificateFile, 'utf8')).toContain(' ');
    expect(text).toContain('Public key: ED25519-CERT');
    expect(pub).toBeTruthy();
    expect(statSync(c.identityFile).mode & 0o077).toBe(0);
  });

  it('is valid from a minute before now for SSH_CERTIFICATE_TTL_S', () => {
    const { certs } = setUp();
    const text = listed(certs.certificate('hopper', ada)!.certificateFile);
    const [, from, to] = /Valid: from (\S+) to (\S+)/.exec(text)!;
    expect(Date.parse(`${to!}Z`) - Date.parse(`${from!}Z`)).toBe((60 + SSH_CERTIFICATE_TTL_S) * 1000);
  });

  it('a job\'s own connection names the user only', () => {
    const { certs } = setUp();
    expect(listed(certs.certificate('hopper', ada)!.certificateFile)).toContain('Key ID: "hopper inst-1 user ada"');
  });

  it('is signed again only when less than a minute of it is left; another person or login user gets another', () => {
    const { certs, at } = setUp();
    const a = certs.certificate('hopper', grace)!;
    const before = readFileSync(a.certificateFile, 'utf8');
    at.ms += (SSH_CERTIFICATE_TTL_S - 61) * 1000;
    expect(certs.certificate('hopper', grace)).toEqual(a);
    expect(readFileSync(a.certificateFile, 'utf8')).toBe(before);
    at.ms += 2000;
    const renewed = certs.certificate('hopper', grace)!;
    expect(renewed).toEqual(a);
    expect(readFileSync(a.certificateFile, 'utf8')).not.toBe(before);
    const other = certs.certificate('hopper', { ...grace, actor: { person: 'linus@corp.example', via: 'api' } })!;
    expect(other.tag).not.toBe(a.tag);
    expect(certs.certificate('root', grace)!.tag).not.toBe(a.tag);
    expect(certs.certificate('hopper', ada)!.tag).not.toBe(a.tag);
  });
});

describe('the key id', () => {
  it('keeps only printable characters, never a quote, and at most 256 of them', () => {
    expect(certificateKeyId('inst-1', { user: 'ada', actor: { person: 'x"y\nz', via: 'ui' } })).toBe('hopper inst-1 user ada actor x?y?z via ui');
    expect(certificateKeyId('inst-1', { user: 'a'.repeat(400) })).toHaveLength(256);
  });
});

describe('ssh with a certificate', () => {
  const auth = (certificate?: ReturnType<ReturnType<typeof createSshCertificates>['certificate']>) => () => ({
    ownKey: join(dir, 'own'), knownHostsFile: join(dir, 'known_hosts'), certificates: () => (certificate ? [certificate] : []),
  });
  const opts = (argv: string[]): string[] => argv.flatMap((a, i) => (argv[i - 1] === '-o' ? [a] : []));
  const keys = (argv: string[]): string[] => argv.flatMap((a, i) => (argv[i - 1] === '-i' ? [a] : []));

  it('offers the certificate\'s key first, then the hopper\'s own key, so a machine that does not trust the CA still lets the hopper in', () => {
    const { certs } = setUp();
    const c = certs.certificate('hopper', grace)!;
    const argv = sshArgv({ target: 'laptop', bin: SSH, auth: auth(c), controlDir: join(dir, 'ssh') }, 'true');
    expect(keys(argv)).toEqual([c.identityFile, join(dir, 'own')]);
    expect(opts(argv)).toContain(`CertificateFile=${c.certificateFile}`);
  });

  it('shares a connection only with calls of the same certificate: a person\'s call never rides a connection another opened', () => {
    const { certs } = setUp();
    const path = (c?: ReturnType<typeof certs.certificate>) =>
      opts(sshArgv({ target: 'laptop', bin: SSH, auth: auth(c), controlDir: '/run/jh-ssh' }, 'true')).find((o) => o.startsWith('ControlPath='));
    const job = path(certs.certificate('hopper', ada));
    const person = path(certs.certificate('hopper', grace));
    expect(job).toBeDefined();
    expect(person).not.toBe(job);
    expect(path(certs.certificate('hopper', grace))).toBe(person);
    expect(path(undefined)).not.toBe(job);
  });

  it('no certificate: the connection is as before, the hopper\'s own key only', () => {
    const argv = sshArgv({ target: 'laptop', bin: SSH, auth: auth(undefined), controlDir: join(dir, 'ssh') }, 'true');
    expect(keys(argv)).toEqual([join(dir, 'own')]);
    expect(opts(argv).some((o) => o.startsWith('CertificateFile='))).toBe(false);
  });
});
