// Settings → Usage alert policy (issue #3023 part 26, design.md "Usage alerts"): the org layer of the usage alert rules
// (GET /api/usage-alerts/policy). It lists the rules that apply to the user's jobs, org first, each with its layer; the
// instance admin edits the org rules as JSON and the actions a rule may take (POST /ui/api/usage-alerts/policy), and
// grants and removes alert overrides (…/policy/overrides, …/policy/overrides/remove). The daemon checks each body and
// records `usage_alert.policy_changed`.
import { ShieldAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { ALERT_ACTIONS, EMPTY_ALERT_OVERRIDE, alertOverrideBody, alertOverrideLine, effectiveLine, orgPolicyBody, type AlertOverrideDraft } from '@/model/usage-alert-policy';
import { rulesText } from '@/model/usage-alerts';
import type { EffectiveAlertRule, UsageAlertAction, UsageAlertPolicy } from '@/model/wire';
import { useHopper } from '@/store';

interface View { org: UsageAlertPolicy; effective: EffectiveAlertRule[] }

/** A POST that toasts its outcome; the answer, or undefined when the daemon refused it. */
async function send(path: string, body: unknown, done: string): Promise<UsageAlertPolicy | undefined> {
  try {
    const answer = await post<UsageAlertPolicy>(path, body);
    toast.success(done);
    return answer;
  } catch (e) {
    if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
    toast.error(e instanceof RoleRefused ? 'Only the hopper\'s admin changes the usage alert policy' : (e as Error).message);
    return undefined;
  }
}

function OrgRules({ org, onSaved }: { org: UsageAlertPolicy; onSaved: (p: UsageAlertPolicy) => void }) {
  const [text, setText] = useState(() => rulesText(org.rules));
  const [actions, setActions] = useState<UsageAlertAction[]>(() => [...org.actions]);
  const [busy, setBusy] = useState(false);
  const checked = orgPolicyBody(text, actions, org);
  const toggle = (a: UsageAlertAction) => setActions(actions.includes(a) ? actions.filter((x) => x !== a) : [...actions, a]);
  const save = async (body: unknown) => {
    setBusy(true);
    const to = await send('/ui/api/usage-alerts/policy', body, 'Org usage alert rules saved');
    setBusy(false);
    if (to) onSaved(to);
  };
  return (
    <section data-slot="usage-alert-policy-org" className="space-y-2">
      <h3 className="font-medium">Org and project rules</h3>
      <p className="text-xs text-muted-foreground">
        The hopper&apos;s admin&apos;s. Every user&apos;s jobs get them. Each id starts with org-; a rule scoped to a repository is the project layer. A user
        can add stricter rules of their own, but cannot turn one of these off.
      </p>
      <Textarea aria-label="Org usage alert rules (JSON)" className="min-h-40 font-mono text-xs" disabled={busy} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span>Actions a rule may take:</span>
        {ALERT_ACTIONS.map((a) => (
          <label key={a} className="flex items-center gap-1">
            <input type="checkbox" aria-label={`Allow ${a}`} disabled={busy || a === 'notify'} checked={a === 'notify' || actions.includes(a)} onChange={() => toggle(a)} />
            {a}
          </label>
        ))}
      </div>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.body} onClick={() => checked.ok && checked.body && void save(checked.body)}>Save org rules</Button>
    </section>
  );
}

function Overrides({ org, onSaved }: { org: UsageAlertPolicy; onSaved: (p: UsageAlertPolicy) => void }) {
  const [draft, setDraft] = useState<AlertOverrideDraft>(EMPTY_ALERT_OVERRIDE);
  const [busy, setBusy] = useState(false);
  const now = new Date();
  const checked = alertOverrideBody(draft, now);
  const act = async (path: string, body: unknown, done: string, after?: () => void) => {
    setBusy(true);
    const to = await send(path, body, done);
    setBusy(false);
    if (to) { onSaved(to); after?.(); }
  };
  const field = (key: Exclude<keyof AlertOverrideDraft, 'rule' | 'expires'>, label: string) => (
    <Input className="h-8 w-44" aria-label={label} placeholder={label} disabled={busy} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
  );
  return (
    <section data-slot="usage-alert-policy-overrides" className="space-y-2">
      <h3 className="font-medium">Alert overrides</h3>
      <p className="text-xs text-muted-foreground">
        Only the hopper&apos;s admin can turn one org rule off for one user, with a reason, until a time. Its open alerts clear. Each grant and removal is recorded.
      </p>
      {org.overrides.length === 0 ? <p className="text-xs text-muted-foreground">No override.</p> : (
        <ul className="space-y-1 text-xs">
          {org.overrides.map((o) => (
            <li key={o.name} className="flex flex-wrap items-center gap-2">
              <span data-slot="usage-alert-override">{alertOverrideLine(o, now)}</span>
              <Button size="sm" variant="outline" className="h-6" disabled={busy} onClick={() => void act('/ui/api/usage-alerts/policy/overrides/remove', { name: o.name }, `Override ${o.name} removed`)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {field('name', 'Override name')}
        <select aria-label="Org rule" value={draft.rule} disabled={busy} onChange={(e) => setDraft({ ...draft, rule: e.target.value })} className="h-8 rounded-md border bg-background px-2 text-xs">
          <option value="">Org rule…</option>
          {org.rules.map((r) => <option key={r.id} value={r.id}>{r.id}</option>)}
        </select>
        {field('user', 'User id')}
        {field('reason', 'Reason')}
        <Input type="datetime-local" className="h-8 w-56" aria-label="Expires" disabled={busy} value={draft.expires} onChange={(e) => setDraft({ ...draft, expires: e.target.value })} />
      </div>
      {!checked.ok && draft.name !== '' && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok} onClick={() => checked.ok && void act('/ui/api/usage-alerts/policy/overrides', checked.body, `Override ${checked.body.name} granted`, () => setDraft(EMPTY_ALERT_OVERRIDE))}>Grant</Button>
    </section>
  );
}

/** Read when shown, and again after each change, so the rules that apply follow the org record. */
export function UsageAlertPolicyView() {
  const [view, setView] = useState<View | null>(null);
  const load = () => get<View>('/api/usage-alerts/policy').then((v) => { if (v?.org && Array.isArray(v.effective)) setView(v); }, () => {});
  useEffect(() => { void load(); }, []);
  const saved = (org: UsageAlertPolicy) => { if (view) setView({ ...view, org }); void load(); };
  return (
    <Panel title="Usage alert policy" icon={ShieldAlert}>
      {!view ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-5 text-sm">
          <section className="space-y-1">
            <h3 className="font-medium">Rules that apply to your jobs</h3>
            {view.effective.length === 0 ? <p className="text-xs text-muted-foreground">No rule: every alert is off.</p> : (
              // Folded (issue #3501): each of your own rules is in the table above; this list adds the org layer's.
              <details data-slot="usage-alert-effective-list">
                <summary className="cursor-pointer text-xs text-muted-foreground">{view.effective.length} {view.effective.length === 1 ? 'rule' : 'rules'}, {view.effective.filter((e) => e.layer !== 'user').length} of them the org&apos;s</summary>
                <ul className="mt-1 space-y-0.5 text-xs">{view.effective.map((e, i) => <li key={`${e.layer}-${e.rule.id}-${i}`} data-slot="usage-alert-effective">{effectiveLine(e)}</li>)}</ul>
              </details>
            )}
          </section>
          <OrgRules key={JSON.stringify([view.org.rules, view.org.actions])} org={view.org} onSaved={saved} />
          <Overrides org={view.org} onSaved={saved} />
        </div>
      )}
    </Panel>
  );
}
