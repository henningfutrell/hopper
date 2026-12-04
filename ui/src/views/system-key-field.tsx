// A key the hopper keeps as a system secret, as a write-only field: its status for everyone (`GET <view>`), and for an admin
// a form that sets or removes it (`POST <change>`). The value typed is sent once and cleared; it is never shown again. Used by
// the Claude Analytics API key on Usage (issue #2966) and the memory backend key on Repository memory (issue #3174 part 7).
import { KeyRound } from 'lucide-react';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usePoll } from '@/hooks/use-poll';
import { get, post } from '@/lib/api';
import { saveError } from '@/model/access-status';
import { keyStatus } from '@/model/minor-decisions';
import { useCanAdmin } from '@/store/selectors';

/** What both key views answer: set or not, its last 4 characters, who and when, why none can be kept. Never the key. */
interface KeyView { set: boolean; last4?: string; setAt?: string; setBy?: string; problem?: string }

export function SystemKeyField({ title, view, change, slot }: { title: string; view: string; change: string; slot: string }) {
  const canAdmin = useCanAdmin();
  const [k, setK] = useState<KeyView | undefined>();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | undefined>();
  const load = useCallback(async () => { const v = await get<KeyView>(view); if (v) setK(v); }, [view]);
  usePoll(load, 60_000);
  if (!k) return null;
  const send = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setFailed(undefined);
    try {
      setK(await post<KeyView>(change, body));
      toast.success(done);
      setValue('');
    } catch (e) {
      const why = saveError((e as Error).message);
      setFailed(why);
      toast.error(why);
    }
    setBusy(false);
  };
  return (
    <div className="space-y-2 border-t pt-2" data-slot={slot}>
      <div className="flex items-center gap-2 text-sm font-medium"><KeyRound className="size-4" />{title}</div>
      <p className="text-sm" data-slot={`${slot}-status`}>{keyStatus(k)}</p>
      {k.problem && <p className="text-xs text-destructive">{k.problem}</p>}
      {canAdmin && (
        <div className="flex flex-wrap items-center gap-2">
          <Input type="password" autoComplete="off" spellCheck={false} className="h-8 w-80" aria-label={title}
            placeholder={k.set ? 'a new key, to replace it' : 'paste the key'} value={value} disabled={busy} onChange={(e) => setValue(e.target.value)} />
          <Button size="sm" disabled={busy || !value.trim()} onClick={() => void send({ action: 'set', value }, `${title} checked and saved`)}>{k.set ? 'Replace' : 'Save'}</Button>
          {k.set && <Button size="sm" variant="outline" disabled={busy} onClick={() => void send({ action: 'remove' }, `${title} removed`)}>Remove</Button>}
        </div>
      )}
      {failed && <p className="text-xs text-destructive" data-slot={`${slot}-failed`}>{failed}</p>}
    </div>
  );
}
