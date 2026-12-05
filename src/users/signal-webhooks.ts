// One user's signed webhooks (issue #3164 part 3, design.md "Signals: signed webhooks"): each `signed-webhook` job source
// the user's plugins config names, its signing secret — a system secret of the user's vault, made by the hopper and
// answered once, a second make rotates it — and each delivery, taken only when its signature holds under that secret:
// kept as a Signal once per its id (a delivery sent again is the kept one, on any hopper of the database), pending.
// The check is node:crypto's HMAC and timingSafeEqual, as for GitHub's deliveries (`signatureHolds`). Issue #3294 part 6:
// each source's format is a `signal-format` plugin instance, by its name, which the plugin host answers guarded (`format`).
import { randomBytes, randomUUID } from 'node:crypto';
import type { Clock } from '../domain/ports.ts';
import { signalWebhookSecret, SIGNAL_WEBHOOK_PATH, SIGNED_WEBHOOK, webhookSignal, type SignalDelivery } from '../domain/signal-webhook.ts';
import { SIGNAL_FORMATS } from '../domain/signal-formats.ts';
import type { SignalFormatPlugin } from '../domain/plugin-signal-formats.ts';
import type { IntakeSignal } from '../domain/signals.ts';
import type { SourceStatus } from '../domain/sources.ts';
import type { UserStore } from '../domain/store.ts';
import { DEFAULT_WAITING_ROOM, effectiveRoom } from '../domain/waiting-room.ts';
import { signalRuleFor } from '../domain/signal-rules.ts';
import { SecretUnreadable } from '../secrets/sealer.ts';
import type { SystemSecrets } from '../vault/system.ts';

/** One signed webhook as a person sees it: where to send, and its secret's metadata, never its value. */
export interface SignalWebhookView {
  source: string;
  path: string;
  header: string;
  /** Part 8: the format of its deliveries (issue #3294 part 6: a Signal format instance's name), and who makes its signing secret (the hopper, or the provider: an admin sets it). */
  format: string;
  secretFrom: 'hopper' | 'provider';
  /** Issue #3294 part 6: why its format does not run (no such instance, or one that cannot run); then `header` is empty and it takes no delivery. */
  problem?: string;
  secret: { set: boolean; setBy?: string; setAt?: string; last4?: string };
}

/** A change refused: 400, the wrong action for its format; 404, no such source; 503, no secret can be kept now (no master key). */
export type SignalWebhookChange = (SignalWebhookView & { generatedSecret?: string }) | { refused: 400 | 404 | 503; error: string };

/** How a person changes a secret: `make` (the hopper's format), `set` with the provider's `value` (a provider's), `remove`. */
export type SignalWebhookAction = { action: 'make' | 'remove' } | { action: 'set'; value: string };

/** What a delivery came to: `none`, no source of that name with a secret here; `refused`, the signature does not hold. */
export type SignalReceipt =
  | { kind: 'none' } | { kind: 'refused'; why: string }
  | { kind: 'taken'; status: 200 | 202 | 400 | 403 | 503; body: Record<string, unknown> };

export interface SignalWebhooks {
  view(): { webhooks: SignalWebhookView[]; problem?: string };
  /**
   * `make`: a new secret, answered once (a second make rotates it); `set`: the secret the provider made, never answered;
   * `remove`: none, so the source takes nothing.
   */
  change(source: string, change: SignalWebhookAction, by: string): SignalWebhookChange;
  receive(source: string, headers: Record<string, string | string[] | undefined>, body: Buffer): SignalReceipt;
}

const header = (h: Record<string, string | string[] | undefined>, name: string): string | undefined => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};

export function createSignalWebhooks(o: {
  system: Pick<SystemSecrets, 'open' | 'meta' | 'keep' | 'drop' | 'problem'>;
  store: Pick<UserStore, 'signals' | 'settings'>;
  sources: () => SourceStatus[];
  clock: Clock;
  /** A new Signal was kept (issue #3175 part 6): the fast path of the waits on its links. */
  received?: (signal: IntakeSignal) => void;
  /** The Signal format plugin instance of a name (issue #3294 part 6), guarded; or why none runs. */
  format: (name: string) => SignalFormatPlugin | { problem: string };
  /** The Signal formats the behavior taxonomy names (issue #3294 part 2): a delivery of another bundled format is refused, 403. */
  formatsOn?: () => readonly string[];
}): SignalWebhooks {
  const formats = (): Map<string, string> => new Map(o.sources().filter((s) => s.kind === SIGNED_WEBHOOK).map((s) => {
    const f = s.detail.format;
    return [s.name, typeof f === 'string' && f !== '' ? f : 'hopper'];
  }));
  const names = (): string[] => [...formats().keys()];
  /** A bundled format the taxonomy leaves out is off; a format of another name is the admin's, which its role turns off. */
  const off = (name: string): boolean => o.formatsOn !== undefined && (SIGNAL_FORMATS as readonly string[]).includes(name) && !o.formatsOn().includes(name);
  const viewOf = (source: string): SignalWebhookView => {
    const meta = o.system.meta(signalWebhookSecret(source)), name = formats().get(source) ?? 'hopper', format = o.format(name);
    return {
      source, path: `${SIGNAL_WEBHOOK_PATH}/${source}`, format: name,
      ...('problem' in format ? { header: '', secretFrom: 'hopper' as const, problem: format.problem } : { header: format.header, secretFrom: format.secretFrom }),
      secret: meta ? { set: true, setBy: meta.setBy, setAt: meta.setAt, ...(meta.last4 ? { last4: meta.last4 } : {}) } : { set: false },
    };
  };
  return {
    view() {
      const problem = o.system.problem();
      return { webhooks: names().map(viewOf), ...(problem ? { problem } : {}) };
    },
    change(source, change, by) {
      const id = formats().get(source);
      if (!id) return { refused: 404, error: `no signed-webhook job source ${source}: add one to the plugins config first` };
      if (change.action === 'remove') { o.system.drop(signalWebhookSecret(source), by); return viewOf(source); }
      const f = o.format(id);
      if ('problem' in f) return { refused: 400, error: f.problem };
      const from = f.secretFrom;
      if (change.action === 'make' && from === 'provider') return { refused: 400, error: `the ${id} format's signing secret is made by ${id}: set it (action set, with its value)` };
      if (change.action === 'set' && from === 'hopper') return { refused: 400, error: 'the hopper makes this signing secret: make it (action make)' };
      const problem = o.system.problem();
      if (problem) return { refused: 503, error: problem };
      const value = change.action === 'set' ? change.value : randomBytes(32).toString('hex');
      const r = o.system.keep(signalWebhookSecret(source), value, by, { rotated: true });
      if (!r.ok) return { refused: 503, error: r.error };
      return change.action === 'set' ? viewOf(source) : { ...viewOf(source), generatedSecret: value };
    },
    receive(source, headers, body) {
      const id = formats().get(source);
      if (!id) return { kind: 'none' };
      const format = o.format(id);
      let secret: string | undefined;
      try {
        secret = o.system.open(signalWebhookSecret(source), 'a signed webhook delivery');
      } catch (e) {
        if (e instanceof SecretUnreadable) return { kind: 'taken', status: 503, body: { error: 'the signing secret cannot be opened' } };
        throw e;
      }
      if (secret === undefined) return { kind: 'none' };
      if ('problem' in format) return { kind: 'taken', status: 503, body: { error: `the Signal format ${id} of this webhook cannot run` } };
      const signature = header(headers, format.header);
      if (!format.signed(secret, body, signature, { headers, now: o.clock.now() })) return { kind: 'refused', why: signature === undefined ? 'no signature' : 'the signature does not hold' };
      if (off(id)) return { kind: 'taken', status: 403, body: { error: `the ${id} Signal format is off in the behavior taxonomy` } };
      let json: unknown;
      try {
        json = JSON.parse(body.toString('utf8'));
      } catch {
        return { kind: 'taken', status: 400, body: { error: 'the body is no JSON' } };
      }
      // Part 8: a provider's format reads its own JSON; a resolve or a ping is skipped, answered 200, and keeps nothing.
      const read = format.read(json, headers, secret);
      if ('error' in read) return { kind: 'taken', status: 400, body: { error: read.error } };
      if ('skip' in read) return { kind: 'taken', status: 200, body: { skipped: read.skip } };
      if ('answer' in read) return { kind: 'taken', status: 200, body: read.answer };
      const { signal, replayed } = keepDelivery(o, source, SIGNED_WEBHOOK, read.delivery);
      // Part 10: a provider that shows the answer (Teams, in the channel) gets its message, 200; part 11: Zoom wants a 200.
      if (format.acknowledge) return { kind: 'taken', status: 200, body: { ...(format.acknowledge({ replayed }) ?? {}), signal: signal.id, key: signal.key } };
      return { kind: 'taken', status: replayed ? 200 : 202, body: { signal: signal.id, key: signal.key, ...(replayed ? { replayed: true } : {}) } };
    },
  };
}

/**
 * Keeps a delivery of the source `source` of `kind` as a pending Signal, once per its id (part 12: an MCP tool's item too):
 * hot or wait by the room's labels for its repository, hot by a hot Signal rule (part 4), whose job's fast path is given at
 * intake (`recordSignal`). A new one is told to `received` (issue #3175 part 6).
 */
export function keepDelivery(o: { store: Pick<UserStore, 'signals' | 'settings'>; clock: Clock; received?: (signal: IntakeSignal) => void }, source: string, kind: string, d: SignalDelivery): { signal: IntakeSignal; replayed: boolean } {
  const room = effectiveRoom(o.store.settings.getWaitingRoom() ?? DEFAULT_WAITING_ROOM, { source: { source, kind, key: '', ...(d.repo ? { repo: d.repo } : {}) } });
  const draft = webhookSignal(source, d, room, kind);
  if (signalRuleFor(o.store.settings.getSignalRules()?.rules ?? [], draft, 'hot')) draft.hot = true;
  const kept = o.store.signals.record(draft, `sig_${randomUUID()}`, o.clock.now().toISOString());
  if (!kept.replayed) o.received?.(kept.signal);
  return kept;
}
