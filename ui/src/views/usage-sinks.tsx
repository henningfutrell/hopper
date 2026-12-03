// The usage sinks (issue #3076 part 3), in Settings → Usage pull, an admin's: each sends the answer of one usage stats or
// usage pull query to a webhook subscription every so many minutes. Listed with each one's last send; added or changed,
// removed and sent now through the daemon (POST /ui/api/usage-sinks, …/remove, …/send).
import { Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { emptySinkDraft, SINK_FORMATS, SINK_READS, sinkDraftOf, usageSinkBody, usageSinkLastLine, usageSinkSummary, type UsageSinkDraft } from '@/model/usage-sinks';
import type { UsageSinksView, WebhooksView } from '@/model/wire';
import { useHopper } from '@/store';

const refused = (e: unknown, what: string) => {
  if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
  toast.error(e instanceof RoleRefused ? `Only an admin ${what}` : (e as Error).message);
};

const QUERY_HINTS: Record<UsageSinkDraft['read'], string> = {
  stats: 'as GET /api/usage/stats takes it',
  pull: 'as GET /api/usage/pull takes it; the sink keeps the watermark',
  financials: 'as GET /api/usage/financials takes it; read as at each send, so range=day sends the day that just ended; JSON or CSV',
};

function SinkForm({ draft, webhooks, busy, onChange, onSave, onCancel }: { draft: UsageSinkDraft; webhooks: string[]; busy: boolean; onChange: (d: UsageSinkDraft) => void; onSave: () => void; onCancel: () => void }) {
  const checked = usageSinkBody(draft);
  const text = (key: keyof UsageSinkDraft, label: string, width = 'w-40', hint?: string) => (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-40">{label}</span>
      <Input className={`h-8 ${width}`} aria-label={label} disabled={busy} value={String(draft[key])} onChange={(e) => onChange({ ...draft, [key]: e.target.value })} />
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
  const choice = <T extends string>(label: string, options: readonly T[], value: T, pick: (v: T) => void) => (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      <span className="min-w-40">{label}</span>
      {options.map((o) => <Button key={o} size="sm" variant={o === value ? 'default' : 'outline'} aria-pressed={o === value} disabled={busy} onClick={() => pick(o)}>{o}</Button>)}
    </div>
  );
  return (
    <div data-slot="usage-sink-form" className="space-y-2 rounded-md border p-3">
      {text('name', 'Name')}
      {webhooks.length === 0
        ? <p className="text-xs text-muted-foreground">Add a webhook subscription on the Webhooks page first: a sink sends to its URL and signs with its secret.</p>
        : choice('Webhook', webhooks, draft.webhook, (webhook) => onChange({ ...draft, webhook }))}
      {choice('Read', SINK_READS, draft.read, (read) => onChange({ ...draft, read }))}
      {text('query', 'Query', 'w-96', QUERY_HINTS[draft.read])}
      {choice('Format', SINK_FORMATS, draft.format, (format) => onChange({ ...draft, format }))}
      {text('everyMinutes', 'Every', 'w-24', 'minutes, from 00:00 UTC: 60 each hour, 1440 each day')}
      <label className="flex items-center gap-2">
        <input type="checkbox" disabled={busy} checked={draft.monthly} onChange={(e) => onChange({ ...draft, monthly: e.target.checked })} />
        Monthly: on the first of each month at 00:00 UTC, in place of Every
      </label>
      {text('retries', 'Tries again', 'w-24', 'after a failed send, 0 to 10')}
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-40">Quiet hours</span>
        <Input className="h-8 w-20" aria-label="Quiet from" placeholder="22:00" disabled={busy} value={draft.quietFrom} onChange={(e) => onChange({ ...draft, quietFrom: e.target.value })} />
        <span>to</span>
        <Input className="h-8 w-20" aria-label="Quiet to" placeholder="06:00" disabled={busy} value={draft.quietTo} onChange={(e) => onChange({ ...draft, quietTo: e.target.value })} />
        <Input className="h-8 w-40" aria-label="Quiet time zone" disabled={busy} value={draft.quietZone} onChange={(e) => onChange({ ...draft, quietZone: e.target.value })} />
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" disabled={busy} checked={draft.on} onChange={(e) => onChange({ ...draft, on: e.target.checked })} />
        On
      </label>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !checked.ok} onClick={onSave}>Save sink</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

/** Read when shown, with the webhook subscriptions a sink may name. */
export function UsageSinks() {
  const [view, setView] = useState<UsageSinksView | null>(null);
  const [webhooks, setWebhooks] = useState<string[]>([]);
  const [draft, setDraft] = useState<UsageSinkDraft | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<UsageSinksView>('/api/usage-sinks').then((v) => { if (v?.sinks) setView(v); }, () => {});
    get<WebhooksView>('/api/webhooks').then((w) => setWebhooks((w?.subscriptions ?? []).map((s) => s.name)), () => {});
  }, []);
  const act = async (path: string, body: unknown, what: string, done: (r: unknown) => void) => {
    setBusy(true);
    try { done(await post(path, body)); } catch (e) { refused(e, what); }
    setBusy(false);
  };
  const save = () => {
    const checked = draft && usageSinkBody(draft);
    if (!checked?.ok) return;
    void act('/ui/api/usage-sinks', checked.body, 'changes the usage sinks', (v) => { setView(v as UsageSinksView); setDraft(null); toast.success('Usage sink saved'); });
  };
  const sendNow = (name: string) => void act('/ui/api/usage-sinks/send', { name }, 'sends a usage sink', (r) => {
    const a = r as { ok: boolean; rows?: number; empty?: boolean; error?: string };
    if (a.ok) toast.success(a.empty ? 'No new usage events: nothing sent' : `Sent ${a.rows ?? 0} rows`); else toast.error(`The send failed: ${a.error ?? 'no answer'}`);
    void get<UsageSinksView>('/api/usage-sinks').then(setView, () => {});
  });
  return (
    <Panel title="Usage sinks" icon={Send} className="max-w-3xl">
      <div data-slot="usage-sinks" className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          A usage sink sends the answer of one usage stats, usage pull or financials query to a webhook subscription on a schedule, signed with its secret.
          A financials sink is a scheduled summary: a daily sink of range=day sends the day that just ended.
          A pull sink sends only the events kept since its last send. Never the text of a prompt or an answer.
        </p>
        {!view ? <p className="text-muted-foreground">Loading…</p> : view.sinks.length === 0 && !draft ? <p className="text-muted-foreground">No usage sinks.</p> : null}
        {view?.sinks.map((s) => (
          <div key={s.name} data-slot="usage-sink" className="space-y-1 rounded-md border p-3">
            <p className="font-medium">{s.name}</p>
            <p>{usageSinkSummary(s)}</p>
            <p className="text-xs text-muted-foreground">{usageSinkLastLine(s.last)}</p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => sendNow(s.name)}>Send now</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft(sinkDraftOf(s))}>Change</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void act('/ui/api/usage-sinks/remove', { name: s.name }, 'removes a usage sink', (v) => setView(v as UsageSinksView))}>Remove</Button>
            </div>
          </div>
        ))}
        {draft
          ? <SinkForm draft={draft} webhooks={webhooks} busy={busy} onChange={setDraft} onSave={save} onCancel={() => setDraft(null)} />
          : <Button size="sm" disabled={busy || !view} onClick={() => setDraft(emptySinkDraft(webhooks[0]))}>Add a sink</Button>}
      </div>
    </Panel>
  );
}
