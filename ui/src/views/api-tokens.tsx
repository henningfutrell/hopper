// Users & access → API tokens (issues #718, #881): a person mints a **grant** once for an agent that acts for them over the API —
// the routes its scopes name, with a role no higher than theirs — and the agent keeps acting unattended: it trades the
// grant's refresh token for short-lived API tokens, each time for a new refresh token. Both are shown once, here, right
// after the mint. The list shows each live grant: holder, scopes, when it was made, last used and from where, and when it
// ends; Revoke ends it at once, Revoke all ends every one. A box grant's tokens (issue #795) are the only ones that may do
// a box action: a grant is one when a ticked scope is a box action. The scopes are ticked, never typed (issue #909,
// ./scope-checklist.tsx). The hopper's admin sets how long an API token lives. An agent may ask for a grant instead, by
// a code the person approves here (issue #892, ./device-approval.tsx).
import { History, KeySquare, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Confirm } from '@/components/confirm';
import { Empty, Panel } from '@/components/panel';
import { Label } from '@/components/vault-fields';
import { get, post, SessionRejected } from '@/lib/api';
import { apiTokenLine, boxPermissions, grantLine, isKeyId, mintableRoles, otherKeyLine, typedLimits } from '@/model/api-tokens';
import type { ApiGrantMinted, ApiGrantView, ApiTokenSettings, ApiTokenView, CredentialSummary, GrantLimits, ScopeRegistry, UiRole } from '@/model/wire';
import { ScopeChecklist } from './scope-checklist';
import { DeviceApproval } from './device-approval';
import { KeyHistory } from './key-history';
import { GrantEdit, GrantEditKnobs } from './grant-edit';
import { useHopper } from '@/store';
import { useCanAdminInstance } from '@/store/selectors';

type Listed = { grants: ApiGrantView[]; tokens: ApiTokenView[] };
type Edit =
  | { action: 'mint'; label: string; holder?: string; role: UiRole; scopes: string[]; box: boolean; days: number | null; minutes?: number; limits?: GrantLimits }
  | { action: 'revoke'; id: string } | { action: 'revoke-all' };

const fail = (e: unknown): void => {
  if (e instanceof SessionRejected) useHopper.setState({ authed: false });
  toast.error((e as Error).message);
};

export function ApiTokens() {
  const role = useHopper((s) => s.user?.role);
  const instanceAdmin = useCanAdminInstance();
  const [listed, setListed] = useState<Listed>({ grants: [], tokens: [] });
  const [registry, setRegistry] = useState<ScopeRegistry | undefined>();
  const [settings, setSettings] = useState<ApiTokenSettings | undefined>();
  const [lifetime, setLifetime] = useState(10);
  const [minted, setMinted] = useState<ApiGrantMinted | undefined>();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState('');
  const [holder, setHolder] = useState('');
  const [as, setAs] = useState<UiRole | undefined>();
  const [scopes, setScopes] = useState<string[]>(['*:read']);
  const [days, setDays] = useState(90);
  const [forever, setForever] = useState(false);
  const [repos, setRepos] = useState('');
  const [sources, setSources] = useState('');
  const [editing, setEditing] = useState<string | undefined>();
  const [history, setHistory] = useState<string | undefined>();
  const [retention, setRetention] = useState(90);
  const [lookup, setLookup] = useState('');
  const [keys, setKeys] = useState<CredentialSummary[]>([]);
  const [looked, setLooked] = useState<string | undefined>();
  const roles = mintableRoles(role);
  const reload = () => get<Listed & { keys?: CredentialSummary[]; settings: ApiTokenSettings }>('/api/api-tokens').then((r) => {
    setListed({ grants: r.grants, tokens: r.tokens });
    setKeys(r.keys ?? []);
    setSettings(r.settings);
    setLifetime(r.settings.tokenMinutes);
    setRetention(r.settings.usageRetentionDays);
  }, (e: Error) => toast.error(e.message));
  useEffect(() => {
    void reload();
    get<ScopeRegistry>('/api/scopes').then(setRegistry, (e: Error) => toast.error(e.message));
  }, []);

  const send = async (edit: Edit): Promise<void> => {
    setBusy(true);
    try {
      const r = await post<ApiGrantMinted | Listed>('/ui/api/api-tokens', edit);
      if ('refresh' in r) {
        setMinted(r); setAdding(false); setLabel(''); setHolder(''); setScopes(['*:read']); setForever(false); setRepos(''); setSources('');
        if (r.warning) toast.warning(r.warning);
        await reload();
      } else setListed(r);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (body: Record<string, unknown>): Promise<void> => {
    setBusy(true);
    try {
      const g = await post<ApiGrantView>('/ui/api/api-tokens', body);
      setEditing(undefined);
      toast.success(`${g.label}: its permissions are changed`);
      await reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async (body: Partial<Pick<ApiTokenSettings, 'tokenMinutes' | 'grantEdits' | 'usageRetentionDays'>>, done: string): Promise<void> => {
    setBusy(true);
    try {
      setSettings(await post<ApiTokenSettings>('/ui/api/api-tokens/settings', body));
      toast.success(done);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const grantRole = as ?? roles[roles.length - 1];
  const box = registry !== undefined && boxPermissions(scopes, registry).length > 0;
  const count = listed.grants.length + listed.tokens.length;
  return (
    <Panel title="API tokens" icon={KeySquare} count={count || ''} bodyClassName="space-y-3"
      action={!adding && roles.length ? <Button size="sm" onClick={() => setAdding(true)} disabled={busy}><Plus />Mint grant</Button> : undefined}>
      <p className="text-sm text-muted-foreground">A grant lets an agent act for you over the API, unattended: the routes its scopes name, with the role you give it. The agent trades its refresh token at <code>POST /ui/auth/token/refresh</code> for an API token that lives {settings?.tokenMinutes ?? 10} minutes, and gets a new refresh token each time: it must keep the new one. A refresh token sent twice ends the grant at once. A grant ends when you revoke it, when it is not used for 30 days, or at its end. Send the API token as <code>Authorization: Bearer &lt;token&gt;</code>. Access decides each use.{' '}
        <a className="underline" href="/help/api-tokens" target="_blank" rel="noopener">Help: API tokens and grants</a></p>
      {instanceAdmin && settings && (
        <form className="flex flex-wrap items-end gap-2 rounded-md border p-3" onSubmit={(e) => { e.preventDefault(); void saveSettings({ tokenMinutes: lifetime }, `API tokens now live ${lifetime} minutes`); }}>
          <label className="block space-y-1"><Label>API-token lifetime in minutes — {settings.min} to {settings.max}</Label>
            <Input className="h-9 w-24 text-sm" type="number" name="access-minutes" min={settings.min} max={settings.max} value={lifetime} onChange={(e) => setLifetime(Number(e.target.value))} /></label>
          <Button type="submit" size="sm" variant="outline" disabled={busy || lifetime === settings.tokenMinutes || !Number.isInteger(lifetime) || lifetime < settings.min || lifetime > settings.max}>Save</Button>
          <span className="text-xs text-muted-foreground">Applies to API tokens issued from now on.</span>
        </form>
      )}
      {instanceAdmin && settings && (
        <form className="flex flex-wrap items-end gap-2 rounded-md border p-3" onSubmit={(e) => { e.preventDefault(); void saveSettings({ usageRetentionDays: retention }, `The key history now keeps ${retention} days`); }}>
          <label className="block space-y-1"><Label>Key history kept, in days — 1 to 3650</Label>
            <Input className="h-9 w-24 text-sm" type="number" name="usage-retention-days" min={1} max={3650} value={retention} onChange={(e) => setRetention(Number(e.target.value))} /></label>
          <Button type="submit" size="sm" variant="outline" disabled={busy || retention === settings.usageRetentionDays || !Number.isInteger(retention) || retention < 1 || retention > 3650}>Save</Button>
          <span className="text-xs text-muted-foreground">Older entries are removed at once, and then each hour.</span>
        </form>
      )}
      {instanceAdmin && settings && <GrantEditKnobs settings={settings} busy={busy} onSave={(grantEdits) => void saveSettings({ grantEdits }, 'Grant edits saved')} />}
      {roles.length > 0 && <DeviceApproval role={role} registry={registry} onApproved={() => void reload()} />}
      {minted && (
        <div className="space-y-2 rounded-md border border-warn p-3">
          <p className="text-sm font-medium">{minted.view.label}: copy both now. They are not shown again.</p>
          <Label>Refresh token — the agent keeps it in its own secret store, and replaces it at each refresh</Label>
          <Input readOnly className="h-9 font-mono text-xs" value={minted.refresh} onFocus={(e) => e.target.select()} />
          <Label>API token — works now, until {new Date(minted.expiresAt).toLocaleTimeString()}</Label>
          <Input readOnly className="h-9 font-mono text-xs" value={minted.token} onFocus={(e) => e.target.select()} />
          <Button size="sm" variant="outline" onClick={() => setMinted(undefined)}>Done</Button>
        </div>
      )}
      {adding && (
        <form className="space-y-3 rounded-md border p-3" onSubmit={(e) => {
          e.preventDefault();
          const limits = typedLimits(repos, sources);
          void send({ action: 'mint', label: label.trim(), ...(holder.trim() ? { holder: holder.trim() } : {}), role: grantRole!, scopes, box, days: forever ? null : days, ...(limits ? { limits } : {}) });
        }}>
          <label className="block space-y-1"><Label>Label — what it is for</Label>
            <Input className="h-9 text-sm" value={label} required maxLength={64} placeholder="Grok Bot" onChange={(e) => setLabel(e.target.value)} /></label>
          <label className="block space-y-1"><Label>Holder — who keeps it</Label>
            <Input className="h-9 text-sm" value={holder} maxLength={64} placeholder="grok-bot" onChange={(e) => setHolder(e.target.value.toLowerCase())} /></label>
          <label className="block space-y-1"><Label>Role — at most yours</Label>
            <select className="h-9 rounded-md border bg-transparent px-2 text-sm" value={grantRole} onChange={(e) => setAs(e.target.value as UiRole)}>
              {roles.map((r) => <option key={r} value={r}>{r}</option>)}
            </select></label>
          <label className="block space-y-1"><Label>Only these repositories — owner/name, by commas; empty: any</Label>
            <Input className="h-9 text-sm" name="limit-repos" value={repos} placeholder="acme/app, acme/api" onChange={(e) => setRepos(e.target.value)} /></label>
          <label className="block space-y-1"><Label>Only these job sources — by commas; empty: any</Label>
            <Input className="h-9 text-sm" name="limit-sources" value={sources} placeholder="github" onChange={(e) => setSources(e.target.value)} /></label>
          {(repos.trim() || sources.trim()) && <p className="text-xs text-muted-foreground">Its tokens then act only on the jobs, questions, pull requests and items of these. A route that names no repository or job source, such as a setting, is refused. Reads are not limited.</p>}
          {registry ? <ScopeChecklist registry={registry} scopes={scopes} onChange={setScopes} role={grantRole!} disabled={busy} /> : <p className="text-sm text-muted-foreground">Loading the scopes…</p>}
          <div className="flex flex-wrap items-end gap-3">
            <label className="block space-y-1"><Label>Lives at most, in days — 1 to 365</Label>
              <Input className="h-9 w-24 text-sm" type="number" min={1} max={365} value={days} disabled={forever} onChange={(e) => setDays(Number(e.target.value))} /></label>
            {role === 'admin' && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={forever} disabled={busy} onChange={(e) => setForever(e.target.checked)} />
                <span>No fixed end — it lives while it is used, until you revoke it</span>
              </label>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !label.trim() || scopes.length === 0 || (!forever && (days < 1 || days > 365))}>Mint grant</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </form>
      )}
      {count === 0 && !adding ? <Empty>No live grants or tokens.</Empty> : (
        <ul className="space-y-2">
          {listed.grants.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3">
              <span className="text-sm font-medium break-all">{g.label}{g.holder ? ` (${g.holder})` : ''}</span>
              <span className="text-xs text-muted-foreground">{grantLine(g)}</span>
              <span className="w-full font-mono text-xs break-all text-muted-foreground">{g.scopes.join(' ')}</span>
              <Button size="sm" variant="outline" className="ml-auto" aria-expanded={history === g.id} onClick={() => setHistory(history === g.id ? undefined : g.id)}><History />History</Button>
              {settings?.grantEdits.on && settings.grantEdits.fields.length > 0 && editing !== g.id && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(g.id)}><Pencil />Edit</Button>
              )}
              <Confirm title={`Revoke ${g.label}?`} action="Revoke" onConfirm={() => void send({ action: 'revoke', id: g.id })}
                description="The grant and its tokens stop working at once. The agent that holds it gets a refusal.">
                <Button size="sm" variant="destructive" disabled={busy}><Trash2 />Revoke</Button>
              </Confirm>
              {editing === g.id && settings && (
                <GrantEdit grant={g} registry={registry} role={role} fields={settings.grantEdits.fields} busy={busy} onSave={(b) => void saveEdit(b)} onCancel={() => setEditing(undefined)} />
              )}
              {history === g.id && <KeyHistory id={g.id} />}
            </li>
          ))}
          {listed.tokens.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3">
              <span className="text-sm font-medium break-all">{t.label}</span>
              <span className="text-xs text-muted-foreground">exchanged token · {apiTokenLine(t)}</span>
              <Button size="sm" variant="outline" className="ml-auto" aria-expanded={history === t.id} onClick={() => setHistory(history === t.id ? undefined : t.id)}><History />History</Button>
              <Confirm title={`Revoke ${t.label}?`} action="Revoke" onConfirm={() => void send({ action: 'revoke', id: t.id })}
                description="The token stops working at once. An agent that uses it gets a refusal.">
                <Button size="sm" variant="destructive" disabled={busy}><Trash2 />Revoke</Button>
              </Confirm>
              {history === t.id && <KeyHistory id={t.id} />}
            </li>
          ))}
        </ul>
      )}
      {keys.length > 0 && (
        <ul data-slot="other-keys" className="space-y-2">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3">
              <span className="text-sm font-medium break-all">{k.label}</span>
              <span className="text-xs text-muted-foreground">{otherKeyLine(k)}</span>
              <Button size="sm" variant="outline" className="ml-auto" aria-expanded={history === k.id} onClick={() => setHistory(history === k.id ? undefined : k.id)}><History />History</Button>
              {history === k.id && <KeyHistory id={k.id} />}
            </li>
          ))}
        </ul>
      )}
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setLooked(lookup.trim() || undefined); }}>
        <label className="block space-y-1"><Label>History of a revoked or expired key — its id</Label>
          <Input className="h-9 w-48 font-mono text-xs" name="key-history-id" value={lookup} maxLength={103} placeholder="0123456789abcdef" onChange={(e) => setLookup(e.target.value.trim())} /></label>
        <Button type="submit" size="sm" variant="outline" disabled={!isKeyId(lookup)}><History />Show</Button>
      </form>
      {looked && <KeyHistory key={looked} id={looked} />}
      {count > 1 && (
        <Confirm title="Revoke every grant and token?" action="Revoke all" onConfirm={() => void send({ action: 'revoke-all' })}
          description="Every grant and API token of yours stops working at once.">
          <Button size="sm" variant="outline" disabled={busy}><Trash2 />Revoke all</Button>
        </Confirm>
      )}
    </Panel>
  );
}
