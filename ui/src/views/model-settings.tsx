// The model setting (issue #3500), in Settings, an admin's: which model each harness's jobs run — a default, and an override
// per repository; a job's own model wins over both. The current choice is read when shown (GET /api/model-settings). The
// models to pick from are asked live from the machines' agent CLIs (GET /api/models) when the person asks, and never kept: a
// model is picked only from that answer. Saved to the daemon (POST /ui/api/model-settings), which asks the machines again.
import { Cpu } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { offeredIds, offerLine, type MachineModels, type ModelSettings } from '@/model/model-settings';
import { useHopper } from '@/store';

const HARNESSES = ['claude-code', 'codex', 'omp', 'opencode'] as const;
type Harness = typeof HARNESSES[number];

function HarnessRow({ harness, settings, offers, onSaved }: { harness: Harness; settings: ModelSettings; offers: MachineModels[] | null; onSaved: (s: ModelSettings) => void }) {
  const [model, setModel] = useState('');
  const [repo, setRepo] = useState('');
  const [busy, setBusy] = useState(false);
  const own = settings[harness] ?? {};
  const mine = offers?.filter((o) => o.harness === harness) ?? [];
  const ids = offeredIds(mine);
  const save = async (body: { model: string | null; repo?: string }) => {
    setBusy(true);
    try {
      const r = await post<{ settings: ModelSettings }>('/ui/api/model-settings', { harness, ...body });
      onSaved(r.settings);
      toast.success(body.model ? `${harness}: ${body.model} saved` : `${harness}: model taken off`);
      setModel('');
      setRepo('');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the model setting' : (e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div data-slot="model-harness" data-harness={harness} className="space-y-2 border-t pt-3">
      <p className="font-medium">{harness}</p>
      <p data-slot="model-default" className="text-xs">
        Default: {own.default ?? 'none — the launch passes no model'}
        {own.default && <Button size="sm" variant="ghost" className="ml-2 h-6" disabled={busy} onClick={() => void save({ model: null })}>Take off</Button>}
      </p>
      {Object.entries(own.repos ?? {}).map(([r, m]) => (
        <p key={r} data-slot="model-repo" className="text-xs">
          {r}: {m}
          <Button size="sm" variant="ghost" className="ml-2 h-6" disabled={busy} onClick={() => void save({ model: null, repo: r })}>Take off</Button>
        </p>
      ))}
      {mine.map((o) => <p key={o.machine} data-slot="model-offer" className="text-xs text-muted-foreground">{offerLine(o)}</p>)}
      {offers && (ids.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={`Model for ${harness}`} className="h-8 rounded-md border bg-transparent px-2 text-sm" disabled={busy} value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">Pick a model</option>
            {ids.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
          <Input className="h-8 w-56" aria-label={`Repository for ${harness}`} placeholder="owner/name (empty: the default)" disabled={busy} value={repo} onChange={(e) => setRepo(e.target.value.trim())} />
          <Button size="sm" disabled={busy || !model} onClick={() => void save({ model, ...(repo ? { repo } : {}) })}>Save</Button>
        </div>
      ) : <p className="text-xs text-muted-foreground">No machine offers a model for {harness} now.</p>)}
    </div>
  );
}

/** Read when shown; the machines are asked only when the person asks. */
export function ModelSettingsView() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [offers, setOffers] = useState<MachineModels[] | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => { get<{ settings: ModelSettings }>('/api/model-settings').then((v) => { if (v?.settings) setSettings(v.settings); }, () => {}); }, []);
  const ask = async () => {
    setAsking(true);
    try {
      const v = await get<{ settings: ModelSettings; offers: MachineModels[] }>('/api/models');
      setSettings(v.settings);
      setOffers(v.offers);
    } catch (e) {
      toast.error((e as Error).message);
    }
    setAsking(false);
  };
  return (
    <Panel title="Models" icon={Cpu} className="max-w-3xl">
      {settings ? (
        <div data-slot="model-settings" className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">
            The model each harness's jobs run. A job's own model wins. Then its repository's model. Then the default. At each launch the hopper asks the
            job's machine for its models again. When the machine does not offer the model, the job does not start, and the error names the model and the machine.
            The hopper keeps no list of models: ask the machines to see what they offer now.
          </p>
          <Button size="sm" variant="outline" disabled={asking} onClick={() => void ask()}>{asking ? 'Asking the machines…' : 'Ask the machines'}</Button>
          {HARNESSES.map((h) => <HarnessRow key={h} harness={h} settings={settings} offers={offers} onSaved={setSettings} />)}
        </div>
      ) : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
