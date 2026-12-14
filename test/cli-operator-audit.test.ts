// `hopper audit` (issue #3322, src/cli-operator-audit.ts): `calls` is GET /api/agent-calls with each filter as its query
// parameter (`--search` as `q`), `show <id>` is GET /api/agent-calls/:id; `reads` (issue #3323) is GET /api/audit-reads with
// its filters; a bad line is the usage.
import { describe, expect, it } from 'vitest';
import { auditCall } from '../src/cli-operator-audit.ts';

describe('hopper audit (issue #3322)', () => {
  it('calls lists the records with its filters; show reads one record', () => {
    expect(auditCall(['calls'])).toEqual({ role: 'admin', path: '/api/agent-calls' });
    expect(auditCall(['calls', '--caller', 'questions', '--class', 'supporting', '--repo', 'o/r', '--issue', 'o/r#7', '--search', 'base branch', '--limit', '20', '--cursor', 'c'])).toEqual({
      role: 'admin', path: '/api/agent-calls?caller=questions&class=supporting&repo=o%2Fr&issue=o%2Fr%237&q=base+branch&cursor=c&limit=20',
    });
    expect(auditCall(['calls', '--job', 'j-1', '--callee', 'opus', '--outcome', 'error', '--project', 'p', '--since', '2026-12-01', '--until', '2026-12-02']).path)
      .toBe('/api/agent-calls?callee=opus&project=p&job=j-1&outcome=error&since=2026-12-01&until=2026-12-02');
    expect(auditCall(['show', 'call-1'])).toEqual({ role: 'admin', path: '/api/agent-calls/call-1' });
  });

  it('reads lists the audit read log with its filters (issue #3323)', () => {
    expect(auditCall(['reads'])).toEqual({ role: 'admin', path: '/api/audit-reads' });
    expect(auditCall(['reads', '--reader', 'ada', '--record', 'call-1', '--job', 'j-1', '--kind', 'call', '--since', '2026-12-01', '--until', '2026-12-02', '--limit', '5', '--cursor', 'c']).path)
      .toBe('/api/audit-reads?reader=ada&record=call-1&job=j-1&kind=call&since=2026-12-01&until=2026-12-02&cursor=c&limit=5');
  });

  it.each([[[]], [['list']], [['calls', 'x']], [['show']], [['show', 'a', 'b']], [['show', 'a', '--job', 'j']], [['calls', '--nope', 'x']], [['reads', 'x']], [['reads', '--search', 'x']], [['calls', '--reader', 'x']]])('%j is the usage', (args) => {
    expect(() => auditCall(args)).toThrow(/^usage: hopper audit/);
  });
});
