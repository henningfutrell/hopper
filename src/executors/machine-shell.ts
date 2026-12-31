// A job's machine, reached for the reap and the sweep (issue #410, design.md "Work tree" → "The reap"):
// the fixed scripts of src/client/server.ts run there through the machine's own connection — this
// machine, ssh, or a client target's `/reap` and `/survey` — never typed into a pane, where Claude may
// still be in front of the shell.
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import type { MachineShell } from '../domain/ports.ts';
import { CREDENTIAL_KEPT, credentialArgv } from '../client/credential.ts';
import { readReap, readSurvey, REAP_TIMEOUT_MS, reapArgv, SURVEY_TIMEOUT_MS, surveyArgv } from '../client/reap.ts';
import { DISCOVER_TIMEOUT_MS, discoverArgv } from '../client/discover.ts';
import { REACH_TIMEOUT_MS, reachArgv, readReach } from '../client/reach.ts';
import { CHECKPOINT_TIMEOUT_MS, checkpointArgv, readCheckpoint } from '../client/checkpoint.ts';
import { LEFTOVER_REMOVE_TIMEOUT_MS, LEFTOVERS_TIMEOUT_MS, leftoverRemoveArgv, leftoversArgv, readLeftoverRemoval, readLeftovers } from '../client/leftovers.ts';
import { PRUNE_TIMEOUT_MS, pruneArgv, readPrune } from '../client/prune.ts';
import { readTrim, TRIM_TIMEOUT_MS, trimArgv } from '../client/trim.ts';
import { CACHES_TIMEOUT_MS, cachesArgv, readCaches } from '../client/caches.ts';
import type { CappedKind } from '../domain/cache-caps.ts';
import { readDiscovery } from '../blast-radius/read.ts';
import { clientScript, type ClientAnswer, type ClientTransport } from './client.ts';
import { scrubbedEnv, userProcessEnv } from './env.ts';
import { shellQuote, sshArgv, type SshTransport } from './ssh.ts';

/** A reap waits up to 10 s per scope stop and 3 s for processes; a survey reads /proc once. */
const TIMEOUT_MS = 60000;

type Call = { reap: { jobId: string; scratch?: string; keep?: boolean; discard?: boolean } } | { survey: { roots: string[] } }
  | { credential: { jobId: string; dir: string; file: string; content: string; make: boolean } } | { discover: true } | { reach: { url: string } }
  | { checkpoint: { jobId: string; worktree: string; session: string; kind?: 'claude' | 'omp' } } | { leftovers: { roots: string[] } } | { leftoverRemove: { path: string } } | { prune: { days: number; containers: string[] } } | { trim: true } | { caches: { kinds: CappedKind[] } };

function shellOver(where: string, run: (call: Call) => Promise<ClientAnswer>): MachineShell {
  const unfinished = (what: string, r: ClientAnswer): Error =>
    new Error(`the ${what} on ${where} did not finish (exit ${r.code}): ${(r.stderr.trim() || r.stdout.trim()).slice(-500)}`);
  return {
    async reap(jobId, scratch, keep, discard) {
      const r = await run({ reap: { jobId, ...(scratch ? { scratch } : {}), ...(keep ? { keep } : {}), ...(discard ? { discard } : {}) } });
      const said = readReap(r.stdout);
      if (!said) throw unfinished('reap', r);
      return said;
    },
    async survey(roots) {
      const r = await run({ survey: { roots } });
      const found = readSurvey(r.stdout);
      if (!found) throw unfinished('survey', r);
      return found;
    },
    async discover() {
      const r = await run({ discover: true });
      const found = readDiscovery(r.stdout);
      if (!found) throw unfinished('discovery', r);
      return found;
    },
    async reach(url) {
      let r: ClientAnswer;
      try { r = await run({ reach: { url } }); } catch (e) {
        // A client older than the check has no `/reach`: the job starts unchecked, as before it.
        if (/runs an older client release/.test((e as Error).message)) return undefined;
        return `this machine cannot reach the hopper at ${url}: the check did not run on ${where}: ${(e as Error).message}`;
      }
      return readReach(r, url);
    },
    async checkpoint(jobId, worktree, session, kind) {
      const r = await run({ checkpoint: { jobId, worktree, session, ...(kind === 'omp' ? { kind } : {}) } });
      const said = readCheckpoint(r.stdout);
      if (!said) throw unfinished('checkpoint', r);
      return said;
    },
    async leftovers(roots) {
      const r = await run({ leftovers: { roots } });
      const found = readLeftovers(r.stdout);
      if (!found) throw unfinished('leftovers listing', r);
      return found;
    },
    async removeLeftover(path) {
      const r = await run({ leftoverRemove: { path } });
      const said = readLeftoverRemoval(r.stdout);
      if (!said) throw unfinished('leftover removal', r);
      return said;
    },
    async prune(days, containers) {
      const r = await run({ prune: { days, containers } });
      const said = readPrune(r.stdout);
      if (!said) throw unfinished('storage prune', r);
      return said;
    },
    async trim() {
      const r = await run({ trim: true });
      const said = readTrim(r.stdout);
      if (!said) throw unfinished('trim', r);
      return said;
    },
    async clearCaches(kinds) {
      const r = await run({ caches: { kinds } });
      const said = readCaches(r.stdout);
      if (!said) throw unfinished('cache clear', r);
      return said;
    },
    async keepCredential(jobId, dir, file, content, make = false) {
      const r = await run({ credential: { jobId, dir, file, content, make } });
      if (!r.stdout.split('\n').some((l) => l.trimEnd() === CREDENTIAL_KEPT)) throw unfinished('credential write', r);
    },
  };
}

const argvOf = (call: Call): string[] => ('reap' in call ? reapArgv(call.reap.jobId, call.reap.scratch, call.reap.keep, call.reap.discard)
  : 'survey' in call ? surveyArgv(call.survey.roots) : 'discover' in call ? discoverArgv() : 'reach' in call ? reachArgv(call.reach.url)
    : 'checkpoint' in call ? checkpointArgv(call.checkpoint.jobId, call.checkpoint.worktree, call.checkpoint.session, undefined, call.checkpoint.kind)
    : 'leftovers' in call ? leftoversArgv(call.leftovers.roots) : 'leftoverRemove' in call ? leftoverRemoveArgv(call.leftoverRemove.path)
    : 'prune' in call ? pruneArgv(call.prune.days, call.prune.containers) : 'trim' in call ? trimArgv() : 'caches' in call ? cachesArgv(call.caches.kinds)
    : credentialArgv(call.credential.jobId, call.credential.dir, call.credential.file, call.credential.make));
/** A discovery asks each tool with a timeout of its own, so it may take longer than the other scripts. */
const timeoutOf = (call: Call): number => ('discover' in call ? DISCOVER_TIMEOUT_MS : 'reach' in call ? REACH_TIMEOUT_MS : 'checkpoint' in call ? CHECKPOINT_TIMEOUT_MS : 'reap' in call ? REAP_TIMEOUT_MS : 'survey' in call ? SURVEY_TIMEOUT_MS
  : 'leftovers' in call ? LEFTOVERS_TIMEOUT_MS : 'leftoverRemove' in call ? LEFTOVER_REMOVE_TIMEOUT_MS : 'prune' in call ? PRUNE_TIMEOUT_MS : 'trim' in call ? TRIM_TIMEOUT_MS : 'caches' in call ? CACHES_TIMEOUT_MS : TIMEOUT_MS);
/** What the call's script reads on stdin: a credential's content, never an argument. */
const inputOf = (call: Call): string => ('credential' in call ? call.credential.content : '');

function runFile(file: string, args: string[], env: NodeJS.ProcessEnv, input: string, timeoutMs = TIMEOUT_MS): Promise<ClientAnswer> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { env, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr });
      const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
      if (e.killed) return reject(new Error(`${file}: no answer within ${timeoutMs} ms`));
      if (typeof e.code === 'string') return reject(new Error(`${file}: ${e.message}`));
      resolve({ code: e.code ?? 1, stdout, stderr });
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}

/** This machine: the scripts run as the user's processes do (issue #158). */
export const localShell = (userEnv?: Readonly<Record<string, string>>): MachineShell =>
  shellOver('this machine', (call) => {
    const [file, ...args] = argvOf(call);
    return runFile(file!, args, userProcessEnv(userEnv), inputOf(call), timeoutOf(call));
  });

/** An ssh target: the scripts run in its shell over the hopper's own connection (design.md "Target authentication"). */
export function sshShell(ssh: SshTransport): MachineShell {
  return shellOver(ssh.target, (call) => {
    if (ssh.controlDir) mkdirSync(ssh.controlDir, { recursive: true, mode: 0o700 });
    return runFile(ssh.bin ?? 'ssh', sshArgv(ssh, argvOf(call).map(shellQuote).join(' ')), scrubbedEnv(), inputOf(call), timeoutOf(call));
  });
}

/** A client target: its client runs its own copy of the scripts, signed calls like every other (design.md "Client targets"). */
export const clientShell = (t: ClientTransport): MachineShell =>
  shellOver(`client ${t.machine}`, (call) => ('reap' in call ? clientScript(t, '/reap', call.reap)
    : 'survey' in call ? clientScript(t, '/survey', call.survey) : 'discover' in call ? clientScript(t, '/discover', {}) : 'reach' in call ? clientScript(t, '/reach', call.reach)
      : 'checkpoint' in call ? clientScript(t, '/checkpoint', call.checkpoint)
      : 'leftovers' in call ? clientScript(t, '/leftovers', call.leftovers) : 'leftoverRemove' in call ? clientScript(t, '/leftover-remove', call.leftoverRemove)
      : 'prune' in call ? clientScript(t, '/prune', call.prune) : 'trim' in call ? clientScript(t, '/trim', {}) : 'caches' in call ? clientScript(t, '/caches', call.caches)
      : clientScript(t, '/credential', call.credential)));
