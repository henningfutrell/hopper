// hopper-gh takes a flag's value the ways gh does (issue #3556): `--repo OWNER/NAME`, `-R OWNER/NAME`, `-ROWNER/NAME`,
// `--repo=OWNER/NAME`, and one word `--repo OWNER/NAME` (a variable quoted whole). The repository is still the hopper's
// to allow: the stand-in hopper here answers with the real request parse and policy, as the route does, so a repository
// outside the job's is refused whatever form named it. The real script (sh and curl) runs against it on loopback.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkRequest, PROXY_SCRIPT, proxyRequest } from '../../src/github-proxy/index.ts';

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => { s.closeAllConnections(); s.close(r); });
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB_REPOS = ['octo/tools'];

/** A stand-in hopper: keeps each request's form, and answers it as the route does, by the real parse and policy. */
async function hopper(): Promise<{ url: string; forms: Record<string, string>[] }> {
  const forms: Record<string, string>[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c.toString(); });
    req.on('end', () => {
      const form = Object.fromEntries(new URLSearchParams(raw));
      forms.push(form);
      const parsed = proxyRequest.safeParse(form);
      const verdict = parsed.success ? checkRequest(parsed.data, { jobId: 'j', repo: 'octo/tools' }, JOB_REPOS) : { ok: false as const, reason: 'not a request the hopper takes' };
      res.writeHead(verdict.ok ? 200 : 403, { 'content-type': 'application/json' });
      res.end(JSON.stringify(verdict.ok ? { ok: true } : { error: `refused: ${verdict.reason}` }));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, forms };
}

function run(args: readonly string[], url: string): Promise<{ code: number; out: string; err: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'job-gh-flags-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'token'), 'job-token\n', { mode: 0o600 });
  writeFileSync(join(dir, 'gh'), PROXY_SCRIPT, { mode: 0o700 });
  return new Promise((resolve) => {
    execFile('sh', [join(dir, 'gh'), ...args], {
      cwd: dir, env: { PATH: process.env.PATH, HOPPER_URL: url, HOPPER_TOKEN_FILE: join(dir, 'token'), TMPDIR: dir } as NodeJS.ProcessEnv,
    }, (err, out, stderr) => resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out, err: stderr }));
  });
}

describe('hopper-gh takes --repo and -R as gh does (issue #3556)', () => {
  const FORMS = [
    ['--repo', 'octo/tools'], ['-R', 'octo/tools'], ['-Rocto/tools'], ['--repo=octo/tools'], ['-R=octo/tools'], ['--repo octo/tools'],
  ];

  for (const form of FORMS) {
    it(`issue view 7 ${form.join(' ')}: asks for octo/tools`, async () => {
      const h = await hopper();
      expect(await run(['issue', 'view', '7', ...form], h.url)).toMatchObject({ code: 0 });
      expect(h.forms).toEqual([{ op: 'issue.view', repo: 'octo/tools', number: '7' }]);
    });
  }

  it('takes the other flags so too, a value that holds = or spaces whole', async () => {
    const h = await hopper();
    expect((await run(['issue', 'comment', '7', '-R', 'octo/tools', '--body=a = b, and c'], h.url)).code).toBe(0);
    expect((await run(['issue', 'create', '--repo=octo/tools', '--title Fix the parser', '--body', 'b', '--key', 'key-3556'], h.url)).code).toBe(0);
    expect(h.forms[0]).toMatchObject({ op: 'issue.comment', repo: 'octo/tools', number: '7', body: 'a = b, and c' });
    expect(h.forms[1]).toEqual({ op: 'issue.create', repo: 'octo/tools', title: 'Fix the parser', body: 'b', key: 'key-3556' });
  });

  for (const form of [['--repo', 'else/where'], ['-R', 'else/where'], ['--repo=else/where']]) {
    it(`issue comment ${form.join(' ')}: a repository outside the job's is refused, and says why`, async () => {
      const h = await hopper();
      const r = await run(['issue', 'comment', '7', ...form, '--body', 'b'], h.url);
      expect(r.code).toBe(1);
      expect(h.forms[0]).toMatchObject({ repo: 'else/where' });
      expect(r.out + r.err).toContain('refused: else/where is not one of the repositories the hopper works on');
    });
  }

  it('an argument it does not know names the forms it takes, and nothing is sent', async () => {
    const h = await hopper();
    const r = await run(['issue', 'view', '7', '--repository', 'octo/tools'], h.url);
    expect(r.code).toBe(2);
    expect(r.err).toContain('hopper-gh: unknown argument --repository');
    expect(r.err).toContain('--repo OWNER/NAME or -R OWNER/NAME');
    expect(h.forms).toEqual([]);
  });
});
