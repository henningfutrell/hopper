// The refresh of a shared index (issue #3456 part 4, src/domain/index-refresh.ts): what a save keeps, the command its box
// runs, when a commit is due, the commit the index is at, and what a job is told of the index.
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  changesRefresh, freshnessNote, INDEX_REFRESH_TRIES, indexedOf, indexRefreshFields, indexRefreshProblem, indexServersOf, refreshCommand, refreshDue, refreshSecrets, type IndexRefresh,
} from '../../src/domain/index-refresh.ts';
import type { McpRegistrySettings, McpServer } from '../../src/domain/mcp-registry.ts';
import type { ScheduledRun } from '../../src/domain/step-schedules.ts';

const GRAPH: McpServer = { type: 'stdio', command: 'spannercg', args: ['serve', '--mcp'], attach: true, env: { SPANNERCG_SPANNER_PROJECT: { value: 'p1' }, GOOGLE_APPLICATION_CREDENTIALS: { file: 'READER' } } };
const FIELDS = indexRefreshFields({ server: 'graph', repo: 'Acme/App', template: 'writer' }, undefined, GRAPH);
const run = (id: string, commit: string, outcome?: ScheduledRun['outcome']): ScheduledRun =>
  ({ id, schedule: 'refresh:graph:acme/app', due: commit, trigger: 'due', commit, box: 'b', startedAt: 't', ...(outcome ? { endedAt: `end ${id}`, outcome } : {}) });

describe('an index refresh (issue #3456)', () => {
  it('has SpannerCG\'s defaults, and never takes the reader\'s secret over', () => {
    expect(FIELDS).toEqual({ server: 'graph', repo: 'acme/app', on: true, template: 'writer', command: 'spannercg sync', scip: [], env: { SPANNERCG_SPANNER_PROJECT: { value: 'p1' } }, timeoutSeconds: 1800 });
    expect(indexRefreshProblem(FIELDS)).toBeUndefined();
    expect(indexRefreshFields({ server: 'graph', repo: 'acme/app', on: false }, FIELDS, GRAPH)).toEqual({ ...FIELDS, on: false });
    expect(indexRefreshProblem(indexRefreshFields({ server: 'x', repo: 'a/b', template: 't' }, undefined, { type: 'http', url: 'https://x' }))).toMatch(/^command:/);
  });

  it('refuses a path out of the checkout, a shared secret, a bad variable, repository or timeout', () => {
    for (const scip of [['../x'], ['/etc/x'], ['--force'], ['']]) expect(indexRefreshProblem({ ...FIELDS, scip })).toMatch(/^scip:/);
    expect(indexRefreshProblem({ ...FIELDS, env: { K: { file: 'shared/writer' } } })).toMatch(/shared secret/);
    expect(indexRefreshProblem({ ...FIELDS, env: { HOPPER_X: { value: '1' } } })).toBeDefined();
    expect(indexRefreshProblem({ ...FIELDS, repo: 'acme' })).toMatch(/^repo:/);
    expect(indexRefreshProblem({ ...FIELDS, timeoutSeconds: 0 })).toMatch(/^timeout:/);
    expect(indexRefreshProblem({ ...FIELDS, template: '' })).toMatch(/^template:/);
  });

  it('makes a command that sets each variable from its value, its file or its secret, as data', () => {
    const env = { PLAIN: { value: 'it\'s $HOME `x`' }, KEY: { file: 'WRITER' }, TOKEN: { secret: 'TOK' } };
    const command = refreshCommand({ command: 'printf "%s|" "$PLAIN" "$KEY" "$TOKEN"; echo', scip: ['a b.scip'], env });
    const out = execFileSync('sh', ['-c', command], { encoding: 'utf8', env: { PATH: process.env.PATH!, HOPPER_SECRETS_DIR: '/s', HOPPER_SECRET: 'echo' } });
    expect(out).toBe('it\'s $HOME `x`|/s/WRITER|get TOK|--scip a b.scip\n');
    expect(refreshSecrets(env)).toEqual(['TOK', 'WRITER']);
  });

  it('is due once for each commit, and again only after another commit or a stop', () => {
    expect(refreshDue('c1', [])).toBe('c1');
    expect(refreshDue('c1', [run('1', 'c1')])).toBeUndefined();
    expect(refreshDue('c1', [run('1', 'c1', 'succeeded')])).toBeUndefined();
    expect(refreshDue('c1', [run('1', 'c1', 'failed')])).toBeUndefined();
    expect(refreshDue('c2', [run('1', 'c1', 'failed')])).toBe('c2 after 1');
    // Forced back to an earlier commit: the index is at another one, so it runs again.
    expect(refreshDue('c1', [run('2', 'c2', 'succeeded'), run('1', 'c1', 'succeeded')])).toBe('c1 after 2');
    expect(refreshDue('c1', [run('1', 'c1', 'interrupted')])).toBe('c1 after 1');
    expect(refreshDue('c1', Array.from({ length: INDEX_REFRESH_TRIES }, (_, i) => run(String(i), 'c1', 'interrupted')))).toBeUndefined();
    expect(indexedOf([run('3', 'c3', 'failed'), run('2', 'c2', 'succeeded'), run('1', 'c1', 'succeeded')])).toEqual({ commit: 'c2', at: 'end 2' });
  });

  it('takes the grant back for what runs, not for on or the timeout', () => {
    expect(changesRefresh(FIELDS, { ...FIELDS, on: false, timeoutSeconds: 5 })).toBe(false);
    for (const change of [{ template: 'x' }, { command: 'x' }, { scip: ['x'] }, { env: {} }]) expect(changesRefresh(FIELDS, { ...FIELDS, ...change })).toBe(true);
  });

  it('tells a job which servers answer from an index, at which commit, and that its own changes are not there', () => {
    const docs: McpServer = { type: 'http', url: 'https://x', attach: true };
    const registry: McpRegistrySettings = { servers: { graph: GRAPH, docs, wiki: { ...docs }, off: { ...GRAPH, attach: false } }, all: ['graph', 'docs', 'wiki', 'off'], orgs: {}, repos: {}, machines: {} };
    const refreshes = [{ ...FIELDS, server: 'wiki' } as IndexRefresh];
    expect(indexServersOf(registry, refreshes, { repo: 'acme/app' }, false).sort()).toEqual(['graph', 'wiki']);
    expect(indexServersOf(registry, [], { repo: 'acme/app' }, true).sort()).toEqual(['graph', 'off']);
    const note = freshnessNote(['graph'], 'acme/app', () => ({ commit: 'abcdef0123456789', at: '2026-12-22T10:00:00.000Z' }));
    expect(note).toContain('[hopper shared index]');
    expect(note).toContain('graph has acme/app at commit abcdef012345, indexed 2026-12-22T10:00:00.000Z.');
    expect(note).toContain('your uncommitted changes');
    expect(freshnessNote(['graph'], undefined, () => undefined)).not.toContain('at commit');
    expect(freshnessNote([], 'acme/app', () => undefined)).toBe('');
  });
});
