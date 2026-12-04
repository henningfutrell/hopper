// The conductors (issue #3177 part 2, design.md "Conductors: the UI"), in Settings → Conductors: each standing conductor with
// its role, goal and where it stands. An admin makes one (off until turned on), turns one on or off, changes and removes one;
// a person wakes one that is on (an operator's act: it starts a turn); Trail lists its events, newest first, a turn's with a
// link to its job. Each act is the daemon's route; this view only shows what the daemon answers.
import { Bell, Pencil, Plus, Power, ScrollText, Trash2, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Confirm } from '@/components/confirm';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { conductorDraftOf, conductorInputOf, conductorState, NEW_CONDUCTOR, trailText } from '@/model/conductors';
import { EVENT_TYPES } from '@/model/event-types';
import { ago } from '@/model/format';
import { useHopper } from '@/store';
import { useCanAdmin, useCanOperate, useServerNow } from '@/store/selectors';
import { ConductorForm } from '@/views/conductor-form';
import type { Conductor, ConductorInput, ConductorTrailEntry, ConductorView } from '../../../src/domain/conductors.ts';

/** A daemon call: the toast on failure, and a sign-in again when the session ended. Undefined when it failed. */
async function call<T>(what: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
    toast.error(e instanceof RoleRefused ? `Your role does not let you ${what}` : (e as Error).message);
    return undefined;
  }
}

function Trail({ id, now }: { id: string; now: number }) {
  const [trail, setTrail] = useState<ConductorTrailEntry[] | null>(null);
  useEffect(() => { get<ConductorView>(`/api/conductors/${encodeURIComponent(id)}?limit=50`).then((v) => setTrail(Array.isArray(v?.trail) ? v.trail : []), () => setTrail([])); }, [id]);
  if (!trail) return <p className="text-xs text-muted-foreground">Loading…</p>;
  return (
    <ul data-conductor-trail className="mt-1 space-y-0.5 border-l pl-3 text-xs text-muted-foreground">
      {trail.length === 0 && <li>Nothing in its trail yet.</li>}
      {trail.map((e, i) => (
        <li key={`${e.at}:${i}`}>
          <span title={e.at}>{ago(e.at, now)}</span> · {trailText(e)}
          {e.jobId && <> · <a href={`#job/${e.jobId}`} className="hover:underline">job {e.jobId.slice(0, 8)}</a></>}
        </li>
      ))}
    </ul>
  );
}

function Card({ c, now, busy, onSave, onWake, onRemove }: {
  c: Conductor; now: number; busy: boolean; onSave: (input: ConductorInput) => Promise<boolean>; onWake: () => void; onRemove: () => void;
}) {
  const admin = useCanAdmin(), operator = useCanOperate();
  const [editing, setEditing] = useState(false);
  const [trailOpen, setTrailOpen] = useState(false);
  // The event types, (part 4) the Signals about the links it watches, and (part 5) the objects it watches.
  const wakes = [...c.wakeOn, ...(c.wakeOnSignals ?? []).map((l) => `Signals about ${l}`), ...(c.wakeOnMonitors ?? [])];
  const toggle = () => {
    const sent = conductorInputOf(conductorDraftOf({ ...c, enabled: !c.enabled }), EVENT_TYPES);
    if (sent.ok) void onSave(sent.input);
    else toast.error(sent.error);
  };
  return (
    <li data-conductor={c.id} className="space-y-1 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{c.name}</span>
        <span className="text-xs text-muted-foreground">{c.role}</span>
        <span className="text-xs text-muted-foreground">· {conductorState(c, now)}</span>
        <span className="ml-auto flex flex-wrap gap-1">
          {operator && c.enabled && <Button size="xs" variant="outline" disabled={busy} title="Start a turn at the next check, whatever changed. This is recorded." onClick={onWake}><Bell />Wake</Button>}
          {admin && <Button size="xs" variant="outline" disabled={busy} onClick={toggle}><Power />{c.enabled ? 'Turn off' : 'Turn on'}</Button>}
          {admin && <Button size="xs" variant="ghost" disabled={busy} aria-expanded={editing} onClick={() => setEditing(!editing)}><Pencil />Edit</Button>}
          <Button size="xs" variant="ghost" aria-expanded={trailOpen} onClick={() => setTrailOpen(!trailOpen)}><ScrollText />Trail</Button>
          {admin && (
            <Confirm title={`Remove conductor ${c.name}?`} description="It is gone, with its setting. A turn at work ends as its job does, and no turn starts after. Its trail stays in the events." action="Remove conductor" onConfirm={onRemove}>
              <Button size="xs" variant="ghost" disabled={busy}><Trash2 />Remove</Button>
            </Confirm>
          )}
        </span>
      </div>
      <p className="text-xs whitespace-pre-wrap">{c.goal}</p>
      <p className="text-xs text-muted-foreground">
        Heartbeat every {c.heartbeatMinutes} min · wakes on {wakes.length ? wakes.join(', ') : 'nothing but the heartbeat and a person'}
        {wakes.length ? (c.wakeOnEvent ? `, at once, ${c.wakeGapMinutes} min apart at least` : ', at the heartbeat') : ''}
        {c.harness ? ` · ${c.harness}` : ''}{c.model ? ` · ${c.model}` : ''}
        {c.maxWorkers ? ` · up to ${c.maxWorkers} worker${c.maxWorkers === 1 ? '' : 's'}${c.workerRepos?.length ? ` on ${c.workerRepos.join(', ')}` : ''}` : ''}
        {c.memory === false ? ' · no memory' : ` · own memory (conductor:${c.id} in Repository memory)`}
      </p>
      {editing && <ConductorForm start={conductorDraftOf(c)} busy={busy} onCancel={() => setEditing(false)} onSave={(input) => { void onSave(input).then((ok) => { if (ok) setEditing(false); }); }} />}
      {trailOpen && <Trail key={`${c.updatedAt}:${c.lastTurn?.startedAt ?? ''}:${c.wakeAsked?.at ?? ''}`} id={c.id} now={now} />}
    </li>
  );
}

export function Conductors() {
  const admin = useCanAdmin();
  const [list, setList] = useState<Conductor[] | null>(null);
  const [making, setMaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const now = useServerNow();
  useEffect(() => { get<{ conductors: Conductor[] }>('/api/conductors').then((v) => setList(Array.isArray(v?.conductors) ? v.conductors : []), () => setList([])); }, []);
  const put = (c: Conductor) => setList((l) => (l ?? []).some((k) => k.id === c.id) ? (l ?? []).map((k) => (k.id === c.id ? c : k)) : [...(l ?? []), c]);
  const run = async <T,>(what: string, go: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    const r = await call(what, go);
    setBusy(false);
    return r;
  };
  const save = async (input: ConductorInput, id?: string): Promise<boolean> => {
    const c = await run('save a conductor', () => post<Conductor>(id ? `/ui/api/conductors/${encodeURIComponent(id)}` : '/ui/api/conductors', input));
    if (c) { put(c); toast.success(`Conductor ${c.name} saved`); }
    return c !== undefined;
  };
  const wake = async (id: string) => { const c = await run('wake a conductor', () => post<Conductor>(`/ui/api/conductors/${encodeURIComponent(id)}/wake`)); if (c) put(c); };
  const remove = async (id: string) => {
    const r = await run('remove a conductor', () => post<{ removed: boolean }>(`/ui/api/conductors/${encodeURIComponent(id)}/remove`));
    if (r) setList((l) => (l ?? []).filter((k) => k.id !== id));
  };
  return (
    <Panel title="Conductors" icon={Workflow} className="max-w-4xl" count={list?.length ? String(list.length) : ''} bodyClassName="p-0"
      action={admin && !making ? <Button size="sm" variant="outline" onClick={() => setMaking(true)}><Plus />New conductor</Button> : undefined}>
      <p className="px-4 pt-3 text-xs text-muted-foreground">
        A conductor is a standing role with a goal, such as release readiness or ops triage. It is parked between turns: no lane, no agent session.
        A person's wake, or a change of a kind it wakes on, starts one short turn that only looks and reports. A heartbeat with no change starts nothing.
        A conductor is off until a person turns it on. Not the waiting room watcher, which only tends the waiting room.
      </p>
      {making && <div className="p-4"><ConductorForm start={NEW_CONDUCTOR} busy={busy} onCancel={() => setMaking(false)} onSave={(input) => { void save(input).then((ok) => { if (ok) setMaking(false); }); }} /></div>}
      {list === null && <p className="p-4 text-sm text-muted-foreground">Loading…</p>}
      {list?.length === 0 && !making && <div className="p-4"><Empty>No conductor yet.</Empty></div>}
      {list && list.length > 0 && (
        <ul className="divide-y">
          {list.map((c) => <Card key={c.id} c={c} now={now} busy={busy} onSave={(input) => save(input, c.id)} onWake={() => void wake(c.id)} onRemove={() => void remove(c.id)} />)}
        </ul>
      )}
    </Panel>
  );
}
