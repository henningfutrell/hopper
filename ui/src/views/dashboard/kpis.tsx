// The KPI row: what is happening right now, each number with the shape of its last hours. Each card's number is its
// total from `useKpis`, which the header badges read too (issue #1181): a badge and its card never disagree. Each sublabel
// is one short line (issue #3503): only the parts that are not 0, the whole words on hover.
import { Activity, CircleCheck, CircleX, Layers, MessageCircleQuestion, Timer } from 'lucide-react';
import { useMemo } from 'react';
import { Card } from '@/components/ui/card';
import { COLOR, TEXT, type Tone } from '@/components/status';
import { Sparkline } from '@/charts/sparkline';
import { useNow } from '@/hooks/use-now';
import { lanesSub } from '@/model/board';
import { inFlightParts, inFlightShort } from '@/model/in-flight';
import { concurrency, throughput } from '@/model/history';
import { useHopper } from '@/store';
import { useJobBoard, useKpis, useLaneSpans } from '@/store/selectors';
import { cn } from '@/lib/utils';

const QUARTER = 15 * 60_000;
const HOUR = 4 * QUARTER;

function Kpi({ kpi, label, icon: Icon, value, sub, subTitle, tone, spark, alert }: {
  kpi: string; label: string; icon: typeof Activity; value: React.ReactNode; sub?: string | undefined; subTitle?: string | undefined; tone: Tone; spark?: number[]; alert?: boolean;
}) {
  return (
    <Card data-kpi={kpi} className={cn('relative gap-2 overflow-hidden px-4 py-3.5', alert && 'border-question/40 ring-1 ring-question/20')}>
      <div className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        <Icon className={cn('size-3.5', TEXT[tone])} />{label}
      </div>
      <div data-slot="kpi-value" className="num text-2xl leading-none font-semibold tracking-tight sm:text-3xl">{value}</div>
      <div data-slot="kpi-sub" className="num min-h-4 truncate text-xs text-muted-foreground" title={subTitle ?? sub}>{sub}</div>
      {spark && <div className="-mx-4 -mb-3.5"><Sparkline values={spark} color={COLOR[tone]} height={28} /></div>}
    </Card>
  );
}

export function KpiRow() {
  const board = useJobBoard();
  const inFlight = useHopper((s) => s.inFlight);
  const now = useNow();
  const { k, totals } = useKpis();
  const quarter = Math.floor(now / QUARTER);
  // Per quarter hour, not per tick: spans and buckets only move that often.
  const since = (quarter - 24) * QUARTER;
  const spans = useLaneSpans(since);
  const series = useMemo(() => {
    const ended = throughput(board.ended, now, HOUR, 24);
    return { running: concurrency(spans, now, QUARTER, 24), finished: ended.map((b) => b.finished), failed: ended.map((b) => b.failed) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recompute per quarter hour or new data
  }, [board.ended, spans, quarter]);
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Kpi kpi="in-flight" label="In flight" icon={Activity} tone="busy" value={totals.inFlight} sub={inFlight ? inFlightShort(inFlight) : undefined} subTitle={inFlight ? inFlightParts(inFlight) : undefined} spark={series.running} />
      <Kpi kpi="lanes" label="Lanes" icon={Layers} tone={k.lanesOver ? 'warn' : 'busy'} value={<>{totals.lanes}<span className="text-muted-foreground">/{k.lanesMax}</span></>}
        sub={lanesSub(k)} />
      <Kpi kpi="waiting" label="Waiting" icon={Timer} tone={k.held ? 'warn' : 'muted'} value={totals.waiting}
        sub={[...(k.held ? [`${k.held} held`] : []), ...(k.parked ? [`${k.parked} parked`] : []), ...(k.waitingOn ? [`${k.waitingOn} on own wait`] : [])].join(' · ') || 'none held'}
        subTitle={`${k.held} held by a rule or a person · ${k.parked} parked · ${k.waitingOn} on their own wait`} />
      <Kpi kpi="waitingAnswer" label="On a question" icon={MessageCircleQuestion} tone="question" value={totals.waitingAnswer} sub={k.waitingAnswer ? 'answer in Questions' : 'none open'} alert={k.waitingAnswer > 0} />
      <Kpi kpi="finished" label="Finished" icon={CircleCheck} tone="ok" value={totals.finished} sub="in 24 h" spark={series.finished} />
      <Kpi kpi="failed" label="Failed" icon={CircleX} tone={k.failed ? 'bad' : 'muted'} value={totals.failed} sub="work items now" subTitle={k.failed === 1 ? 'work item failed now' : 'work items failed now'} spark={series.failed} />
    </div>
  );
}
