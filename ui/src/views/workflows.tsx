// Settings → Workflows (issue #3178 part 7, design.md "Workflows: pipeline and judge-and-verify"). An admin turns workflows,
// session messages and their wake on or off. A person saves a definition (each change a new version, kept), reads its
// versions, begins an instance of it by its name, reads each instance with the version it pinned, its steps and its
// verdicts, aborts one that runs, and sends a session message to a job. Each act is the daemon's route; this view only shows
// what the daemon answers.
import { GitBranch, Play, Plus, Send, Square, Trash2, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Confirm } from '@/components/confirm';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { ago } from '@/model/format';
import { instanceStateText, NEW_DEFINITION, SAVED_MOST_VERSIONS, stepText, verdictText } from '@/model/workflows';
import { useHopper } from '@/store';
import { useCanAdmin, useCanOperate, useServerNow } from '@/store/selectors';
import { BeginForm, DefinitionForm, SessionSendForm, type BeginAsk, type SendAsk } from '@/views/workflow-forms';
import type { SavedWorkflowDefinition, WorkflowInstanceView, WorkflowSettings } from '../../../src/domain/workflows.ts';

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

const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);

function Instance({ v, now, busy, onAbort }: { v: WorkflowInstanceView; now: number; busy: boolean; onAbort?: () => void }) {
  return (
    <li data-workflow-instance={v.id} className="space-y-1 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{v.name}</span>
        <span className="text-xs text-muted-foreground">{v.kind} · version <code>{v.version}</code> · key {v.key.slice(v.key.indexOf('/') + 1)}</span>
        <span className="text-xs text-muted-foreground">· {instanceStateText(v)}</span>
        <span className="text-xs text-muted-foreground" title={v.endedAt ?? v.createdAt}>· {v.endedAt ? `ended ${ago(v.endedAt, now)}` : `began ${ago(v.createdAt, now)}`}</span>
        {onAbort && (
          <span className="ml-auto">
            <Confirm title={`Abort workflow ${v.name}?`} description="Each stage that started is undone, newest first: the job of a stage that has not ended is cancelled. This is recorded." action="Abort workflow" onConfirm={onAbort}>
              <Button size="xs" variant="ghost" disabled={busy}><Square />Abort</Button>
            </Confirm>
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{v.steps.map((s) => `${stepText(s.name)}: ${s.state}`).join(' · ')}</p>
      {v.verdicts.length > 0 && <ul className="text-xs">{v.verdicts.map((d) => <li key={d.round}>{verdictText(d)}</li>)}</ul>}
    </li>
  );
}

function Definition({ d, now, busy, onBegin, onRemove }: { d: SavedWorkflowDefinition; now: number; busy: boolean; onBegin: (ask: BeginAsk) => Promise<boolean>; onRemove: () => void }) {
  const [versions, setVersions] = useState<SavedWorkflowDefinition[] | null>(null);
  const [beginning, setBeginning] = useState(false);
  const toggleVersions = () => {
    if (versions) { setVersions(null); return; }
    get<{ versions: SavedWorkflowDefinition[] }>(`/api/workflows/definitions/${encodeURIComponent(d.name)}`).then((v) => setVersions(list(v?.versions)), () => setVersions([]));
  };
  return (
    <li data-workflow-definition={d.name} className="space-y-1 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{d.name}</span>
        <span className="text-xs text-muted-foreground">{d.kind} · newest <code>{d.version}</code> · {d.versions ?? 1} version{d.versions === 1 ? '' : 's'} · saved {ago(d.savedAt, now)} by {d.by}</span>
        <span className="ml-auto flex flex-wrap gap-1">
          <Button size="xs" variant="outline" disabled={busy} aria-expanded={beginning} onClick={() => setBeginning(!beginning)}><Play />Begin</Button>
          <Button size="xs" variant="ghost" aria-expanded={versions !== null} onClick={toggleVersions}><GitBranch />Versions</Button>
          <Confirm title={`Remove workflow ${d.name}?`} description="Every saved version of it goes. An instance begun from it keeps the version it pinned. This is recorded." action="Remove workflow" onConfirm={onRemove}>
            <Button size="xs" variant="ghost" disabled={busy}><Trash2 />Remove</Button>
          </Confirm>
        </span>
      </div>
      {versions && (
        <ul className="border-l pl-3 text-xs text-muted-foreground">
          {versions.map((v) => <li key={v.version}><code>{v.version}</code> · saved {ago(v.savedAt, now)} by {v.by}</li>)}
        </ul>
      )}
      {beginning && <BeginForm busy={busy} onCancel={() => setBeginning(false)} onBegin={(ask) => { void onBegin(ask).then((ok) => { if (ok) setBeginning(false); }); }} />}
    </li>
  );
}

function Setting({ on, label, onText, offText, admin, busy, onChange }: { on: boolean; label: string; onText: string; offText: string; admin: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-52">{label} {on ? 'are on' : 'are off'}</span>
      {admin && <Button size="xs" variant="outline" disabled={busy} onClick={() => onChange(!on)}>{on ? offText : onText}</Button>}
    </div>
  );
}

export function Workflows() {
  const admin = useCanAdmin(), operator = useCanOperate();
  const now = useServerNow();
  const [settings, setSettings] = useState<WorkflowSettings | null>(null);
  const [running, setRunning] = useState<WorkflowInstanceView[]>([]);
  const [ended, setEnded] = useState<WorkflowInstanceView[]>([]);
  const [definitions, setDefinitions] = useState<SavedWorkflowDefinition[] | null>(null);
  const [making, setMaking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<{ settings: WorkflowSettings; instances: WorkflowInstanceView[]; ended: WorkflowInstanceView[] }>('/api/workflows')
      .then((v) => { setSettings(v?.settings ?? null); setRunning(list(v?.instances)); setEnded(list(v?.ended)); }, () => undefined);
    get<{ definitions: SavedWorkflowDefinition[] }>('/api/workflows/definitions').then((v) => setDefinitions(list(v?.definitions)), () => setDefinitions([]));
  }, []);
  const run = async <T,>(what: string, go: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    const r = await call(what, go);
    setBusy(false);
    return r;
  };
  const change = async (patch: Partial<WorkflowSettings>) => { const s = await run('change the workflow setting', () => post<WorkflowSettings>('/ui/api/workflows/settings', patch)); if (s) setSettings(s); };
  const save = async (definition: Record<string, unknown>) => {
    const r = await run('save a workflow definition', () => post<{ saved: SavedWorkflowDefinition; replayed: boolean }>('/ui/api/workflows/definitions', { definition }));
    if (!r) return;
    setMaking(false);
    const was = definitions?.find((d) => d.name === r.saved.name);
    const versions = !was ? 1 : r.replayed ? (was.versions ?? 1) : Math.min((was.versions ?? 1) + 1, SAVED_MOST_VERSIONS);
    setDefinitions((l) => [...(l ?? []).filter((d) => d.name !== r.saved.name), { ...r.saved, versions }].sort((a, b) => a.name.localeCompare(b.name)));
    toast.success(r.replayed ? `Workflow ${r.saved.name}: version ${r.saved.version} is the newest again` : `Workflow ${r.saved.name} saved as version ${r.saved.version}`);
  };
  const begin = async (name: string, ask: BeginAsk): Promise<boolean> => {
    const body = { workflow: { name, ...(ask.version ? { version: ask.version } : {}) }, key: ask.key, input: ask.input };
    const v = await run('begin a workflow', () => post<WorkflowInstanceView>('/ui/api/workflows', body));
    if (v) { setRunning((l) => [...l.filter((x) => x.id !== v.id), v]); toast.success(`Workflow ${v.name} began at version ${v.version}`); }
    return v !== undefined;
  };
  const remove = async (name: string) => {
    const r = await run('remove a workflow definition', () => post<{ versions: number }>(`/ui/api/workflows/definitions/${encodeURIComponent(name)}/remove`));
    if (r) setDefinitions((l) => (l ?? []).filter((d) => d.name !== name));
  };
  const abort = async (id: string) => {
    const v = await run('abort a workflow', () => post<WorkflowInstanceView>(`/ui/api/workflows/${encodeURIComponent(id)}/abort`, {}));
    if (v) { setRunning((l) => l.filter((x) => x.id !== id)); setEnded((l) => [v, ...l.filter((x) => x.id !== id)]); }
  };
  const send = async (ask: SendAsk): Promise<boolean> => {
    const r = await run('send a session message', () => post<{ replayed: boolean; woken?: string; notWoken?: string }>('/ui/api/session-send', ask));
    if (r) toast.success(`${r.replayed ? 'Sent before with this key: nothing sent again' : 'Message sent'}${r.notWoken ? ` · not woken: ${r.notWoken}` : ''}`);
    return r !== undefined;
  };
  return (
    <div className="max-w-4xl space-y-4">
      <Panel title="Workflows" icon={Workflow} bodyClassName="space-y-2 p-4 text-sm">
        <p className="text-xs text-muted-foreground">
          A workflow runs jobs in a shape the hopper knows: a pipeline runs its stages in order; a judge-and-verify runs its workers, then a judge that
          accepts, rejects or asks for another round. Each instance keeps the version it began with. A stopped hopper goes on from the last stage that ended.
        </p>
        {settings === null ? <p className="text-muted-foreground">Loading…</p> : (
          <>
            <Setting on={settings.enabled} label="Workflows" onText="Turn workflows on" offText="Turn workflows off" admin={admin} busy={busy} onChange={(on) => void change({ enabled: on })} />
            <Setting on={settings.sessionSend} label="Session messages" onText="Turn session messages on" offText="Turn session messages off" admin={admin} busy={busy} onChange={(on) => void change({ sessionSend: on })} />
            <Setting on={settings.sessionWake} label="Wakes by a message" onText="Let a message wake a job" offText="Let no message wake a job" admin={admin} busy={busy} onChange={(on) => void change({ sessionWake: on })} />
          </>
        )}
      </Panel>
      <Panel title="Saved definitions" icon={GitBranch} count={definitions?.length ? String(definitions.length) : ''} bodyClassName="p-0"
        action={operator && !making ? <Button size="sm" variant="outline" onClick={() => setMaking(true)}><Plus />Save a definition</Button> : undefined}>
        {making && <div className="p-4"><DefinitionForm start={NEW_DEFINITION} busy={busy} onCancel={() => setMaking(false)} onSave={(d) => void save(d)} /></div>}
        {definitions === null && <p className="p-4 text-sm text-muted-foreground">Loading…</p>}
        {definitions?.length === 0 && !making && <div className="p-4"><Empty>No saved definition yet.</Empty></div>}
        {definitions && definitions.length > 0 && (
          <ul className="divide-y">{definitions.map((d) => <Definition key={d.name} d={d} now={now} busy={busy} onBegin={(ask) => begin(d.name, ask)} onRemove={() => void remove(d.name)} />)}</ul>
        )}
      </Panel>
      <Panel title="Instances" icon={Play} count={running.length ? String(running.length) : ''} bodyClassName="p-0">
        {running.length === 0 && ended.length === 0 && <div className="p-4"><Empty>No workflow instance yet.</Empty></div>}
        {(running.length > 0 || ended.length > 0) && (
          <ul className="divide-y">
            {running.map((v) => <Instance key={v.id} v={v} now={now} busy={busy} {...(operator ? { onAbort: () => void abort(v.id) } : {})} />)}
            {ended.map((v) => <Instance key={v.id} v={v} now={now} busy={busy} />)}
          </ul>
        )}
      </Panel>
      {operator && (
        <Panel title="Send a session message" icon={Send} bodyClassName="p-4">
          <SessionSendForm busy={busy} wakeOn={settings?.sessionWake === true} onSend={send} />
        </Panel>
      )}
    </div>
  );
}
