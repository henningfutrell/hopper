// The OpenPubkey ssh certificate of a person's call (issue #3149 part 9, design.md "The acting person on a machine"): the
// certificate opkssh's `AuthorizedKeysCommand` checks on a machine. It is the person's own key (the one their sign-in's
// ID token commits to, src/auth/opkssh.ts), signed by that key itself — opkssh has no CA —, with the PK token in the
// extension `openpubkey-pkt`. Its key id names the instance, the user and the person as the hopper's CA's does
// (ssh-certificate.ts), its one principal is the login user, it permits nothing else (`-O clear`), and it is valid from a
// minute before it is signed for SSH_CERTIFICATE_TTL_S. sshd lets it in only when opkssh verifies the ID token against
// the issuer's keys and the machine's policy names the person; else ssh goes on with the next key.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OpksshToken } from '../auth/opkssh.ts';
import { scrubbedEnv } from './env.ts';
import { certificateKeyId, SSH_CERTIFICATE_TTL_S, type SshCertificate, type SshCertificateSubject } from './ssh-certificate.ts';

/** The extension opkssh reads the PK token from. */
export const OPKSSH_EXTENSION = 'openpubkey-pkt';
/** A certificate is signed again when less than this is left of it. */
const RENEW_S = 60;

const stamp = (s: number): string => `${new Date(s * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;

/** Writes `text` to `file` (owner-only) when the file there is not it. */
function writeWhenChanged(file: string, text: string): void {
  let now: string | undefined;
  try { now = readFileSync(file, 'utf8'); } catch { /* not written yet */ }
  if (now === text) return;
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/**
 * One user's OpenPubkey ssh certificates, in `dir` (owner-only): for each PK token its key (`<token hash>/key` and its
 * public line) and one certificate per login user and key id. Undefined when ssh-keygen cannot sign: said once.
 */
export function createOpksshCertificates(o: { dir: string; instanceId: () => string; now?: () => number; keygenBin?: string; logger: { warn(line: string): void } }): {
  certificate(principal: string, who: SshCertificateSubject, token: OpksshToken): SshCertificate | undefined;
} {
  const keygen = o.keygenBin ?? 'ssh-keygen';
  const now = o.now ?? Date.now;
  const signed = new Map<string, number>(); // tag → until (ms)
  let said = '';
  return {
    certificate(principal, who, token) {
      const keyId = certificateKeyId(o.instanceId(), who);
      const tokenHash = createHash('sha256').update(token.pkToken).digest('hex').slice(0, 16);
      const tag = createHash('sha256').update(`opkssh\0${tokenHash}\0${principal}\0${keyId}`).digest('hex').slice(0, 16);
      const keyDir = join(o.dir, tokenHash);
      const key = join(keyDir, 'key');
      const certificateFile = join(keyDir, `${tag}-cert.pub`);
      const at = now();
      const until = signed.get(tag);
      if (until !== undefined && until - at > RENEW_S * 1000 && existsSync(certificateFile)) return { identityFile: key, certificateFile, tag };
      try {
        mkdirSync(keyDir, { recursive: true, mode: 0o700 });
        writeWhenChanged(key, token.privateKey);
        if (!existsSync(`${key}.pub`)) {
          const line = execFileSync(keygen, ['-y', '-f', key], { env: scrubbedEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trim();
          writeWhenChanged(`${key}.pub`, `${line}\n`);
        }
        // Signed under a name of its own, then moved in place: an ssh reading the certificate never reads half of one.
        const tmp = join(keyDir, `sign-${randomBytes(6).toString('hex')}`);
        writeFileSync(`${tmp}.pub`, readFileSync(`${key}.pub`), { mode: 0o600 });
        const from = Math.floor(at / 1000) - 60, to = Math.floor(at / 1000) + SSH_CERTIFICATE_TTL_S;
        try {
          execFileSync(keygen, ['-q', '-s', key, '-I', keyId, '-n', principal, '-V', `${stamp(from)}:${stamp(to)}`, '-z', String(randomBytes(6).readUIntBE(0, 6)),
            '-O', 'clear', '-O', `extension:${OPKSSH_EXTENSION}=${token.pkToken}`, `${tmp}.pub`], { env: scrubbedEnv(), stdio: 'ignore', timeout: 10000 });
          renameSync(`${tmp}-cert.pub`, certificateFile);
        } finally {
          rmSync(`${tmp}.pub`, { force: true });
          rmSync(`${tmp}-cert.pub`, { force: true });
        }
        signed.set(tag, to * 1000);
        said = '';
        return { identityFile: key, certificateFile, tag };
      } catch (e) {
        // Never the error's message: it holds ssh-keygen's argv, and so the PK token.
        const status = (e as { status?: unknown }).status;
        const why = `ssh-keygen could not sign${typeof status === 'number' ? ` (exit ${status})` : (e as { code?: unknown }).code ? ` (${String((e as { code?: unknown }).code)})` : ''}`;
        if (why !== said) o.logger.warn(`hopper: no OpenPubkey ssh certificate is made: ${why}`);
        said = why;
        return undefined;
      }
    },
  };
}
