// session_send for a running job (issue #3178 part 4, design.md "session_send: a message to another session"): a job
// sends a message to another job's session of its own user, outside the UI session, on the hopper's own URL and behind
// the Host guard, with its proxy token, as the park (job-park.ts).
//
//   POST /job/session-send   `Authorization: Bearer <the job's proxy token>`; JSON `{ to, key, text, generation?, wake? }`.
//                            JSON back: `{ message, replayed, generation, woken?, notWoken? }`, or `{ error }`.
//
// Only while the job is at work: 401 the token is no job's, or its job is not at work; 400 a bad call; 404 no such job;
// 409 session_send is off, a message to itself, a superseded send or an ended target. The sender is kept as
// `job <its id>`, `via` `api`, with `fromJob`. The message changes no job, question, webhook or setting: it is a note on
// the target, and a wake is the user's setting (`sessionWake`) and the send's ask. While the `policyHook` security control
// is on for the target's work (issue #3176 part 19), the policy plugins decide the send first (409 on a forbid).
import type { FastifyInstance } from 'fastify';
import { parkingJobName } from '../domain/park-ask.ts';
import { effectiveSecurityControls } from '../domain/security-controls.ts';
import type { JobStatus } from '../domain/types.ts';
import { EngineError } from '../engine/errors.ts';
import { parseProxyToken } from '../github-proxy/token.ts';
import { jobEntity, policyRefusal } from './job-policy.ts';
import { sessionSendBody } from './ui/workflows.ts';
import type { Tenants } from './tenants.ts';

export const JOB_SESSION_SEND_PATH = '/job/session-send';
const AT_WORK: readonly JobStatus[] = ['running', 'waiting_answer', 'waiting_on'];
const BEARER = /^Bearer\s+(\S+)$/i;
const STATUS = { not_found: 404, conflict: 409, invalid: 400 } as const;

export function jobSessionSendRoutes(app: FastifyInstance, o: { tenants: Tenants }): void {
  app.post(JOB_SESSION_SEND_PATH, async (req, reply) => {
    const no = (status: number, error: string) => reply.code(status).send({ error });
    const parts = parseProxyToken(BEARER.exec(req.headers.authorization ?? '')?.[1] ?? '');
    const t = parts ? o.tenants.user(parts.userId) : undefined;
    const job = parts && t?.githubProxy.user.holds(parts) ? t.githubProxy.user.job(parts.jobId) : undefined;
    if (!t || !job) return no(401, 'the token is not a job\'s of this hopper. A job calls with its own HOPPER_TOKEN_FILE.');
    if (!AT_WORK.includes(job.status)) return no(401, `job ${job.id} is ${job.status}, not at work: only a job at work sends a session message.`);
    const b = sessionSendBody.safeParse(req.body ?? {});
    if (!b.success) return no(400, b.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    const target = b.data.to === job.id ? undefined : t.store.jobs.get(b.data.to);
    if (target && effectiveSecurityControls(t.store.settings.getSecurityControls(), { repo: target.source?.repo, machine: target.resumeOn ?? target.spec.machineId }).policyHook.on) {
      const refused = await policyRefusal(t, job.id, { point: 'a2a', principal: jobEntity(t, job), action: 'session_send', resource: jobEntity(t, target), context: { wake: b.data.wake === true } });
      if (refused) return no(409, refused);
    }
    try {
      return t.engine.sessionSend(b.data, { by: parkingJobName(job.id), via: 'api', fromJob: job.id });
    } catch (e) {
      if (e instanceof EngineError) return no(STATUS[e.code as keyof typeof STATUS] ?? 409, e.message);
      throw e;
    }
  });
}
