// One conductor's form (issue #3177 part 2, design.md "Conductors: the UI"), an admin's: its name, role and goal, whether it is
// on, its heartbeat, the event types that wake it and whether a change wakes it at once, the wake gap, and the harness and
// model of its turns, and its delegated workers (part 3): how many at work at once, their repositories, the wait; the Signal links it watches (part 4); the pull requests, issues, branches and deployments it watches, and how often it reads them (part 5); whether it keeps its own memory store (part 6). It sends the whole setting; the daemon checks it again.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { conductorInputOf, type ConductorDraft } from '@/model/conductors';
import { EVENT_TYPES } from '@/model/event-types';
import type { ConductorInput } from '../../../src/domain/conductors.ts';

function Text({ label, value, onChange, off, placeholder, width = 'w-44' }: { label: string; value: string; onChange: (v: string) => void; off: boolean; placeholder?: string; width?: string }) {
  return (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-44">{label}</span>
      <Input className={cn('h-8', width)} aria-label={label} disabled={off} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function Toggle({ label, checked, onChange, off }: { label: string; checked: boolean; onChange: (on: boolean) => void; off: boolean }) {
  return (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-44">{label}</span>
      <Switch checked={checked} disabled={off} aria-label={label} onCheckedChange={onChange} />
    </label>
  );
}

export function ConductorForm({ start, busy, onSave, onCancel }: { start: ConductorDraft; busy: boolean; onSave: (input: ConductorInput) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<ConductorDraft>(start);
  const checked = conductorInputOf(draft, EVENT_TYPES);
  const set = (patch: Partial<ConductorDraft>) => setDraft({ ...draft, ...patch });
  return (
    <div data-slot="conductor-form" className="space-y-2 rounded-md border p-3 text-sm">
      <Text label="Name" value={draft.name} onChange={(v) => set({ name: v })} off={busy} placeholder="release readiness" width="w-72" />
      <Text label="Role" value={draft.role} onChange={(v) => set({ role: v })} off={busy} placeholder="release" width="w-72" />
      <label className="flex flex-wrap items-start gap-2">
        <span className="min-w-44 pt-2">Goal</span>
        <Textarea className="max-w-xl" aria-label="Goal" rows={3} disabled={busy} value={draft.goal} placeholder="What its turns work toward, in plain words." onChange={(e) => set({ goal: e.target.value })} />
      </label>
      <Toggle label="On" checked={draft.enabled} onChange={(on) => set({ enabled: on })} off={busy} />
      <Text label="Heartbeat minutes" value={draft.heartbeatMinutes} onChange={(v) => set({ heartbeatMinutes: v })} off={busy} width="w-24" />
      <Text label="Wakes on" value={draft.wakeOn} onChange={(v) => set({ wakeOn: v })} off={busy} placeholder="job.failed, job.pull_request_merged" width="w-96" />
      <Text label="Wakes on Signals about" value={draft.wakeOnSignals} onChange={(v) => set({ wakeOnSignals: v })} off={busy} placeholder="incident:*, service:api" width="w-96" />
      <Text label="Watches" value={draft.wakeOnMonitors} onChange={(v) => set({ wakeOnMonitors: v })} off={busy} placeholder="pr octo/app#12, branch octo/app@main, deployment octo/app@production" width="w-96" />
      <Text label="Reads what it watches, minutes" value={draft.monitorEveryMinutes} onChange={(v) => set({ monitorEveryMinutes: v })} off={busy} width="w-24" />
      <Toggle label="A change wakes it at once" checked={draft.wakeOnEvent} onChange={(on) => set({ wakeOnEvent: on })} off={busy} />
      <Text label="Wake gap minutes" value={draft.wakeGapMinutes} onChange={(v) => set({ wakeGapMinutes: v })} off={busy} width="w-24" />
      <Text label="Harness" value={draft.harness} onChange={(v) => set({ harness: v })} off={busy} placeholder="as the routing says" />
      <Text label="Model" value={draft.model} onChange={(v) => set({ model: v })} off={busy} placeholder="as the routing says" />
      <Text label="Workers at work" value={draft.maxWorkers} onChange={(v) => set({ maxWorkers: v })} off={busy} width="w-24" />
      <Text label="Worker repositories" value={draft.workerRepos} onChange={(v) => set({ workerRepos: v })} off={busy} placeholder="octo/app" width="w-96" />
      <Text label="Wait on a worker, hours" value={draft.workerWaitHours} onChange={(v) => set({ workerWaitHours: v })} off={busy} width="w-24" />
      <Toggle label="Own memory" checked={draft.memory} onChange={(on) => set({ memory: on })} off={busy} />
      <p className="text-xs text-muted-foreground">
        Put commas between event types (the Events page names them). A conductor event wakes no conductor. A Signal about a link it names (kind:ref, or kind:* for any of a kind) is a change too, and so is a meaningful change of what it watches (pr, issue, branch checks or deployment, as owner/name#N or owner/name@name; the first read only looks). With "a change wakes it at once" off, a
        change waits for the heartbeat. A heartbeat with no change starts no turn. The wake gap is the least time between two turns a change started.
        With workers at work above 0, a turn may ask for worker jobs: each is an ordinary job that a person or the queue gate accepts, and it opens a
        pull request only on a worker repository. A worker's end, or its wait passed, wakes the conductor. With its own memory on, its turns keep
        what they learn in a memory store of its own (Repository memory, conductor:its id): only its own turns are told it, after the usual approval.
      </p>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !checked.ok} onClick={() => { if (checked.ok) onSave(checked.input); }}>Save</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
