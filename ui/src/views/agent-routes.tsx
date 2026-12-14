// The agent routes (issue #3329), in Settings, an admin's: which agent answers each caller and tier of the supporting calls —
// harness, provider, model and effort — and its fallback. Saved to the daemon (POST /ui/api/agent-routes) one entry at a time,
// and read at each call, without a restart. Reset puts the shipped default back.
import { Signpost } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { agentRouteSave, draftOf, EFFORTS, isOpen, modelLabel, type AgentRouteEntry, type AgentRoutesView } from '@/model/agent-routes';
import { useHopper } from '@/store';

const SOURCE: Record<AgentRouteEntry['source'], string> = { edited: 'Edited', default: 'Default', shipped: 'Default' };

function Effort({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange: (v: string) => void }) {
  return (
    <select aria-label={label} className="h-8 rounded-md border bg-background px-2 text-sm" disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Harness default</option>
      {EFFORTS.map((x) => <option key={x} value={x}>{x}</option>)}
    </select>
  );
}

function Row({ entry, what, open, tierModels, onSaved }: { entry: AgentRouteEntry; what: string; open: boolean; tierModels: Record<string, string>; onSaved: (v: AgentRoutesView) => void }) {
  const [draft, setDraft] = useState(draftOf(entry));
  const [busy, setBusy] = useState(false);
  const checked = agentRouteSave(entry, draft), name = `${entry.caller} ${entry.tier}`;
  const send = async (body: object, done: string) => {
    setBusy(true);
    try {
      onSaved(await post<AgentRoutesView>('/ui/api/agent-routes', body));
      toast.success(done);
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the agent routes' : (e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div data-slot="agent-route" data-caller={entry.caller} data-tier={entry.tier} className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono">{entry.caller}</span>
        <span className="rounded bg-muted px-1.5 text-xs">{entry.tier}</span>
        <span className="text-xs text-muted-foreground">{SOURCE[entry.source]}{entry.edited ? `, by ${entry.edited.by}` : ''}</span>
      </div>
      <p className="text-xs text-muted-foreground">{what}. Harness {entry.agent.harness}, provider {entry.agent.provider}. Model now: {modelLabel(entry, tierModels, open)}.</p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-20">Agent</span>
        <Input className="h-8 w-48" aria-label={`Model of ${name}`} placeholder="the caller's own" disabled={busy} value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
        <Effort label={`Effort of ${name}`} value={draft.effort} disabled={busy} onChange={(v) => setDraft({ ...draft, effort: v })} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-20">Fallback</span>
        <Input className="h-8 w-48" aria-label={`Fallback model of ${name}`} placeholder="none" disabled={busy} value={draft.fallbackModel} onChange={(e) => setDraft({ ...draft, fallbackModel: e.target.value })} />
        <Effort label={`Fallback effort of ${name}`} value={draft.fallbackEffort} disabled={busy} onChange={(v) => setDraft({ ...draft, fallbackEffort: v })} />
      </div>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || !checked.ok || !checked.body} onClick={() => { if (checked.ok && checked.body) void send(checked.body, `Agent route ${name} saved`); }}>Save</Button>
        <Button size="sm" variant="outline" disabled={busy || entry.source !== 'edited'} onClick={() => void send({ caller: entry.caller, tier: entry.tier, reset: true }, `Agent route ${name} reset`)}>Reset</Button>
      </div>
    </div>
  );
}

/** What a caller with its own entry is: one plugin's, or one escalation level's. */
const ownWhat = (caller: string): string => {
  const [kind, name] = [caller.slice(0, caller.indexOf(':')), caller.slice(caller.indexOf(':') + 1)];
  if (kind === 'questions') return `The escalation level ${name}'s answer to a question`;
  if (kind === 'review') return `The reviewer level ${name}'s review`;
  if (kind === 'conductor') return `The conductor ${name}'s turn`;
  return `The plugin ${name}'s model call`;
};

/** Read when shown; each row keyed by its saved entry, so a save starts it from the saved values. */
export function AgentRoutesSettingsView() {
  const [view, setView] = useState<AgentRoutesView | null>(null);
  useEffect(() => {
    get<AgentRoutesView>('/api/agent-routes').then((v) => { if (Array.isArray(v?.routes)) setView(v); }, () => {});
  }, []);
  const whatOf = (caller: string) => view?.callers.find((c) => c.caller === caller)?.what ?? ownWhat(caller);
  return (
    <Panel title="Agent routes" icon={Signpost} className="max-w-3xl">
      <div data-slot="agent-routes" className="space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          Each part of the hopper that asks an agent names its caller and a tier. This map says which agent answers it. The hopper runs only the local,
          signed-in claude harness for these calls. When the agent is not available, or the routing policy does not allow it, the call uses the fallback.
          Each agent-call record says which entry picked its agent.
        </p>
        {view ? view.routes.map((e) => <Row key={JSON.stringify(e)} entry={e} what={whatOf(e.caller)} open={isOpen(view.callers, e.caller)} tierModels={view.tierModels} onSaved={setView} />) : <p className="text-muted-foreground">Loading…</p>}
      </div>
    </Panel>
  );
}
