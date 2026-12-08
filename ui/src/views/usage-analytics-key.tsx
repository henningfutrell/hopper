// The Claude Analytics API on Usage (issue #3311, design.md "Daily usage from the Analytics API"): the key daily usage is read
// with, shown to an admin at all times, so it can be set before any Enterprise account is read. With no source that reads
// daily usage yet it says why Usage is blank, and lists each Claude account's plan and meter. An admin's test read asks
// each endpoint once with the key kept (POST /ui/api/claude-analytics-key, `test`) and shows each one's status and row count,
// never a row. It says what the API gives: usage credits only on a seat-based plan, and nothing of Claude Code through Bedrock.
import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty, Panel } from '@/components/panel';
import { post } from '@/lib/api';
import { saveError } from '@/model/access-status';
import type { AnalyticsKeyTest, UsageReport } from '@/model/wire';
import { useCanAdmin } from '@/store/selectors';
import { SystemKeyField } from '@/views/system-key-field';
import { readsDailyUsage } from '@/views/usage-daily';

const KEY_TYPE = 'The key is an Analytics API key with the read:analytics scope. The organization\'s Primary Owner makes it at claude.ai → '
  + 'Organization settings → API. A Console Admin API key (sk-ant-admin01-…) cannot read this API.';
const CAVEATS = 'On a seat-based Enterprise plan, cost and tokens show usage credits only. Claude Code used through Amazon Bedrock is not in the Analytics API.';

export function AnalyticsKeyPanel({ usage }: { usage: UsageReport }) {
  const canAdmin = useCanAdmin();
  const daily = usage.sources.some(readsDailyUsage);
  if (!canAdmin && !daily) return null;
  const claude = usage.sources.filter((s) => !readsDailyUsage(s) && (s.account?.service === 'claude' || s.meter !== undefined));
  return (
    <Panel title="Claude Analytics API" icon={KeyRound} fold="usage.analytics-key" bodyClassName="space-y-2">
      {!daily && (
        <div className="space-y-1 text-xs" data-slot="usage-analytics-none">
          <p className="text-muted-foreground">
            No Enterprise account read yet: no source reads daily usage, so Usage shows none. It starts when an account reads with the
            analytics meter. You can set the key now.
          </p>
          {claude.length ? (
            <ul className="grid gap-0.5">
              {claude.map((s) => (
                <li key={s.name} className="num" data-account-meter={s.name}>
                  <code className="font-mono">{s.name}</code>: {s.account?.identity ?? 'no account read'} · plan {s.account?.detail.plan ?? 'not named'} · meter {s.meter ?? 'not resolved yet'}
                </li>
              ))}
            </ul>
          ) : <Empty>no Claude account read yet</Empty>}
        </div>
      )}
      <SystemKeyField title="Claude Analytics API key" view="/api/claude-analytics-key" change="/ui/api/claude-analytics-key" slot="usage-analytics-key" />
      {canAdmin && <TestRead />}
      <p className="text-xs text-muted-foreground" data-slot="usage-analytics-caveats">{KEY_TYPE} {CAVEATS}</p>
    </Panel>
  );
}

/** The test read: each endpoint's status and row count. Nothing is kept. */
function TestRead() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AnalyticsKeyTest | undefined>();
  const [failed, setFailed] = useState<string | undefined>();
  const run = async () => {
    setBusy(true);
    setFailed(undefined);
    try {
      setResult(await post<AnalyticsKeyTest>('/ui/api/claude-analytics-key', { action: 'test' }));
    } catch (e) {
      setResult(undefined);
      setFailed(saveError((e as Error).message));
    }
    setBusy(false);
  };
  return (
    <div className="space-y-1" data-slot="usage-analytics-test">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void run()}>Test read</Button>
      {result && (
        <ul className="grid gap-0.5 text-xs">
          {result.test.map((c) => (
            <li key={c.endpoint} className={c.ok ? 'text-muted-foreground' : 'text-warn'} data-test-endpoint={c.endpoint}>
              <code className="font-mono">{c.path}</code>: {c.status === undefined ? 'no answer' : `HTTP ${c.status}`}
              {c.ok ? `, ${c.rows ?? 0} ${c.rows === 1 ? 'row' : 'rows'}` : `: ${c.problem ?? 'failed'}`}
            </li>
          ))}
        </ul>
      )}
      {failed && <p className="text-xs text-destructive" data-slot="usage-analytics-test-failed">{failed}</p>}
    </div>
  );
}
