// The OpenPubkey ssh certificate of a person's call (issue #3149 part 9, design.md "The acting person on a machine"): the
// person's own key, signed by itself, with their PK token in the `openpubkey-pkt` extension, as opkssh's
// AuthorizedKeysCommand reads it. Real ssh-keygen.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCic, pkToken, type OpksshToken } from '../../src/auth/opkssh.ts';
import { createOpksshCertificates, OPKSSH_EXTENSION } from '../../src/executors/opkssh-certificate.ts';
import { SSH_CERTIFICATE_TTL_S } from '../../src/executors/ssh-certificate.ts';
import { sshArgv } from '../../src/executors/ssh.ts';

const SSH = fileURLToPath(new URL('../herdr/fake-ssh-bin.mjs', import.meta.url));
chmodSync(SSH, 0o755);
const T0 = Date.parse('2026-12-03T10:00:00Z');

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'jh-opkssh-cert-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** A PK token of an ID token whose nonce names a fresh key; the issuer's signature is not checked here. */
function tokenOf(email = 'grace@corp.example'): OpksshToken {
  const cic = createCic();
  const seg = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const idToken = `${seg({ alg: 'RS256', typ: 'JWT' })}.${seg({ iss: 'https://idp.corp.example', aud: 'hopper', sub: 's-1', email, nonce: cic.nonce, iat: T0 / 1000 })}.c2ln`;
  return { privateKey: cic.privateKey, pkToken: pkToken(idToken, cic) };
}

function setUp(keygenBin?: string) {
  const warned: string[] = [];
  const at = { ms: T0 };
  const certs = createOpksshCertificates({ dir: join(dir, 'ssh', 'opkssh'), instanceId: () => 'inst-1', now: () => at.ms, logger: { warn: (l) => warned.push(l) }, ...(keygenBin ? { keygenBin } : {}) });
  return { certs, warned, at };
}

const listed = (file: string): string => execFileSync('ssh-keygen', ['-L', '-f', file], { encoding: 'utf8' });
const grace = { user: 'ada', actor: { person: 'grace@corp.example', via: 'ui', realm: 'corp-okta' } };

describe('an OpenPubkey ssh certificate', () => {
  it('is the person\'s key signed by itself, names the person, has one principal and carries the PK token', () => {
    const { certs } = setUp();
    const token = tokenOf();
    const c = certs.certificate('hopper', grace, token)!;
    const text = listed(c.certificateFile);
    expect(text).toContain('Type: ecdsa-sha2-nistp256-cert-v01@openssh.com user certificate');
    const key = /Public key: ECDSA-CERT (\S+)/.exec(text)![1];
    expect(text).toContain(`Signing CA: ECDSA ${key} `);
    expect(text).toContain('Key ID: "hopper inst-1 user ada actor grace@corp.example via ui realm corp-okta"');
    expect(text).toMatch(/Principals: \n\s+hopper\n/);
    expect(text).toMatch(/Critical Options: \(none\)/);
    // ssh-keygen prints an extension it does not know in hex: the string's length, then the PK token.
    const hex = new RegExp(`${OPKSSH_EXTENSION} UNKNOWN OPTION: ([0-9a-f]+)`).exec(text)![1]!;
    const value = Buffer.from(hex, 'hex');
    expect(value.subarray(4).toString('utf8')).toBe(token.pkToken);
    expect(value.readUInt32BE(0)).toBe(token.pkToken.length);
    expect(text.match(/permit-/g)).toBeNull();
    // Its validity: from a minute before, for the TTL.
    expect(text).toContain('Valid: from 2026-12-03T');
    expect(readFileSync(c.identityFile, 'utf8')).toBe(token.privateKey);
    expect(statSync(c.identityFile).mode & 0o777).toBe(0o600);
    expect(execFileSync('ssh-keygen', ['-y', '-f', c.identityFile], { encoding: 'utf8' }).trim()).toBe(readFileSync(`${c.identityFile}.pub`, 'utf8').trim());
  });

  it('is signed again only near its end; another login user, person or sign-in is another certificate', () => {
    const { certs, at } = setUp();
    const token = tokenOf();
    const a = certs.certificate('hopper', grace, token)!;
    const first = readFileSync(a.certificateFile, 'utf8');
    at.ms += 60_000;
    expect(certs.certificate('hopper', grace, token)).toEqual(a);
    expect(readFileSync(a.certificateFile, 'utf8')).toBe(first);
    at.ms = T0 + (SSH_CERTIFICATE_TTL_S - 30) * 1000;
    const renewed = certs.certificate('hopper', grace, token)!;
    expect(renewed.tag).toBe(a.tag);
    expect(readFileSync(renewed.certificateFile, 'utf8')).not.toBe(first);
    expect(certs.certificate('root', grace, token)!.tag).not.toBe(a.tag);
    expect(certs.certificate('hopper', { ...grace, actor: { ...grace.actor, via: 'api' } }, token)!.tag).not.toBe(a.tag);
    const again = certs.certificate('hopper', grace, tokenOf())!;
    expect(again.tag).not.toBe(a.tag);
    expect(again.identityFile).not.toBe(a.identityFile);
  });

  it('none when ssh-keygen cannot sign, said once and never with the PK token', () => {
    const { certs, warned } = setUp(join(dir, 'no-such-keygen'));
    const token = tokenOf();
    expect(certs.certificate('hopper', grace, token)).toBeUndefined();
    expect(certs.certificate('hopper', grace, token)).toBeUndefined();
    expect(warned).toEqual(['hopper: no OpenPubkey ssh certificate is made: ssh-keygen could not sign (ENOENT)']);
    expect(warned.join('\n')).not.toContain(token.pkToken.slice(0, 40));
  });

  it('is offered first, before the acting person certificate and the hopper\'s own key', () => {
    const { certs } = setUp();
    const opk = certs.certificate('hopper', grace, tokenOf())!;
    const ca = { identityFile: join(dir, 'ca-key'), certificateFile: join(dir, 'ca-key-cert.pub'), tag: 'ca' };
    const argv = sshArgv({ target: 'laptop', bin: SSH, auth: () => ({ ownKey: join(dir, 'own'), knownHostsFile: join(dir, 'kh'), certificates: () => [opk, ca] }), controlDir: join(dir, 'ssh') }, 'true');
    expect(argv.flatMap((a, i) => (argv[i - 1] === '-i' ? [a] : []))).toEqual([opk.identityFile, ca.identityFile, join(dir, 'own')]);
    expect(argv.flatMap((a, i) => (argv[i - 1] === '-o' && a.startsWith('CertificateFile=') ? [a] : []))).toEqual([`CertificateFile=${opk.certificateFile}`, `CertificateFile=${ca.certificateFile}`]);
  });
});
