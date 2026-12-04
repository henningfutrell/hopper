// A `ui-audit` job source (issue #3232 part 4, design.md "UI audit loop"): it reads no service. An audit slice's report
// keeps each UI finding as a pending Signal (`src/http/ui/ui-audit.ts`); at each sync this source lists the findings of its
// targets in Intake: a pending one as a request card (`source.request_opened`, once), a declined one as declined. A person's
// Approve writes the finding as one issue on the source's repository, through the user's own connected account — the
// source's label, assigned to that account, so the account's own job source takes it as any other issue —, unless an issue,
// open or closed, already holds the finding's marker: then that issue is the finding's, and none is filed
// (`ui_audit.finding_written`, `existing`). Only once GitHub took it is the Signal approved; a failure leaves the card waiting.
// The source makes no job itself: the issue does, through the account's source.
import { findingIssue, findingOutcome, findingRequest, targetOfFinding, UI_AUDIT, UI_FINDING_PREFIX, type UiFindingIssues } from '../domain/ui-audit-issues.ts';
import type { IntakeContext, IntakeOutcome, IntakeTrust } from '../domain/intake.ts';
import type { JobSource } from '../domain/ports.ts';
import type { IntakeSignal, SignalRepository } from '../domain/signals.ts';
import type { Job } from '../domain/types.ts';
import { maskAddresses, maskGitHubTokens, maskKeys } from '../secrets/mask.ts';

/** How many findings a sync reads: the oldest first. */
const READ = 2000;

export interface UiAuditSourceOptions {
  name: string;
  /** The repository (`owner/name`) its findings are written on. */
  repo: string;
  /** The label each issue gets: the one the account's job source takes. */
  label: string;
  /** The targets whose findings it lists; empty: every target. */
  targets: readonly string[];
  signals: Pick<SignalRepository, 'withPrefix' | 'byKey' | 'setTrust'>;
  trust: IntakeTrust;
  intake?: Pick<IntakeContext, 'record' | 'requestOpened'>;
  issues: UiFindingIssues;
}

const mask = (text: string): string => maskKeys(maskGitHubTokens(maskAddresses(text)));

export function createUiAuditSource(o: UiAuditSourceOptions): JobSource {
  let outcomes: IntakeOutcome[] = [];
  const mine = (key: string): boolean => {
    const target = targetOfFinding(key);
    return target !== undefined && (o.targets.length === 0 || o.targets.includes(target));
  };
  const own = (key: string): IntakeSignal | undefined => (mine(key) ? o.signals.byKey(key) : undefined);

  async function write(s: IntakeSignal, login: string): Promise<{ number: number; url: string; existing: boolean }> {
    const found = await o.issues.find(o.repo, s.key);
    if (found) return { ...found, existing: true };
    const request = findingRequest(s), text = findingIssue(s, { title: request.title, body: request.body }, targetOfFinding(s.key)!);
    const filed = await o.issues.file(o.repo, { title: mask(text.title), body: mask(text.body), labels: [o.label, UI_AUDIT], assignees: [login] });
    return { ...filed, existing: false };
  }

  return {
    name: o.name,
    kind: UI_AUDIT,
    describe: () => ({ repo: o.repo, label: o.label, targets: [...o.targets] }),
    async discover() {
      const signals = o.signals.withPrefix(UI_FINDING_PREFIX, READ).filter((s) => mine(s.key));
      outcomes = signals.flatMap((s) => findingOutcome(s, o.repo) ?? []);
      for (const s of signals.filter((x) => x.trust === 'pending')) {
        const r = findingRequest(s);
        if (o.intake && !o.intake.requestOpened(s.key, r.hash)) o.intake.record('source.request_opened', { source: o.name, key: s.key, hash: r.hash, author: r.author, why: r.why });
      }
      // No job of its own: an approved finding is an issue, and the account's source takes it.
      return [];
    },
    intake: () => outcomes,
    async intakeAction(action) {
      const done: string[] = [], failed: Record<string, string> = {};
      for (const key of action.keys) {
        const s = own(key);
        if (action.kind !== 'approve' && action.kind !== 'decline') { failed[key] = `a UI finding's card takes Approve and Decline only, not ${action.kind}`; continue; }
        if (!s) { failed[key] = `no UI finding of ${o.name} has this key`; continue; }
        if (s.trust !== 'pending') { failed[key] = `its card is no longer waiting: ${s.trust}`; continue; }
        const request = findingRequest(s);
        if (action.hash !== request.hash) { failed[key] = 'the text is not the text shown: read the card again'; continue; }
        if (action.kind === 'decline') {
          o.trust.decline(o.name, key, request, action.acting);
          o.signals.setTrust(key, 'declined');
          done.push(key);
          continue;
        }
        const login = o.issues.account();
        if (!login) { failed[key] = 'no GitHub account is connected: connect one in Sources, then approve again'; continue; }
        let issue: { number: number; url: string; existing: boolean };
        try {
          issue = await write(s, login);
        } catch (err) {
          failed[key] = `the issue was not written: ${(err as Error).message}`;
          continue;
        }
        o.trust.approve(o.name, key, { title: request.title, body: request.body, comments: [] }, request, action.acting);
        o.signals.setTrust(key, 'approved');
        o.intake?.record('ui_audit.finding_written', { source: o.name, key, repo: o.repo, number: issue.number, url: issue.url, existing: issue.existing });
        done.push(key);
      }
      return { done, failed };
    },
    flushOutbox: async () => ({ due: 0, wrote: [] }),
    check: async () => [],
    report: async (r) => ({ ...(r.job.sourceState?.source ?? {}), reported: r.kind }),
    async rerun(job: Job) {
      throw new Error(`job ${job.id}: a UI finding makes no job of ${o.name}; its issue's job is run again from that issue`);
    },
  };
}
