// The usage receiver (issue #3019 part 4, design.md "Usage events"): a running job's harness exports its OpenTelemetry log
// events here, outside the UI session, on the hopper's own URL and behind the Host guard, like the heavy-step gate
// (job-heavy.ts). An admin turns it on per harness (Settings → Usage events, `receiver`); the job is then given its URL
// (HOPPER_OTEL_LOGS_URL), and its Claude sends the job's proxy token, read from its token file by a headers helper.
//
//   POST /job/otel/v1/logs   `Authorization: Bearer <the job's proxy token>`; OTLP over HTTP, JSON only
//                            (`ExportLogsServiceRequest`): `{}`, or `{ partialSuccess }` with the records the settings refused.
//
// 401 the token is no job's, or its job is not at work; 403 the receiver is off; 415 protobuf; 400 not JSON. It keeps the
// model calls in it as the job's usage events (src/engine/usage-receiver.ts), counts and identifiers only, and changes no
// job, question, webhook or setting. New calls are checked by the usage alert rules at once (issue #3023 part 9): a runaway
// rule whose action is park parks the job, as at a checkpoint. Part 24: while a content rule is on (off by default), the
// export's prompts are checked in memory by the content checks (src/engine/usage-alert-content.ts); no text is kept.
import type { FastifyInstance } from 'fastify';
import { JOB_OTEL_LOGS_PATH, otlpPrompts, otlpUsageCalls } from '../domain/otel-usage.ts';
import type { Clock } from '../domain/ports.ts';
import type { JobStatus } from '../domain/types.ts';
import { usageEventSettingsOf } from '../domain/usage-events.ts';
import { keepReceivedCalls } from '../engine/usage-receiver.ts';
import { alertContent } from '../engine/usage-alert-content.ts';
import { parseProxyToken } from '../github-proxy/token.ts';
import type { Tenants } from './tenants.ts';

const AT_WORK: readonly JobStatus[] = ['running', 'waiting_answer', 'waiting_on'];
const BEARER = /^Bearer\s+(\S+)$/i;

export function jobOtelRoutes(app: FastifyInstance, o: { tenants: Tenants; clock: Clock }): void {
  app.post(JOB_OTEL_LOGS_PATH, async (req, reply) => {
    const say = (status: number, text: string) => reply.code(status).type('text/plain; charset=utf-8').send(`${text}\n`);
    const parts = parseProxyToken(BEARER.exec(req.headers.authorization ?? '')?.[1] ?? '');
    const t = parts ? o.tenants.user(parts.userId) : undefined;
    const job = parts && t?.githubProxy.user.holds(parts) ? t.githubProxy.user.job(parts.jobId) : undefined;
    if (!t || !job) return say(401, 'no: the token is not a job\'s of this hopper. A job sends with its own HOPPER_TOKEN_FILE.');
    if (!AT_WORK.includes(job.status)) return say(401, `no: job ${job.id} is ${job.status}, not at work: only a job at work sends its usage.`);
    if (usageEventSettingsOf(t.store.settings.getUsageEvents()).receiver.length === 0) return say(403, 'no: the usage receiver is off. An admin turns it on in Settings → Usage events.');
    const { kept, refused } = keepReceivedCalls({ store: t.store, clock: o.clock }, job, otlpUsageCalls(req.body));
    // New calls are checked by the usage alert rules at once (issue #3023 part 9): a runaway is seen as it happens.
    if (kept > 0) t.engine.checkpoints.alert(job.id);
    // The prompts' text is read only when a content rule is on: alertContent calls for it then.
    alertContent({ store: t.store, clock: o.clock }, job, () => otlpPrompts(req.body));
    reply.header('cache-control', 'no-store');
    return reply.send(refused > 0 ? { partialSuccess: { rejectedLogRecords: refused, errorMessage: 'the usage receiver does not read this harness now' } } : {});
  });
}
