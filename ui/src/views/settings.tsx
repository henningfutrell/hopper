// Settings (issue #151): the configuration plane, one view with a section per part — the version (issue #165) with this hopper's display name (issue #465)
// and the version history (issue #246) first (issue #363), then the question gates (escalation levels, standing rules,
// risk rules), the decider (issue #550; named Decider in issue #661), the token budget (issue #2302), preemption (issue #1525), the issue thread (issue #435), the TL;DR (issue #569), the job rules (issue #172), the repository memory (issue #2847), the intake's trusted actors (issue #652), yolo mode (issue #579), landing batches (issue #1073), the delivery settings (issue #2554), the host link base (issue #712), the GitHub rate limit (issue #436), the GitHub webhook (issue #1079), remote access (issue #880), the allowed hosts (issue #1024), the job egress allowlist (issue #2849), the security controls and the MCP registry (issue #3176), Contribution (issue #429), GitHub watches (issue #427), artifacts (issue #624), routing, plugins, webhooks, the vault (issue #558), the users (issue #158),
// sign-in (issue #185), API tokens (issue #718), access and its permission matrix (issue #559) — each routed by hash (#settings/routing), so a link and the back button work. #settings
// alone opens the version. A moved section's old hash (#settings/minor-decisions) is replaced by its new one. Settings holds configuration only
// (issue #897): the question history moved to Questions (#questions/history) and Your reports to its own view (#reports); their old hashes open them.
// The sections' links are in six groups (issues #2353, #2373): above the section, the groups as tabs and the open group's sections
// as links, so the section has the page's width (issue #3505); a jump list on a narrow screen.
import { Cpu, History, Signpost, Activity, DatabaseZap, Landmark, Award, BellRing, Brain, Split, CalendarClock, ArrowUpFromLine, Boxes, GitBranch, ClipboardCheck, Cloud, Coins, Container, Eye, FileWarning, FolderKanban, FolderOpen, Gauge, GitFork, GitPullRequestArrow, Globe, HeartPulse, Hourglass, Info, KeyRound, Layers, Link, ListChecks, MessagesSquare, MonitorCog, Network, Radar, Route, Scale, ScrollText, Search, ShieldCheck, ShieldHalf, TextQuote, type LucideIcon, UserCheck, Waypoints, Webhook, Workflow, Zap } from 'lucide-react';
import { useEffect } from 'react';
import { useSection } from '@/app/nav';
import { VersionDetails } from '@/app/update';
import { cn } from '@/lib/utils';
import { ArtifactSettings } from '@/views/artifact-settings';
import { AllowedHosts } from '@/views/allowed-hosts';
import { JobEgress } from '@/views/job-egress'; import { SecurityControls } from '@/views/security-controls';
import { TelemetrySettings } from '@/views/telemetry-settings';
import { AgentRoutesSettingsView } from '@/views/agent-routes';
import { UsagePricingSettings, UsageProjectsSettings } from '@/views/usage-pricing-settings'; import { TokenBudget } from '@/views/token-budget'; import { FinancialsSettingsView } from '@/views/financials-settings'; import { UsagePullSettingsView } from '@/views/usage-pull-settings'; import { UsageEventSettingsView } from '@/views/usage-event-settings'; import { AgentCallSettingsView } from '@/views/agent-call-settings'; import { RedSettingsView } from '@/views/red-settings'; import { ModelRouting } from '@/views/model-routing'; import { ModelSettingsView } from '@/views/model-settings'; import { RoutingPolicy } from '@/views/routing-policy'; import { UsageAlertsSettings } from '@/views/usage-alert-rules'; import { UsageDataSettings } from '@/views/usage-data-settings'; import { CompletionReviewSettingsView } from '@/views/completion-review'; import { GradeSettingsView } from '@/views/grade-settings';
import { Preemption } from '@/views/preemption';
import { GitHubRateLimiter } from '@/views/github-rate-limiter';
import { GitHubDeliveries } from '@/views/github-deliveries'; import { SolrCredentials } from '@/views/solr-credentials';
import { Contribution } from '@/views/contribution'; import { HeadBranches } from '@/views/head-branches';
import { DisplayName } from '@/views/display-name';
import { ShrinkGuard } from '@/views/shrink-guard';
import { PushRequirements } from '@/views/push-requirements';
import { GitHubWatches } from '@/views/github-watches';
import { ComponentWatchers } from '@/views/component-watchers';
import { JobRules } from '@/views/job-rules';
import { RepoMemory } from '@/views/repo-memory';
import { MinorDecisions } from '@/views/minor-decisions';
import { QuestionGates } from '@/views/question-gates';
import { Realms } from '@/views/realms';
import { RemoteAccess } from '@/views/remote-access';
import { HostLink } from '@/views/host-link';
import { Routing } from '@/views/routing';
import { ThreadAsk } from '@/views/thread-ask';
import { TldrSettings } from '@/views/tldr-settings';
import { VersionHistory } from '@/views/version-history';
import { Webhooks } from '@/views/webhooks';
import { WindowsHosts } from '@/views/windows-hosts';
import { PodmanHosts } from '@/views/podman-hosts';
import { Clusters } from '@/views/clusters';
import { YoloMode } from '@/views/yolo-mode';
import { LandingBatches } from '@/views/landing-batches'; import { DeliverySettings } from '@/views/delivery-settings'; import { DeliveryForecasts } from '@/views/delivery-forecasts';
import { IntakeActors } from '@/views/intake-actors';
import { CloudLink } from '@/views/cloud-link'; import { WaitingRoomSettingsView } from '@/views/waiting-room-settings'; import { Conductors } from '@/views/conductors'; import { MonitorSettingsPanel } from '@/views/monitor-settings'; import { UiAuditPanel } from '@/views/ui-audit'; import { Workflows } from '@/views/workflows';

const SECTIONS = ['version', 'version-history', 'questions', 'decider', 'token-budget', 'financials', 'usage-pull', 'usage-alerts', 'usage-data', 'usage-events', 'agent-calls', 'agent-routes', 'health', 'usage-pricing', 'usage-projects', 'models', 'model-routing', 'routing-policy', 'preemption', 'completion-review', 'grades', 'conductors', 'workflows', 'monitors', 'ui-audit', 'thread-ask', 'tldr', 'job-rules', 'repo-memory', 'windows-hosts', 'podman-hosts', 'intake', 'waiting-room', 'yolo-mode', 'landing-batches', 'delivery', 'github-rate-limit', 'github-webhook', 'search', 'remote-access', 'allowed-hosts', 'job-egress', 'security-controls', 'telemetry', 'host-link', 'cloud-link', 'head-branches', 'contribution', 'shrink-guard', 'push-requirements', 'github-watches', 'component-watchers', 'artifacts', 'routing', 'webhooks', 'clusters', 'sign-in'] as const;
type Section = (typeof SECTIONS)[number];
const ITEMS: Record<Section, { label: string; icon: LucideIcon; view: () => React.ReactNode }> = {
  version: { label: 'Version', icon: Info, view: Version },
  'version-history': { label: 'Version history', icon: ScrollText, view: VersionHistory },
  questions: { label: 'Question gates', icon: ShieldCheck, view: QuestionGates },
  decider: { label: 'Decider', icon: Scale, view: MinorDecisions },
  'token-budget': { label: 'Token budget', icon: Coins, view: TokenBudget }, financials: { label: 'Financials', icon: Landmark, view: FinancialsSettingsView }, 'usage-pull': { label: 'Usage pull', icon: DatabaseZap, view: UsagePullSettingsView }, 'usage-alerts': { label: 'Usage alerts', icon: BellRing, view: UsageAlertsSettings }, 'usage-data': { label: 'Usage data', icon: History, view: UsageDataSettings }, 'usage-events': { label: 'Usage events', icon: Activity, view: UsageEventSettingsView }, 'agent-calls': { label: 'Agent calls', icon: MessagesSquare, view: AgentCallSettingsView }, 'agent-routes': { label: 'Agent routes', icon: Signpost, view: AgentRoutesSettingsView }, health: { label: 'Health list', icon: HeartPulse, view: RedSettingsView }, 'usage-pricing': { label: 'Prices and billing', icon: Coins, view: UsagePricingSettings }, 'usage-projects': { label: 'Usage projects', icon: FolderKanban, view: UsageProjectsSettings }, models: { label: 'Models', icon: Cpu, view: ModelSettingsView }, 'model-routing': { label: 'Model routing', icon: Split, view: ModelRouting }, 'routing-policy': { label: 'Routing policy', icon: Route, view: RoutingPolicy },
  preemption: { label: 'Preemption', icon: ArrowUpFromLine, view: Preemption },
  'completion-review': { label: 'Completion reviews', icon: ClipboardCheck, view: CompletionReviewSettingsView },
  grades: { label: 'Grades', icon: Award, view: GradeSettingsView }, conductors: { label: 'Conductors', icon: Workflow, view: Conductors }, monitors: { label: 'Monitors', icon: Eye, view: MonitorSettingsPanel }, 'ui-audit': { label: 'UI audit', icon: Radar, view: UiAuditPanel }, workflows: { label: 'Workflows', icon: GitBranch, view: Workflows },
  'thread-ask': { label: 'Issue thread', icon: MessagesSquare, view: ThreadAsk },
  tldr: { label: 'TL;DR', icon: TextQuote, view: TldrSettings },
  'job-rules': { label: 'Job rules', icon: ListChecks, view: JobRules },
  'repo-memory': { label: 'Repository memory', icon: Brain, view: RepoMemory },
  'windows-hosts': { label: 'Windows hosts', icon: MonitorCog, view: WindowsHosts },
  'podman-hosts': { label: 'Podman hosts', icon: Container, view: PodmanHosts },
  intake: { label: 'Intake', icon: UserCheck, view: IntakeActors }, 'waiting-room': { label: 'Waiting room', icon: Hourglass, view: WaitingRoomSettingsView },
  'yolo-mode': { label: 'Yolo mode', icon: Zap, view: YoloMode },
  'landing-batches': { label: 'Landing batches', icon: Layers, view: LandingBatches }, delivery: { label: 'Delivery', icon: CalendarClock, view: Delivery },
  'github-rate-limit': { label: 'GitHub rate limit', icon: Gauge, view: GitHubRateLimiter },
  'github-webhook': { label: 'GitHub webhook', icon: GitPullRequestArrow, view: GitHubDeliveries },
  search: { label: 'Search', icon: Search, view: SolrCredentials },
  'remote-access': { label: 'Remote access', icon: Globe, view: RemoteAccess },
  'allowed-hosts': { label: 'Allowed hosts', icon: Network, view: AllowedHosts },
  'job-egress': { label: 'Job egress', icon: Waypoints, view: JobEgress }, 'security-controls': { label: 'Security controls', icon: ShieldHalf, view: SecurityControls },
  telemetry: { label: 'Telemetry', icon: Activity, view: TelemetrySettings },
  'host-link': { label: 'Host link', icon: Link, view: HostLink },
  'cloud-link': { label: 'hopper.io', icon: Cloud, view: CloudLink },
  contribution: { label: 'Contribution', icon: GitFork, view: Contribution },
  'head-branches': { label: 'Head branches', icon: GitBranch, view: HeadBranches },
  'shrink-guard': { label: 'Shrink guard', icon: FileWarning, view: ShrinkGuard },
  'push-requirements': { label: 'Push requirements', icon: ClipboardCheck, view: PushRequirements },
  'github-watches': { label: 'GitHub watches', icon: Eye, view: GitHubWatches },
  'component-watchers': { label: 'Component watchers', icon: Radar, view: ComponentWatchers },
  artifacts: { label: 'Artifacts', icon: FolderOpen, view: ArtifactSettings },
  routing: { label: 'Routing', icon: Route, view: Routing },
  webhooks: { label: 'Webhooks', icon: Webhook, view: Webhooks },
  clusters: { label: 'Clusters', icon: Boxes, view: Clusters },
  'sign-in': { label: 'Sign-in', icon: KeyRound, view: Realms },
};
/** The sections by id and label, for the command palette (issue #2661). */
export const SETTINGS_SECTIONS: readonly { id: Section; label: string }[] = SECTIONS.map((id) => ({ id, label: ITEMS[id].label }));

/** The delivery forecasts in the owner's time zone, then their settings (issue #2554 part 7). */
function Delivery() {
  return <div className="space-y-4"><DeliveryForecasts /><DeliverySettings /></div>;
}

function Version() {
  return <div className="space-y-3"><section className="rounded-lg border p-4"><h2 className="mb-3 text-sm font-medium">Version and updates</h2><VersionDetails /></section><DisplayName /></div>;
}

/** The sections' links in groups (issues #2353, #2373, #3505): a tab each, which opens its first section. Every section is in one
 * group, and no group holds one section only. */
const GROUPS = [
  { id: 'jobs', label: 'Jobs and agents', sections: ['token-budget', 'financials', 'usage-pull', 'usage-alerts', 'usage-data', 'usage-events', 'agent-calls', 'agent-routes', 'usage-pricing', 'usage-projects', 'models', 'model-routing', 'routing-policy', 'preemption', 'completion-review', 'grades', 'conductors', 'workflows', 'monitors', 'ui-audit', 'job-rules', 'repo-memory', 'routing', 'windows-hosts', 'podman-hosts', 'clusters', 'artifacts'] },
  { id: 'intake', label: 'Intake', sections: ['intake', 'waiting-room', 'questions', 'decider', 'thread-ask', 'tldr'] },
  { id: 'github', label: 'GitHub', sections: ['yolo-mode', 'landing-batches', 'delivery', 'github-rate-limit', 'github-webhook', 'head-branches', 'contribution', 'shrink-guard', 'push-requirements', 'github-watches', 'component-watchers'] },
  { id: 'security', label: 'Security and access', sections: ['sign-in', 'allowed-hosts', 'job-egress', 'security-controls', 'remote-access'] },
  { id: 'integrations', label: 'Integrations', sections: ['webhooks', 'cloud-link', 'telemetry', 'search'] },
  { id: 'system', label: 'System', sections: ['version', 'version-history', 'health', 'host-link'] },
] as const satisfies readonly { id: string; label: string; sections: readonly [Section, Section, ...Section[]] }[];
type Group = { id: string; label: string; sections: readonly Section[] };
/** A section in no group fails the typecheck. */
const grouped: Exclude<Section, (typeof GROUPS)[number]['sections'][number]> extends never ? true : never = true;
void grouped;

function SectionLink({ s, current }: { s: Section; current: boolean }) {
  const { label, icon: Icon } = ITEMS[s];
  return (
    <a href={`#settings/${s}`} aria-current={current ? 'page' : undefined}
      className={cn('inline-flex h-7 items-center gap-1.5 rounded-md border border-transparent px-2 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground',
        current && 'border-border bg-muted text-foreground')}>
      <Icon className="size-3.5 shrink-0" />{label}
    </a>
  );
}

/** The group a section is in: every section is in one (the typecheck above holds it). */
const groupOf = (s: Section): Group => GROUPS.find((g) => (g.sections as readonly Section[]).includes(s))!;

/** The section selector above the section (issues #2373, #3505): the groups as tabs, each opening its first section, and the
 * sections of the open section's group as links. No second sidebar beside the app's own, so the section has the page's width.
 * Every group's links are on the page, the other groups' hidden, so a link to a section is found wherever it is. */
function SectionBar({ section }: { section: Section }) {
  const open = groupOf(section);
  return (
    <div className="hidden space-y-2 rounded-lg border bg-card p-2 lg:block">
      <div role="tablist" aria-label="Settings groups" className="flex flex-wrap gap-1 border-b pb-2">
        {GROUPS.map((g) => (
          <button key={g.id} type="button" role="tab" data-settings-tab={g.id} aria-selected={g.id === open.id}
            onClick={() => { window.location.hash = `#settings/${g.sections[0]}`; }}
            className={cn('inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase hover:bg-muted/40 hover:text-foreground',
              g.id === open.id && 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground')}>
            {g.label}<span className="num font-normal opacity-70">{g.sections.length}</span>
          </button>
        ))}
      </div>
      {GROUPS.map((g) => (
        <div key={g.id} role="tabpanel" data-settings-group={g.id} hidden={g.id !== open.id} className="flex flex-wrap gap-1">
          {g.sections.map((s) => <SectionLink key={s} s={s} current={s === section} />)}
        </div>
      ))}
    </div>
  );
}

/** The jump list: every section by its group, the one open now picked. */
function Jump({ section }: { section: Section }) {
  return (
    <select data-slot="settings-jump" aria-label="Jump to a section" value={section} onChange={(e) => { window.location.hash = `#settings/${e.target.value}`; }}
      className="h-8 w-full rounded-md border bg-background px-2 text-sm lg:hidden">
      {GROUPS.map((g) => <optgroup key={g.id} label={g.label}>{g.sections.map((s) => <option key={s} value={s}>{ITEMS[s].label}</option>)}</optgroup>)}
    </select>
  );
}

/** Old section names and the section each moved to, so an old link still opens it. */
const MOVED: Record<string, Section> = { 'minor-decisions': 'decider' };
/** Old sections that left Settings (issues #897, #2373), and the hash of their one home now; what follows the section in the
 * old hash (a device grant's user code) follows the new one. */
const LEFT: Record<string, string> = {
  history: '#questions/history', reports: '#reports', plugins: '#plugins', vault: '#vault', users: '#users-access/users',
  access: '#users-access/access', permissions: '#users-access/permissions', 'api-tokens': '#users-access/api-tokens',
};
const leftTo = (raw: string): string | undefined => {
  const to = LEFT[raw];
  if (!to) return undefined;
  const rest = window.location.hash.slice(1).split('/').slice(2).join('/');
  return rest ? `${to}/${rest}` : to;
};
const sectionOf = (s: string): Section => MOVED[s] ?? ((SECTIONS as readonly string[]).includes(s) ? (s as Section) : 'version');

export function Settings() {
  const raw = useSection();
  const section = sectionOf(raw);
  useEffect(() => {
    const to = MOVED[raw];
    if (to) window.location.replace(`#settings/${to}`);
    else { const left = leftTo(raw); if (left) window.location.replace(left); }
  }, [raw]);
  const Current = ITEMS[section].view;
  return (
    <div className="space-y-3">
      <nav data-slot="settings-nav" data-orientation="horizontal" aria-label="Settings sections">
        <Jump section={section} />
        <SectionBar section={section} />
      </nav>
      <div data-slot="settings-content" className="min-w-0"><Current /></div>
    </div>
  );
}
