// Settings → Security controls (issue #3176 part 20, design.md "Security controls"), an admin's: each control for all the
// user's work as a switch, and each scope of its own — an org, a repository or a machine — as a text line; a check of what
// applies to one repository on one machine; then the MCP registry (src/views/mcp-registry.tsx). Kept in the database, never
// in a file; a change applies at the next use, with no restart. Every control is off until an admin turns it on.
import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { get, post } from '@/lib/api';
import {
  controlsSummary, formatControlScopes, isSecurityControlsView, parseControlScopes, SECURITY_CONTROL_TEXT, SECURITY_CONTROLS_NOTE, type SecurityControlsView,
} from '@/model/security-controls';
import { useCanAdmin } from '@/store/selectors';
import { McpRegistryPanel, refusedText } from '@/views/mcp-registry';
import { SECURITY_CONTROLS, type SecurityControlSet } from '../../../src/domain/security-controls.ts';

const FROM: Record<string, string> = { unset: 'no scope names it', all: 'all the work', org: 'its org', repo: 'the repository', machine: 'the machine' };

/** What applies to one repository on one machine: the answer of `GET /api/security-controls?repo=&machine=`. */
function Check() {
  const [repo, setRepo] = useState('');
  const [machine, setMachine] = useState('');
  const [view, setView] = useState<SecurityControlsView | null>(null);
  const check = async () => {
    const q = new URLSearchParams({ ...(repo.trim() ? { repo: repo.trim() } : {}), ...(machine.trim() ? { machine: machine.trim() } : {}) });
    try {
      const v = await get<unknown>(`/api/security-controls?${q}`);
      if (isSecurityControlsView(v)) setView(v);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <section data-slot="security-controls-check" className="space-y-2">
      <h3 className="font-medium">What applies to some work</h3>
      <div className="flex flex-wrap gap-2">
        <Input className="h-8 w-48" aria-label="Repository to check" placeholder="owner/name" value={repo} onChange={(e) => setRepo(e.target.value)} />
        <Input className="h-8 w-48" aria-label="Machine to check" placeholder="machine id" value={machine} onChange={(e) => setMachine(e.target.value)} />
        <Button size="sm" variant="outline" onClick={() => void check()}>Check</Button>
      </div>
      {view && (
        <ul className="text-xs">
          {SECURITY_CONTROLS.map((c) => (
            <li key={c} data-effective-control={c}>
              <span className={view.effective[c].on ? 'font-medium' : 'text-muted-foreground'}>{SECURITY_CONTROL_TEXT[c].label}: {view.effective[c].on ? 'on' : 'off'}</span>
              <span className="text-muted-foreground"> ({FROM[view.effective[c].from] ?? view.effective[c].from})</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Form({ view, onSaved }: { view: SecurityControlsView; onSaved: (v: SecurityControlsView) => void }) {
  const admin = useCanAdmin();
  const [all, setAll] = useState<SecurityControlSet>(view.controls.all);
  const [scopes, setScopes] = useState(formatControlScopes(view.controls));
  const [busy, setBusy] = useState(false);
  const parsed = parseControlScopes(scopes);
  const off = busy || !admin;
  const changed = JSON.stringify(all) !== JSON.stringify(view.controls.all) || scopes !== formatControlScopes(view.controls);
  const save = async () => {
    if ('error' in parsed) return;
    setBusy(true);
    try {
      const v = await post<unknown>('/ui/api/security-controls', { all, ...parsed });
      if (isSecurityControlsView(v)) onSaved(v);
      toast.success('Security controls saved');
    } catch (e) {
      toast.error(refusedText(e, 'changes the security controls'));
    }
    setBusy(false);
  };
  const flip = (c: keyof SecurityControlSet, on: boolean) => {
    const next = { ...all };
    if (on) next[c] = true;
    else delete next[c];
    setAll(next);
  };
  return (
    <div data-slot="security-controls" className="space-y-4 text-sm">
      <p className="text-xs text-muted-foreground">{SECURITY_CONTROLS_NOTE}</p>
      <p data-slot="security-controls-summary">{controlsSummary(view.effective)}</p>
      <section className="space-y-2">
        <h3 className="font-medium">All the work</h3>
        {SECURITY_CONTROLS.map((c) => (
          <label key={c} data-control={c} className="flex items-start gap-2">
            <Switch checked={all[c] === true} disabled={off || (c === 'fencingRaw' && all.fencing !== true)} aria-label={SECURITY_CONTROL_TEXT[c].label} onCheckedChange={(on) => flip(c, on)} />
            <span><span className="font-medium">{SECURITY_CONTROL_TEXT[c].label}</span> <span className="text-xs text-muted-foreground">{SECURITY_CONTROL_TEXT[c].text}</span></span>
          </label>
        ))}
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">Orgs, repositories and machines</h3>
        <label className="block space-y-1">
          <span className="text-xs text-muted-foreground">
            A scope a line: <code>org octo on:fencing</code>, <code>repo octo/tools on:mcpRegistry on:toolPinning</code>, <code>machine &lt;id&gt; off:fencing</code>.
            A control a line does not name is left to a wider scope.
          </span>
          <Textarea aria-label="Security control scopes" rows={4} className="font-mono text-xs" disabled={off} value={scopes} onChange={(e) => setScopes(e.target.value)} />
        </label>
        {'error' in parsed && <p role="alert" className="text-xs text-destructive">{parsed.error}</p>}
        <Button size="sm" disabled={off || !changed || 'error' in parsed} onClick={() => void save()}>Save</Button>
      </section>
      <Check />
    </div>
  );
}

export function SecurityControls() {
  const [view, setView] = useState<SecurityControlsView | null>(null);
  useEffect(() => { get<unknown>('/api/security-controls').then((v) => { if (isSecurityControlsView(v)) setView(v); }, () => {}); }, []);
  return (
    <div className="space-y-4">
      <Panel title="Security controls" icon={ShieldCheck} className="max-w-3xl">
        {view ? <Form key={JSON.stringify(view.controls)} view={view} onSaved={setView} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
      </Panel>
      <McpRegistryPanel />
    </div>
  );
}
