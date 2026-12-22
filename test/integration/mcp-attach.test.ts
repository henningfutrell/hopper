// Issue #3456, through the real daemon: with the `mcpRegistry` control off, a server marked `attach` for the job's repository
// is placed with the job, and an MCP client that starts from the job's config lists its tools and calls one. (Out of scope:
// test/users/mcp-registry-job-proxy.test.ts.)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeMcpServer } from '../support/fake-mcp-server.ts';
import { running, start, stopGitProxies } from '../support/git-proxy.ts';

afterEach(stopGitProxies);

describe('a server attached to jobs (issue #3456)', () => {
  it('is in the job\'s config, and callable from it', async () => {
    const fake = await startFakeMcpServer();
    try {
      const t = await start();
      const token = await t.app.login();
      const registry = { servers: { echo: { type: 'http', url: fake.url, attach: true } }, repos: { 'octo/tools': ['echo'] }, orgs: {}, machines: {} };
      expect((await t.app.ui('/ui/api/mcp-registry', registry, { token })).status).toBe(200);
      const job = await running(t);
      expect(job.env.HOPPER_MCP_CONFIG).toBeUndefined();
      const config = JSON.parse(readFileSync(join(t.root, job.env.HOPPER_MCP_ATTACH!), 'utf8')) as { mcpServers: { echo: { url: string } } };
      const client = new Client({ name: 'job', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpServers.echo.url)));
      expect((await client.listTools()).tools.map((x) => x.name)).toEqual(['echo']);
      await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
      expect(fake.calls).toEqual([{ name: 'echo', arguments: { text: 'hi' } }]);
      await client.close();
    } finally { await fake.close(); }
  }, 30_000);
});
