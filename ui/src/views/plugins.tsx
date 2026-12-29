// Plugins (design.md "UI and mutation"): per role, the configured instances, each with its own
// options form (components/plugin-form.tsx) for every option, command-bearing ones too (issue #198), and
// for a list role Add and Remove. Refreshes every 15 s unless a form holds unsaved edits. Every shipped
// plugin of a list role has a switch that enables or disables it (issue #142). The escalation levels are
// the exception (issue #444): shown read-only with a link to Question gates, their one editor, and no switch. A notifier shows its
// actions (issue #378): Send test event, Send open questions. Its own view (issue #2373; it was Settings → Plugins): each block is
// a card that folds to its title and a one-line summary, kept per browser, and Fold all folds or opens them at once. The custom
// plugins list the version each runs and its contract or compatibility mode (issue #3231).
import { Inbox, Package, Puzzle, RefreshCw, Search, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { Switch } from '@/components/ui/switch';
import { Empty, FoldAll, Panel } from '@/components/panel';
import { AddInstance, InstanceForm, PluginSelector, pluginEditsUnsaved, sendPluginsEdit } from '@/components/plugin-form';
import { SendAction } from '@/components/send-action';
import { StatusBadge } from '@/components/status';
import { PluginStore } from '@/views/plugin-store';
import { customPlugins, instanceState, isListRole, isSelectable, pluginShown, roleOff, roleTabs, roleTitle, roleWords, shippedPlugins, toggleEdit, type PluginFilter } from '@/model/plugins';
import type { PluginsReport, Role } from '@/model/wire';
import { refreshPlugins, useHopper } from '@/store';
import { useCanAdmin } from '@/store/selectors';

const REFRESH_MS = 15000;

/** The page choice key each block folds under. */
const foldOf = (block: string) => `plugins.${block}`;
const instancesLine = (names: readonly string[]) => names.length ? `${names.length} ${names.length === 1 ? 'instance' : 'instances'}: ${names.join(', ')}` : 'none';

/** A role the behavior taxonomy leaves out (issue #3294 part 4): its instances stay configured, and none runs. */
const OFF_LINE = 'off in the behavior taxonomy';
function RoleOffNote() {
  return <div data-slot="role-off" className="text-xs text-muted-foreground">Off: the behavior taxonomy leaves this role out, so none of its instances run. They run again when the taxonomy names the role.</div>;
}

/** The escalation levels, read-only (issue #444): edited in Question gates alone, linked from here. */
function LevelsSummary({ report }: { report: PluginsReport }) {
  const levels = report.instances.filter((i) => i.role === 'escalation-level').map((i) => i.instance);
  return (
    <Panel title={roleTitle(report, 'escalation-level')} icon={Puzzle} count={levels.length || ''} bodyClassName="space-y-2" fold={foldOf('role.escalation-level')}
      summary={roleOff(report, 'escalation-level') ? OFF_LINE : levels.length ? `${levels.length} ${levels.length === 1 ? 'level' : 'levels'}: ${levels.map((l) => l.name).join(', ')}` : 'none: questions go straight to the owner'}
      action={<a href="#settings/questions" className="text-xs underline underline-offset-2">Edit in Question gates</a>}>
      {roleOff(report, 'escalation-level') && <RoleOffNote />}
      <div data-slot="escalation-levels-summary" className="space-y-1.5 text-xs">
        {levels.length
          ? <ol className="space-y-1.5">
            {levels.map((inst, at) => {
              const st = instanceState(report, 'escalation-level', inst.name);
              return (
                <li key={inst.name} data-level={inst.name} className="flex flex-wrap items-center gap-2">
                  <span className="num text-muted-foreground">level {at + 1}</span>
                  <span className="font-medium">{inst.name}</span>
                  <span className="font-mono text-muted-foreground">{inst.plugin}</span>
                  <StatusBadge status={st.label} tone={st.tone} />
                  {st.reason && <span className="break-words text-muted-foreground">{st.reason}</span>}
                </li>
              );
            })}
          </ol>
          : <Empty>none: questions go straight to the owner</Empty>}
        <div className="text-muted-foreground">Add, remove, reorder and tune the levels in <a href="#settings/questions" className="underline underline-offset-2">Question gates</a>, next to the risk rules and the owner.</div>
      </div>
    </Panel>
  );
}

/** A role's block. Under All with no search it starts folded to its one-line summary, so the page stays short; picked by its tab
 * or found by a search, it is open (issue #3505). */
function RoleBlock({ role, report, picked }: { role: Role; report: PluginsReport; picked: boolean }) {
  if (role === 'escalation-level') return <LevelsSummary report={report} />;
  const instances = report.instances.filter((i) => i.role === role);
  return (
    <Panel title={roleTitle(report, role)} icon={Puzzle} count={instances.length || ''} bodyClassName="space-y-3"
      {...(picked ? { open: true } : { fold: foldOf(`role.${role}`), foldedFirst: true })}
      summary={roleOff(report, role) ? OFF_LINE : role === 'router' ? `${report.router.active}, ${report.router.selection}` : instancesLine(instances.map((i) => i.instance.name))}
      action={role === 'router' ? <span className="text-xs text-muted-foreground">{report.router.selection}</span> : undefined}>
      {roleOff(report, role) && <RoleOffNote />}
      {isSelectable(role) && <PluginSelector role={role} />}
      {isListRole(role) && <AddInstance role={role} />}
      {role === 'taxonomy' && <TaxonomyCatalogs report={report} />}
      {role === 'machine-source' && <div className="text-xs text-muted-foreground">attach an ssh machine from the Machines view; a container or client target with its script</div>}
      {instances.length
        ? instances.map((i) => (
          <div key={i.instance.name} className="space-y-2">
            <InstanceForm role={role} inst={i.instance} />
            {role === 'notifier' && <NotifierActions name={i.instance.name} report={report} />}
          </div>
        ))
        : <Empty>none</Empty>}
    </Panel>
  );
}

/** The behavior catalogs of the taxonomy the hopper runs on (issue #3294): each catalog and the behaviors it names. */
function TaxonomyCatalogs({ report }: { report: PluginsReport }) {
  const catalogs = Object.entries(report.taxonomy?.taxonomy.catalogs ?? {});
  if (!catalogs.length) return null;
  return (
    <div data-slot="taxonomy-catalogs" className="space-y-1 text-xs">
      {catalogs.map(([c, entries]) => (
        <div key={c} data-catalog={c} className="flex flex-wrap gap-x-2">
          <span className="font-mono text-muted-foreground">{c}</span>
          <span>{entries.map((e) => e.title).join(', ') || 'none'}</span>
        </div>
      ))}
    </div>
  );
}

/** A running notifier's actions (issue #378), the ones GET /api/plugins lists for it. */
function NotifierActions({ name, report }: { name: string; report: PluginsReport }) {
  const authed = useCanAdmin();
  const actions = report.notifiers.instances.find((n) => n.instance.name === name)?.actions ?? [];
  if (!authed || !actions.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {actions.includes('test') && <SendAction label="Send test event" icon={Send} path="/ui/api/notifiers" body={{ action: 'test', name }} />}
      {actions.includes('send-open') && <SendAction label="Send open questions" icon={Inbox} path="/ui/api/notifiers" body={{ action: 'send-open', name }} />}
    </div>
  );
}

/** The shipped plugins, each with its switch (issue #142); a switch applies at once (issue #356). */
function ShippedPlugins({ report, filter }: { report: PluginsReport; filter: PluginFilter }) {
  const authed = useCanAdmin();
  const [busy, setBusy] = useState<string | null>(null);
  const all = shippedPlugins(report);
  const shipped = all.filter((p) => pluginShown(filter, p.role, p.id, p.describe, roleTitle(report, p.role)));
  const flip = async (p: (typeof shipped)[number]) => {
    const edit = toggleEdit(report, p);
    if (!edit) return;
    setBusy(p.id);
    await sendPluginsEdit(edit, `${p.enabled ? 'Disabled' : 'Enabled'} ${p.id}`);
    setBusy(null);
  };
  return (
    <Panel title="Shipped plugins" icon={Package} count={all.filter((p) => p.enabled).length || ''} fold={foldOf('shipped')}
      bodyClassName="grid gap-x-6 gap-y-2.5 md:grid-cols-2 2xl:grid-cols-3"
      summary={`${all.filter((p) => p.enabled).length} of ${all.length} on${shipped.length < all.length ? `, ${shipped.length} shown` : ''}`}>
      {!shipped.length && <Empty>no shipped plugin matches</Empty>}
      {shipped.map((p) => (
        <div key={`${p.role}:${p.id}`} data-shipped-plugin={p.id} className="flex items-start gap-3">
          <Switch className="mt-0.5" checked={p.enabled} aria-label={`${p.enabled ? 'Disable' : 'Enable'} ${p.id}`}
            disabled={!authed || busy !== null || p.blocked !== undefined} onCheckedChange={() => void flip(p)} />
          <div className="min-w-0 text-xs">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-mono text-sm">{p.id}</span>
              <span className="text-muted-foreground">{roleTitle(report, p.role)}</span>
            </div>
            <div className="line-clamp-2 text-muted-foreground" title={p.describe}>{p.describe}</div>
            {p.found && <div className="break-words text-muted-foreground">On the hopper's host: {p.found}</div>}
            {p.blocked && <div className="text-warn">{p.blocked}</div>}
          </div>
        </div>
      ))}
    </Panel>
  );
}

/** The custom plugins (issue #3231): each one's role, the version its instances run, and its contract or compatibility mode. */
function CustomPlugins({ report, filter }: { report: PluginsReport; filter: PluginFilter }) {
  const custom = customPlugins(report).filter((p) => pluginShown(filter, p.role, p.id, p.path, roleTitle(report, p.role)));
  const compat = custom.filter((p) => p.tone === 'warn').length;
  return (
    <Panel title="Custom plugins" icon={Puzzle} count={custom.length || ''} bodyClassName="divide-y" fold={foldOf('custom')}
      summary={custom.length ? [`${custom.length} loaded`, compat > 0 && `${compat} in compatibility mode`].filter(Boolean).join(', ') : 'none'}>
      {custom.length
        ? custom.map((p) => (
          <div key={p.id} data-plugin={p.id} className="space-y-0.5 py-2 text-xs first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-mono text-sm">{p.id}</span>
              <span className="text-muted-foreground">{roleTitle(report, p.role)}</span>
              <span className="font-mono">{p.version}</span>
              <StatusBadge status={p.mode} tone={p.tone} />
            </div>
            {p.reason && <div className="text-warn">{p.reason}</div>}
            {p.path && <div className="break-all font-mono text-muted-foreground">{p.path}</div>}
          </div>
        ))
        : <Empty>none: add one to the plugin dir, or install one from the plugin store</Empty>}
    </Panel>
  );
}

/** The search and the role tabs over every block (issue #3505): All, then each role the report names, with its instance count. */
function PluginFilterBar({ report, filter, onChange }: { report: PluginsReport; filter: PluginFilter; onChange: (f: PluginFilter) => void }) {
  const tab = (role: PluginFilter['role'], title: string, count?: number) => (
    <button key={role} type="button" role="tab" aria-selected={filter.role === role} data-plugin-tab={role} onClick={() => onChange({ ...filter, role })}
      className={cn('inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs whitespace-nowrap transition-colors',
        filter.role === role ? 'border-primary bg-primary text-primary-foreground' : 'border-input text-muted-foreground hover:bg-muted hover:text-foreground')}>
      {title}{count ? <span className="num opacity-70">{count}</span> : null}
    </button>
  );
  return (
    <div data-slot="plugin-filter" className="space-y-2">
      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input data-plugin-search type="search" aria-label="Search plugins" placeholder="Search plugins" className="h-8 pl-7 text-sm"
          value={filter.query} onChange={(e) => onChange({ ...filter, query: e.target.value })} />
      </div>
      <div role="tablist" aria-label="Plugin roles" className="flex flex-wrap gap-1.5">
        {tab('all', 'All')}
        {roleTabs(report).map((t) => tab(t.role, t.title, t.count))}
      </div>
    </div>
  );
}

export function Plugins() {
  const authed = useCanAdmin();
  const report = useHopper((s) => s.plugins);
  const error = useHopper((s) => s.pluginsError);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<PluginFilter>({ role: 'all', query: '' });
  useEffect(() => {
    void refreshPlugins();
    const t = setInterval(() => { if (!pluginEditsUnsaved()) void refreshPlugins(); }, REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  if (!report) return <Panel title="Plugins" icon={Puzzle}><Empty>{error ?? 'loading…'}</Empty></Panel>;
  const rescan = async () => { setBusy(true); await sendPluginsEdit({ action: 'rescan' }, 'Plugins rescanned'); setBusy(false); };
  const c = report.config;
  const problems = [...c.warnings, ...report.warnings].length + report.errors.length + (c.error ? 1 : 0);
  const roleFolds = report.roles.filter((r) => r !== 'escalation-level').map((r) => foldOf(`role.${r}`));
  const folds = [...['config', 'shipped', 'custom', 'store'].map(foldOf), ...report.roles.map((r) => foldOf(`role.${r}`))];
  const picked = filter.role !== 'all' || filter.query.trim() !== '';
  return (
    <div data-slot="plugins" className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2"><PluginFilterBar report={report} filter={filter} onChange={setFilter} /><FoldAll keys={folds} closedFirst={roleFolds} /></div>
      <Panel title="Plugins config" icon={Puzzle} bodyClassName="space-y-1.5 text-xs" fold={foldOf('config')}
        summary={[c.source === 'stored' ? 'in the database' : 'built-in defaults', problems > 0 && `${problems} ${problems === 1 ? 'problem' : 'problems'}`].filter(Boolean).join(', ')}
        action={authed && <Button size="sm" variant="outline" disabled={busy} onClick={() => void rescan()}><RefreshCw />Rescan</Button>}>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={c.source === 'stored' ? 'in the database' : 'built-in defaults'} tone={c.source === 'stored' ? 'ok' : 'muted'} />
          {c.loadedAt && <span className="text-muted-foreground" title="Every change applies when it is saved, without a restart; running jobs keep running">applied {new Date(c.loadedAt).toLocaleTimeString()}</span>}
        </div>
        {c.error && <div className="text-bad">{c.error}</div>}
        {[...c.warnings, ...report.warnings].map((w) => <div key={w} className="text-warn">{w}</div>)}
        {report.errors.map((e) => <div key={e.path} className="text-bad">refused plugin {e.path}: {e.error}</div>)}
      </Panel>
      <ShippedPlugins report={report} filter={filter} />
      <CustomPlugins report={report} filter={filter} />
      {filter.role === 'all' && filter.query.trim() === '' && <PluginStore fold={foldOf('store')} />}
      <div className="grid gap-3 xl:grid-cols-2">{report.roles.filter((r) => pluginShown(filter, r, ...roleWords(report, r))).map((r) => <RoleBlock key={r} role={r} report={report} picked={picked} />)}</div>
    </div>
  );
}
