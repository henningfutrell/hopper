// The Signals' settings (issue #3164 part 7, design.md "Signals: the UI"), in Settings → Waiting room, an admin's: each
// signed webhook — where its deliveries go, the header of their signature, and its signing secret, made here and shown
// once, rotated or removed — and the Signal rules, saved whole. A signed webhook is a `signed-webhook` job source: add one
// in the plugins config. The rules apply at the next sync and to the next delivery.
import { Copy, KeyRound, Plus, Radio, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Confirm } from '@/components/confirm';
import { FIELD } from '@/components/plugin-form';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { cn } from '@/lib/utils';
import { FORMAT_NAMES, ruleDraftOf, rulesOf, type RuleDraft, type SignalWebhookView } from '@/model/signals';
import { useHopper } from '@/store';
import { useCanAdmin } from '@/store/selectors';
import type { SignalRules } from '../../../src/domain/signal-rules.ts';

const copy = (value: string) => navigator.clipboard?.writeText(value).then(() => toast.success('Copied'), () => toast.error('Clipboard blocked: select and copy it'));

const refusedText = (e: unknown, what: string): string => {
  if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
  return e instanceof RoleRefused ? `Only an admin ${what}` : (e as Error).message;
};

const secretLine = (s: SignalWebhookView['secret'], provider: boolean): string =>
  s.set ? `Signing secret …${s.last4 ?? '????'}${s.setBy ? `, ${provider ? 'set' : 'made'} by ${s.setBy}` : ''}${s.setAt ? ` on ${s.setAt.slice(0, 10)}` : ''}.` : `It has no signing secret: the webhook takes no delivery until you ${provider ? 'set the one the provider made' : 'make one'}.`;

function Webhook({ w, problem, onSaved }: { w: SignalWebhookView; problem?: string; onSaved: (w: SignalWebhookView) => void }) {
  const admin = useCanAdmin();
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<string | undefined>();
  const [value, setValue] = useState('');
  const url = `${window.location.origin}${w.path}`;
  const format = FORMAT_NAMES[w.format ?? 'hopper'] ?? { name: w.format ?? 'hopper', signature: '<its signature>' }, provider = w.secretFrom === 'provider';
  const change = async (action: 'make' | 'set' | 'remove') => {
    setBusy(true);
    try {
      const { generatedSecret, ...next } = await post<SignalWebhookView & { generatedSecret?: string }>('/ui/api/waiting-room/signal-webhooks', { source: w.source, action, ...(action === 'set' ? { value: value.trim() } : {}) });
      onSaved(next);
      setMade(generatedSecret);
      if (action === 'set') { setValue(''); toast.success('Signing secret set'); }
      if (action === 'remove') toast.success('Signing secret removed');
    } catch (e) {
      toast.error(refusedText(e, 'changes a signed webhook'));
    }
    setBusy(false);
  };
  return (
    <li data-signal-webhook={w.source} className="space-y-2 rounded-lg border p-3">
      <div className="font-medium">{w.source}</div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="min-w-24 text-muted-foreground">URL</span><code className="font-mono break-all select-all">{url}</code>
        <Button size="icon-xs" variant="ghost" aria-label="Copy URL" onClick={() => void copy(url)}><Copy /></Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="min-w-24 text-muted-foreground">Format</span><span>{format.name}</span>
      </div>
      {w.problem && <p role="alert" className="text-xs text-destructive">{w.problem}. It takes no delivery: add the Signal format in Settings → Plugins, or change the source's format.</p>}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="min-w-24 text-muted-foreground">Signature</span><code className="font-mono">{w.header}: {format.signature}</code>
      </div>
      <p className="text-xs"><KeyRound className="mr-1 inline size-3" />{secretLine(w.secret, provider)}</p>
      {made !== undefined && (
        <div role="alert" className="space-y-2 rounded-lg border border-warn p-3">
          <div className="text-sm font-medium">New signing secret</div>
          <div className="text-xs text-muted-foreground">Shown once. Give it to the sender now: the hopper keeps it encrypted and never shows it again.</div>
          <code data-generated-secret className="block font-mono text-xs break-all select-all">{made}</code>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => void copy(made)}><Copy />Copy</Button>
            <Button size="sm" onClick={() => setMade(undefined)}>Done</Button>
          </div>
        </div>
      )}
      {admin && (
        <div className="flex flex-wrap gap-2">
          {provider ? (
            <>
              <Input type="password" autoComplete="off" className="h-8 max-w-xs" aria-label={`Signing secret of ${w.source}`} placeholder={`The secret ${format.name.split(' ')[0]} shows`} value={value} onChange={(e) => setValue(e.target.value)} />
              <Button size="sm" disabled={busy || problem !== undefined || value.trim().length < 16} onClick={() => void change('set')}>Set secret</Button>
            </>
          ) : <Button size="sm" disabled={busy || problem !== undefined} onClick={() => void change('make')}>{w.secret.set ? 'Rotate secret' : 'Make secret'}</Button>}
          {w.secret.set && (
            <Confirm title={`Remove the signing secret of ${w.source}?`} description={`The webhook takes no delivery until you ${provider ? 'set' : 'make'} a new secret.`} action="Remove" onConfirm={() => void change('remove')}>
              <Button size="sm" variant="outline" disabled={busy}><Trash2 />Remove secret</Button>
            </Confirm>
          )}
        </div>
      )}
    </li>
  );
}

function Webhooks() {
  const [view, setView] = useState<{ webhooks: SignalWebhookView[]; problem?: string } | null>(null);
  useEffect(() => { get<{ webhooks: SignalWebhookView[]; problem?: string }>('/api/waiting-room/signal-webhooks').then((v) => { if (Array.isArray(v?.webhooks)) setView(v); }, () => {}); }, []);
  const saved = (w: SignalWebhookView) => setView((v) => (v ? { ...v, webhooks: v.webhooks.map((x) => (x.source === w.source ? w : x)) } : v));
  return (
    <div data-slot="signal-webhooks" className="space-y-2 text-sm">
      <p className="font-medium">Signed webhooks</p>
      <p className="text-xs text-muted-foreground">
        A service sends work to the hopper as a JSON delivery to a signed webhook. Each delivery is a Signal that waits in Intake as a request until a person,
        or a Signal rule that approves, approves it. A delivery sent again with the same id is kept once. To add a signed webhook, add a signed-webhook job source in Settings → Plugins; its format option takes Sentry alerts, PagerDuty incidents, Slack mentions (the Events API), Teams messages (an outgoing webhook) or Zoom meeting summaries in place of the hopper's own JSON, or a Signal format of your own from Settings → Plugins → Signal formats, and then you set the signing secret that service shows. For meeting notes or a transcript from any notes tool, use the transcript format and make the secret here. For CloudWatch alarms (through an EventBridge API destination) or Dynatrace problems, make the secret here and give it to that service as the header x-hopper-token.
      </p>
      {view?.problem && <p role="alert" className="text-xs text-destructive">{view.problem}</p>}
      {view === null && <p className="text-muted-foreground">Loading…</p>}
      {view !== null && view.webhooks.length === 0 && <p className="text-xs text-muted-foreground">No signed webhook yet.</p>}
      {view !== null && view.webhooks.length > 0 && <ul className="space-y-2">{view.webhooks.map((w) => <Webhook key={w.source} w={w} {...(view.problem ? { problem: view.problem } : {})} onSaved={saved} />)}</ul>}
    </div>
  );
}

const NEW_RULE: RuleDraft = { name: '', scope: '', target: '', labels: '', links: '', minPriority: '', approve: false, hot: true };

function Rules({ view, onSaved }: { view: SignalRules; onSaved: (r: SignalRules) => void }) {
  const admin = useCanAdmin();
  const [drafts, setDrafts] = useState<RuleDraft[]>(view.rules.map(ruleDraftOf));
  const [busy, setBusy] = useState(false);
  const checked = rulesOf(drafts);
  const off = busy || !admin;
  const save = async () => {
    if (!checked.ok) return;
    setBusy(true);
    try {
      onSaved(await post<SignalRules>('/ui/api/waiting-room/signal-rules', { rules: checked.rules }));
      toast.success('Signal rules saved');
    } catch (e) {
      toast.error(refusedText(e, 'sets the Signal rules'));
    }
    setBusy(false);
  };
  const set = (i: number, patch: Partial<RuleDraft>) => setDrafts(drafts.map((d, n) => (n === i ? { ...d, ...patch } : d)));
  return (
    <div data-slot="signal-rules" className="space-y-2 text-sm">
      <p className="font-medium">Signal rules</p>
      <p className="text-xs text-muted-foreground">
        A rule applies to every Signal, or to an organisation, a repository (owner/name) or a signal source. Each condition you give must hold: one of the labels,
        one of the link kinds (repo, issue, pull-request, merge-request, service, thread, incident), a least priority. A rule can approve a signed webhook&apos;s
        Signal for a person, and can send its work past the waiting room (hot). A wait tag still holds it. A source&apos;s rule is read first, then a repository&apos;s,
        an organisation&apos;s, then a rule for every Signal.
      </p>
      {drafts.map((d, i) => (
        <div key={i} data-signal-rule={i} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
          <Input className="h-8 w-36" aria-label="Rule name" placeholder="name" disabled={off} value={d.name} onChange={(e) => set(i, { name: e.target.value })} />
          <select aria-label="Rule scope" className={cn(FIELD, 'w-36')} disabled={off} value={d.scope} onChange={(e) => set(i, { scope: e.target.value as RuleDraft['scope'] })}>
            <option value="">every Signal</option><option value="org">organisation</option><option value="repo">repository</option><option value="source">signal source</option>
          </select>
          {d.scope && <Input className="h-8 w-36" aria-label="Rule target" placeholder={d.scope === 'repo' ? 'owner/name' : 'name'} disabled={off} value={d.target} onChange={(e) => set(i, { target: e.target.value })} />}
          <Input className="h-8 w-36" aria-label="Rule labels" placeholder="labels" disabled={off} value={d.labels} onChange={(e) => set(i, { labels: e.target.value })} />
          <Input className="h-8 w-36" aria-label="Rule link kinds" placeholder="link kinds" disabled={off} value={d.links} onChange={(e) => set(i, { links: e.target.value })} />
          <Input className="h-8 w-24" aria-label="Rule least priority" placeholder="priority ≥" disabled={off} value={d.minPriority} onChange={(e) => set(i, { minPriority: e.target.value })} />
          <label className="flex items-center gap-1"><input type="checkbox" aria-label="Rule approves" disabled={off} checked={d.approve} onChange={(e) => set(i, { approve: e.target.checked })} />approve</label>
          <label className="flex items-center gap-1"><input type="checkbox" aria-label="Rule makes it hot" disabled={off} checked={d.hot} onChange={(e) => set(i, { hot: e.target.checked })} />hot</label>
          <Button size="icon-xs" variant="ghost" aria-label="Remove rule" disabled={off} onClick={() => setDrafts(drafts.filter((_, n) => n !== i))}><Trash2 /></Button>
        </div>
      ))}
      <Button size="sm" variant="outline" disabled={off} onClick={() => setDrafts([...drafts, NEW_RULE])}><Plus />Add rule</Button>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      {admin && <div><Button size="sm" disabled={busy || !checked.ok} onClick={() => void save()}>Save</Button></div>}
    </div>
  );
}

/** Read when shown; the rules form keyed by the saved rules, so a save starts it from them. */
export function SignalSettingsView() {
  const [rules, setRules] = useState<SignalRules | null>(null);
  useEffect(() => { get<SignalRules>('/api/waiting-room/signal-rules').then((v) => { if (Array.isArray(v?.rules)) setRules({ rules: v.rules }); }, () => {}); }, []);
  return (
    <Panel title="Signals" icon={Radio} className="max-w-4xl">
      <div className="space-y-4">
        <Webhooks />
        {rules ? <Rules key={JSON.stringify(rules)} view={rules} onSaved={setRules} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
      </div>
    </Panel>
  );
}
