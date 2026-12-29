// The routing policy in Settings (issue #3020 part 2, design.md "Routing policy"): the org record's rules (org and project
// layers, the hopper's admin's) and the user's own rules, each as JSON with its versions to roll back to; the overrides,
// granted and removed by the hopper's admin; and a dry run for work a person names. Each change is the daemon's POST
// /ui/api/routing-policy/*, which checks it, keeps it as a new version and records it (`routing_policy.changed`).
import { Route } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import {
  EMPTY_DRY_RUN, EMPTY_OVERRIDE, dryRunLines, dryRunPath, overrideBody, overrideLine, rulesBody, rulesText, versionRows, type DryRunDraft, type OverrideDraft,
} from '@/model/routing-policy';
import type { PolicyDryRun, RoutingPolicyRecord } from '@/model/wire';
import { useHopper } from '@/store';

type Scope = 'org' | 'user';
interface Records { org: RoutingPolicyRecord; user: RoutingPolicyRecord }

/** A POST that toasts its outcome; the answer, or undefined when the daemon refused it. */
async function send<T>(path: string, body: unknown, done: string, refused: string): Promise<T | undefined> {
  try {
    const answer = await post<T>(path, body);
    toast.success(done);
    return answer;
  } catch (e) {
    if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
    toast.error(e instanceof RoleRefused ? refused : (e as Error).message);
    return undefined;
  }
}

const REFUSED: Record<Scope, string> = { org: 'Only the hopper\'s admin changes the org routing policy', user: 'Only an admin changes your routing rules' };
const TITLE: Record<Scope, string> = { org: 'Org and project rules', user: 'Your rules' };
const NOTE: Record<Scope, string> = {
  org: 'The hopper\'s admin\'s. Layer org applies to every job; layer project names its repository in match.repo. A lower layer can only narrow these guardrails.',
  user: 'Yours, layer user. A guardrail here can only narrow the org and project guardrails; a preference here wins over theirs.',
};

function RecordEditor({ scope, record, onSaved }: { scope: Scope; record: RoutingPolicyRecord; onSaved: (r: RoutingPolicyRecord) => void }) {
  const [text, setText] = useState(() => rulesText(record.rules));
  const [busy, setBusy] = useState(false);
  const checked = rulesBody(text, record.rules);
  const act = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    const to = await send<RoutingPolicyRecord>(path, body, done, REFUSED[scope]);
    setBusy(false);
    if (to) onSaved(to);
  };
  return (
    <section data-slot={`routing-policy-${scope}`} className="space-y-2">
      <h3 className="font-medium">{TITLE[scope]} <span className="text-xs font-normal text-muted-foreground">version {record.version}</span></h3>
      <p className="text-xs text-muted-foreground">{NOTE[scope]}</p>
      <Textarea aria-label={`${TITLE[scope]} (JSON)`} className="min-h-40 font-mono text-xs" disabled={busy} value={text} onChange={(e) => setText(e.target.value)} />
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.body} onClick={() => checked.ok && checked.body && void act(`/ui/api/routing-policy/${scope}`, checked.body, 'Routing rules saved')}>Save</Button>
      {record.history.length > 0 && (
        <ul data-slot="routing-policy-versions" className="space-y-1 text-xs">
          {versionRows(record).map((v) => (
            <li key={v.version} className="flex flex-wrap items-center gap-2">
              <span className={v.current ? 'font-medium' : 'text-muted-foreground'}>{v.line}{v.current ? ' · live' : ''}</span>
              {!v.current && <Button size="sm" variant="outline" className="h-6" disabled={busy} onClick={() => void act(`/ui/api/routing-policy/${scope}/rollback`, { version: v.version }, `Rolled back to version ${v.version}`)}>Roll back</Button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Overrides({ record, onSaved }: { record: RoutingPolicyRecord; onSaved: (r: RoutingPolicyRecord) => void }) {
  const [draft, setDraft] = useState<OverrideDraft>(EMPTY_OVERRIDE);
  const [busy, setBusy] = useState(false);
  const now = new Date();
  const checked = overrideBody(draft, now);
  const act = async (path: string, body: unknown, done: string, after?: () => void) => {
    setBusy(true);
    const to = await send<RoutingPolicyRecord>(path, body, done, REFUSED.org);
    setBusy(false);
    if (to) { onSaved(to); after?.(); }
  };
  const field = (key: Exclude<keyof OverrideDraft, 'target' | 'widen' | 'expires'>, label: string, placeholder = '') => (
    <Input className="h-8 w-56" aria-label={label} placeholder={placeholder || label} disabled={busy} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
  );
  return (
    <section data-slot="routing-policy-overrides" className="space-y-2">
      <h3 className="font-medium">Overrides</h3>
      <p className="text-xs text-muted-foreground">
        The hopper&apos;s admin can widen the org layer&apos;s guardrails for one user or one repository, with a reason, until a time. The project and user
        layers still narrow. Each grant and removal is a new version of the org record, and is recorded.
      </p>
      {record.overrides.length === 0 ? <p className="text-xs text-muted-foreground">No override.</p> : (
        <ul className="space-y-1 text-xs">
          {record.overrides.map((o) => (
            <li key={o.name} data-slot="routing-policy-override" className="flex flex-wrap items-center gap-2">
              <span>{overrideLine(o, now)}</span>
              <Button size="sm" variant="outline" className="h-6" disabled={busy} onClick={() => void act('/ui/api/routing-policy/overrides/remove', { name: o.name }, `Override ${o.name} removed`)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {field('name', 'Override name')}
        <select aria-label="Override for" value={draft.target} disabled={busy} onChange={(e) => setDraft({ ...draft, target: e.target.value as OverrideDraft['target'] })}
          className="h-8 rounded-md border bg-background px-2 text-xs">
          <option value="repo">a repository</option>
          <option value="user">a user</option>
        </select>
        {field('who', draft.target === 'user' ? 'User id' : 'Repository', draft.target === 'user' ? 'User id' : 'owner/name (a glob)')}
        {field('reason', 'Reason')}
        <Input type="datetime-local" className="h-8 w-56" aria-label="Expires" disabled={busy} value={draft.expires} onChange={(e) => setDraft({ ...draft, expires: e.target.value })} />
      </div>
      <Textarea aria-label="Guardrails it widens (JSON)" className="min-h-16 font-mono text-xs" disabled={busy} value={draft.widen} onChange={(e) => setDraft({ ...draft, widen: e.target.value })} />
      {!checked.ok && draft.name !== '' && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok} onClick={() => checked.ok && void act('/ui/api/routing-policy/overrides', checked.body, `Override ${checked.body.name} granted`, () => setDraft(EMPTY_OVERRIDE))}>Grant</Button>
    </section>
  );
}

function DryRun() {
  const [draft, setDraft] = useState<DryRunDraft>(EMPTY_DRY_RUN);
  const [lines, setLines] = useState<string[] | null>(null);
  const run = () => get<PolicyDryRun>(dryRunPath(draft)).then((r) => setLines(dryRunLines(r)), (e: Error) => toast.error(e.message));
  const field = (key: keyof DryRunDraft, label: string) => (
    <Input className="h-8 w-44" aria-label={`Dry run: ${label}`} placeholder={label} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
  );
  return (
    <section data-slot="routing-policy-dry-run" className="space-y-2">
      <h3 className="font-medium">Dry run</h3>
      <p className="text-xs text-muted-foreground">Which model and rules a new job of this work would get. It changes nothing.</p>
      <div className="flex flex-wrap items-center gap-2">
        {field('repo', 'owner/name')}{field('labels', 'labels, with commas')}{field('kind', 'code, research, proposal or tend')}{field('executor', 'executor')}{field('model', 'model')}
        <Button size="sm" variant="outline" onClick={() => void run()}>Run</Button>
      </div>
      <Textarea data-slot="routing-policy-dry-run-job" className="font-mono text-xs" rows={2} aria-label="Dry run: job rule" placeholder='Job rule, as a direct job takes it (JSON), for example {"guard":{"frontier":false}}'
        value={draft.job} onChange={(e) => setDraft({ ...draft, job: e.target.value })} />
      {lines && <ul data-slot="routing-policy-dry-run-lines" className="space-y-0.5 text-xs">{lines.map((l) => <li key={l}>{l}</li>)}</ul>}
    </section>
  );
}

/** Read when shown; each editor is keyed by its record's version, so a save or a rollback starts it from the saved rules. */
export function RoutingPolicy() {
  const [records, setRecords] = useState<Records | null>(null);
  useEffect(() => { get<Records>('/api/routing-policy').then((r) => { if (r?.org && r.user) setRecords(r); }, () => {}); }, []);
  return (
    <Panel title="Routing policy" icon={Route} className="max-w-3xl">
      {!records ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-5 text-sm">
          <p className="text-xs text-muted-foreground">
            At intake, after model routing, the routing policy keeps each new job within its guardrails and takes its preferences. Guardrails: executors,
            models (globs), frontier on or off, fastMode standard or block, maxEffort per model, jobTokens, dayTokens and monthTokens, promptRules and contentChecks off, usageRetentionDays. Preferences: frontier and
            efficient models, a models order, effort and speed. Labels hopper:effort-&lt;effort&gt; and hopper:speed-&lt;speed&gt; are the job layer. A job no
            allowed model fits is refused with the reason. With no rule, nothing changes. The job page shows each decision.
          </p>
          <RecordEditor key={`org-${records.org.version}`} scope="org" record={records.org} onSaved={(org) => setRecords({ ...records, org })} />
          <Overrides record={records.org} onSaved={(org) => setRecords({ ...records, org })} />
          <RecordEditor key={`user-${records.user.version}`} scope="user" record={records.user} onSaved={(user) => setRecords({ ...records, user })} />
          <DryRun />
        </div>
      )}
    </Panel>
  );
}
