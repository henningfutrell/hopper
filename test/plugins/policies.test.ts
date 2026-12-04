// Issue #3176 part 19: the policy role on the one plugin model (design.md "The policy hook"). None by default; an instance
// added through the plugins edit decides at once, with no restart. A decision fails closed: no policy that decides the point,
// one that cannot run, a throw, an answer out of bounds or no answer in time forbids the act. The first forbid wins.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mcpCallContext, policyDecisionProblem, type Policy, type PolicyRequest } from '../../src/domain/plugin-policies.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { createPluginHost, type PluginHost } from '../../src/plugins/index.ts';
import { PLUGINS } from '../../src/plugins/plugins-config.ts';
import { decideThrough } from '../../src/plugins/policy-slot.ts';
import type { PluginDefinition } from '../../src/plugins/sdk.ts';
import type { Built } from '../../src/plugins/source-slots.ts';
import { useTempConfig } from '../support/config.ts';
import { fakeKit, fixedClock, useTempDirs } from './support.ts';

const temp = useTempDirs();
const records = useTempConfig();
let host: PluginHost | undefined;
afterEach(() => { host?.stop(); host = undefined; });

/** A policy that forbids the actions it names. */
const actionPolicy: PluginDefinition<'policy'> = {
  id: 'action-policy', role: 'policy', describe: 'forbids the actions it names',
  options: (z) => z.object({ actions: z.array(z.string()).default(['park']) }),
  async detect() { return { status: 'available' }; },
  create(ctx, o: { actions: string[] }) {
    return { name: ctx.instanceName, async decide(req) { return o.actions.includes(req.action) ? { decision: 'forbid', reason: 'listed' } : { decision: 'permit' }; } };
  },
};
const brokenPolicy: PluginDefinition<'policy'> = { ...actionPolicy, id: 'broken-policy', options: undefined, create() { throw new Error('no engine'); } };

function start(file?: object) {
  const dir = temp();
  const config = records();
  if (file !== undefined) config.set(PLUGINS, file);
  host = createPluginHost({
    pluginDir: join(dir, 'plugins'), config, dataDir: dir, clock: fixedClock, logger: { info() {}, warn() {} }, kit: fakeKit(),
    builtins: [...BUILTIN_PLUGINS, actionPolicy, brokenPolicy], defaultExecutors: [{ name: 'test', plugin: 'test' }], intervalMs: 30,
  });
  return host;
}

const job = (id: string) => ({ type: 'Job' as const, id, trustLevel: 'approved' as const, repo: 'acme/app' });
const ask = (action: string, point: PolicyRequest['point'] = 'a2a'): PolicyRequest => ({ point, principal: job('job-1'), action, resource: job('job-2'), context: {} });

describe('the policy role (issue #3176 part 19)', () => {
  it('is a role with none by default: with none configured, every act is forbidden', async () => {
    const h = start();
    await h.start();
    expect(h.report().roles).toContain('policy');
    expect(h.report().policies).toEqual({ instances: [] });
    expect(await h.decidePolicy(ask('session_send'))).toEqual({ permit: false, reason: expect.stringMatching(/^no policy plugin decides the point a2a/) });
  });

  it('an instance added through the plugins edit decides at once; one that cannot run forbids everything', async () => {
    const h = start({ version: 1, policies: [{ name: 'broken', plugin: 'broken-policy' }] });
    await h.start();
    expect(h.report().policies.instances).toEqual([expect.objectContaining({ active: null, reason: expect.stringContaining('no engine') })]);
    expect(await h.decidePolicy(ask('session_send'))).toMatchObject({ permit: false, policy: 'broken', reason: expect.stringMatching(/^policy broken cannot run: .*no engine/) });

    expect((await h.edit({ action: 'remove', role: 'policy', name: 'broken', version: h.report().config.version })).ok).toBe(true);
    expect((await h.edit({ action: 'add', role: 'policy', plugin: 'action-policy', name: 'rules', version: h.report().config.version })).ok).toBe(true);
    expect(await h.decidePolicy(ask('session_send'))).toEqual({ permit: true });
    expect(await h.decidePolicy(ask('park'))).toEqual({ permit: false, policy: 'rules', reason: 'policy rules forbids it: listed' });
  });
});

describe('a decision through the policies', () => {
  const built = (name: string, decide: Policy['decide'], points?: Policy['points']): Built<Policy> => ({
    spec: { name, plugin: 'p' }, detection: { status: 'available' }, plugin: 'p', instance: { name, decide, ...(points ? { points } : {}) },
  });
  const permit: Policy['decide'] = async () => ({ decision: 'permit' });

  it('asks each in order; the first forbid wins; all permit is a permit', async () => {
    const asked: string[] = [];
    const a = built('a', async () => { asked.push('a'); return { decision: 'permit' }; });
    const b = built('b', async () => { asked.push('b'); return { decision: 'forbid' }; });
    const c = built('c', async () => { asked.push('c'); return { decision: 'forbid' }; });
    expect(await decideThrough([a, b, c], ask('park'))).toEqual({ permit: false, policy: 'b', reason: 'policy b forbids it' });
    expect(asked).toEqual(['a', 'b']);
    expect(await decideThrough([a, built('d', permit)], ask('park'))).toEqual({ permit: true });
  });

  it('skips a policy of other points; none that decides the point forbids', async () => {
    const other = built('other', async () => { throw new Error('asked'); }, ['mcp-relay']);
    expect(await decideThrough([other], ask('park'))).toMatchObject({ permit: false, reason: expect.stringMatching(/no policy plugin decides the point a2a/) });
    expect(await decideThrough([other, built('ok', permit, ['a2a'])], ask('park'))).toEqual({ permit: true });
  });

  it('fails closed: a throw, an answer out of bounds, or no answer in time', async () => {
    expect(await decideThrough([built('t', async () => { throw new Error('down'); })], ask('park'))).toMatchObject({ permit: false, reason: 'policy t could not decide: down' });
    expect(await decideThrough([built('b', async () => ({ decision: 'allow' }) as never)], ask('park'))).toMatchObject({ permit: false, reason: expect.stringMatching(/^policy b answered no policy decision/) });
    expect(await decideThrough([built('h', () => new Promise(() => {}))], ask('park'), 20)).toMatchObject({ permit: false, reason: 'policy h could not decide: it did not answer in 0 s' });
  });
});

describe('the policy request and decision (pure)', () => {
  it('a decision in bounds', () => {
    expect(policyDecisionProblem({ decision: 'permit' })).toBeUndefined();
    expect(policyDecisionProblem({ decision: 'forbid', reason: 'r' })).toBeUndefined();
    expect(policyDecisionProblem(null)).toBe('no policy decision');
    expect(policyDecisionProblem({ decision: 'forbid', reason: 'x'.repeat(201) })).toMatch(/^no policy decision: reason/);
    expect(policyDecisionProblem({ decision: 'permit', extra: 1 })).toMatch(/^no policy decision/);
  });

  it('the context of an MCP message: its method, the tool of a call, a batch', () => {
    const b = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
    expect(mcpCallContext('POST', b({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_file' } }))).toEqual({ httpMethod: 'POST', method: 'tools/call', tool: 'read_file' });
    expect(mcpCallContext('POST', b({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { name: 'x' } }))).toEqual({ httpMethod: 'POST', method: 'initialize' });
    expect(mcpCallContext('POST', b([{ method: 'tools/call' }]))).toEqual({ httpMethod: 'POST', method: 'batch' });
    expect(mcpCallContext('POST', new TextEncoder().encode('not json'))).toEqual({ httpMethod: 'POST' });
    expect(mcpCallContext('GET', undefined)).toEqual({ httpMethod: 'GET' });
  });
});
