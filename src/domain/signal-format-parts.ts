// The parts every Signal format (issue #3164 parts 8–10, `signal-formats.ts`) reads a provider's delivery with: a
// constant-time compare, a lenient read of the provider's JSON, and the delivery a read comes to. Pure.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { signalDelivery, SIGNAL_TEXT_MAX, type SignalDelivery } from './signal-webhook.ts';
import { linksOfUrl, type SignalLink } from './signals.ts';

/** What a delivery's body comes to: a delivery to keep, a skip (with why: answered 200, nothing kept), an answer the
 * provider asked for (200, as is, nothing kept; part 10: Slack's URL check), or an error (400). */
export type FormatRead = { delivery: SignalDelivery } | { skip: string } | { answer: Record<string, unknown> } | { error: string };

export type Headers = Record<string, string | string[] | undefined>;

export const hmacHex = (secret: string | Buffer, body: Buffer | string): string => createHmac('sha256', secret).update(body).digest('hex');
export const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
export const headerOf = (h: Headers, name: string): string | undefined => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};

export type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
export const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined);
export const httpUrl = (v: unknown): string | undefined => {
  const s = str(v);
  return s && /^https?:\/\//.test(s) && s.length <= 2000 ? s : undefined;
};
/** An id fit for a delivery's: printable ASCII, no spaces, at most 200. */
export const idOf = (...parts: string[]): string => parts.join('-').replace(/[^\x21-\x7e]/g, '_').slice(0, 200);
export const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Part 10: the links of the http URLs a message's text holds (a pull request, an issue), at most 10 URLs. */
export function linksOfText(urls: readonly string[]): SignalLink[] {
  return urls.slice(0, 10).flatMap((u) => linksOfUrl(u));
}

/** Part 11: the http URLs a plain text holds, in order, each once. */
export const urlsOf = (text: string): string[] => [...new Set([...text.matchAll(/https?:\/\/[^\s<>"()]+/g)].map((m) => m[0].replace(/[.,;:!?]+$/, '')))];

export function delivery(d: {
  id: string; title: string; lines: (string | undefined)[]; url?: string; links: (SignalLink | undefined)[]; labels: (string | undefined)[];
  /** Part 11: as the hopper's own format names them (the meeting notes format). */
  repo?: string; priority?: number;
}): FormatRead {
  const seen = new Set<string>();
  const links = d.links.filter((l): l is SignalLink => l !== undefined).map((l) => ({ kind: l.kind, ref: cut(l.ref.toLowerCase(), 300) }))
    .filter((l) => !seen.has(`${l.kind}:${l.ref}`) && seen.add(`${l.kind}:${l.ref}`)).slice(0, 20);
  const parsed = signalDelivery.safeParse({
    id: d.id, title: cut(d.title, 300), body: cut(d.lines.filter((l) => l !== undefined).join('\n'), SIGNAL_TEXT_MAX), ...(d.url ? { url: d.url } : {}),
    links, labels: d.labels.filter((l): l is string => l !== undefined).map((l) => cut(l, 100)),
    ...(d.repo ? { repo: d.repo } : {}), ...(d.priority !== undefined ? { priority: d.priority } : {}),
  });
  return parsed.success ? { delivery: parsed.data } : { error: parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') };
}
