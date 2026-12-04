// Chat Signal formats (issue #3164 part 10, design.md "Signals: chat formats, Slack and Teams"): a chat message that
// names the app is a Signal of its thread. The thread is its link, so later messages of the same thread group with it, and
// the http URLs its text holds (a pull request, an issue) are links too, so a chat thread about a pull request groups with
// that pull request's Signals. The sender's id and name are not kept: the Signal names the channel and the thread only. Pure.
import { cut, delivery, hmacHex, headerOf, idOf, linksOfText, obj, same, str, type FormatRead } from './signal-format-parts.ts';
import type { SignalFormat } from './signal-formats.ts';

/** Slack refuses a request older than this; so does the hopper (a replay of a signed request). */
const SLACK_WINDOW_S = 300;

const decode = (s: string): string => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const squash = (s: string): string => s.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
const firstLine = (s: string): string => cut(s.split('\n').find((l) => l.trim()) ?? '', 120);

/** A message's text: `title`, its links by their label; `body`, each link's label and URL; `urls`, the http URLs it holds. */
interface Text { title: string; body: string; urls: string[] }

/** Slack's markup: `<@U…>` a person (`@someone`; the app's own mention goes), `<#C…|name>` a channel, `<url|label>` a link. */
function slackText(raw: string): Text {
  const urls: string[] = [];
  const render = (withUrl: boolean) => squash(decode(raw.replace(/^\s*<@[A-Z0-9]+>\s*/, '').replace(/<([^<>]+)>/g, (_m, inner: string) => {
    const [target = '', label] = inner.split('|');
    if (target.startsWith('@')) return '@someone';
    if (target.startsWith('#')) return `#${label ?? 'a channel'}`;
    if (target.startsWith('!')) return `@${label ?? target.slice(1)}`;
    if (/^https?:\/\//.test(target)) {
      if (withUrl && !urls.includes(target)) urls.push(target);
      return label && label !== target ? (withUrl ? `${label} (${target})` : label) : target;
    }
    return label ?? target;
  })));
  const body = render(true);
  return { title: render(false), body, urls };
}

/** Teams' HTML: `<at>…</at>` a mention (`@someone`; the app's own, first, goes), `<a href>` a link, other tags dropped. */
function teamsText(raw: string): Text {
  const urls: string[] = [];
  const render = (withUrl: boolean) => squash(decode(raw.replace(/^\s*<at>[^<]*<\/at>\s*/, '').replace(/<at>[^<]*<\/at>/g, '@someone')
    .replace(/<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>(.*?)<\/a>/gis, (_m, href: string, label: string) => {
      const url = decode(href), text = label.replace(/<[^>]+>/g, '').trim();
      if (withUrl && !urls.includes(url)) urls.push(url);
      return text && text !== url ? (withUrl ? `${text} (${url})` : text) : url;
    })
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, '')));
  const body = render(true);
  for (const m of body.matchAll(/https?:\/\/[^\s<>"()]+/g)) if (!urls.includes(m[0])) urls.push(m[0]);
  return { title: render(false), body, urls };
}

/**
 * Slack's Events API: `x-slack-signature`, `v0=<hex>`, the HMAC-SHA256 of `v0:<x-slack-request-timestamp>:<body>` under
 * the app's signing secret, at most five minutes old. Its URL check is answered with its challenge. Kept: a mention of the
 * app (`app_mention`), and a direct message to it (`message` in an `im`), once per event id (Slack retries with the same).
 */
export const slack: SignalFormat = {
  id: 'slack', header: 'x-slack-signature', secretFrom: 'provider',
  signed(secret, body, signature, at) {
    const ts = at && headerOf(at.headers, 'x-slack-request-timestamp');
    if (signature === undefined || !ts || !/^\d+$/.test(ts) || !at) return false;
    if (Math.abs(at.now.getTime() / 1000 - Number(ts)) > SLACK_WINDOW_S) return false;
    return same(signature.trim(), `v0=${hmacHex(secret, `v0:${ts}:${body.toString('utf8')}`)}`);
  },
  read(json): FormatRead {
    const p = obj(json), type = str(p.type);
    if (type === 'url_verification') {
      const challenge = str(p.challenge);
      return challenge ? { answer: { challenge } } : { error: 'challenge: missing (Slack\'s URL check)' };
    }
    if (type !== 'event_callback') return { skip: `a Slack ${type ?? 'delivery'}: not a message` };
    const id = str(p.event_id), team = str(p.team_id), e = obj(p.event), kind = str(e.type), channel = str(e.channel), ts = str(e.ts);
    if (!id || !team) return { error: 'event_id and team_id: missing (a Slack event)' };
    const dm = kind === 'message' && str(e.channel_type) === 'im';
    if (kind !== 'app_mention' && !dm) return { skip: `a Slack ${kind ?? 'event'}: only a mention of the app or a direct message to it is kept` };
    if (str(e.bot_id) || str(e.subtype)) return { skip: `a Slack ${str(e.subtype) ?? 'bot'} message: not a person's new message` };
    if (!channel || !ts) return { error: 'event.channel and event.ts: missing' };
    const text = slackText(str(e.text) ?? ''), thread = str(e.thread_ts) ?? ts;
    return delivery({
      id: idOf('event', id), title: `Slack: ${firstLine(text.title) || 'a message'}`,
      lines: [text.body, '', `A Slack ${dm ? 'direct message to the app' : 'mention of the app'}, in channel ${channel}, thread ${thread}.`],
      links: [{ kind: 'thread', ref: `slack:${team}/${channel}/${thread}` }, ...linksOfText(text.urls)],
      labels: ['slack', `channel:${channel.toLowerCase()}`],
    });
  },
};

/**
 * Teams' outgoing webhook: `authorization`, `HMAC <base64>`, the HMAC-SHA256 of the body under its security token (base64,
 * as Teams shows it). Teams sends a message that names the webhook, and shows the answer in the channel. Kept once per
 * message id.
 */
export const teams: SignalFormat = {
  id: 'teams', header: 'authorization', secretFrom: 'provider',
  signed(secret, body, signature) {
    if (signature === undefined || !signature.startsWith('HMAC ')) return false;
    const want = `HMAC ${Buffer.from(hmacHex(Buffer.from(secret, 'base64'), body), 'hex').toString('base64')}`;
    return same(signature.trim(), want);
  },
  read(json): FormatRead {
    const p = obj(json), type = str(p.type), id = str(p.id);
    if (type !== 'message') return { skip: `a Teams ${type ?? 'activity'}: not a message` };
    const conversation = str(obj(p.conversation).id);
    if (!id || !conversation) return { error: 'id and conversation.id: missing (a Teams message)' };
    const text = teamsText(str(p.text) ?? '');
    return delivery({
      id: idOf('message', id), title: `Teams: ${firstLine(text.title) || 'a message'}`,
      lines: [text.body, '', 'A Teams message that names the outgoing webhook.'],
      links: [{ kind: 'thread', ref: `teams:${conversation}` }, ...linksOfText(text.urls)],
      labels: ['teams'],
    });
  },
  acknowledge: ({ replayed }) => ({
    type: 'message',
    text: replayed ? 'The hopper already keeps this message as a Signal.' : 'The hopper keeps this message as a Signal. A person approves it in Intake before it becomes a job.',
  }),
};
