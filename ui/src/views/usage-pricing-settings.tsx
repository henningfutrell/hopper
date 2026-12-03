// Prices and billing, and usage projects, in Settings (issue #3021 part 3), an admin's. Prices and billing: the models the
// ledger holds with no price, each with a one-click price; each account's billing mode and seat fee; the user's own prices as
// JSON over the shipped ones, which are listed. A change that reprices kept spend needs its box ticked. Saved to the daemon
// (POST /ui/api/usage/pricing), which checks it and says why it refuses. Usage projects: the projects as JSON and whether
// item labels count (POST /ui/api/usage/attribution), with the projects the last 90 days attribute spend to.
import { Coins, FolderKanban } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { BILLING_NAMES, tokenCount } from '@/model/token-ledger';
import { attributionDraftOf, attributionPatch, pricingDraftOf, pricingPatch, withSuggestedPrice, type AccountDraft, type PricingDraft } from '@/model/usage-pricing';
import type { BillingMode, UsageAttributionView, UsagePricingView } from '@/model/wire';
import { useHopper } from '@/store';

const MODES: BillingMode[] = ['subscription', 'usage-based', 'api-key'];
const FIELD = 'h-8 rounded-md border bg-transparent px-2 text-sm';

async function save<T>(path: string, body: unknown, what: string, onSaved: (v: T) => void): Promise<void> {
  try {
    onSaved(await post<T>(path, body));
    toast.success(`${what} saved`);
  } catch (e) {
    if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
    toast.error(e instanceof RoleRefused ? `Only an admin changes ${what.toLowerCase()}` : (e as Error).message);
  }
}

function AccountRow({ account, a, from, busy, onChange }: { account: string; a: AccountDraft; from: string; busy: boolean; onChange: (a: AccountDraft) => void }) {
  return (
    <li className="flex flex-wrap items-center gap-2" data-slot="usage-pricing-account">
      <span className="min-w-56 truncate">{account}</span>
      <select className={FIELD} aria-label={`Billing mode of ${account}`} disabled={busy} value={a.mode} onChange={(e) => onChange({ ...a, mode: e.target.value as AccountDraft['mode'] })}>
        <option value="">{from === 'detected' ? 'detected: usage-based' : 'default: subscription'}</option>
        {MODES.map((m) => <option key={m} value={m}>{BILLING_NAMES[m]}</option>)}
      </select>
      <Input className="h-8 w-28" aria-label={`Seat fee of ${account}`} placeholder="seat fee" disabled={busy || a.mode === ''} value={a.seatFee} onChange={(e) => onChange({ ...a, seatFee: e.target.value })} />
      <span className="text-xs text-muted-foreground">US dollars a month</span>
    </li>
  );
}

function PricingForm({ view, onSaved }: { view: UsagePricingView; onSaved: (v: UsagePricingView) => void }) {
  const [draft, setDraft] = useState<PricingDraft>(() => pricingDraftOf(view));
  const [reprice, setReprice] = useState(false);
  const [busy, setBusy] = useState(false);
  const checked = pricingPatch(view, draft, new Date().toISOString().slice(0, 10), reprice);
  const needs = (checked.reprices ?? []).length > 0;
  const send = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    await save('/ui/api/usage/pricing', checked.patch, 'The price book', onSaved);
    setBusy(false);
  };
  return (
    <div data-slot="usage-pricing" className="space-y-4 text-sm">
      <p className="text-xs text-muted-foreground">
        The ledger prices each session at the price valid on the day of its last message. Your prices are added to the shipped list prices; on the same model
        and day, yours win. A price from today or later changes later spend only. A subscription account is billed its seat fee, not its tokens, so its cost
        is a list-price equivalent. A usage-based or API key account is billed its tokens.
      </p>
      <section className="space-y-2" data-slot="usage-pricing-unpriced">
        <h3 className="font-medium">Models with no price</h3>
        {view.unpriced.length ? (
          <ul className="space-y-1">
            {view.unpriced.map((u) => (
              <li key={u.model} className="flex flex-wrap items-center gap-2">
                <span className="min-w-56 font-mono text-xs">{u.model}</span>
                <span className="num text-xs text-muted-foreground">{tokenCount(u.tokens)} unpriced tokens · {u.jobs} {u.jobs === 1 ? 'job' : 'jobs'}</span>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft(withSuggestedPrice(draft, view, u.model))}>Add a price</Button>
              </li>
            ))}
          </ul>
        ) : <Empty>every model in the last 90 days has a price</Empty>}
        <p className="text-xs text-muted-foreground">Add a price puts a row in your prices below, from the first day kept: a Claude model gets the price of the newest shipped model of its family; any other model gets 0, to fill in. Read it, then save.</p>
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">Billing mode of each account</h3>
        {Object.keys(draft.accounts).length ? (
          <ul className="space-y-1">
            {view.accounts.map((a) => <AccountRow key={a.account} account={a.account} from={a.from} busy={busy} a={draft.accounts[a.account]!} onChange={(next) => setDraft({ ...draft, accounts: { ...draft.accounts, [a.account]: next } })} />)}
          </ul>
        ) : <Empty>no account in the ledger yet</Empty>}
      </section>
      <label className="block space-y-1">
        <span className="font-medium">Your prices (JSON: model, provider, validFrom, and US dollars per million tokens of input, output, cacheRead, cacheWrite5m, cacheWrite1h; optional: reasoning, and the multipliers fast, flex, batch and region)</span>
        <Textarea aria-label="Your prices" className="min-h-40 font-mono text-xs" disabled={busy} value={draft.prices} onChange={(e) => setDraft({ ...draft, prices: e.target.value })} />
      </label>
      {needs && (
        <label className="flex items-center gap-2" data-slot="usage-pricing-reprice">
          <input type="checkbox" checked={reprice} disabled={busy} onChange={(e) => setReprice(e.target.checked)} />
          <span>Reprice spend already kept ({checked.reprices!.join(', ')}). The change is recorded.</span>
        </label>
      )}
      {!checked.ok && !needs && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void send()}>Save</Button>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Shipped prices ({view.shipped.length})</summary>
        <ul className="num mt-1 space-y-0.5 font-mono">
          {view.shipped.map((p) => <li key={`${p.model} ${p.validFrom}`}>{p.model}: in ${p.input} · out ${p.output} · cache read ${p.cacheRead} · cache write ${p.cacheWrite5m} (5 min), ${p.cacheWrite1h} (1 h){p.reasoning !== undefined ? ` · reasoning $${p.reasoning}` : ''}{p.fast ? ` · fast ${p.fast}×` : ''}{p.batch ? ` · batch ${p.batch}×` : ''}</li>)}
        </ul>
      </details>
    </div>
  );
}

/** Read when shown; keyed by the saved values, so a save starts the form from them. */
export function UsagePricingSettings() {
  const [view, setView] = useState<UsagePricingView | null>(null);
  useEffect(() => { get<UsagePricingView>('/api/usage/pricing').then((v) => { if (Array.isArray(v?.own) && Array.isArray(v.accounts)) setView(v); }, () => {}); }, []);
  return (
    <Panel title="Prices and billing" icon={Coins} className="max-w-3xl">
      {view ? <PricingForm key={JSON.stringify(view)} view={view} onSaved={setView} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}

function ProjectsForm({ view, onSaved }: { view: UsageAttributionView; onSaved: (v: UsageAttributionView) => void }) {
  const [draft, setDraft] = useState(() => attributionDraftOf(view.settings));
  const [busy, setBusy] = useState(false);
  const checked = attributionPatch(view.settings, draft);
  const send = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    await save('/ui/api/usage/attribution', checked.patch, 'Usage projects', onSaved);
    setBusy(false);
  };
  return (
    <div data-slot="usage-projects" className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        A job's project: a project:&lt;name&gt; label on its item, else the first project below that matches its repository, a label or its job source, else its
        repository. Tags come from the project, then from &lt;key&gt;:&lt;value&gt; labels (team, feature, environment, cost_center, product). A project saved
        now also groups earlier spend.
      </p>
      <label className="flex items-center gap-2">
        <Switch checked={draft.labels} disabled={busy} aria-label="Item labels count" onCheckedChange={(v) => setDraft({ ...draft, labels: v })} />
        <span>Item labels count (project:&lt;name&gt; and tag labels)</span>
      </label>
      <label className="block space-y-1">
        <span>Projects (JSON, in order: name, repos, labels, sources, owner, tags)</span>
        <Textarea aria-label="Projects" className="min-h-40 font-mono text-xs" disabled={busy} value={draft.projects} onChange={(e) => setDraft({ ...draft, projects: e.target.value })} />
      </label>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void send()}>Save</Button>
      <section className="space-y-1" data-slot="usage-projects-spend">
        <h3 className="font-medium">Spend in the last 90 days</h3>
        {view.projects.length ? (
          <ul className="num space-y-0.5 text-xs">
            {view.projects.map((p) => <li key={p.key}>{p.key}{p.configured ? '' : ' (no rule)'}: {tokenCount(p.tokens)} tokens · {p.jobs} {p.jobs === 1 ? 'job' : 'jobs'}</li>)}
          </ul>
        ) : <Empty>no spend in the last 90 days</Empty>}
      </section>
    </div>
  );
}

export function UsageProjectsSettings() {
  const [view, setView] = useState<UsageAttributionView | null>(null);
  useEffect(() => { get<UsageAttributionView>('/api/usage/attribution').then((v) => { if (Array.isArray(v?.settings?.projects)) setView(v); }, () => {}); }, []);
  return (
    <Panel title="Usage projects" icon={FolderKanban} className="max-w-3xl">
      {view ? <ProjectsForm key={JSON.stringify(view)} view={view} onSaved={setView} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
