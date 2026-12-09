// The health list's banner (issue #3341): one line over every view while a part of the hopper is red, from GET /api/red —
// how many parts and the first ones' what —, with a link to the Health page, which lists each item with its cause and its
// suggested fix. Not dismissable: it ends when nothing is red. Read once signed in, then each minute, as the stack drift
// banner is.
import { HeartPulse } from 'lucide-react';
import { useEffect, useState } from 'react';
import { get } from '@/lib/api';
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

export function RedBanner({ list }: { list: RedList | null }) {
  const line = redBannerLine(list);
  if (!line) return null;
  return (
    <div data-red-banner role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-bad/40 bg-bad/5 p-3 text-sm">
      <HeartPulse className="size-4 text-bad" />
      <p className="min-w-0 flex-1 break-words text-bad">{line}</p>
      <a className="text-xs font-medium underline" href="#health">See each cause and its fix</a>
    </div>
  );
}

/** The banner, read by itself. */
export function RedNotice() {
  return <RedBanner list={useRedList()} />;
}
