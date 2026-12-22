// Issue #3456 part 3, through the real daemon: an attached server that is stopped is failing in the API and on the health
// list, and a job that starts then does not get it and says why; with `fail-job` the setting is kept.
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeMcpServer } from '../support/fake-mcp-server.ts';
import { running, start, stopGitProxies } from '../support/git-proxy.ts';

afterEach(stopGitProxies);
type Health = { settings: unknown; checks: { server: string; state: string; why?: string; tools?: string[] }[] };

describe('the check of a shared MCP server (issue #3456)', () => {
  it('leaves a stopped server out of a new job, and lists it as red', async () => {
    const fake = await startFakeMcpServer();
    const t = await start();
    const token = await t.app.login();
    const post = async (path: string, body: unknown) => { const r = await t.app.ui(path, body, { token }); return { status: r.status, body: r.body as unknown }; };
    const registry = { servers: { echo: { type: 'http', url: fake.url, attach: true } }, repos: { 'octo/tools': ['echo'] }, orgs: {}, machines: {} };
    expect((await post('/ui/api/mcp-registry', registry)).status).toBe(200);
    expect(await post('/ui/api/mcp-registry/check', { server: 'echo' })).toMatchObject({ status: 200, body: { checks: [{ server: 'echo', state: 'reachable', tools: ['echo'] }] } });
    expect((await post('/ui/api/mcp-registry/check', { server: 'gone' })).status).toBe(404);
    await fake.close();
    const failing = (await post('/ui/api/mcp-registry/check', {})).body as Health;
    expect(failing.checks[0]).toMatchObject({ server: 'echo', state: 'failing', why: expect.stringContaining('ECONNREFUSED') });
    const read = async (path: string) => (await fetch(`${t.app.url}${path}`)).json() as Promise<unknown>;
    expect(((await read('/api/mcp-registry')) as { health: Health }).health.checks).toEqual(failing.checks);
    expect(await read('/api/red')).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ source: 'mcp-server', subsystem: 'echo' })]) });
    const job = await running(t);
    expect(job.env.HOPPER_MCP_ATTACH).toBeUndefined();
    expect(JSON.parse(job.env.HOPPER_MCP_LEFT_OUT!)).toEqual([{ server: 'echo', why: expect.stringContaining('its last check failed') }]);
    expect(await post('/ui/api/mcp-registry/health', { onFailing: 'fail-job' })).toMatchObject({ status: 200, body: { settings: { everyMinutes: 15, onFailing: 'fail-job' } } });
    expect((await post('/ui/api/mcp-registry/health', {})).status).toBe(400);
  }, 60_000);
});
