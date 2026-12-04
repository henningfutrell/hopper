// Meeting Signal formats (issue #3164 part 11, design.md "Signals: meeting formats, Zoom and notes"): a meeting's summary,
// notes or transcript is a Signal of its meeting. The meeting is its `thread` link, so a later summary of the same meeting
// is the same group, and the http URLs its text holds (a pull request, an issue) are links too, so a meeting about a pull
// request groups with that pull request's Signals. No person's name, id or address is kept: not the host, not a speaker. Pure.
import { cut, delivery, hmacHex, headerOf, idOf, linksOfText, obj, same, str, urlsOf, type FormatRead } from './signal-format-parts.ts';
import { signalSignatureHolds, SIGNAL_SIGNATURE_HEADER } from './signal-webhook.ts';
import type { SignalFormat } from './signal-formats.ts';

/** Zoom asks to refuse a request older than this (a replay of a signed request), as Slack does. */
const ZOOM_WINDOW_S = 300;

const strings = (v: unknown, n: number): string[] => (Array.isArray(v) ? v.map(str).filter((s): s is string => s !== undefined).slice(0, n) : []);

/**
 * A Zoom app's webhooks: `x-zm-signature`, `v0=<hex>`, the HMAC-SHA256 of `v0:<x-zm-request-timestamp>:<body>` under the
 * app's secret token. Its URL check (`endpoint.url_validation`) is answered with the plain token and its HMAC under the
 * secret token. Kept: a meeting's summary (`meeting.summary_completed`, AI Companion), once per meeting (its uuid): the
 * summary's overview, details and next steps. A transcript's own event carries no text, only a download link that needs
 * a token the hopper does not hold: it is skipped.
 */
export const zoom: SignalFormat = {
  id: 'zoom', header: 'x-zm-signature', secretFrom: 'provider',
  signed(secret, body, signature, at) {
    const ts = at && headerOf(at.headers, 'x-zm-request-timestamp');
    if (signature === undefined || !ts || !/^\d+$/.test(ts) || !at) return false;
    const seconds = ts.length > 11 ? Number(ts) / 1000 : Number(ts);
    if (Math.abs(at.now.getTime() / 1000 - seconds) > ZOOM_WINDOW_S) return false;
    return same(signature.trim(), `v0=${hmacHex(secret, `v0:${ts}:${body.toString('utf8')}`)}`);
  },
  read(json, _headers, secret): FormatRead {
    const p = obj(json), event = str(p.event), payload = obj(p.payload);
    if (event === 'endpoint.url_validation') {
      const plainToken = str(payload.plainToken);
      if (!plainToken || secret === undefined) return { error: 'payload.plainToken: missing (Zoom\'s URL check)' };
      return { answer: { plainToken, encryptedToken: hmacHex(secret, plainToken) } };
    }
    if (event !== 'meeting.summary_completed') return { skip: `a Zoom ${event ?? 'event'}: only a meeting's summary is kept` };
    const o = obj(payload.object), uuid = str(o.meeting_uuid);
    if (!uuid) return { error: 'payload.object.meeting_uuid: missing (a Zoom meeting summary)' };
    const topic = str(o.summary_title) ?? str(o.meeting_topic) ?? 'a meeting';
    const details = (Array.isArray(o.summary_details) ? o.summary_details : []).slice(0, 50).map((d) => {
      const label = str(obj(d).label), text = str(obj(d).summary);
      return text && (label ? `${label}: ${text}` : text);
    }).filter((d): d is string => !!d);
    const steps = strings(o.next_steps, 50), overview = str(o.summary_overview), content = str(o.summary_content);
    const lines = [overview, ...details, content, steps.length ? 'Next steps:' : undefined, ...steps.map((s) => `- ${s}`)];
    const meeting = str(o.meeting_id), start = str(o.meeting_start_time);
    return delivery({
      id: idOf('summary', uuid), title: `Zoom meeting: ${cut(topic, 200)}`,
      lines: [...lines, '', `A Zoom meeting summary${meeting ? `, meeting ${meeting}` : ''}${start ? `, started ${start}` : ''}.`],
      links: [{ kind: 'thread', ref: `zoom:${uuid}` }, ...linksOfText(urlsOf(lines.filter((l): l is string => !!l).join('\n')))],
      labels: ['zoom', 'meeting'],
    });
  },
  // Zoom wants a 200 (or 204) within three seconds; a 202 reads to it as a failed delivery.
  acknowledge: () => ({}),
};

/** A transcript as a notes tool sends it: one text, or segments of which only the text is kept (a speaker is a person). */
function transcriptOf(v: unknown): string | undefined {
  if (typeof v === 'string') return str(v);
  if (!Array.isArray(v)) return undefined;
  const text = v.slice(0, 5000).map((s) => (typeof s === 'string' ? str(s) : str(obj(s).text))).filter((s): s is string => s !== undefined).join('\n');
  return text || undefined;
}

/**
 * Meeting notes or a transcript from any notes tool (through an automation of its own, or a script), in the hopper's own
 * signed JSON: `id` (the idempotency key), `title`, and at least one of `summary`, `notes`, `actionItems`, `transcript`;
 * `meeting` (its own id, the Signal's meeting link), `url`, `labels`, `repo`, `priority` as for the hopper's format.
 */
export const transcript: SignalFormat = {
  id: 'transcript', header: SIGNAL_SIGNATURE_HEADER, secretFrom: 'hopper',
  signed: signalSignatureHolds,
  read(json): FormatRead {
    const p = obj(json), id = str(p.id), title = str(p.title);
    if (!id || !title) return { error: 'id and title: missing (meeting notes)' };
    const summary = str(p.summary), notes = str(p.notes), items = strings(p.actionItems, 100), said = transcriptOf(p.transcript);
    if (!summary && !notes && !items.length && !said) return { error: 'summary, notes, actionItems or transcript: one of them is needed' };
    const lines = [summary, notes, items.length ? 'Action items:' : undefined, ...items.map((i) => `- ${i}`), said && 'Transcript:', said];
    const meeting = str(p.meeting), url = str(p.url), repo = str(p.repo), priority = typeof p.priority === 'number' ? p.priority : undefined;
    return delivery({
      id: idOf(id), title: `Meeting: ${cut(title, 280)}`, ...(url ? { url } : {}), ...(repo ? { repo } : {}), ...(priority !== undefined ? { priority } : {}), lines,
      links: [meeting ? { kind: 'thread', ref: `meeting:${meeting}` } : undefined, ...linksOfText(urlsOf(lines.filter((l): l is string => !!l).join('\n')))],
      labels: ['meeting', ...strings(p.labels, 19)],
    });
  },
};
