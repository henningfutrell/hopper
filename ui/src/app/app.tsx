// The page: nothing until the session is read, then the landing page logged out (issue #213), or the
// shell — header, navigation, the current view — signed in. Loads once, then lives on SSE. Another hopper at this
// address (issue #1295): its notice alone, in place of all of it. The critical job tracker (issue #2203) sits over every
// view, so it stays through navigation. A merged page (issue #2374) shows its tabs over the tab's view.
import { AlertTriangle } from 'lucide-react';
import { useEffect } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { Toaster } from '@/components/ui/sonner';
import { useForgetCleared } from '@/hooks/use-dismissed';
import { TooltipProvider } from '@/components/ui/tooltip';
import { load, mustSignIn, recheckSession, SESSION_CHECK_MS, setLoadError, useHopper } from '@/store';
import { connect } from '@/store/stream';
import { AccessRequests } from '@/views/access-requests';
import { Tagged } from '@/views/tagged';
import { Artifacts } from '@/views/artifacts';
import { BugReports } from '@/views/bug-reports';
import { Decisions } from '@/views/decisions';
import { AskHopper } from '@/views/ask';
import { Events } from '@/views/events';
import { Failures } from '@/views/failures';
import { Infra } from '@/views/infra';
import { Topology } from '@/views/topology-page'; import { PendingApprovals } from '@/views/pending-approvals';
import { Skills } from '@/views/skills';
import { Plugins } from '@/views/plugins';
import { UsersAccess } from '@/views/users-access';
import { Vault } from '@/views/vault';
import { JobView } from '@/views/job';
import { Jobs } from '@/views/jobs';
import { Intake } from '@/views/intake';
import { Logins } from '@/views/logins';
import { Machines } from '@/views/machines';
import { NeedsYou } from '@/views/needs-you';
import { Dashboard } from '@/views/dashboard';
import { Parked } from '@/views/parked';
import { PullRequests } from '@/views/pull-requests';
import { Proposals, Research } from '@/views/review-section';
import { Questions } from '@/views/questions';
import { Resources } from '@/views/resources';
import { Search } from '@/views/search';
import { Queue } from '@/views/queue';
import { PlannedWork } from '@/views/planned-work'; import { WaitingRoom } from '@/views/waiting-room';
import { Grades } from '@/views/grades';
import { Settings } from '@/views/settings';
import { Sources } from '@/views/sources'; import { Health } from '@/views/health'; import { AgentCalls } from '@/views/agent-calls';
import { Usage } from '@/views/usage';
import { Financials } from '@/views/financials';
import { Accounts } from '@/views/accounts';
import { CriticalTracker } from './critical-tracker';
import { Header } from './header';
import { Landing } from './landing';
import { StackNotices } from './drift'; import { RedNotice } from './red-banner';
import { MasterKeyNotice } from './master-key';
import { HopperGate } from './other-hopper';
import { WindowsLinkNotice } from '@/components/windows-link';
import { UpdateNotice } from './update';
import { MobileNav, Sidebar, useView, viewLabel, type View } from './nav';
import { PageTabs } from './page-tabs';
import { useCanonicalHash, type MergedPage, type Tab } from './routes';

const tabs = (page: MergedPage, views: Partial<Record<Tab, () => React.ReactNode>>) => () => <PageTabs page={page} views={views} />;
const VIEW: Record<View, () => React.ReactNode> = {
  'needs-you': NeedsYou, dashboard: Dashboard, search: Search, intake: Intake, tagged: Tagged, questions: Questions, proposals: Proposals, research: Research, 'pull-requests': PullRequests, artifacts: Artifacts, reports: BugReports, sources: Sources, health: Health, 'agent-calls': AgentCalls, infra: Infra, topology: Topology, skills: Skills, plugins: Plugins, vault: Vault, 'users-access': UsersAccess, settings: Settings, job: JobView, failures: Failures, parked: Parked,
  approvals: tabs('approvals', { 'access-requests': AccessRequests, 'pending-approvals': PendingApprovals }),
  jobs: tabs('jobs', { jobs: Jobs, queue: Queue, 'waiting-room': WaitingRoom, 'planned-work': PlannedWork, grades: Grades }),
  ask: AskHopper,
  activity: tabs('activity', { events: Events, decisions: Decisions }),
  machines: tabs('machines', { machines: Machines, accounts: Accounts, logins: Logins }),
  usage: tabs('usage', { usage: Usage, resources: Resources, financials: Financials }),
};

function Loading() {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
      <Skeleton className="h-64" />
    </div>
  );
}

function Shell() {
  const view = useView();
  useCanonicalHash();
  const loaded = useHopper((s) => s.loaded);
  const loadError = useHopper((s) => s.loadError);
  useForgetCleared();
  useEffect(() => { document.title = view === 'dashboard' ? 'hopper' : `${viewLabel(view)} · hopper`; }, [view]);
  const Current = VIEW[view];
  return (
    <div className="min-h-dvh">
      <Header nav={<MobileNav view={view} />} />
      <div className="flex">
        <Sidebar view={view} />
        {/* The page uses the width it has, up to 1440 px, centred: never a narrow column pinned to the left (issue #3502). */}
        <main className="min-w-0 flex-1 p-3 sm:p-4 lg:p-6">
          <div data-slot="page" className="mx-auto w-full max-w-[1440px] space-y-3">
          <MasterKeyNotice />
          <StackNotices />
          <RedNotice />
          <WindowsLinkNotice />
          <UpdateNotice />
          {loaded && <CriticalTracker />}
          {loadError && (
            <div className="flex items-center gap-2 rounded-lg border border-bad/40 bg-bad/5 p-3 text-sm text-bad">
              <AlertTriangle className="size-4" />Could not load from the daemon: {loadError}
            </div>
          )}
          <div data-slot="view" className="space-y-3">{loaded ? <Current /> : !loadError && <Loading />}</div>
          </div>
        </main>
      </div>
    </div>
  );
}

export function App() {
  const sessionRead = useHopper((s) => s.sessionRead);
  const signInFirst = useHopper(mustSignIn);
  useEffect(() => {
    let close: (() => void) | undefined;
    let cancelled = false;
    load().then((ok) => { if (ok && !cancelled) close = connect(); }, (e: Error) => setLoadError(e.message));
    return () => { cancelled = true; close?.(); };
  }, []);
  // A session can end while the page is open (issue #439): ask now and then, and when the page is looked at again.
  const authed = useHopper((s) => s.authed);
  useEffect(() => {
    if (!authed) return;
    const check = () => { if (document.visibilityState === 'visible') void recheckSession(); };
    const timer = setInterval(check, SESSION_CHECK_MS);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, [authed]);
  return (
    <HopperGate>
      {/* Nothing until the session is read: no flash of the app before the landing page. */}
      {sessionRead && (
        <TooltipProvider delayDuration={300}>
          {signInFirst ? <Landing /> : <Shell />}
          <Toaster position="bottom-right" closeButton />
        </TooltipProvider>
      )}
    </HopperGate>
  );
}
