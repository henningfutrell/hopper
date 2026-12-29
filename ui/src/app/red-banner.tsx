// The health list's banner (issue #3341): one line over every view while a part of the hopper is red, from GET /api/red —
// how many parts and the first ones' what —, with a link to the Health page, which lists each item with its cause and its
// suggested fix. Not dismissable: it ends when nothing is red. Read once signed in, then each minute, as the stack drift
// banner is. One compact line (issue #3502): Details opens the list of what is red, each a line; the choice stays for the
// browser session.
import { ChevronDown, ChevronRight, HeartPulse } from 'lucide-react';
import { useEffect, useState } from 'react';
import { get } from '@/lib/api';
import { cn } from '@/lib/utils';
import { asRedList, redBannerLine, type RedList } from '@/model/red';
import { useHopper } from '@/store';

const POLL_MS = 60_000;

/** GET /api/red once signed in, then each minute; null until read, or when it cannot be read. */
export function useRedList(): RedList | null {
  const authed = useHopper((s) => s.authed);
  const [list, setList] = useState<RedList | null>(null);
  useEffect(() => {
    if (!authed) return;
    const read = () => { get<unknown>('/api/red').then((b) => setList(asRedList(b)), () => setList(null)); };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => clearInterval(timer);
  }, [authed]);
  return list;
}

const OPEN_KEY = 'hopper.red-banner.open';

const readOpen = (): boolean => { try { return sessionStorage.getItem(OPEN_KEY) === '1'; } catch { return false; } };
const keepOpen = (open: boolean) => { try { sessionStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch { /* no storage: the choice is not kept */ } };

export function RedBanner({ list }: { list: RedList | null }) {
  const [open, setOpen] = useState(readOpen);
  const line = redBannerLine(list);
  if (!line) return null;
  const red = list?.items.filter((i) => i.clearedAt === undefined) ?? [];
  const toggle = () => { keepOpen(!open); setOpen(!open); };
  return (
    <div data-red-banner data-open={open ? '' : undefined} role="status" className="rounded-md border border-bad/40 bg-bad/5 px-3 py-1.5 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <HeartPulse className="size-4 shrink-0 text-bad" aria-hidden />
        <p className={cn('min-w-0 flex-1 text-bad', !open && 'truncate')} title={line}>{line}</p>
        <a className="shrink-0 text-xs font-medium underline" href="#health">See each cause and its fix</a>
        <button type="button" data-slot="red-banner-toggle" aria-expanded={open} onClick={toggle}
          className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-xs text-muted-foreground hover:text-foreground">
          {open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}Details
        </button>
      </div>
      {open && (
        <ul data-slot="red-banner-items" className="mt-1 space-y-0.5 pl-6 text-xs">
          {red.map((i) => <li key={i.id}><span className="font-medium text-bad">{i.severity}</span>: {i.what}</li>)}
        </ul>
      )}
    </div>
  );
}

/** The banner, read by itself. */
export function RedNotice() {
  return <RedBanner list={useRedList()} />;
}
