// Repository memory (issue #2847, design.md "Repository memory"), in Settings: the memory entries jobs learned of each
// repository — a person views, edits, approves, disables, enables and removes them, retracts every entry of one job (issue
// #3174), and adds their own to any memory store — and the settings, with each memory layer's own (issue #3174 part 4) and
// the private stores' readers (issue #3174 part 6), and the memory backend key (issue #3174 part 7, ./system-key-field.tsx).
// The add form and the private stores are ./repo-memory-parts.tsx.
// Each act posts to POST /ui/api/repo-memory; the next job of the repository gets the change. An admin's; a reader sees them.
import { Brain, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Confirm } from '@/components/confirm';
import { Empty, Panel } from '@/components/panel';
import { StatusBadge, type Tone } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { get } from '@/lib/api';
import {
  KIND_NAMES, LAYER_KINDS, LAYER_NAMES, LAYERS, memoryActs, memoryLayersOn, memoryEditPatch, memoryOffered, memoryPromotionText, memoryJobIdentityText, memoryRetractable, memorySettingsDraft, memorySettingsOfDraft,
  memoryStoreOf, memoryStores, memorySummary, STATE_NAMES, TRUST_NAMES, type MemoryAct, type MemoryEntryDraft, type MemorySettingsDraft,
} from '@/model/repo-memory';
import type { MemoryEntryView, MemoryLayer, MemoryState, MemoryTrust, RepoMemoryView } from '@/model/wire';
import { useCanAdmin } from '@/store/selectors';
import { AddEntry, FIELD, KindSelect, PrivateStores, send, StoreInput } from './repo-memory-parts';
import { SystemKeyField } from './system-key-field';
const STATE_TONES: Record<MemoryState, Tone> = { proposed: 'question', approved: 'ok', disabled: 'muted', flagged: 'warn', retracted: 'muted' };
const TRUST_TONES: Record<MemoryTrust, Tone> = { person: 'ok', reviewed: 'ok', job: 'warn' };
const ACT_NAMES: Record<MemoryAct, string> = { approve: 'Approve', disable: 'Disable', enable: 'Enable' };
const ACT_DONE: Record<MemoryAct, string> = { approve: 'Entry approved', disable: 'Entry disabled', enable: 'Entry enabled' };

function EntryEditor({ e, onDone }: { e: MemoryEntryView; onDone: (changed: boolean) => void }) {
  const [draft, setDraft] = useState<MemoryEntryDraft>({ kind: e.kind, area: e.area ?? '', text: e.text, store: memoryStoreOf(e) });
  const [busy, setBusy] = useState(false);
  const checked = memoryEditPatch(e, draft);
  const save = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    const ok = await send('/ui/api/repo-memory', { action: 'edit', id: e.id, ...checked.patch }, 'Entry saved');
    setBusy(false);
    if (ok) onDone(true);
  };
  return (
    <div data-slot="memory-entry-editor" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <StoreInput value={draft.store ?? ''} disabled={busy} onChange={(store) => setDraft({ ...draft, store })} />
        <KindSelect value={draft.kind} disabled={busy} onChange={(kind) => setDraft({ ...draft, kind })} />
        <Input name="area" aria-label="Area" className="h-8 w-56 font-mono text-xs" placeholder="area: a path, or empty" value={draft.area} disabled={busy}
          onChange={(ev) => setDraft({ ...draft, area: ev.target.value })} />
      </div>
      <Input name="text" aria-label="Text" className="h-8 text-sm" value={draft.text} disabled={busy} onChange={(ev) => setDraft({ ...draft, text: ev.target.value })} />
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void save()}>Save</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDone(false)}>Cancel</Button>
      </div>
    </div>
  );
}

function Entry({ e, admin, onChanged }: { e: MemoryEntryView; admin: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = async (action: MemoryAct | 'remove') => {
    setBusy(true);
    const ok = await send('/ui/api/repo-memory', { action, id: e.id }, action === 'remove' ? 'Entry removed' : ACT_DONE[action]);
    setBusy(false);
    if (ok) onChanged();
  };
  const retract = async () => {
    setBusy(true);
    const ok = await send('/ui/api/repo-memory', { action: 'retract', jobId: e.sourceJobId }, 'Every entry of the job retracted');
    setBusy(false);
    if (ok) onChanged();
  };
  return (
    <li data-slot="memory-entry" data-entry={e.shortId} className="space-y-1.5 rounded-md border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-mono text-muted-foreground">{e.shortId}</span>
        <StatusBadge status={e.kind} label={KIND_NAMES[e.kind]} tone="muted" />
        {e.store && <StatusBadge status="store" label={e.store} tone="muted" title="The memory store it is in" />}
        <StatusBadge status={e.state} label={STATE_NAMES[e.state]} tone={STATE_TONES[e.state]} />
        <StatusBadge status={e.trust} label={TRUST_NAMES[e.trust]} tone={TRUST_TONES[e.trust]} />
        {e.expired && <StatusBadge status="expired" label="Expired" tone="warn" title="Too old: no job is offered it until a person approves it again" />}
        {e.area && <span className="font-mono">{e.area}</span>}
        <span className="text-muted-foreground">confidence {Math.round(e.confidence * 100)}%</span>
        <span className="ml-auto text-muted-foreground">
          {e.sourceJobId ? <>learned by <a href={`#job/${e.sourceJobId}`} className="font-mono underline">{e.sourceJobId.slice(0, 8)}</a></> : 'added by a person'}
          {' · changed '}{new Date(e.updatedAt).toLocaleDateString()}
        </span>
      </div>
      {editing ? <EntryEditor e={e} onDone={(changed) => { setEditing(false); if (changed) onChanged(); }} /> : (
        <p data-slot="memory-text" className={memoryOffered(e) ? '' : 'text-muted-foreground'}>{e.text}</p>
      )}
      {memoryPromotionText(e) && <p data-slot="memory-promotion" className="text-xs text-muted-foreground">{memoryPromotionText(e)}</p>}
      {memoryJobIdentityText(e) && <p data-slot="memory-job-identity" className="text-xs text-muted-foreground">{memoryJobIdentityText(e)}</p>}
      {e.retraction && <p className="text-xs text-muted-foreground">Retracted by {e.retraction.by} with every entry of its job{e.retraction.reason ? `: ${e.retraction.reason}` : ''}</p>}
      {e.flag && <p className="text-xs text-warn">Job <a href={`#job/${e.flag.jobId}`} className="font-mono underline">{e.flag.jobId.slice(0, 8)}</a> said it is wrong: {e.flag.reason}</p>}
      {admin && !editing && (
        <div className="flex flex-wrap gap-1.5">
          {memoryActs(e).map((a) => <Button key={a} size="sm" variant={a === 'approve' ? 'default' : 'outline'} disabled={busy} onClick={() => void act(a)}>{ACT_NAMES[a]}</Button>)}
          {e.state !== 'retracted' && <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}><Pencil /> Edit</Button>}
          {memoryRetractable(e) && (
            <Confirm title="Retract every entry of this job?" description="Every entry the job learned, approved or not, is retracted: no job is offered it again, and a job that learns it again does not bring it back." action="Retract" onConfirm={() => void retract()}>
              <Button size="sm" variant="outline" disabled={busy}><Undo2 /> Retract job</Button>
            </Confirm>
          )}
          <Confirm title="Remove this entry?" description="No job of the repository is offered it again. Disable keeps it for later." action="Remove" onConfirm={() => void act('remove')}>
            <Button size="sm" variant="ghost" aria-label="Remove" disabled={busy}><Trash2 /></Button>
          </Confirm>
        </div>
      )}
    </li>
  );
}

function Settings({ view, onSaved }: { view: RepoMemoryView; onSaved: () => void }) {
  const admin = useCanAdmin();
  const [draft, setDraft] = useState<MemorySettingsDraft>(() => memorySettingsDraft(view.settings, view.layers));
  const [busy, setBusy] = useState(false);
  const checked = memorySettingsOfDraft(draft, view.settings.layers);
  const dirty = JSON.stringify(draft) !== JSON.stringify(memorySettingsDraft(view.settings, view.layers));
  const setLayer = (l: MemoryLayer, change: Partial<NonNullable<MemorySettingsDraft['layers']>[MemoryLayer]>) =>
    draft.layers && setDraft({ ...draft, layers: { ...draft.layers, [l]: { ...draft.layers[l], ...change } } });
  const setRepoLayer = (i: number, l: MemoryLayer, value: string) => {
    const { [l]: _old, ...rest } = draft.repos[i]?.layers ?? {};
    setRow(i, { layers: value === '' ? rest : { ...rest, [l]: value === 'on' } });
  };
  const setRow = (i: number, row: Partial<MemorySettingsDraft['repos'][number]>) => setDraft({ ...draft, repos: draft.repos.map((r, j) => (j === i ? { ...r, ...row } : r)) });
  const save = async () => {
    if (!checked.ok) return;
    setBusy(true);
    const ok = await send('/ui/api/repo-memory/settings', { settings: checked.settings, version: view.version }, 'Settings saved');
    setBusy(false);
    if (ok) onSaved();
  };
  return (
    <section data-slot="repo-memory-settings" className="space-y-2 text-sm">
      <p data-slot="repo-memory-summary" className="font-medium">{memorySummary(view.settings)}</p>
      {view.layers && <p data-slot="repo-memory-layers-on" className="text-xs text-muted-foreground">Layers on: {memoryLayersOn(view.layers).join(', ') || 'none'}.</p>}
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Jobs learn and are offered entries</span>
        <Switch checked={draft.on} disabled={busy || !admin} aria-label="Jobs learn and are offered entries" onCheckedChange={(on) => setDraft({ ...draft, on })} />
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">A learned entry waits for approval</span>
        <Switch checked={draft.approval} disabled={busy || !admin} aria-label="A learned entry waits for approval" onCheckedChange={(approval) => setDraft({ ...draft, approval })} />
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Size cap</span>
        <Input className="h-8 w-24" inputMode="numeric" aria-label="Size cap" disabled={busy || !admin} value={draft.maxBytes} onChange={(e) => setDraft({ ...draft, maxBytes: e.target.value })} />
        <span className="text-xs text-muted-foreground">bytes of entries one job is offered</span>
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Expiry</span>
        <Input className="h-8 w-24" inputMode="numeric" aria-label="Expiry" disabled={busy || !admin} value={draft.expireDays} onChange={(e) => setDraft({ ...draft, expireDays: e.target.value })} />
        <span className="text-xs text-muted-foreground">days after its last change</span>
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Promotion grade</span>
        <Input className="h-8 w-24" inputMode="numeric" aria-label="Promotion grade" disabled={busy || !admin} value={draft.promoteGrade} onChange={(e) => setDraft({ ...draft, promoteGrade: e.target.value })} />
        <span className="text-xs text-muted-foreground">with approval off: the least grade of its job that promotes a staged entry</span>
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">A passed completion review promotes</span>
        <Switch checked={draft.promoteReview} disabled={busy || !admin} aria-label="A passed completion review promotes" onCheckedChange={(promoteReview) => setDraft({ ...draft, promoteReview })} />
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Corroborations</span>
        <Input className="h-8 w-24" inputMode="numeric" aria-label="Corroborations" disabled={busy || !admin} value={draft.promoteCorroborations} onChange={(e) => setDraft({ ...draft, promoteCorroborations: e.target.value })} />
        <span className="text-xs text-muted-foreground">with approval off: this many later jobs that learn a staged entry again promote it; 0: none</span>
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">A quarantine retracts its job's entries</span>
        <Switch checked={draft.retractOnQuarantine} disabled={busy || !admin} aria-label="A quarantine retracts its job's entries" onCheckedChange={(retractOnQuarantine) => setDraft({ ...draft, retractOnQuarantine })} />
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">A landing batch's culprit retracts its job's entries</span>
        <Switch checked={draft.retractOnCulprit} disabled={busy || !admin} aria-label="A landing batch's culprit retracts its job's entries" onCheckedChange={(retractOnCulprit) => setDraft({ ...draft, retractOnCulprit })} />
      </label>
      {draft.layers && (
        <div data-slot="repo-memory-layers" className="space-y-1">
          <h3 className="text-sm font-medium">Layers</h3>
          <p className="text-xs text-muted-foreground">Each kind of entry is in one layer. A job learns and is offered only the entries of the layers that are on. An entry of a layer is offered only while it is younger than the layer's expiry and at least as confident as its least confidence.</p>
          {LAYERS.map((l) => (
            <div key={l} data-slot="repo-memory-layer" data-layer={l} className="flex flex-wrap items-center gap-2">
              <span className="min-w-56">{LAYER_NAMES[l]} <span className="text-xs text-muted-foreground">({LAYER_KINDS[l]})</span></span>
              <Switch checked={draft.layers![l].on} disabled={busy || !admin} aria-label={`${LAYER_NAMES[l]} on`} onCheckedChange={(on) => setLayer(l, { on })} />
              <Input className="h-8 w-20" inputMode="numeric" aria-label={`${LAYER_NAMES[l]} expiry`} disabled={busy || !admin} value={draft.layers![l].expireDays} onChange={(e) => setLayer(l, { expireDays: e.target.value })} />
              <span className="text-xs text-muted-foreground">days</span>
              <Input className="h-8 w-20" inputMode="decimal" aria-label={`${LAYER_NAMES[l]} least confidence`} disabled={busy || !admin} value={draft.layers![l].minConfidence} onChange={(e) => setLayer(l, { minConfidence: e.target.value })} />
              <span className="text-xs text-muted-foreground">least confidence, 0 to 1</span>
            </div>
          ))}
        </div>
      )}
      {draft.repos.map((r, i) => (
        <div key={i} data-slot="repo-memory-repo" className="flex flex-wrap items-center gap-2">
          <Input name="repo" aria-label="Repository" className="h-8 w-56 font-mono text-xs" placeholder="owner/name or owner/*" value={r.repo} disabled={busy || !admin}
            onChange={(e) => setRow(i, { repo: e.target.value })} />
          <label className="flex items-center gap-1 text-xs">On <Switch checked={r.on} disabled={busy || !admin} aria-label={`On for ${r.repo}`} onCheckedChange={(on) => setRow(i, { on })} /></label>
          <label className="flex items-center gap-1 text-xs">Approval <Switch checked={r.approval} disabled={busy || !admin} aria-label={`Approval for ${r.repo}`} onCheckedChange={(approval) => setRow(i, { approval })} /></label>
          {LAYERS.map((l) => (
            <select key={l} aria-label={`${LAYER_NAMES[l]} for ${r.repo}`} className={FIELD} disabled={busy || !admin} value={r.layers?.[l] === undefined ? '' : r.layers[l] ? 'on' : 'off'}
              onChange={(e) => setRepoLayer(i, l, e.target.value)}>
              <option value="">{LAYER_NAMES[l]}: as above</option><option value="on">{LAYER_NAMES[l]}: on</option><option value="off">{LAYER_NAMES[l]}: off</option>
            </select>
          ))}
          {admin && <Button size="sm" variant="ghost" aria-label="Remove the repository setting" disabled={busy} onClick={() => setDraft({ ...draft, repos: draft.repos.filter((_, j) => j !== i) })}><Trash2 /></Button>}
        </div>
      ))}
      <PrivateStores rows={draft.stores} disabled={busy} admin={admin} onChange={(stores) => setDraft({ ...draft, stores })} />
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      {admin && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft({ ...draft, repos: [...draft.repos, { repo: '', on: draft.on, approval: draft.approval }] })}><Plus /> A setting for a repository</Button>
          <Button size="sm" disabled={busy || !dirty || !checked.ok} onClick={() => void save()}>Save settings</Button>
        </div>
      )}
    </section>
  );
}

export function RepoMemory() {
  const admin = useCanAdmin();
  const [view, setView] = useState<RepoMemoryView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [repo, setRepo] = useState('');
  const load = useCallback(() => {
    get<RepoMemoryView>('/api/repo-memory').then((v) => {
      // An answer without its parts is refused, never read as no entry.
      if (Array.isArray(v?.entries) && v.settings && typeof v.version === 'string') setView(v);
    }, (e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  const stores = view ? memoryStores(view.entries) : [];
  const shown = view ? view.entries.filter((e) => repo === '' || memoryStoreOf(e) === repo) : [];
  return (
    <div data-slot="repo-memory" className="space-y-4">
      <Panel title="Repository memory" icon={Brain} count={view?.entries.length} bodyClassName="space-y-4">
        {view ? (
          <>
            <p className="text-xs text-muted-foreground">
              What earlier jobs of a repository learned, in layers: its conventions and its past fixes, and the layers an admin turns on. Each job of the repository is offered
              the approved entries that have not expired, the most confident first. A job writes a memory line in its final
              message to propose an entry, or to flag one as wrong. An edit, a removal or a disable takes effect for the next job.
            </p>
            <Settings key={view.version} view={view} onSaved={load} />
            {/* Sent only by a memory backend kept outside the hopper (Plugins → Memory backend: http). */}
            <SystemKeyField title="Memory backend key" view="/api/memory-backend-key" change="/ui/api/memory-backend-key" slot="repo-memory-backend-key" />
            <section className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">Entries</h3>
                <select aria-label="Store" className={FIELD} value={repo} onChange={(e) => setRepo(e.target.value)}>
                  <option value="">Every store</option>
                  {stores.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
              {shown.length === 0 ? <Empty>No entry yet. A finished job of a repository proposes them.</Empty> : (
                <ul className="space-y-2">{shown.map((e) => <Entry key={`${e.id}:${e.updatedAt}:${e.state}`} e={e} admin={admin} onChanged={load} />)}</ul>
              )}
              {admin && <AddEntry key={repo} store={repo} onAdded={load} />}
            </section>
          </>
        ) : <Empty>{error ?? 'loading…'}</Empty>}
      </Panel>
    </div>
  );
}
