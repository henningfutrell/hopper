// The hopper's status in the top bar (issue #3502): one button with the connection dot, which opens a popover with the
// daemon's details: connection, version and commit, uptime, router mode and its fallback, yolo mode (a link to its one
// switch in Settings → Yolo mode, issue #897), a stall of the event loop (issue #1002) and stray child processes (issue #2623).
// The bar keeps only the dot and its word; a warning among the details turns the dot to warn, and yolo on shows a small mark.
import { ChevronDown, Zap } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dot, StatusBadge } from '@/components/status';
import { duration } from '@/model/format';
import type { Health } from '@/model/wire';
import { yoloIndicator } from '@/model/yolo-mode';
import { useHopper } from '@/store';
import { useYoloMode } from '@/store/polled';
import { cn } from '@/lib/utils';

/** What a stall of the event loop was (issue #1002): how long, when, the routes in flight, the database's part (issue #1154), the processes it started (issue #2367), and the code it ran (issue #1383). */
export const stallTitle = (s: NonNullable<Health['eventLoopStall']>): string =>
  `The hopper stopped answering for ${(s.ms / 1000).toFixed(1)} s at ${new Date(s.at).toLocaleTimeString()}${s.during.length ? `, during ${s.during.join(', ')}` : ''}.`
  + `${s.store ? ` The database held it for ${(s.store.ms / 1000).toFixed(1)} s (${s.store.calls.map((c) => c.what).join(', ')}).` : ''}`
  + `${s.processes ? ` It started ${s.processes.count} process${s.processes.count > 1 ? 'es' : ''} (${s.processes.programs.map((p) => p.what).join(', ')}).` : ''}`
  + `${s.held?.[0]?.frames[0] ? ` It ran ${s.held[0].frames[0]}.` : ''} Its log says more.`;

/** What the stray child processes are (issue #2623): how many, which programs, and the fix. */
export const strayTitle = (s: NonNullable<Health['strayChildren']>): string =>
  `The hopper holds ${s.zombies} ended and ${s.orphans} running child processes it did not start (${s.programs.join(', ')}).`
  + ' It runs with no init to take them: start its container with an init (the image\'s own entrypoint, or --init).';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

export function StatusPopover() {
  const health = useHopper((s) => s.health);
  const conn = useHopper((s) => s.conn);
  const commit = useHopper((s) => s.update?.installed?.commit);
  const yolo = yoloIndicator(useYoloMode());
  const warn = conn !== 'live' || !!health?.fallback || !!health?.eventLoopStall || !!health?.strayChildren;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-slot="connection" data-warn={warn ? '' : undefined} aria-label={`Hopper status: ${conn}`}
          className="flex h-8 items-center gap-1.5 rounded-md px-2 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
          <Dot tone={warn ? 'warn' : 'ok'} pulse={conn === 'live' && !warn} />
          <span className="hidden sm:inline">{conn}</span>
          {yolo?.on && <Zap data-slot="status-yolo" className="size-3.5 text-warn" aria-hidden />}
          <ChevronDown className="size-3 max-sm:hidden" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent data-slot="status-popover" aria-label="Hopper status">
        <dl className="divide-y text-xs">
          <Row label="Connection"><span className="inline-flex items-center gap-1.5"><Dot tone={conn === 'live' ? 'ok' : 'warn'} />{conn}</span></Row>
          <Row label="Version"><span className="font-mono">{health?.version ?? '…'}{commit && ` · ${commit.slice(0, 7)}`}</span></Row>
          <Row label="Up"><span data-slot="status-uptime" className="num">{health ? duration(health.uptimeS) : '…'}</span></Row>
          <Row label="Router">
            <span className="inline-flex items-center gap-1.5"><span className="font-mono">{health?.router ?? '…'}</span>{health?.fallback && <StatusBadge status="fallback" tone="warn" />}</span>
          </Row>
          {yolo && (
            <Row label="Yolo mode">
              <a data-yolo={yolo.on ? 'on' : 'off'} href="#settings/yolo-mode" title={yolo.title}
                className={cn('inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline', yolo.on ? 'text-warn' : 'text-muted-foreground')}>
                <Zap className="size-3.5" aria-hidden />{yolo.words}
              </a>
            </Row>
          )}
          {health?.eventLoopStall && (
            <div data-slot="status-stall" className="space-y-1 py-1.5">
              <StatusBadge status="stalled" tone="warn" />
              <p className="text-muted-foreground">{stallTitle(health.eventLoopStall)}</p>
            </div>
          )}
          {health?.strayChildren && (
            <div data-slot="status-stray" className="space-y-1 py-1.5">
              <StatusBadge status="zombies" tone="warn" />
              <p className="text-muted-foreground">{strayTitle(health.strayChildren)}</p>
            </div>
          )}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
