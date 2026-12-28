// Issue #3477, end to end: an omp job on a machine without herdr fails once, up front, with its failure code on the job and
// on `job.failed`; and Plugins refuses to add omp there with 412 and the same code. PATH holds no herdr and ~ is throwaway.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const path = process.env.PATH ?? '';
const cleanups: (() => void | Promise<void>)[] = [];
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jh-herdr-required-'));
  mkdirSync(join(homedir(), 'omp-work'), { recursive: true });
  // The PATH as it is, but for herdr.
  for (const from of path.split(delimiter).reverse()) {
    let names: string[] = [];
    try { names = readdirSync(from); } catch { continue; }
    for (const n of names) {
      if (n === 'herdr') continue;
      rmSync(join(dir, n), { force: true });
      symlinkSync(join(from, n), join(dir, n));
    }
  }
  process.env.PATH = dir;
});
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });
afterAll(() => { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); });

async function boot(executors: { name: string; plugin: string }[]): Promise<TestApp> {
  const db = tempDbPath();
  const a = await startTestApp({
    dbPath: db.dbPath, seams: { levels: [] },
    plugins: { executors, machines: [{ name: 'local', plugin: 'local', options: { lanes: 1, workTree: '~/omp-work' } }] },
  });
  cleanups.push(async () => { await a.stop(); db.cleanup(); });
  return a;
}

describe('omp on a machine without herdr', () => {
  it('fails the job with 412 herdr-required, on the job and on its event', async () => {
    const a = await boot([{ name: 'test', plugin: 'test' }, { name: 'omp', plugin: 'omp' }]);
    const job = await a.pull({}, { executor: 'omp', prompt: 'Paint the shed', env: {} });
    const failed = await a.waitForStatus(job.id, 'failed');
    expect(failed.error).toMatch(/^herdr is required: omp does not run on local, /);
    expect(failed.failureCode).toEqual({ status: 412, code: 'herdr-required' });
    const events = a.user().store.events.recent(50, ['job.failed', 'job.finished'], job.id);
    expect(events.map((e) => [e.type, (e.data as { failureCode?: unknown }).failureCode])).toEqual([['job.failed', { status: 412, code: 'herdr-required' }]]);
  });

  it('adding omp in Plugins is refused with 412 and the code, and nothing is written', async () => {
    const a = await boot([{ name: 'test', plugin: 'test' }]);
    const before = (await a.api<{ config: { version: string } }>('GET', '/api/plugins')).body.config.version;
    const r = await a.ui('/ui/api/plugins', { action: 'add', role: 'executor', plugin: 'omp', name: 'omp', version: before }, { token: await a.login() });
    expect(r.status).toBe(412);
    expect(r.body).toMatchObject({ code: 'herdr-required', error: expect.stringMatching(/^herdr is required: omp does not run on local, /) });
    expect((await a.api<{ config: { version: string } }>('GET', '/api/plugins')).body.config.version).toBe(before);
  });
});
