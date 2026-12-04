// Repository memory (issue #2847, design.md "Repository memory"), in Settings: the memory entries jobs learned of each
// repository — a person views, edits, approves, disables, enables and removes them, retracts every entry of one job (issue
// #3174), and adds their own — and the settings, with each memory layer's own (issue #3174 part 4).
// Each act posts to POST /ui/api/repo-memory; the next job of the repository gets the change. An admin's; a reader sees them.
import { Brain, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Confirm } from '@/components/confirm';
import { Empty, Panel } from '@/components/panel';
import { StatusBadge, type Tone } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import {
  isMemoryRepo, KIND_NAMES, LAYER_KINDS, LAYER_NAMES, LAYERS, memoryActs, memoryLayersOn, memoryEditPatch, memoryOffered, memoryPromotionText, memoryRepos, memoryRetractable, memorySettingsDraft, memorySettingsOfDraft,
  memorySummary, STATE_NAMES, TRUST_NAMES, type MemoryAct, type MemoryEntryDraft, type MemorySettingsDraft,
} from '@/model/repo-memory';
import type { MemoryEntryView, MemoryKind, MemoryLayer, MemoryState, MemoryTrust, RepoMemoryView } from '@/model/wire';
import { useHopper } from '@/store';
import { useCanAdmin } from '@/store/selectors';

const FIELD = 'h-8 rounded-md border bg-transparent px-2 text-sm';
const STATE_TONES: Record<MemoryState, Tone> = { proposed: 'question', approved: 'ok', disabled: 'muted', flagged: 'warn', retracted: 'muted' };
const TRUST_TONES: Record<MemoryTrust, Tone> = { person: 'ok', reviewed: 'ok', job: 'warn' };
const ACT_NAMES: Record<MemoryAct, string> = { approve: 'Approve', disable: 'Disable', enable: 'Enable' };
const ACT_DONE: Record<MemoryAct, string> = { approve: 'Entry approved', disable: 'Entry disabled', enable: 'Entry enabled' };

/** A post; a refusal is a toast. Answers whether it went through. */
async function send(path: string, body: unknown, done: string): Promise<boolean> {
  try {
    await post(path, body);
    toast.success(`${done}; the next job of the repository gets the change`);
    return true;
  } catch (e) {
    if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
    toast.error(e instanceof RoleRefused ? 'Only an admin changes the repository memory' : (e as Error).message);
    return false;
  }
}

function KindSelect({ value, onChange, disabled }: { value: MemoryKind; onChange: (k: MemoryKind) => void; disabled: boolean }) {
  return (
    <select aria-label="Kind" className={FIELD} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as MemoryKind)}>
      {(Object.keys(KIND_NAMES) as MemoryKind[]).map((k) => <option key={k} value={k}>{KIND_NAMES[k]}</option>)}
    </select>
  );
}

function EntryEditor({ e, onDone }: { e: MemoryEntryView; onDone: (changed: boolean) => void }) {
  const [draft, setDraft] = useState<MemoryEntryDraft>({ kind: e.kind, area: e.area ?? '', text: e.text });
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

function AddEntry({ repo, onAdded }: { repo: string; onAdded: () => void }) {
  const [draft, setDraft] = useState<MemoryEntryDraft & { repo: string }>({ repo, kind: 'convention', area: '', text: '' });
  const [busy, setBusy] = useState(false);
  const ok = isMemoryRepo(draft.repo) && draft.text.trim() !== '';
  const add = async () => {
    setBusy(true);
    const area = draft.area.trim();
    const done = await send('/ui/api/repo-memory', { action: 'add', repo: draft.repo.trim(), kind: draft.kind, ...(area ? { area } : {}), text: draft.text.trim() }, 'Entry added');
    setBusy(false);
    if (done) { setDraft({ ...draft, area: '', text: '' }); onAdded(); }
  };
  return (
    <div data-slot="memory-add" className="space-y-2 rounded-md border border-dashed p-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input name="repo" aria-label="Repository" className="h-8 w-56 font-mono text-xs" placeholder="owner/name" value={draft.repo} disabled={busy}
          aria-invalid={draft.repo !== '' && !isMemoryRepo(draft.repo)} onChange={(e) => setDraft({ ...draft, repo: e.target.value })} />
        <KindSelect value={draft.kind} disabled={busy} onChange={(kind) => setDraft({ ...draft, kind })} />
        <Input name="area" aria-label="Area" className="h-8 w-56 font-mono text-xs" placeholder="area: a path, or empty" value={draft.area} disabled={busy}
          onChange={(e) => setDraft({ ...draft, area: e.target.value })} />
      </div>
      <Input name="text" aria-label="Text" className="h-8 text-sm" placeholder="One line every job of the repository is told" value={draft.text} disabled={busy}
        onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
      <Button size="sm" variant="outline" disabled={busy || !ok} onClick={() => void add()}><Plus /> Add an entry</Button>
    </div>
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
        <span className="min-w-56">A quarantine retracts its job's entries</span>
        <Switch checked={draft.retractOnQuarantine} disabled={busy || !admin} aria-label="A quarantine retracts its job's entries" onCheckedChange={(retractOnQuarantine) => setDraft({ ...draft, retractOnQuarantine })} />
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
  const repos = view ? memoryRepos(view.entries) : [];
  const shown = view ? view.entries.filter((e) => repo === '' || e.repo === repo) : [];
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
            <section className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">Entries</h3>
                <select aria-label="Repository" className={FIELD} value={repo} onChange={(e) => setRepo(e.target.value)}>
                  <option value="">Every repository</option>
                  {repos.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
              {shown.length === 0 ? <Empty>No entry yet. A finished job of a repository proposes them.</Empty> : (
                <ul className="space-y-2">{shown.map((e) => <Entry key={`${e.id}:${e.updatedAt}:${e.state}`} e={e} admin={admin} onChanged={load} />)}</ul>
              )}
              {admin && <AddEntry key={repo} repo={repo} onAdded={load} />}
            </section>
          </>
        ) : <Empty>{error ?? 'loading…'}</Empty>}
      </Panel>
    </div>
  );
}
