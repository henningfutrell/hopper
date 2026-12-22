// The MCP registry (issue #3176 part 20; parts 7, 8, 13, 15–17 for the routes), in Settings → Security controls, an admin's:
// the servers as one JSON object, the server names each scope allows as text lines, the pin candidates jobs saw — accepted
// per tool or all of a server at once — and each Streamable HTTP server's header secrets, set or removed, never shown.
// Read only while the `mcpRegistry` control is on for the work, but for a server marked `attach` (issue #3456), and the pins only while `toolPinning` is on.
import { Activity, Check, KeyRound, Plug, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Confirm } from '@/components/confirm';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import {
  checkLine, formatServerLists, isMcpRegistryView, parseServerLists, parseServers, secretLine, serversText, withPreset, type McpHealthView, type McpPinCandidate, type McpRegistryView,
} from '@/model/security-controls';
import { useHopper } from '@/store';
import { IndexRefreshes } from '@/views/index-refreshes';
import { useCanAdmin } from '@/store/selectors';

/** The error text of a refused change; a rejected session signs the person out. */
export const refusedText = (e: unknown, what: string): string => {
  if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
  return e instanceof RoleRefused ? `Only an admin ${what}` : (e as Error).message;
};

function Registry({ view, onSaved }: { view: McpRegistryView; onSaved: (v: McpRegistryView) => void }) {
  const admin = useCanAdmin();
  const [servers, setServers] = useState(serversText(view.registry.servers));
  const [lists, setLists] = useState(formatServerLists(view.registry));
  const [busy, setBusy] = useState(false);
  const s = parseServers(servers), l = parseServerLists(lists);
  const error = 'error' in s ? s.error : 'error' in l ? l.error : undefined;
  const changed = servers !== serversText(view.registry.servers) || lists !== formatServerLists(view.registry);
  const off = busy || !admin;
  const save = async () => {
    if ('error' in s || 'error' in l) return;
    setBusy(true);
    try {
      const v = await post<unknown>('/ui/api/mcp-registry', { servers: s.servers, ...l });
      if (isMcpRegistryView(v)) onSaved(v);
      toast.success('MCP registry saved');
    } catch (e) {
      toast.error(refusedText(e, 'changes the MCP registry'));
    }
    setBusy(false);
  };
  return (
    <section data-slot="mcp-registry" className="space-y-2">
      <h3 className="font-medium">Servers</h3>
      <label className="block space-y-1">
        <span className="text-xs text-muted-foreground">
          One JSON object, a server&apos;s name → its definition: <code>{'{ "type": "stdio", "command": "…", "args": [] }'}</code>, a command the job&apos;s machine runs;
          <code>{' { "type": "http", "url": "https://…", "headers": ["authorization"] }'}</code>, a remote server whose header values are secrets set below;
          or <code>{' { "type": "sse", "url": "https://…" }'}</code>. Each takes <code>pins</code>, a tool&apos;s name → the SHA-256 of its definition. No secret in a definition.
          A command takes <code>env</code>, a variable&apos;s name → <code>{'{ "value": "…" }'}</code>, a plain value every viewer reads, or a vault secret:{' '}
          <code>{'{ "secret": "NAME" }'}</code>, or <code>{'{ "file": "NAME" }'}</code> for a file that holds it. A server with a vault secret runs only on a box whose
          sandbox template gives it, after the job&apos;s vault grant.
          With <code>&quot;attach&quot;: true</code>, each job whose scope allows the server gets it, also while the MCP registry control is off.
        </span>
        <Textarea aria-label="MCP servers" rows={8} className="font-mono text-xs" placeholder='{ "docs": { "type": "http", "url": "https://mcp.example.com/" } }' disabled={off} value={servers} onChange={(e) => setServers(e.target.value)} />
      </label>
      {admin && view.presets && view.presets.length > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          Add a server:
          {view.presets.map((p) => { const next = withPreset(servers, p); return <Button key={p.id} size="xs" variant="outline" disabled={off || next === undefined} onClick={() => { if (next !== undefined) setServers(next); }}>{p.label}</Button>; })}
        </p>
      )}
      <label className="block space-y-1">
        <span className="text-xs text-muted-foreground">
          The servers each scope allows, a scope a line: <code>all docs</code>, <code>org octo docs search</code>, <code>repo octo/tools</code> (no server), <code>machine &lt;id&gt; search</code>.
          The most specific scope that names a list wins. With no list, a job gets no server.
        </span>
        <Textarea aria-label="MCP server lists" rows={4} className="font-mono text-xs" disabled={off} value={lists} onChange={(e) => setLists(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">For all the work: {view.allowed.servers.length ? view.allowed.servers.join(', ') : 'no server'}.</p>
      <Button size="sm" disabled={off || !changed || error !== undefined} onClick={() => void save()}>Save</Button>
    </section>
  );
}

function Health({ health, servers, onSaved }: { health: McpHealthView; servers: string[]; onSaved: (h: McpHealthView) => void }) {
  const admin = useCanAdmin();
  const [busy, setBusy] = useState(false);
  const [minutes, setMinutes] = useState(String(health.settings.everyMinutes));
  const [onFailing, setOnFailing] = useState(health.settings.onFailing);
  const valid = /^\d{1,4}$/.test(minutes.trim()) && Number(minutes) <= 1440;
  const changed = Number(minutes) !== health.settings.everyMinutes || onFailing !== health.settings.onFailing;
  const send = async (path: string, body: unknown, done: string, what: string) => {
    setBusy(true);
    try {
      onSaved(await post<McpHealthView>(path, body));
      toast.success(done);
    } catch (e) {
      toast.error(refusedText(e, what));
    }
    setBusy(false);
  };
  const check = (server?: string) => void send('/ui/api/mcp-registry/check', server ? { server } : {}, 'Checked', 'checks an MCP server');
  return (
    <section data-slot="mcp-health" className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="font-medium">Server checks</h3>
        {admin && servers.length > 0 && <Button size="sm" variant="outline" className="ml-auto" disabled={busy} onClick={() => check()}><Activity />{busy ? 'Working…' : 'Check all now'}</Button>}
      </div>
      <p className="text-xs text-muted-foreground">
        The hopper contacts each remote server, and starts each attached command on the machines its jobs run on, and lists its tools. An attached server that fails is left
        out of new jobs, and the job says why. <strong>Check all now</strong> also starts the commands that are not attached.
      </p>
      <ul className="space-y-1 text-xs">
        {servers.map((server) => {
          const checks = health.checks.filter((c) => c.server === server);
          return (
            <li key={server} data-mcp-check={server} className="flex flex-wrap items-center gap-2">
              <code className="font-mono">{server}</code>
              {checks.length === 0 && <span className="text-muted-foreground">no check yet</span>}
              {checks.map((c) => (
                <span key={c.machine ?? ''} data-state={c.state} className={c.state === 'failing' ? 'text-destructive' : 'text-muted-foreground'} title={c.tools?.join(', ')}>
                  {c.machine ? `${c.machine}: ` : ''}{checkLine(c)} ({new Date(c.at).toLocaleString()})
                </span>
              ))}
              {admin && <Button size="xs" variant="ghost" disabled={busy} onClick={() => check(server)}>Check</Button>}
            </li>
          );
        })}
      </ul>
      {admin && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-2">Check every<Input inputMode="numeric" className="h-7 w-16" aria-label="Minutes between checks" value={minutes} onChange={(e) => setMinutes(e.target.value)} />minutes (0: only on demand).</label>
          <label className="flex items-center gap-2">A failing attached server
            <select aria-label="When an attached server fails" className="h-7 rounded-md border bg-transparent px-2" value={onFailing} onChange={(e) => setOnFailing(e.target.value === 'fail-job' ? 'fail-job' : 'leave-out')}>
              <option value="leave-out">is left out of new jobs</option>
              <option value="fail-job">fails a new job</option>
            </select>
          </label>
          <Button size="xs" disabled={busy || !valid || !changed} onClick={() => void send('/ui/api/mcp-registry/health', { everyMinutes: Number(minutes), onFailing }, 'Server checks saved', 'changes the MCP server checks')}>Save checks</Button>
        </div>
      )}
    </section>
  );
}

function Candidates({ candidates, onAccepted }: { candidates: McpPinCandidate[]; onAccepted: (v: McpRegistryView['registry'], c: McpPinCandidate[]) => void }) {
  const admin = useCanAdmin();
  const [busy, setBusy] = useState(false);
  const accept = async (server: string, tools?: string[]) => {
    setBusy(true);
    try {
      const r = await post<{ accepted: string[]; registry: McpRegistryView['registry']; candidates: McpPinCandidate[] }>('/ui/api/mcp-registry/pins', { server, ...(tools ? { tools } : {}) });
      onAccepted(r.registry, r.candidates);
      toast.success(`Pinned: ${r.accepted.join(', ')}`);
    } catch (e) {
      toast.error(refusedText(e, 'accepts MCP pins'));
    }
    setBusy(false);
  };
  const servers = [...new Set(candidates.map((c) => c.server))];
  return (
    <section data-slot="mcp-pin-candidates" className="space-y-2">
      <h3 className="font-medium">Pin candidates</h3>
      <p className="text-xs text-muted-foreground">
        Tools with no pin that a job&apos;s pin gateway left out, and the hash it saw. Accept a hash to pin the tool. A tool seen with more than one hash is in
        conflict: find which definition you trust, and save its pin in the servers above.
      </p>
      {candidates.length === 0 && <p className="text-xs text-muted-foreground">No candidate.</p>}
      {servers.map((server) => (
        <div key={server} data-pin-server={server} className="space-y-1 rounded-md border p-2">
          <div className="flex items-center gap-2">
            <span className="font-medium">{server}</span>
            {admin && <Button size="sm" variant="outline" className="ml-auto" disabled={busy} onClick={() => void accept(server)}><Check />Accept all with one hash</Button>}
          </div>
          <ul className="space-y-1 text-xs">
            {candidates.filter((c) => c.server === server).map((c) => (
              <li key={c.tool} data-pin-tool={c.tool} className="flex flex-wrap items-center gap-2">
                <code className="font-mono">{c.tool}</code>
                {c.hashes.map((h) => <code key={h.hash} className="font-mono text-muted-foreground" title={h.hash}>{h.hash.slice(0, 12)}… ({h.jobs === 1 ? '1 job' : `${h.jobs} jobs`}, first {h.firstAt.slice(0, 10)})</code>)}
                {c.hashes.length > 1 ? <span className="text-destructive">conflict</span> : admin && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void accept(server, [c.tool])}>Accept</Button>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Secret({ server, header, view, problem, onSaved }: { server: string; header: string; view: McpRegistryView['secrets'][string][string]; problem?: string; onSaved: (s: Pick<McpRegistryView, 'secrets' | 'problem'>) => void }) {
  const admin = useCanAdmin();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const change = async (action: 'set' | 'remove') => {
    setBusy(true);
    try {
      onSaved(await post<Pick<McpRegistryView, 'secrets' | 'problem'>>('/ui/api/mcp-registry/secrets', { server, header, action, ...(action === 'set' ? { value: value.trim() } : {}) }));
      if (action === 'set') setValue('');
      toast.success(action === 'set' ? `Secret of ${server} ${header} set` : `Secret of ${server} ${header} removed`);
    } catch (e) {
      toast.error(refusedText(e, 'changes an MCP server\'s secret'));
    }
    setBusy(false);
  };
  return (
    <li data-mcp-secret={`${server} ${header}`} className="flex flex-wrap items-center gap-2 text-xs">
      <KeyRound className="size-3" /><code className="font-mono">{server}</code><code className="font-mono">{header}</code><span className="text-muted-foreground">{secretLine(view)}</span>
      {admin && (
        <>
          <Input type="password" autoComplete="off" className="h-7 max-w-56" aria-label={`Secret of ${server} ${header}`} placeholder="value" value={value} onChange={(e) => setValue(e.target.value)} />
          <Button size="xs" disabled={busy || problem !== undefined || !value.trim()} onClick={() => void change('set')}>Set</Button>
          {view.set && (
            <Confirm title={`Remove the secret of ${server} ${header}?`} description="The relay then sends this header with no value." action="Remove" onConfirm={() => void change('remove')}>
              <Button size="xs" variant="ghost" disabled={busy}><Trash2 />Remove</Button>
            </Confirm>
          )}
        </>
      )}
    </li>
  );
}

function Secrets({ view, onSaved }: { view: McpRegistryView; onSaved: (s: Pick<McpRegistryView, 'secrets' | 'problem'>) => void }) {
  const rows = Object.entries(view.secrets).flatMap(([server, headers]) => Object.entries(headers).map(([header, v]) => ({ server, header, v })));
  return (
    <section data-slot="mcp-secrets" className="space-y-2">
      <h3 className="font-medium">Server secrets</h3>
      <p className="text-xs text-muted-foreground">
        The value of each header a remote server names. The hopper keeps it encrypted in the vault and adds it at its relay. No job gets it, and it is never shown.
      </p>
      {view.problem && <p role="alert" className="text-xs text-destructive">{view.problem}</p>}
      {rows.length === 0 ? <p className="text-xs text-muted-foreground">No server names a header.</p> : (
        <ul className="space-y-1">{rows.map((r) => <Secret key={`${r.server} ${r.header}`} server={r.server} header={r.header} view={r.v} {...(view.problem ? { problem: view.problem } : {})} onSaved={onSaved} />)}</ul>
      )}
    </section>
  );
}

export function McpRegistryPanel() {
  const [view, setView] = useState<McpRegistryView | null>(null);
  const [candidates, setCandidates] = useState<McpPinCandidate[]>([]);
  const reload = () => get<unknown>('/api/mcp-registry').then((v) => { if (isMcpRegistryView(v)) setView(v); }, () => {});
  useEffect(() => {
    void reload();
    get<{ candidates?: McpPinCandidate[] }>('/api/mcp-registry/pin-candidates').then((v) => { if (Array.isArray(v?.candidates)) setCandidates(v.candidates); }, () => {});
  }, []);
  return (
    <Panel title="MCP registry" icon={Plug} className="max-w-3xl">
      {view ? (
        <div className="space-y-4 text-sm">
          <p className="text-xs text-muted-foreground">
            With MCP registry verification on, a job&apos;s agent starts with only the servers its work may use, and none of the repository&apos;s or the machine&apos;s
            own. With MCP tool pinning on too, each server runs behind the pin gateway.
          </p>
          <Registry key={JSON.stringify(view.registry)} view={view} onSaved={setView} />
          {view.health && <Health key={JSON.stringify(view.health.settings)} health={view.health} servers={Object.keys(view.registry.servers).sort()} onSaved={(health) => setView({ ...view, health })} />}
          {view.refreshes && <IndexRefreshes refreshes={view.refreshes} servers={Object.keys(view.registry.servers).sort()} onChanged={reload} />}
          <Candidates candidates={candidates} onAccepted={(registry, c) => { setView({ ...view, registry }); setCandidates(c); }} />
          <Secrets view={view} onSaved={(s) => { const { problem: _was, ...rest } = view; setView({ ...rest, secrets: s.secrets, ...(s.problem ? { problem: s.problem } : {}) }); }} />
        </div>
      ) : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
