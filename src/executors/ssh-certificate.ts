// The acting person on an ssh target (issue #3149 part 5, design.md "The acting person on a machine"). The hopper keeps
// one **acting person ssh CA** (an ed25519 key made by ssh-keygen, the system secret `acting-person.ssh-ca` of the
// instance's vault, sealed), and for each ssh connection signs a short-lived **acting person ssh certificate** with it:
// its key id names the instance, the user the connection acts for and, for a person's call (a terminal read or input),
// that person, how they act and their realm; its one principal is the login user; it permits nothing (`-O clear`, as
// `restrict` does). sshd logs the key id of the certificate it accepts, so the machine's own log names who acted. A
// machine opts in by trusting the CA (`cert-authority,restrict <CA>` in authorized_keys, or sshd's TrustedUserCAKeys);
// to require it, it removes the hopper's own key. The hopper offers the certificate first, then its own key (ssh.ts).
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SystemSecretName } from '../domain/vault.ts';
import { scrubbedEnv } from './env.ts';

/** The system secret of the instance's vault that holds the CA: `{ privateKey, publicKey }` as ssh-keygen wrote them. */
export const ACTING_PERSON_SSH_CA = 'acting-person.ssh-ca' satisfies SystemSecretName;
/** How long a certificate is valid, from a minute before it is signed (a machine's clock may be behind). */
export const SSH_CERTIFICATE_TTL_S = 300;
/** A certificate is signed again when less than this is left of it. */
const RENEW_S = 60;
/** How long the CA is not tried again after it could not be kept or opened. */
const RETRY_MS = 60_000;
/** The longest key id: sshd logs it whole. */
const KEY_ID_MAX = 256;
const CA_COMMENT = 'hopper acting person CA';
/** Who keeps the CA, in its vault event. */
const BY = 'hopper (acting person ssh CA)';

/** Whom a connection acts for: the hopper's user, and the person who acts when it is a person's call. */
export interface SshCertificateSubject { user: string; actor?: { person: string; via: string; realm?: string } }

/** A certificate ssh offers: its key, the certificate file beside it, and a tag that tells it from others (its shared connection's). */
export interface SshCertificate { identityFile: string; certificateFile: string; tag: string }

interface Secrets {
  open(name: SystemSecretName, purpose?: string): string | undefined;
  keep(name: SystemSecretName, value: string, by: string, how?: { rotated?: boolean; noLast4?: boolean }): { ok: true } | { ok: false; error: string };
}

export interface ActingPersonSshCa {
  /** The instance the key ids name. */
  instanceId(): string;
  /** The CA's private key text: the kept one, else one made and kept now. Undefined when it cannot be kept or opened. */
  privateKey(): string | undefined;
  /** The CA's public line, for a machine's authorized_keys or TrustedUserCAKeys. Undefined before the first certificate. */
  publicKey(): string | undefined;
}

/** Makes an ed25519 key with ssh-keygen in a fresh dir under `dir`: its private text and its public line. */
function mint(dir: string, comment: string, keygenBin: string): { privateKey: string; publicKey: string } {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = mkdtempSync(join(dir, 'keygen-'));
  try {
    const file = join(tmp, 'key');
    execFileSync(keygenBin, ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', file], { env: scrubbedEnv(), stdio: 'ignore', timeout: 10000 });
    return { privateKey: readFileSync(file, 'utf8'), publicKey: readFileSync(`${file}.pub`, 'utf8').trim() };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The instance's CA, made on the first certificate. Without the master key none is kept, so none is signed: said once. */
export function createActingPersonSshCa(o: { secrets: Secrets; dir: string; instanceId: () => string; keygenBin?: string; now?: () => number; logger: { warn(line: string): void } }): ActingPersonSshCa {
  const now = o.now ?? Date.now;
  let held: { privateKey: string; publicKey: string } | undefined;
  let said = '';
  let retryAt = 0; // after a failure, no new try (no ssh-keygen run) for RETRY_MS: every ssh connection asks
  const warn = (why: string): undefined => {
    if (why !== said) o.logger.warn(`hopper: no acting person ssh certificate is signed: ${why}`);
    said = why;
    retryAt = now() + RETRY_MS;
    return undefined;
  };
  const read = (): { privateKey: string; publicKey: string } | undefined => {
    const stored = o.secrets.open(ACTING_PERSON_SSH_CA, 'acting person ssh certificate');
    if (stored === undefined) return undefined;
    const v = JSON.parse(stored) as { privateKey?: unknown; publicKey?: unknown };
    if (typeof v.privateKey !== 'string' || typeof v.publicKey !== 'string') throw new Error('not an ssh key');
    return { privateKey: v.privateKey, publicKey: v.publicKey };
  };
  function load(mintOne: boolean): { privateKey: string; publicKey: string } | undefined {
    if (held) return held;
    if (now() < retryAt) return undefined;
    try {
      let kept = read();
      if (!kept) {
        if (!mintOne) return undefined;
        // The private key, kept whole; its last characters are key material, so no last 4 are shown.
        const r = o.secrets.keep(ACTING_PERSON_SSH_CA, JSON.stringify(mint(o.dir, CA_COMMENT, o.keygenBin ?? 'ssh-keygen')), BY, { rotated: true, noLast4: true });
        if (!r.ok) return warn(`${ACTING_PERSON_SSH_CA} cannot be kept: ${r.error}`);
        kept = read();
        if (!kept) return warn(`${ACTING_PERSON_SSH_CA} was kept but cannot be read back`);
      }
      held = kept;
      said = '';
      return held;
    } catch (e) {
      return warn(`${ACTING_PERSON_SSH_CA} cannot be made or opened: ${message(e)}`);
    }
  }
  return { instanceId: o.instanceId, privateKey: () => load(true)?.privateKey, publicKey: () => load(false)?.publicKey };
}

/** The certificate's key id, as sshd logs it: printable characters only, never a quote, at most KEY_ID_MAX. */
export function certificateKeyId(instanceId: string, who: SshCertificateSubject): string {
  const a = who.actor;
  const text = `hopper ${instanceId} user ${who.user}${a ? ` actor ${a.person} via ${a.via}${a.realm ? ` realm ${a.realm}` : ''}` : ''}`;
  return text.replace(/[^\x20-\x7e]|"/g, '?').slice(0, KEY_ID_MAX);
}

/** Writes `text` to `file` (owner-only) when the file there is not it. */
function writeWhenChanged(file: string, text: string): void {
  let now: string | undefined;
  try { now = readFileSync(file, 'utf8'); } catch { /* not written yet */ }
  if (now === text) return;
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/**
 * One user's certificates, in `dir` (owner-only): the connection key the certificates are for (made once), the CA's
 * private key for ssh-keygen to sign with, and one certificate file per login user and key id, signed again when less
 * than RENEW_S of it is left. Undefined, and the connection keeps the hopper's own key, when no CA can be kept or
 * ssh-keygen fails.
 */
export function createSshCertificates(o: { ca: ActingPersonSshCa; dir: string; now?: () => number; keygenBin?: string; logger: { warn(line: string): void } }): {
  certificate(principal: string, who: SshCertificateSubject): SshCertificate | undefined;
} {
  const keygen = o.keygenBin ?? 'ssh-keygen';
  const now = o.now ?? Date.now;
  const signed = new Map<string, number>(); // tag → until (ms)
  let said = '';
  const key = join(o.dir, 'key');
  return {
    certificate(principal, who) {
      const ca = o.ca.privateKey();
      if (!ca) return undefined;
      const keyId = certificateKeyId(o.ca.instanceId(), who);
      const tag = createHash('sha256').update(`${principal}\0${keyId}`).digest('hex').slice(0, 16);
      const certificateFile = join(o.dir, `${tag}-cert.pub`);
      const at = now();
      const until = signed.get(tag);
      if (until !== undefined && until - at > RENEW_S * 1000 && existsSync(certificateFile)) return { identityFile: key, certificateFile, tag };
      try {
        mkdirSync(o.dir, { recursive: true, mode: 0o700 });
        if (!existsSync(key) || !existsSync(`${key}.pub`)) {
          const made = mint(o.dir, 'hopper acting person', keygen);
          writeWhenChanged(key, made.privateKey);
          writeWhenChanged(`${key}.pub`, `${made.publicKey}\n`);
        }
        writeWhenChanged(join(o.dir, 'ca'), ca);
        // Signed under a name of its own, then moved in place: an ssh reading the certificate never reads half of one.
        const tmp = join(o.dir, `sign-${randomBytes(6).toString('hex')}`);
        copyFileSync(`${key}.pub`, `${tmp}.pub`);
        const from = Math.floor(at / 1000) - 60, to = Math.floor(at / 1000) + SSH_CERTIFICATE_TTL_S;
        try {
          execFileSync(keygen, ['-q', '-s', join(o.dir, 'ca'), '-I', keyId, '-n', principal, '-V', `${stamp(from)}:${stamp(to)}`, '-z', String(randomBytes(6).readUIntBE(0, 6)), '-O', 'clear', `${tmp}.pub`],
            { env: scrubbedEnv(), stdio: 'ignore', timeout: 10000 });
          renameSync(`${tmp}-cert.pub`, certificateFile);
        } finally {
          rmSync(`${tmp}.pub`, { force: true });
          rmSync(`${tmp}-cert.pub`, { force: true });
        }
        signed.set(tag, to * 1000);
        said = '';
        return { identityFile: key, certificateFile, tag };
      } catch (e) {
        const why = `ssh-keygen could not sign: ${message(e)}`;
        if (why !== said) o.logger.warn(`hopper: no acting person ssh certificate is signed: ${why}`);
        said = why;
        return undefined;
      }
    },
  };
}

/** A time as ssh-keygen's -V takes it, in UTC: YYYYMMDDHHMMSSZ. */
const stamp = (s: number): string => `${new Date(s * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
