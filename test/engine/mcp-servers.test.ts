// Issue #3456: what a job's agent was given of the attached registry servers is recorded on the job, once while it stays
// the same: a print-mode job says it at each turn.
import { describe, expect, it } from 'vitest';
import { recordMcpServers } from '../../src/engine/mcp-servers.ts';

describe('recordMcpServers', () => {
  it('records the servers given and left out, and again only when they change', () => {
    const events: { type: string; jobId?: string; data: unknown }[] = [];
    const store = { events: { recent: (n: number, types: string[], jobId: string) => events.filter((e) => types.includes(e.type) && e.jobId === jobId).reverse().slice(0, n), append: (e: never) => { events.push(e); } } };
    const c = { store } as never;
    recordMcpServers(c, 'j1', 'codex', ['fs'], [{ server: 'old', why: 'no SSE' }]);
    recordMcpServers(c, 'j1', 'codex', ['fs'], [{ server: 'old', why: 'no SSE' }]);
    expect(events).toEqual([{ type: 'job.mcp_servers_attached', jobId: 'j1', data: { harness: 'codex', given: ['fs'], leftOut: [{ server: 'old', why: 'no SSE' }] } }]);
    recordMcpServers(c, 'j1', 'codex', ['docs', 'fs'], []);
    recordMcpServers(c, 'j2', 'codex', ['fs'], []);
    expect(events).toHaveLength(3);
  });
});
