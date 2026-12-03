// `hopper usage stats` and `hopper usage pull` (issue #3076): the calls the operator CLI makes, before any daemon, how each
// format prints the daemon's JSON, and `--follow`, which pulls again after the watermark it was answered.
import { describe, expect, it } from 'vitest';
import { performFollowing, type Call } from '../../src/cli-operator-call.ts';
import { usagePullCall, usageStatsCall } from '../../src/cli-operator-usage-pull.ts';
import { usageCall } from '../../src/cli-operator-usage.ts';
import type { UsagePullView, UsageStatsView } from '../../src/domain/usage-stats.ts';

const VIEW: UsageStatsView = { from: 'f', to: 't', grain: 'day', groupBy: ['model'], metrics: ['requests'], rows: [{ bucket: '2026-12-01T00:00:00Z', group: { model: 'm' }, requests: { calls: 2, turns: 1, jobs: 1 } }], next: '1' };
const pulled = (seq: number, more = false): UsagePullView => ({ events: [{ seq, jobId: 'j', session: 's', id: `r${seq}`, readAt: 'x', harness: 'claude-code', source: 'log', model: 'm', input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }], watermark: String(seq), more, followSeconds: 30 });

describe('hopper usage stats and pull (issue #3076)', () => {
  it('reads the stats with the range, grain, groups, metrics and filters it is given', () => {
    expect(usageCall(['stats', '--format', 'json'])).toEqual({ role: 'viewer', path: '/api/usage/stats' });
    expect(usageCall(['stats', '--range', 'month', '--grain', 'hour', '--group-by', 'harness,model', '--metrics', 'tokens,latency', '--project', 'shop', '--format', 'json', '--limit', '5', '--cursor', '5']))
      .toEqual({ role: 'viewer', path: '/api/usage/stats?range=month&grain=hour&groupBy=harness%2Cmodel&metrics=tokens%2Clatency&project=shop&limit=5&cursor=5' });
  });

  it('prints the stats as CSV, NDJSON or a table', () => {
    expect(usageStatsCall(['stats', '--format', 'csv']).pick!(VIEW)).toBe('bucket,model,calls,turns,jobs\n2026-12-01T00:00:00Z,m,2,1,1\n');
    expect(usageStatsCall(['stats', '--format', 'ndjson']).pick!(VIEW)).toBe(`${JSON.stringify(VIEW.rows[0])}\n`);
    expect(usageStatsCall(['stats', '--format', 'table']).pick!(VIEW)).toBe('bucket                model  calls  turns  jobs\n2026-12-01T00:00:00Z  m      2      1      1\nnext: --cursor 1\n');
  });

  it('pulls after a watermark, and with --follow again after the one it was answered', async () => {
    const call = usagePullCall(['pull', '--after', '7', '--harness', 'codex', '--format', 'ndjson', '--follow', '--interval', '2']);
    expect(call.path).toBe('/api/usage/pull?after=7&harness=codex');
    const answers = [pulled(8, true), pulled(9), pulled(10)], paths: string[] = [], waits: number[] = [], out: unknown[] = [];
    const code = await performFollowing(call, async (c: Call) => {
      paths.push(c.path);
      const a = answers.shift();
      if (!a) return 1;
      out.push(c.pick!(a));
      return 0;
    }, async (ms) => { waits.push(ms); });
    expect(code).toBe(1);
    expect(paths).toEqual(['/api/usage/pull?after=7&harness=codex', '/api/usage/pull?after=8&harness=codex', '/api/usage/pull?after=9&harness=codex', '/api/usage/pull?after=10&harness=codex']);
    // A full page pulls again at once.
    expect(waits).toEqual([0, 2000, 2000]);
    expect(String(out[0]).trimEnd().split('\n').at(-1)).toBe('{"watermark":"8","more":true}');
  });

  it('prints the CSV header once while it follows', () => {
    const call = usagePullCall(['pull', '--format', 'csv', '--follow']);
    const first = String(call.pick!(pulled(1)));
    const next = call.follow!.next();
    expect(first.split('\n')[0]!.startsWith('seq,at,readAt')).toBe(true);
    expect(String(next.pick!(pulled(2))).startsWith('2,')).toBe(true);
    // With no --interval, the pull's followSeconds (Settings → Usage pull, issue #3076 part 2).
    expect(call.follow!.wait()).toBe(30_000);
  });

  it('refuses a stray word, a bad format, or --interval without --follow', () => {
    expect(() => usageCall(['stats', 'more'])).toThrow(/usage: hopper usage stats/);
    expect(() => usageCall(['stats', '--format', 'xml'])).toThrow(/usage: hopper usage stats/);
    expect(() => usageCall(['pull', '--interval', '5'])).toThrow(/usage: hopper usage pull/);
    expect(() => usageCall(['pull', '--follow', '--interval', '0'])).toThrow(/usage: hopper usage pull/);
  });
});
