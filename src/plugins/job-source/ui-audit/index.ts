// ui-audit: the UI audit loop's findings (issue #3232 part 4, design.md "UI audit loop"). Each instance lists the UI
// findings of its targets — Signals an audit slice's report kept — in Intake as request cards. A person's Approve writes the
// finding as one issue on the instance's `repo`, through the connected GitHub account `account`, with the instance's
// `label` and assigned to that account, so the account's own job source takes it; an issue that already holds the
// finding's marker, open or closed, is answered instead. Off until an instance is added to the plugins config.
import { isConnectedAccountKey } from '../../../domain/connected-accounts.ts';
import type { ConnectedAccountKey } from '../../../domain/types.ts';
import { UI_AUDIT, type UiFindingIssues } from '../../../domain/ui-audit-issues.ts';
import { createUiAuditSource } from '../../../sources/ui-audit.ts';
import { createUiFindingIssues } from '../../../sources/ui-audit-github.ts';
import type { PluginDefinition } from '../../sdk.ts';

export interface UiAuditOptions { enabled: boolean; pollSeconds: number; repo: string; label: string; account: string; targets: string[] }

/** The plugin. `seam` (tests) replaces the GitHub adapter. */
export function uiAuditPlugin(seam?: UiFindingIssues): PluginDefinition<'job-source', UiAuditOptions> {
  return {
    id: UI_AUDIT,
    role: 'job-source',
    describe: 'UI findings of the UI audit loop, each a request card; Approve writes it as an issue with the hopper label',
    options: (z) => z.object({
      enabled: z.boolean().default(true),
      pollSeconds: z.number().int().min(10).max(3600).default(60),
      repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'owner/name')
        .meta({ description: 'the repository each approved finding is written on, as an issue' }),
      label: z.string().trim().min(1).max(50).default('hopper')
        .meta({ description: 'the label each issue gets: the one your GitHub account\'s job source takes' }),
      account: z.string().refine(isConnectedAccountKey, 'a connected account key: github, github-2, …').default('github')
        .meta({ description: 'which of your connected GitHub accounts writes the issues and is assigned them' }),
      targets: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'a UI audit target name')).max(50).default([])
        .meta({ description: 'the UI audit targets whose findings it lists; empty: every target' }),
    }).strict(),
    detect: async () => ({ status: 'available', detail: 'the findings an audit slice\'s report keeps' }),
    create(ctx, o) {
      if (!o.enabled || !ctx.signals) return { disabled: { kind: UI_AUDIT, detail: {} } };
      const intake = ctx.intake(ctx.instanceName);
      const issues = seam ?? createUiFindingIssues({ accounts: ctx.connectedAccounts, key: o.account as ConnectedAccountKey });
      const source = createUiAuditSource({
        name: ctx.instanceName, repo: o.repo, label: o.label, targets: o.targets, signals: ctx.signals, trust: ctx.intakeTrust,
        ...(intake ? { intake } : {}), issues,
      });
      return { source, pollMs: o.pollSeconds * 1000 };
    },
  };
}

export default uiAuditPlugin();
