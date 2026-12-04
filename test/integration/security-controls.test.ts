// Issue #3176 part 1, through the real daemon and its HTTP server: the security controls, kept in the database and set
// through the UI session, each off when never set, read back with the controls that apply to a repository and a machine.
//
// Feature: every security control is configurable and off by default
//   Scenario: a fresh hopper answers every control off, and changes nothing
//   Scenario: an admin turns controls on for an org, a repository and a machine; the next read applies them, with no restart
//   Scenario: a control the hopper does not know, or a bad repository, is refused
import { afterEach, describe, expect, it } from 'vitest';
import type { EffectiveSecurityControls, SecurityControlsSettings } from '../../src/domain/security-controls.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

type View = { controls: SecurityControlsSettings; effective: EffectiveSecurityControls };
const read = async (a: TestApp, query = '') => (await a.api<View>('GET', `/api/security-controls${query}`)).body;

describe('the security controls (issue #3176 part 1)', () => {
  it('are all off on a fresh hopper', async () => {
    const a = await boot();
    const v = await read(a, '?repo=octo/tools&machine=local');
    expect(v.controls).toEqual({ all: {}, orgs: {}, repos: {}, machines: {} });
    for (const c of Object.values(v.effective)) expect(c).toEqual({ on: false, from: 'unset' });
    const job = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'octo/tools' });
    expect(job.spec.payload.prompt).toBe(JSON.stringify({ op: 'echo' }));
  });

  it('are set for an org, a repository and a machine, and apply at the next read', async () => {
    const a = await boot();
    const token = await a.login();
    const set = await a.ui<View>('/ui/api/security-controls', {
      all: {}, orgs: { Octo: { toolPinning: true } }, repos: { 'Octo/Tools': { fencing: true } }, machines: { local: { toolPinning: false } },
    }, { token });
    expect(set.status).toBe(200);
    expect(set.body.controls.repos).toEqual({ 'octo/tools': { fencing: true } });
    const there = await read(a, '?repo=octo/tools');
    expect(there.effective.fencing).toEqual({ on: true, from: 'repo' });
    expect(there.effective.toolPinning).toEqual({ on: true, from: 'org' });
    expect((await read(a, '?repo=octo/tools&machine=local')).effective.toolPinning).toEqual({ on: false, from: 'machine' });
    expect((await read(a, '?repo=other/site')).effective.fencing).toEqual({ on: false, from: 'unset' });
    const changes = await a.events('types=security_controls.changed');
    expect(changes.map((e) => e.data)).toEqual([expect.objectContaining({ orgs: 1, repos: 1, machines: 1, on: ['fencing', 'toolPinning'] })]);
  });

  it('refuses a control it does not know, and a repository that is not owner/name', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/security-controls', { all: { shieldsUp: true }, orgs: {}, repos: {}, machines: {} }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/security-controls', { all: {}, orgs: {}, repos: { tools: { fencing: true } }, machines: {} }, { token })).status).toBe(400);
    expect((await read(a)).controls).toEqual({ all: {}, orgs: {}, repos: {}, machines: {} });
  });
});
