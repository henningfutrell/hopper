// The red items read from a part's state (issue #3341, src/red/state.ts): a source sync that failed and its failed GitHub
// writes, a plugin that did not load, an unhealthy lane, a component watcher, and the Failures page's open problems and
// hand-offs, each with a suggested fix. Each is red while its state says so, and gone when it does not.
import { describe, expect, it } from 'vitest';
import type { Handoff, Problem } from '../../src/domain/failures.ts';
import type { SourceStatus } from '../../src/domain/sources.ts';
import { failureItems, laneItems, mcpServerItems, pluginItems, sourceItems, watcherStateItems } from '../../src/red/state.ts';

const s = { criticalAt: 3 };
const now = '2026-12-09T12:00:00.000Z';

function source(over: Partial<SourceStatus>): SourceStatus {
  return { name: 'gh', kind: 'github', state: 'ok', itemsSeen: 0, jobsCreated: 0, activeJobs: 0, detail: {}, ...over };
}

describe('source items (intake and source refresh)', () => {
  it('is red while the last sync failed, and gone when the next sync works', () => {
    const [item] = sourceItems([source({ state: 'error', lastError: 'GitHub answered 401', lastSyncAt: '2026-12-09T11:59:00.000Z' })], s, now);
    expect(item).toMatchObject({ source: 'source-sync', subsystem: 'gh', cause: 'GitHub answered 401', lastSeen: '2026-12-09T11:59:00.000Z', fix: { setting: '#sources' } });
    expect(sourceItems([source({ state: 'ok' })], s, now)).toEqual([]);
  });

  it('groups the failed GitHub writes of one act and error into one item with a count', () => {
    const row = { repo: 'o/r', act: 'approve', error: 'GitHub answered 403 on issue 12', attempts: 5 };
    const items = sourceItems([source({ detail: { outboxFailed: [{ ...row, key: 'o/r#12' }, { ...row, key: 'o/r#13', error: 'GitHub answered 403 on issue 13' }, { ...row, act: 'assign', key: 'o/r#14' }] } })], s, now);
    expect(items.map((i) => [i.source, i.count, i.what])).toEqual([['outbox', 2, 'GitHub writes of intake failed (approve)'], ['outbox', 1, 'GitHub writes of intake failed (assign)']]);
    expect(items[0]!.fix).toMatchObject({ setting: '#intake' });
  });
});

describe('lane items (executors and lanes)', () => {
  it('makes an unhealthy lane critical, with its start error and the count of failed starts', () => {
    const [item] = laneItems([{ laneId: 'm-1/lane-2', failures: 3, error: 'claude: not signed in', since: '2026-12-09T11:00:00.000Z', until: '2026-12-09T12:30:00.000Z' }], s, now);
    expect(item).toMatchObject({ source: 'lane', subsystem: 'm-1/lane-2', severity: 'critical', count: 3, firstSeen: '2026-12-09T11:00:00.000Z', lastSeen: now, fix: { setting: '#machines' } });
    expect(item!.cause).toMatch(/claude: not signed in/);
  });
});

describe('plugin and component watcher items', () => {
  it('names the plugin that did not load and the watcher that cannot check or drifted', () => {
    expect(pluginItems([{ path: '/plugins/x.ts', error: 'SyntaxError' }], s, now)[0]).toMatchObject({ subsystem: 'plugin:/plugins/x.ts', severity: 'critical', cause: 'SyntaxError', fix: { setting: '#plugins' } });
    const items = watcherStateItems([{
      name: 'ledger-github', component: 'ledger', truth: 'GitHub', intervalSeconds: 600, error: 'GitHub answered 502',
      drifts: [{ kind: 'state', items: 4, list: [], since: '2026-12-09T10:00:00.000Z', issue: { number: 7, url: 'https://github.com/o/r/issues/7' } }, { kind: 'none', items: 0, list: [], since: now }],
    }], s, now);
    expect(items.map((i) => [i.what, i.count, i.severity])).toEqual([['The component watcher ledger-github cannot check', 1, 'warning'], ['ledger drifted from GitHub (state)', 4, 'critical']]);
    expect(items[1]!.related).toEqual({ url: 'https://github.com/o/r/issues/7' });
  });

  it('rates a cleanup drift by the age of its oldest job, not its count, and names the command that clears it (issue #3418)', () => {
    const item = (key: string, since: string) => ({ key, says: '1 thing not removed', truth: 'job ended', since });
    const watcher = (list: ReturnType<typeof item>[]) => [{
      name: 'cleanup-jobs', component: 'the resource ledger', truth: 'the job records', intervalSeconds: 300,
      drifts: [{ kind: 'cleanup_cause_unknown', items: list.length, list, since: now }],
    }];
    const hourAgo = '2026-12-09T11:00:00.000Z';
    const [young] = watcherStateItems(watcher([item('a', hourAgo), item('b', hourAgo), item('c', hourAgo), item('d', hourAgo)]), s, now);
    expect(young).toMatchObject({ severity: 'warning', count: 4, fix: { command: 'hopper job cleaned-up <job id>' } });
    const [old] = watcherStateItems(watcher([item('a', '2026-11-09T12:00:00.000Z')]), s, now);
    expect(old!.severity).toBe('critical');
  });
});

describe('job failure items', () => {
  it('links each open problem and hand-off to its Failures card, and leaves out the closed ones', () => {
    const problem = { id: 'p-1', signature: 'sig', title: 'Disk full on m-1', decision: 'hold', scope: {}, status: 'open', openedAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T11:00:00.000Z', general: false, jobIds: ['j-1', 'j-2'] } as unknown as Problem;
    const handoff = { id: 'h-1', jobId: 'j-9', status: 'open', reason: 'decided', openedAt: '2026-12-09T09:00:00.000Z', summary: 'The tests fail on main', reasons: [], error: 'x' } as unknown as Handoff;
    const items = failureItems([problem, { ...problem, id: 'p-2', status: 'resolved' }], [handoff, { ...handoff, id: 'h-2', status: 'closed' }], s);
    expect(items.map((i) => [i.source, i.count, i.severity, i.related.jobId, i.fix.setting, i.fix.command])).toEqual([
      ['job-failure', 2, 'critical', 'j-2', '#failures', 'hopper problem list'],
      ['job-failure', 1, 'warning', 'j-9', '#failures', 'hopper handoff list'],
    ]);
  });
});

it('a failing shared MCP server is one item for each machine it fails on (issue #3456)', () => {
  const c = { server: 'graph', state: 'failing' as const, why: 'no command', at: now, since: '2026-12-09T11:00:00.000Z' };
  expect(mcpServerItems([{ ...c, machine: 'a' }, { ...c, machine: 'b' }], s)).toEqual([
    expect.objectContaining({ source: 'mcp-server', subsystem: 'graph', severity: 'warning', what: 'The shared MCP server graph fails its check on a', firstSeen: c.since, lastSeen: now, cause: 'no command', fix: expect.objectContaining({ command: 'hopper mcp check graph' }) }),
    expect.objectContaining({ what: 'The shared MCP server graph fails its check on b' }),
  ]);
  expect(mcpServerItems([], s)).toEqual([]);
});
