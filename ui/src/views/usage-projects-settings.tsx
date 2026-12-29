// Usage projects in Settings (issue #3021 part 3), an admin's: the projects as JSON and whether item labels count (POST
// /ui/api/usage/attribution), with the projects the last 90 days attribute tokens to. The daemon checks a save and says why
// it refuses.
import { FolderKanban } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { tokenCount } from '@/model/token-ledger';
import { attributionDraftOf, attributionPatch } from '@/model/usage-attribution';
import type { UsageAttributionView } from '@/model/wire';
import { useHopper } from '@/store';

async function save(body: unknown, onSaved: (v: UsageAttributionView) => void): Promise<void> {
  try {
    onSaved(await post<UsageAttributionView>('/ui/api/usage/attribution', body));
    toast.success('Usage projects saved');
  } catch (e) {
    if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
    toast.error(e instanceof RoleRefused ? 'Only an admin changes usage projects' : (e as Error).message);
  }
}

function ProjectsForm({ view, onSaved }: { view: UsageAttributionView; onSaved: (v: UsageAttributionView) => void }) {
  const [draft, setDraft] = useState(() => attributionDraftOf(view.settings));
  const [busy, setBusy] = useState(false);
  const checked = attributionPatch(view.settings, draft);
  const send = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    await save(checked.patch, onSaved);
    setBusy(false);
  };
  return (
    <div data-slot="usage-projects" className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        A job's project: a project:&lt;name&gt; label on its item, else the first project below that matches its repository, a label or its job source, else its
        repository. Tags come from the project, then from &lt;key&gt;:&lt;value&gt; labels (team, feature, environment, cost_center, product). A project saved
        now also groups earlier use.
      </p>
      <label className="flex items-center gap-2">
        <Switch checked={draft.labels} disabled={busy} aria-label="Item labels count" onCheckedChange={(v) => setDraft({ ...draft, labels: v })} />
        <span>Item labels count (project:&lt;name&gt; and tag labels)</span>
      </label>
      <label className="block space-y-1">
        <span>Projects (JSON, in order: name, repos, labels, sources, owner, tags)</span>
        <Textarea aria-label="Projects" className="min-h-40 font-mono text-xs" disabled={busy} value={draft.projects} onChange={(e) => setDraft({ ...draft, projects: e.target.value })} />
      </label>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void send()}>Save</Button>
      <section className="space-y-1" data-slot="usage-projects-spend">
        <h3 className="font-medium">Tokens in the last 90 days</h3>
        {view.projects.length ? (
          <ul className="num space-y-0.5 text-xs">
            {view.projects.map((p) => <li key={p.key}>{p.key}{p.configured ? '' : ' (no rule)'}: {tokenCount(p.tokens)} tokens · {p.jobs} {p.jobs === 1 ? 'job' : 'jobs'}</li>)}
          </ul>
        ) : <Empty>no tokens in the last 90 days</Empty>}
      </section>
    </div>
  );
}

export function UsageProjectsSettings() {
  const [view, setView] = useState<UsageAttributionView | null>(null);
  useEffect(() => { get<UsageAttributionView>('/api/usage/attribution').then((v) => { if (Array.isArray(v?.settings?.projects)) setView(v); }, () => {}); }, []);
  return (
    <Panel title="Usage projects" icon={FolderKanban} className="max-w-3xl">
      {view ? <ProjectsForm key={JSON.stringify(view)} view={view} onSaved={setView} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
