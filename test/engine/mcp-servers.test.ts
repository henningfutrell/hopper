// Issue #3456: what a job's agent was given of the attached registry servers is recorded on the job, once while it stays
// the same: a print-mode job says it at each turn.
import { describe, expect, it } from 'vitest';
import { givenMcpServers, recordMcpServers, recordMcpTools, TOOLS_KEPT } from '../../src/engine/mcp-servers.ts';

type Event = { type: string; jobId?: string; data: unknown };
function engine() {
  const events: Event[] = [];
  const store = { events: { recent: (n: number, types: string[], jobId: string) => events.filter((e) => types.includes(e.type) && e.jobId === jobId).reverse().slice(0, n), append: (e: Event) => { events.push(e); } } };
  return { events, c: { store } as never };
}

describe('recordMcpServers', () => {
  it('records the servers given and left out, and again only when they change', () => {
    const { events, c } = engine();
    recordMcpServers(c, 'j1', 'codex', ['fs'], [{ server: 'old', why: 'no SSE' }]);
    recordMcpServers(c, 'j1', 'codex', ['fs'], [{ server: 'old', why: 'no SSE' }]);
    expect(events).toEqual([{ type: 'job.mcp_servers_attached', jobId: 'j1', data: { harness: 'codex', given: ['fs'], leftOut: [{ server: 'old', why: 'no SSE' }] } }]);
    recordMcpServers(c, 'j1', 'codex', ['docs', 'fs'], []);
    recordMcpServers(c, 'j2', 'codex', ['fs'], []);
    expect(events).toHaveLength(3);
  });

  it('says when they are the agent\'s only servers: a control is on (part 5)', () => {
    const { events, c } = engine();
    recordMcpServers(c, 'j1', 'claude-code', ['fs'], []);
    recordMcpServers(c, 'j1', 'claude-code', ['fs'], [], true);
    recordMcpServers(c, 'j1', 'claude-code', ['fs'], [], true);
    expect(events.map((e) => e.data)).toEqual([{ harness: 'claude-code', given: ['fs'], leftOut: [] }, { harness: 'claude-code', given: ['fs'], leftOut: [], only: true }]);
  });
});

describe('recordMcpTools (part 5)', () => {
  it('records each tool once for a job, the new ones of a read together', () => {
    const { events, c } = engine();
    recordMcpTools(c, 'j1', []);
    recordMcpTools(c, 'j1', [{ server: 'graph', tool: 'explore' }]);
    recordMcpTools(c, 'j1', [{ server: 'graph', tool: 'explore' }, { server: 'graph', tool: 'search' }]);
    recordMcpTools(c, 'j1', [{ server: 'graph', tool: 'search' }]);
    recordMcpTools(c, 'j2', [{ server: 'graph', tool: 'explore' }]);
    expect(events).toEqual([
      { type: 'job.mcp_tools_called', jobId: 'j1', data: { tools: [{ server: 'graph', tool: 'explore' }] } },
      { type: 'job.mcp_tools_called', jobId: 'j1', data: { tools: [{ server: 'graph', tool: 'search' }] } },
      { type: 'job.mcp_tools_called', jobId: 'j2', data: { tools: [{ server: 'graph', tool: 'explore' }] } },
    ]);
  });

  it('keeps a bounded number of tools for a job', () => {
    const { events, c } = engine();
    recordMcpTools(c, 'j1', Array.from({ length: TOOLS_KEPT + 20 }, (_, i) => ({ server: 'graph', tool: `t${i}` })));
    recordMcpTools(c, 'j1', [{ server: 'graph', tool: 'late' }]);
    expect(events.map((e) => (e.data as { tools: unknown[] }).tools.length)).toEqual([TOOLS_KEPT]);
  });

  it('knows every server the job was given', () => {
    const { c } = engine();
    expect(givenMcpServers(c, 'j1')).toEqual([]);
    recordMcpServers(c, 'j1', 'claude-code', ['fs'], []);
    recordMcpServers(c, 'j1', 'claude-code', ['graph'], []);
    expect(givenMcpServers(c, 'j1').sort()).toEqual(['fs', 'graph']);
  });
});
