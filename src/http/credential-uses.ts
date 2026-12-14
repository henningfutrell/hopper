// The key history's recorder (issue #3407, design.md "The key history"): each request made with an API token — a grant's, an
// exchanged one, a box token — is one entry once its answer is sent: the route, the named action, the target, the status, and
// for a refusal its reason (the answer's error), with where it came from. A refused request is recorded too: one the tenancy
// hook refused before any route ran (a scope, a DPoP proof, Access), one a guard refused (a box flag, a role), and one with a
// token that names no live session (expired or revoked), under the user whose token it was, as its history names it. Each
// step of a token's or a grant's life is one entry too. An entry never holds the token, its full hash or a secret: each text
// is masked. A recording that fails is logged and never fails the request. Entries past the retention go at the sweep, at
// most once an hour, and at once when the admin changes the retention.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CREDENTIAL_USE_RETENTION, CREDENTIAL_USE_SWEEP_MS, credentialUseRetentionCut, maskSecrets, outcomeOf, targetOf,
  type CredentialRef, type CredentialUse, type CredentialUseOutcome, type CredentialUseRepository,
} from '../domain/credential-uses.ts';
import type { Clock } from '../domain/ports.ts';

/** The credential a request carries: the token's id, and once its session is known, its user, grant and label. */
export interface CredentialMark extends CredentialRef { tokenId: string; userId?: string }

const marks = new WeakMap<FastifyRequest, CredentialMark>();
const reasons = new WeakMap<FastifyRequest, string>();

/** The request carries this credential: its answer is recorded in the key history. */
export const markCredential = (req: FastifyRequest, m: CredentialMark): void => { marks.set(req, m); };

/** A step of a credential's life, as the key history keeps it. */
export interface CredentialStep { userId: string; credential: CredentialRef; action: string; outcome?: CredentialUseOutcome; reason?: string; from?: string }

const pending = new WeakMap<FastifyRequest, Omit<CredentialStep, 'from'>[]>();

/**
 * The request makes a step of a key's life (part 2: a metrics token minted, a lane pool key revoked, a signed webhook's
 * secret made): recorded once its answer is sent, only when that answer is below 400, from where the request came.
 */
export const credentialStepOf = (req: FastifyRequest, s: Omit<CredentialStep, 'from'>): void => { pending.set(req, [...(pending.get(req) ?? []), s]); };

/** What an upgrade request (part 3: a machine's dial-in, a job's relay or egress) asked and got: Fastify's hooks never see it. */
export interface UpgradeUse { method: string; path: string; status: number; reason?: string; target?: string; from: string }

export interface CredentialRecorder {
  /** The request's answer, when it carried a credential: one entry; and each step of a key's life it made (`credentialStepOf`). */
  request(req: FastifyRequest, reply: FastifyReply): void;
  /** An upgrade request made with the credential (part 3): one entry, written by its door, as Fastify's hooks never run for it. */
  upgrade(m: CredentialMark, u: UpgradeUse): void;
  /** A step of a credential's life: one entry. */
  step(s: CredentialStep): void;
  /** The retention in days, as the admin set it or the default. */
  retentionDays(): number;
  /** A new retention: kept, and the sweep runs at once. Answers how many entries it removed. */
  setRetentionDays(days: number): number;
}

export function createCredentialRecorder(o: {
  uses: CredentialUseRepository; clock: Clock;
  /** Who a request counts as for the sign-in limit: where it came from. */
  caller: (req: FastifyRequest) => string;
  /** The field of a POST route's body that names its action (issue #909), by the route as registered. */
  actionField: (route: string) => string | undefined;
}): CredentialRecorder {
  let sweptAt = -Infinity;
  const retentionDays = (): number => o.uses.retentionDays() ?? CREDENTIAL_USE_RETENTION.default;
  const sweep = (force = false): number => {
    const now = o.clock.now();
    if (!force && now.getTime() - sweptAt < CREDENTIAL_USE_SWEEP_MS) return 0;
    sweptAt = now.getTime();
    return o.uses.prune(credentialUseRetentionCut(retentionDays(), now));
  };
  const safely = (what: string, fn: () => void): void => {
    try { fn(); sweep(); } catch (e) { console.warn(`hopper: the key history did not record ${what}: ${(e as Error).message}`); }
  };
  const step = (s: CredentialStep): void => {
    safely(s.action, () => o.uses.add({
      id: randomUUID(), at: o.clock.now().toISOString(), userId: s.userId, kind: 'lifecycle', credential: s.credential,
      action: s.action, outcome: s.outcome ?? 'allowed', ...(s.reason ? { reason: maskSecrets(s.reason) } : {}), ...(s.from ? { from: maskSecrets(s.from, 200) } : {}),
    }));
  };
  /** One request entry of `m`: under its user, else the user whose history names it; none when no history does. */
  const use = (m: CredentialMark, r: Omit<CredentialUse, 'id' | 'at' | 'userId' | 'kind' | 'credential' | 'outcome'> & { status: number }): void => {
    const userId = m.userId ?? o.uses.ownerOf(m.tokenId);
    if (userId === undefined) return; // a token no history names: not this hopper's, or older than the history
    o.uses.add({
      id: randomUUID(), at: o.clock.now().toISOString(), userId, kind: 'request',
      credential: { tokenId: m.tokenId, ...(m.grantId === undefined ? {} : { grantId: m.grantId }), ...(m.label === undefined ? {} : { label: m.label }) },
      ...r, outcome: outcomeOf(r.status), ...(r.reason ? { reason: maskSecrets(r.reason) } : {}), ...(r.from === undefined ? {} : { from: maskSecrets(r.from, 200) }),
    });
  };
  return {
    request(req, reply) {
      const steps = pending.get(req);
      if (steps && reply.statusCode < 400) for (const st of steps) step({ ...st, from: o.caller(req) });
      const m = marks.get(req);
      if (!m) return;
      safely(`${req.method} ${req.url.split('?')[0]}`, () => {
        const route = req.routeOptions.url, status = reply.statusCode, body = req.body as Record<string, unknown> | undefined;
        const field = route === undefined || req.method !== 'POST' ? undefined : o.actionField(route);
        const action = field === undefined ? undefined : body?.[field];
        const target = targetOf(req.params, body);
        const reason = status >= 400 ? reasons.get(req) : undefined;
        use(m, {
          method: req.method, ...(route === undefined ? {} : { route }), path: maskSecrets(req.url.split('?')[0] ?? ''),
          ...(typeof action === 'string' ? { action: maskSecrets(action, 64) } : {}), ...(target ? { target } : {}),
          status, ...(reason ? { reason } : {}), from: o.caller(req),
        });
      });
    },
    upgrade(m, u) {
      safely(`${u.method} ${u.path}`, () => use(m, {
        method: u.method, route: u.path, path: maskSecrets(u.path), ...(u.target ? { target: maskSecrets(u.target, 200) } : {}),
        status: u.status, ...(u.reason ? { reason: u.reason } : {}), from: u.from,
      }));
    },
    step,
    retentionDays,
    setRetentionDays(days) {
      o.uses.setRetentionDays(days);
      return sweep(true);
    },
  };
}

/** Each answer to a request that carried a credential is recorded, with the error of a refusal (JSON, or plain text) as its reason. */
export function installCredentialRecorder(app: FastifyInstance, recorder: Pick<CredentialRecorder, 'request'>): void {
  app.addHook('onSend', async (req, reply, payload) => {
    if (reply.statusCode < 400 || !marks.has(req) || typeof payload !== 'string') return payload;
    try {
      const error = (JSON.parse(payload) as { error?: unknown }).error;
      if (typeof error === 'string') reasons.set(req, error);
    } catch {
      // A job's routes (part 3) refuse in plain text: its first line is the reason.
      const type = reply.getHeader('content-type');
      if (typeof type === 'string' && type.startsWith('text/plain')) reasons.set(req, payload.split('\n', 1)[0]!.slice(0, 1000));
    }
    return payload;
  });
  app.addHook('onResponse', async (req, reply) => { recorder.request(req, reply); });
}
