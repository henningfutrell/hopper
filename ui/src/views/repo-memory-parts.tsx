// Parts of Settings → Repository memory (ui/src/views/repo-memory.tsx): a post with its toast, the kind picker, the form a
// person adds an entry with to any memory store (issue #3174 part 6), and the rows of the private stores and their readers.
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { post, RoleRefused, SessionRejected } from '@/lib/api';
import { isMemoryStore, KIND_NAMES, memoryAddPlace, STORE_HINT, type MemoryEntryDraft, type MemoryStoreRow } from '@/model/repo-memory';
import type { MemoryKind } from '@/model/wire';
import { useHopper } from '@/store';

export const FIELD = 'h-8 rounded-md border bg-transparent px-2 text-sm';

/** A post; a refusal is a toast. Answers whether it went through. */
export async function send(path: string, body: unknown, done: string): Promise<boolean> {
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

export function KindSelect({ value, onChange, disabled }: { value: MemoryKind; onChange: (k: MemoryKind) => void; disabled: boolean }) {
  return (
    <select aria-label="Kind" className={FIELD} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as MemoryKind)}>
      {(Object.keys(KIND_NAMES) as MemoryKind[]).map((k) => <option key={k} value={k}>{KIND_NAMES[k]}</option>)}
    </select>
  );
}

/** The memory store field: a repository's `owner/name`, or another store's key. */
export function StoreInput({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled: boolean }) {
  return (
    <Input name="store" aria-label="Store" title={STORE_HINT} className="h-8 w-56 font-mono text-xs" placeholder="owner/name, org:<owner>, global, …" value={value} disabled={disabled}
      aria-invalid={value !== '' && !isMemoryStore(value)} onChange={(e) => onChange(e.target.value)} />
  );
}

export function AddEntry({ store, onAdded }: { store: string; onAdded: () => void }) {
  const [draft, setDraft] = useState<MemoryEntryDraft & { store: string }>({ store, kind: 'convention', area: '', text: '' });
  const [busy, setBusy] = useState(false);
  const ok = isMemoryStore(draft.store) && draft.text.trim() !== '';
  const add = async () => {
    setBusy(true);
    const area = draft.area.trim();
    const done = await send('/ui/api/repo-memory', { action: 'add', ...memoryAddPlace(draft.store), kind: draft.kind, ...(area ? { area } : {}), text: draft.text.trim() }, 'Entry added');
    setBusy(false);
    if (done) { setDraft({ ...draft, area: '', text: '' }); onAdded(); }
  };
  return (
    <div data-slot="memory-add" className="space-y-2 rounded-md border border-dashed p-2">
      <div className="flex flex-wrap items-center gap-2">
        <StoreInput value={draft.store} disabled={busy} onChange={(v) => setDraft({ ...draft, store: v })} />
        <KindSelect value={draft.kind} disabled={busy} onChange={(kind) => setDraft({ ...draft, kind })} />
        <Input name="area" aria-label="Area" className="h-8 w-56 font-mono text-xs" placeholder="area: a path, or empty" value={draft.area} disabled={busy}
          onChange={(e) => setDraft({ ...draft, area: e.target.value })} />
      </div>
      <Input name="text" aria-label="Text" className="h-8 text-sm" placeholder="One line every reader of the store is told" value={draft.text} disabled={busy}
        onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
      <Button size="sm" variant="outline" disabled={busy || !ok} onClick={() => void add()}><Plus /> Add an entry</Button>
    </div>
  );
}

/** The private stores and who reads each: no job or conductor reads a private store its readers do not name. */
export function PrivateStores({ rows, onChange, disabled, admin }: { rows: MemoryStoreRow[]; onChange: (rows: MemoryStoreRow[]) => void; disabled: boolean; admin: boolean }) {
  const setRow = (i: number, row: Partial<MemoryStoreRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...row } : r)));
  return (
    <div data-slot="repo-memory-stores" className="space-y-1">
      <h3 className="text-sm font-medium">Private stores</h3>
      <p className="text-xs text-muted-foreground">
        A repository's store is offered to its jobs, an org store (org:&lt;owner&gt;) to the jobs of the owner's repositories, the global store to every job and conductor,
        and a conductor's store (conductor:&lt;id&gt;) to that conductor's turns only. A private store (private:&lt;name&gt;) is offered only to the readers named here.
      </p>
      {rows.map((r, i) => (
        <div key={i} data-slot="repo-memory-store" className="flex flex-wrap items-center gap-2">
          <Input aria-label="Private store" className="h-8 w-48 font-mono text-xs" placeholder="private:<name>" value={r.store} disabled={disabled || !admin} onChange={(e) => setRow(i, { store: e.target.value })} />
          <Input aria-label={`Readers of ${r.store}`} className="h-8 w-96 font-mono text-xs" placeholder="owner/name, owner/*, conductor:<id>" value={r.readers} disabled={disabled || !admin}
            onChange={(e) => setRow(i, { readers: e.target.value })} />
          {admin && <Button size="sm" variant="ghost" aria-label="Remove the private store setting" disabled={disabled} onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 /></Button>}
        </div>
      ))}
      {admin && <Button size="sm" variant="outline" disabled={disabled} onClick={() => onChange([...rows, { store: '', readers: '' }])}><Plus /> A private store</Button>}
    </div>
  );
}
