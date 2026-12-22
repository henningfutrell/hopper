// The refreshes of the shared indexes (issue #3456 part 4), beside the server checks in Settings → Security controls: each
// one's indexed commit, whether it is stale, its newest run and why it cannot run; an admin saves, runs, grants, turns off
// and removes one. `POST /ui/api/mcp-registry/refresh`.
import { RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Confirm } from '@/components/confirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { post } from '@/lib/api';
import { refreshLine, type IndexRefreshView } from '@/model/security-controls';
import { useCanAdmin } from '@/store/selectors';
import { refusedText } from '@/views/mcp-registry';

type Act = (body: Record<string, unknown>, done: string) => Promise<boolean>;

/** The variables typed as one JSON object; empty: left to the hopper's default. */
function parseEnv(text: string): { env?: Record<string, unknown> } | { error: string } {
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? { env: v as Record<string, unknown> } : { error: 'The variables are one JSON object.' };
  } catch (e) { return { error: `The variables are not JSON: ${(e as Error).message}` }; }
}

function Refresh({ r, admin, busy, act }: { r: IndexRefreshView; admin: boolean; busy: boolean; act: Act }) {
  const of = { server: r.server, repo: r.repo }, secrets = Object.values(r.env).some((v) => !('value' in v));
  const failed = r.lastRun?.outcome !== undefined && r.lastRun.outcome !== 'succeeded';
  return (
    <li data-index-refresh={`${r.server} ${r.repo}`} className="flex flex-wrap items-center gap-2">
      <code className="font-mono">{r.server}</code><span>{r.repo}</span>
      <span className={failed ? 'text-destructive' : 'text-muted-foreground'}>{r.on ? '' : 'off; '}{refreshLine(r)}</span>
      {r.waits && <span className="text-destructive">Cannot run: {r.waits}</span>}
      {admin && (
        <>
          <Button size="xs" variant="ghost" disabled={busy || r.waits !== undefined} onClick={() => void act({ action: 'run', ...of }, 'Refresh started')}>Refresh now</Button>
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => void act({ action: 'save', ...of, on: !r.on }, 'Refresh saved')}>{r.on ? 'Turn off' : 'Turn on'}</Button>
          {secrets && !r.grant && (
            <Confirm title={`Grant the refresh of ${r.server} for ${r.repo} the vault?`} description="Its runs then get the vault secrets its variables name. No job gets them." action="Grant" onConfirm={() => void act({ action: 'grant', ...of }, 'Vault granted')}>
              <Button size="xs" variant="outline" disabled={busy}>Grant the vault</Button>
            </Confirm>
          )}
          {r.grant && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void act({ action: 'revoke', ...of }, 'Vault grant taken back')}>Revoke the grant</Button>}
          <Confirm title={`Remove the refresh of ${r.server} for ${r.repo}?`} description="Its runs go too. The index stays as it is." action="Remove" onConfirm={() => void act({ action: 'remove', ...of }, 'Refresh removed')}>
            <Button size="xs" variant="ghost" disabled={busy}><Trash2 />Remove</Button>
          </Confirm>
        </>
      )}
    </li>
  );
}

const FIELD = 'h-7 max-w-56';

function Add({ servers, busy, act }: { servers: string[]; busy: boolean; act: Act }) {
  const [server, setServer] = useState(servers[0] ?? '');
  const [repo, setRepo] = useState('');
  const [template, setTemplate] = useState('');
  const [command, setCommand] = useState('');
  const [scip, setScip] = useState('');
  const [env, setEnv] = useState('');
  const parsed = parseEnv(env), error = 'error' in parsed ? parsed.error : undefined;
  const save = async () => {
    const paths = scip.split(/\s+/).filter(Boolean);
    const ok = await act({
      action: 'save', server, repo: repo.trim(), template: template.trim(), ...(command.trim() ? { command: command.trim() } : {}),
      ...(paths.length ? { scip: paths } : {}), ...('env' in parsed ? { env: parsed.env } : {}),
    }, 'Refresh saved');
    if (ok) { setRepo(''); setEnv(''); }
  };
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Server of the index" className="h-7 rounded-md border bg-transparent px-2" value={server} onChange={(e) => setServer(e.target.value)}>
          {servers.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <Input className={FIELD} aria-label="Repository of the index" placeholder="owner/name" value={repo} onChange={(e) => setRepo(e.target.value)} />
        <Input className={FIELD} aria-label="Sandbox template of the refresh" placeholder="sandbox template" value={template} onChange={(e) => setTemplate(e.target.value)} />
        <Input className={FIELD} aria-label="Refresh command" placeholder="spannercg sync" value={command} onChange={(e) => setCommand(e.target.value)} />
        <Input className={FIELD} aria-label="SCIP paths" placeholder="SCIP paths, if any" value={scip} onChange={(e) => setScip(e.target.value)} />
      </div>
      <Textarea aria-label="Refresh variables" rows={3} className="font-mono text-xs" placeholder={'{ "GOOGLE_APPLICATION_CREDENTIALS": { "file": "SPANNERCG_WRITER" } }'} value={env} onChange={(e) => setEnv(e.target.value)} />
      <p className="text-muted-foreground">
        The variables have the form of a server&apos;s <code>env</code>. Left empty, they are the server&apos;s plain values. Name a vault secret with write access here, not the one jobs get.
      </p>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Button size="xs" disabled={busy || error !== undefined || !server || !repo.trim() || !template.trim()} onClick={() => void save()}>Save refresh</Button>
    </div>
  );
}

export function IndexRefreshes({ refreshes, servers, onChanged }: { refreshes: IndexRefreshView[]; servers: string[]; onChanged: () => Promise<void> }) {
  const admin = useCanAdmin();
  const [busy, setBusy] = useState(false);
  const act: Act = async (body, done) => {
    setBusy(true);
    let ok = false;
    try {
      await post<unknown>('/ui/api/mcp-registry/refresh', body);
      ok = true;
      toast.success(done);
      await onChanged();
    } catch (e) {
      toast.error(refusedText(e, 'changes an index refresh'));
    }
    setBusy(false);
    return ok;
  };
  return (
    <section data-slot="index-refreshes" className="space-y-2">
      <h3 className="flex items-center gap-2 font-medium"><RefreshCw className="size-4" />Index refreshes</h3>
      <p className="text-xs text-muted-foreground">
        A server such as SpannerCG answers from a shared index. After each new commit on a repository&apos;s landing branch, the hopper runs the refresh command on a fresh
        checkout, in a new sandbox, with credentials of its own. A refresh that fails does not fail a job. The first index of a repository stays a manual step.
      </p>
      {refreshes.length === 0 ? <p className="text-xs text-muted-foreground">No refresh yet.</p> : (
        <ul className="space-y-1 text-xs">{refreshes.map((r) => <Refresh key={`${r.server} ${r.repo}`} r={r} admin={admin} busy={busy} act={act} />)}</ul>
      )}
      {admin && servers.length > 0 && <Add servers={servers} busy={busy} act={act} />}
    </section>
  );
}
