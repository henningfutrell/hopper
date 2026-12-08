// Editing a grant (issue #3312) on Users & access → API tokens: the mint form's scope checklist, presets, role and limits,
// filled with the grant's current values. Save changes the grant in place: it keeps its id, its refresh token and its API
// tokens, and no new token is shown. The agent changes nothing; its tokens get the new permissions at their next request.
// The hopper's admin sets whether grants may be edited, by API tokens too, and which fields (GrantEditKnobs).
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/vault-fields';
import { boxPermissions, grantEditBody, mintableRoles, typedLimits } from '@/model/api-tokens';
import type { ApiGrantView, ApiTokenSettings, ScopeRegistry, UiRole } from '@/model/wire';
import { ScopeChecklist } from './scope-checklist';

const FIELDS = ['scopes', 'role', 'box', 'limits'] as const;

export function GrantEdit({ grant, registry, role, fields, busy, onSave, onCancel }: {
  grant: ApiGrantView; registry: ScopeRegistry | undefined; role: UiRole | undefined;
  /** The fields the admin allows an edit to change. */
  fields: readonly string[]; busy: boolean;
  onSave: (body: Record<string, unknown>) => void; onCancel: () => void;
}) {
  const [scopes, setScopes] = useState<string[]>(grant.scopes);
  const [as, setAs] = useState<UiRole>(grant.role);
  const [repos, setRepos] = useState((grant.limits?.repos ?? []).join(', '));
  const [sources, setSources] = useState((grant.limits?.sources ?? []).join(', '));
  const roles = mintableRoles(role);
  // As at the mint, a ticked box action makes it a box grant; while the scopes stay, so does the box flag.
  const scopesChanged = [...scopes].sort().join(' ') !== [...grant.scopes].sort().join(' ');
  const box = fields.includes('box') && scopesChanged && registry !== undefined ? boxPermissions(scopes, registry).length > 0 : grant.box;
  const limits = typedLimits(repos, sources);
  const body = grantEditBody(grant, { role: as, scopes, box, ...(limits ? { limits } : {}) });
  const delegate = grant.delegate !== undefined;
  return (
    <form className="w-full space-y-3 rounded-md border p-3" aria-label={`Edit ${grant.label}`} onSubmit={(e) => { e.preventDefault(); if (body) onSave(body); }}>
      <p className="text-sm text-muted-foreground">The grant keeps its tokens. The agent gets the new permissions at its next request, and changes nothing on its side.</p>
      {fields.includes('role') && (
        <label className="block space-y-1"><Label>Role — at most yours</Label>
          <select className="h-9 rounded-md border bg-transparent px-2 text-sm" value={as} onChange={(e) => setAs(e.target.value as UiRole)}>
            {roles.map((r) => <option key={r} value={r}>{r}</option>)}
          </select></label>
      )}
      {fields.includes('limits') && (
        <>
          <label className="block space-y-1"><Label>Only these repositories — owner/name, by commas; empty: any</Label>
            <Input className="h-9 text-sm" name="edit-limit-repos" value={repos} onChange={(e) => setRepos(e.target.value)} /></label>
          <label className="block space-y-1"><Label>Only these job sources — by commas; empty: any</Label>
            <Input className="h-9 text-sm" name="edit-limit-sources" value={sources} onChange={(e) => setSources(e.target.value)} /></label>
        </>
      )}
      {fields.includes('scopes') && !delegate && (registry
        ? <ScopeChecklist registry={registry} scopes={scopes} onChange={setScopes} role={as} disabled={busy} />
        : <p className="text-sm text-muted-foreground">Loading the scopes…</p>)}
      {delegate && <p className="text-xs text-muted-foreground">A delegate approver keeps its preset's scopes.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !body || scopes.length === 0}>Save</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** The admin's grant edit knobs (issue #3312): edits on or off, by API tokens too, and which fields. */
export function GrantEditKnobs({ settings, busy, onSave }: { settings: ApiTokenSettings; busy: boolean; onSave: (grantEdits: ApiTokenSettings['grantEdits']) => void }) {
  const k = settings.grantEdits;
  const toggle = (f: typeof FIELDS[number], on: boolean) => onSave({ ...k, fields: on ? [...k.fields, f] : k.fields.filter((x) => x !== f) });
  return (
    <fieldset className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm" disabled={busy}>
      <legend className="px-1 text-xs text-muted-foreground">Grant edits</legend>
      <label className="flex items-center gap-2"><input type="checkbox" name="grant-edits-on" checked={k.on} onChange={(e) => onSave({ ...k, on: e.target.checked })} />A person may edit a live grant</label>
      <label className="flex items-center gap-2"><input type="checkbox" name="grant-edits-api" checked={k.apiTokens} disabled={!k.on} onChange={(e) => onSave({ ...k, apiTokens: e.target.checked })} />API tokens may edit grants too</label>
      {FIELDS.map((f) => (
        <label key={f} className="flex items-center gap-2"><input type="checkbox" name={`grant-edits-${f}`} checked={k.fields.includes(f)} disabled={!k.on} onChange={(e) => toggle(f, e.target.checked)} />{f}</label>
      ))}
    </fieldset>
  );
}
