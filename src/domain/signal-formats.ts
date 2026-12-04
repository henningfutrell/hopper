// Signal formats (issue #3164 part 8, design.md "Signals: alert formats"): what a signed webhook's deliveries look like.
// `hopper`, the hopper's own (part 3): signed with a secret the hopper made, its body a `signalDelivery`. `sentry` and
// `pagerduty`, the observability and incident alerts: each provider signs with a secret it made, in its own header, and
// sends its own JSON, which is read here into a delivery — its idempotency key, title, text, entity links (the service,
// the incident) and labels — or skipped (a resolve, a ping: nothing to work on). `cloudwatch` and `dynatrace` (part 9)
// cannot sign a body: each sends the secret the hopper made as is, in `x-hopper-token` (an EventBridge API destination's
// API key; a Dynatrace webhook's custom header). A new format is one more entry here and in `SIGNAL_FORMATS`; the route,
// the Signals, the waiting room and its watcher do not change. Pure.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { signalDelivery, signalSignatureHolds, SIGNAL_SIGNATURE_HEADER, SIGNAL_TEXT_MAX, type SignalDelivery } from './signal-webhook.ts';
import type { SignalLink } from './signals.ts';

export type SignalFormatId = 'hopper' | 'sentry' | 'pagerduty' | 'cloudwatch' | 'dynatrace';
export const SIGNAL_FORMATS: readonly SignalFormatId[] = ['hopper', 'sentry', 'pagerduty', 'cloudwatch', 'dynatrace'];

/** What a delivery's body comes to: a delivery to keep, a skip (with why: answered 200, nothing kept), or an error (400). */
export type FormatRead = { delivery: SignalDelivery } | { skip: string } | { error: string };

type Headers = Record<string, string | string[] | undefined>;

export interface SignalFormat {
  id: SignalFormatId;
  /** The header (lower case) that carries the signature. */
  header: string;
  /** Who makes the signing secret: the hopper (made and shown once), or the provider (an admin sets it). */
  secretFrom: 'hopper' | 'provider';
  signed(secret: string, body: Buffer, signature: string | undefined): boolean;
  read(json: unknown, headers: Headers): FormatRead;
}

const hmacHex = (secret: string, body: Buffer): string => createHmac('sha256', secret).update(body).digest('hex');
const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const headerOf = (h: Headers, name: string): string | undefined => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined);
const httpUrl = (v: unknown): string | undefined => {
  const s = str(v);
  return s && /^https?:\/\//.test(s) && s.length <= 2000 ? s : undefined;
};
/** An id fit for a delivery's: printable ASCII, no spaces, at most 200. */
const idOf = (...parts: string[]): string => parts.join('-').replace(/[^\x21-\x7e]/g, '_').slice(0, 200);
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function delivery(d: { id: string; title: string; lines: (string | undefined)[]; url?: string; links: (SignalLink | undefined)[]; labels: (string | undefined)[] }): FormatRead {
  const parsed = signalDelivery.safeParse({
    id: d.id, title: cut(d.title, 300), body: cut(d.lines.filter((l) => l !== undefined).join('\n'), SIGNAL_TEXT_MAX), ...(d.url ? { url: d.url } : {}),
    links: d.links.filter((l): l is SignalLink => l !== undefined).map((l) => ({ kind: l.kind, ref: cut(l.ref.toLowerCase(), 300) })),
    labels: d.labels.filter((l): l is string => l !== undefined).map((l) => cut(l, 100)),
  });
  return parsed.success ? { delivery: parsed.data } : { error: parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') };
}

const hopper: SignalFormat = {
  id: 'hopper', header: SIGNAL_SIGNATURE_HEADER, secretFrom: 'hopper',
  signed: signalSignatureHolds,
  read(json) {
    const parsed = signalDelivery.safeParse(json);
    return parsed.success ? { delivery: parsed.data } : { error: parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') };
  },
};

/** Sentry's integration webhooks: `sentry-hook-signature`, the hex HMAC-SHA256 of the body under the client secret; `sentry-hook-resource` names what it is. */
const sentry: SignalFormat = {
  id: 'sentry', header: 'sentry-hook-signature', secretFrom: 'provider',
  signed: (secret, body, signature) => signature !== undefined && same(signature.trim(), hmacHex(secret, body)),
  read(json, headers) {
    const resource = headerOf(headers, 'sentry-hook-resource') ?? '', body = obj(json), action = str(body.action) ?? '', data = obj(body.data);
    if (resource === 'issue') {
      if (action !== 'created' && action !== 'unresolved') return { skip: `a Sentry issue ${action || 'change'}: nothing to work on` };
      const issue = obj(data.issue), id = str(issue.id);
      if (!id) return { error: 'data.issue.id: missing' };
      const level = str(issue.level), project = str(obj(issue.project).slug), name = str(issue.shortId) ?? id, url = httpUrl(issue.web_url);
      return delivery({
        id: idOf('issue', id, action), title: `Sentry ${name}: ${str(issue.title) ?? 'an issue'}`, ...(url ? { url } : {}),
        lines: [`A Sentry issue ${action === 'created' ? 'was created' : 'came back'}: ${str(issue.title) ?? name}.`, project && `project: ${project}`, str(issue.culprit) && `culprit: ${str(issue.culprit)}`, level && `level: ${level}`, url && `link: ${url}`],
        links: [project ? { kind: 'service', ref: project } : undefined, { kind: 'incident', ref: `sentry:${id}` }],
        labels: ['sentry', level && `level:${level}`],
      });
    }
    if (resource === 'event_alert') {
      const event = obj(data.event), id = str(event.event_id), rule = str(data.triggered_rule), issueId = str(event.issue_id), level = str(event.level), url = httpUrl(event.web_url);
      if (!id) return { error: 'data.event.event_id: missing' };
      const title = str(event.title) ?? 'an event';
      return delivery({
        id: idOf('event', id), title: rule ? `Sentry alert ${rule}: ${title}` : `Sentry alert: ${title}`, ...(url ? { url } : {}),
        lines: [`A Sentry alert rule${rule ? ` (${rule})` : ''} fired: ${title}.`, str(event.culprit) && `culprit: ${str(event.culprit)}`, level && `level: ${level}`, url && `link: ${url}`],
        links: [issueId ? { kind: 'incident', ref: `sentry:${issueId}` } : undefined],
        labels: ['sentry', level && `level:${level}`],
      });
    }
    if (resource === 'metric_alert') {
      if (action !== 'critical' && action !== 'warning') return { skip: `a Sentry metric alert ${action || 'change'}: nothing to work on` };
      const alert = obj(data.metric_alert), id = str(alert.id), url = httpUrl(data.web_url);
      if (!id) return { error: 'data.metric_alert.id: missing' };
      const title = str(data.description_title) ?? str(obj(alert.alert_rule).name) ?? `metric alert ${id}`;
      return delivery({
        id: idOf('metric', id, action), title: `Sentry metric alert: ${title}`, ...(url ? { url } : {}),
        lines: [`A Sentry metric alert is ${action}: ${title}.`, str(data.description_text), url && `link: ${url}`],
        links: [{ kind: 'incident', ref: `sentry-metric:${id}` }],
        labels: ['sentry', `level:${action}`],
      });
    }
    return { skip: `a Sentry ${resource || 'delivery'} webhook: not an alert` };
  },
};

/** PagerDuty's V3 webhooks: `x-pagerduty-signature`, `v1=<hex>` (a list, comma-separated, while its secret rotates), each the HMAC-SHA256 of the body. */
const PAGERDUTY_TAKEN = ['incident.triggered', 'incident.reopened', 'incident.escalated'];
const pagerduty: SignalFormat = {
  id: 'pagerduty', header: 'x-pagerduty-signature', secretFrom: 'provider',
  signed(secret, body, signature) {
    if (signature === undefined) return false;
    const want = `v1=${hmacHex(secret, body)}`;
    return signature.split(',').map((s) => s.trim()).some((s) => same(s, want));
  },
  read(json) {
    const event = obj(obj(json).event), id = str(event.id), type = str(event.event_type);
    if (!id || !type) return { error: 'event.id and event.event_type: missing' };
    if (!PAGERDUTY_TAKEN.includes(type)) return { skip: `a PagerDuty ${type}: nothing to work on` };
    const data = obj(event.data), incident = str(data.id), service = str(obj(data.service).summary), urgency = str(data.urgency), priority = str(obj(data.priority).summary);
    const number = str(data.number), url = httpUrl(data.html_url), title = str(data.title) ?? 'an incident';
    return delivery({
      id: idOf(id), title: `PagerDuty ${number ? `#${number}` : 'incident'}: ${title}`, ...(url ? { url } : {}),
      lines: [`A PagerDuty incident was ${type.slice('incident.'.length)}: ${title}.`, service && `service: ${service}`, urgency && `urgency: ${urgency}`, priority && `priority: ${priority}`, url && `link: ${url}`],
      links: [service ? { kind: 'service', ref: service } : undefined, incident ? { kind: 'incident', ref: `pagerduty:${incident}` } : undefined],
      labels: ['pagerduty', urgency && `urgency:${urgency}`, priority && `priority:${priority.toLowerCase()}`],
    });
  },
};

/** Part 9: the header that carries a token format's secret as is. */
export const SIGNAL_TOKEN_HEADER = 'x-hopper-token';
const tokenHolds = (secret: string, _body: Buffer, token: string | undefined): boolean => token !== undefined && token.trim() !== '' && same(token.trim(), secret);

/**
 * CloudWatch alarms through an EventBridge rule and API destination (its connection's API key: name `x-hopper-token`,
 * value the hopper's secret). The event `CloudWatch Alarm State Change`: kept when its state is `ALARM`, once per event id
 * (EventBridge sends a retry with the same id).
 */
const cloudwatch: SignalFormat = {
  id: 'cloudwatch', header: SIGNAL_TOKEN_HEADER, secretFrom: 'hopper', signed: tokenHolds,
  read(json) {
    const event = obj(json), id = str(event.id), type = str(event['detail-type']);
    if (!id) return { error: 'id: missing (an EventBridge event)' };
    if (str(event.source) !== 'aws.cloudwatch' || type !== 'CloudWatch Alarm State Change') return { skip: `an EventBridge ${type ?? 'event'}: not a CloudWatch alarm` };
    const detail = obj(event.detail), name = str(detail.alarmName), state = obj(detail.state), value = str(state.value);
    if (!name || !value) return { error: 'detail.alarmName and detail.state.value: missing' };
    if (value !== 'ALARM') return { skip: `a CloudWatch alarm to ${value}: nothing to work on` };
    const region = str(event.region), account = str(event.account), config = obj(detail.configuration), description = str(config.description);
    const metrics = Array.isArray(config.metrics) ? config.metrics : [], namespace = str(obj(obj(obj(metrics[0]).metricStat).metric).namespace);
    const url = region && /^[a-z0-9-]+$/.test(region) ? `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#alarmsV2:alarm/${encodeURIComponent(name)}` : undefined;
    return delivery({
      id: idOf('alarm', id), title: `CloudWatch alarm ${name}${description ? `: ${description}` : ''}`, ...(url ? { url } : {}),
      lines: [`A CloudWatch alarm went to ALARM: ${name}.`, description, str(state.reason) && `reason: ${str(state.reason)}`, region && `region: ${region}`, namespace && `namespace: ${namespace}`, url && `link: ${url}`],
      links: [{ kind: 'incident', ref: `cloudwatch:${[account, region, name].filter(Boolean).join(':')}` }],
      labels: ['cloudwatch', region && `region:${region}`, namespace && `namespace:${namespace.toLowerCase()}`],
    });
  },
};

/**
 * Dynatrace problems through its custom webhook integration (a custom header `x-hopper-token`, the hopper's secret; a
 * custom payload of its placeholders: `PID`, `ProblemID`, `State`, `ProblemTitle`, `ProblemURL`, `ProblemSeverity`,
 * `ProblemImpact`, `ImpactedEntityNames`, `ProblemDetailsText`). Kept while `OPEN`, once per problem: an update of an open
 * problem is the kept Signal.
 */
const dynatrace: SignalFormat = {
  id: 'dynatrace', header: SIGNAL_TOKEN_HEADER, secretFrom: 'hopper', signed: tokenHolds,
  read(json) {
    const p = obj(json), pid = str(p.PID), state = str(p.State);
    if (!pid || !state) return { error: 'PID and State: missing (the Dynatrace payload\'s {PID} and {State})' };
    if (state !== 'OPEN') return { skip: `a Dynatrace problem ${state}: nothing to work on` };
    const title = str(p.ProblemTitle) ?? 'a problem', number = str(p.ProblemID), url = httpUrl(p.ProblemURL);
    const severity = str(p.ProblemSeverity), impact = str(p.ProblemImpact), entities = (str(p.ImpactedEntityNames) ?? '').split(',').map((e) => e.trim()).filter(Boolean).slice(0, 5);
    return delivery({
      id: idOf('problem', pid), title: `Dynatrace ${number ? `P-${number}` : 'problem'}: ${title}`, ...(url ? { url } : {}),
      lines: [`A Dynatrace problem is open: ${title}.`, str(p.ProblemDetailsText), entities.length ? `impacted: ${entities.join(', ')}` : undefined, severity && `severity: ${severity}`, impact && `impact: ${impact}`, url && `link: ${url}`],
      links: [...entities.map((e): SignalLink => ({ kind: 'service', ref: e })), { kind: 'incident', ref: `dynatrace:${pid}` }],
      labels: ['dynatrace', severity && `severity:${severity.toLowerCase()}`, impact && `impact:${impact.toLowerCase()}`],
    });
  },
};

const BY_ID: Record<SignalFormatId, SignalFormat> = { hopper, sentry, pagerduty, cloudwatch, dynatrace };

export const signalFormat = (id: SignalFormatId): SignalFormat => BY_ID[id];
