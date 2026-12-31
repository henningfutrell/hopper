import { hopperSshAuth } from '../../src/executors/ssh.ts';
import { chmodSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PluginDefinition } from '../../src/plugins/sdk.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { loadCustomPlugins } from '../../src/plugins/loader.ts';
import { compatibilityOf, OLDEST_PLUGIN_CONTRACT, PLUGIN_CONTRACT } from '../../src/domain/plugins.ts';
import { ALWAYS_PROCEED_DIR, fixedClock, useTempDirs, writePlugin } from './support.ts';

const temp = useTempDirs();
const BUILTIN_IDS = new Set(BUILTIN_PLUGINS.map((p) => p.id));

const routerJs = (id: string) => `export default {
  id: '${id}', role: 'router', describe: 'js plugin',
  async detect() { return { status: 'available' }; },
  create() { return { name: '${id}', async advise() { return { action: 'proceed_full', reason: 'js', details: {}, source: '${id}', at: 'x' }; } }; },
};
`;

describe('built-in plugins', () => {
  it('are the routers gate-router and pass-through, the escalation levels claude-cli and anthropic-api, the executors herdr-claude, herdr-omp, cursor-agent, codex, opencode, omp, claude, command, kubernetes and test, the job sources github-account, gitlab-account, signed-webhook, mcp-signals and ui-audit, the machine sources local, ssh, docker, client and kubernetes-cluster, the usage sources claude-plan, claude-analytics and command-usage, the notifier grokbot-routine, the vault backends hashicorp-vault, 1password and bitwarden, the memory backend database, the browser drivers playwright, puppeteer and selenium, the taxonomy default-taxonomy, the advisor designer, the UI checks accessibility, broken-link, console-error, dead-end, failed-request, layout, needs-role, never-enabled and slow-state, the Signal formats cloudwatch, dynatrace, hopper, pagerduty, sentry, slack, teams, transcript and zoom, the change classifier change-kinds', () => {
    expect(BUILTIN_PLUGINS.map((p) => [p.id, p.role]).sort()).toEqual([
      ['1password', 'vault-backend'], ['accessibility', 'ui-check'], ['anthropic-api', 'escalation-level'], ['bitwarden', 'vault-backend'], ['broken-link', 'ui-check'], ['change-kinds', 'change-classifier'], ['claude', 'executor'],
      ['claude-analytics', 'usage-source'], ['claude-cli', 'escalation-level'], ['claude-plan', 'usage-source'], ['client', 'machine-source'], ['cloudwatch', 'signal-format'], ['codex', 'executor'],
      ['command', 'executor'], ['command-usage', 'usage-source'], ['console-error', 'ui-check'], ['container', 'machine-source'], ['cursor-agent', 'executor'], ['database', 'memory-backend'],
      ['dead-end', 'ui-check'], ['default-taxonomy', 'taxonomy'], ['designer', 'advisor'], ['dynatrace', 'signal-format'], ['failed-request', 'ui-check'], ['gate-router', 'router'],
      ['github-account', 'job-source'], ['gitlab-account', 'job-source'], ['grokbot-routine', 'notifier'], ['hashicorp-vault', 'vault-backend'], ['herdr-claude', 'executor'], ['herdr-omp', 'executor'], ['hopper', 'signal-format'],
      ['http', 'memory-backend'], ['kubernetes', 'executor'], ['kubernetes-cluster', 'machine-source'], ['layout', 'ui-check'], ['local', 'machine-source'], ['mcp-signals', 'job-source'],
      ['needs-role', 'ui-check'], ['never-enabled', 'ui-check'], ['newest-first', 'queue-sorter'], ['oldest-first', 'queue-sorter'], ['omp', 'executor'], ['opencode', 'executor'],
      ['pagerduty', 'signal-format'], ['pass-through', 'router'], ['playwright', 'browser-driver'], ['priority', 'queue-sorter'], ['puppeteer', 'browser-driver'], ['selenium', 'browser-driver'],
      ['sentry', 'signal-format'], ['signed-webhook', 'job-source'], ['slack', 'signal-format'], ['slow-state', 'ui-check'], ['ssh', 'machine-source'], ['teams', 'signal-format'],
      ['test', 'executor'], ['transcript', 'signal-format'], ['ui-audit', 'job-source'], ['zoom', 'signal-format'],
    ]);
  });
});

describe('harness adapters (issue #3019 part 7)', () => {
  it('each built-in executor that runs a harness declares the adapter that reads it; the others declare none', () => {
    const declared = Object.fromEntries(BUILTIN_PLUGINS.filter((p) => p.harness).map((p) => [p.id, p.harness]));
    expect(declared).toEqual({
      'herdr-claude': { harness: 'claude-code', sources: ['log'] }, 'herdr-omp': { harness: 'omp', sources: ['log'] }, claude: { harness: 'claude-code', sources: ['print'] },
      codex: { harness: 'codex', sources: ['print'] }, opencode: { harness: 'opencode', sources: ['print'] }, omp: { harness: 'omp', sources: ['print'] },
      'cursor-agent': { harness: 'cursor-agent', sources: ['print'] },
    });
  });

  const executorJs = (harness: string) => `export default {
  id: 'my-agent', role: 'executor', describe: 'an agent CLI', harness: ${harness},
  async detect() { return { status: 'available' }; },
  create() { return { name: 'my-agent', idempotent: true, validate: () => null, run: async () => ({ kind: 'finished', result: {} }) }; },
};
`;

  it('loads a custom executor that declares its harness adapter', async () => {
    const dir = temp();
    writePlugin(dir, 'my-agent', executorJs("{ harness: 'my-agent', sources: ['print'] }"), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.errors).toEqual([]);
    expect(r.plugins[0]!.definition.harness).toEqual({ harness: 'my-agent', sources: ['print'] });
  });

  it.each([
    ['a name that is no harness name', "{ harness: 'My Agent', sources: ['print'] }", /harness/],
    ['the receiver as a source', "{ harness: 'my-agent', sources: ['otel'] }", /sources/],
  ])('refuses a custom executor whose adapter has %s', async (_n, harness, why) => {
    const dir = temp();
    writePlugin(dir, 'my-agent', executorJs(harness), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.plugins).toEqual([]);
    expect(r.errors).toEqual([{ path: join(dir, 'my-agent', 'index.js'), error: expect.stringMatching(why) }]);
  });

  it('refuses a harness adapter on a plugin that is no executor', async () => {
    const dir = temp();
    writePlugin(dir, 'r', routerJs('r').replace("describe: 'js plugin',", "describe: 'js plugin', harness: { harness: 'r', sources: ['print'] },"), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.plugins).toEqual([]);
    expect(r.errors[0]!.error).toMatch(/harness.*executor/);
  });
});

describe('custom plugin loader', () => {
  it('loads a .ts plugin written against hopper/plugin, and a .js one', async () => {
    const dir = temp();
    cpSync(ALWAYS_PROCEED_DIR, join(dir, 'always-proceed'), { recursive: true });
    writePlugin(dir, 'js-router', routerJs('js-router'), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.errors).toEqual([]);
    expect(r.plugins.map((p) => [p.definition.id, p.path]).sort()).toEqual([
      ['always-proceed', join(dir, 'always-proceed', 'index.ts')],
      ['js-router', join(dir, 'js-router', 'index.js')],
    ]);
    const def = r.plugins.find((p) => p.definition.id === 'always-proceed')!.definition as PluginDefinition<'router'>;
    const router = await def.create({ clock: fixedClock, logger: { info() {}, warn() {} }, dataDir: dir, userEnv: {}, sshAuth: () => hopperSshAuth({ env: () => undefined, dataDir: dir }), agentCall: async () => ({ error: 'no model call in this test' }), recordCall: async <T,>(_a: unknown, run: (s: AbortSignal) => Promise<{ value: T }>) => (await run(new AbortController().signal)).value, secretName: (n: string) => n, scratchDir: dir, instanceName: 'r', env: () => undefined }, { note: 'hi' });
    expect(await router.advise({} as never)).toMatchObject({ action: 'proceed_full', reason: 'hi', source: 'always-proceed' });
  });

  it('an absent plugin dir is no plugins and no error', async () => {
    expect(await loadCustomPlugins([join(temp(), 'nope')], BUILTIN_IDS)).toEqual({ plugins: [], errors: [], warnings: [] });
  });

  it('refuses a custom id that collides with a built-in', async () => {
    const dir = temp();
    writePlugin(dir, 'mine', routerJs('pass-through'), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.plugins).toEqual([]);
    expect(r.errors).toEqual([{ path: join(dir, 'mine', 'index.js'), error: expect.stringMatching(/pass-through.*built-in/) }]);
  });

  it('refuses a second custom plugin with the same id', async () => {
    const dir = temp();
    writePlugin(dir, 'a', routerJs('twin'), 'index.js');
    writePlugin(dir, 'b', routerJs('twin'), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.plugins.map((p) => p.definition.id)).toEqual(['twin']);
    expect(r.errors).toEqual([{ path: join(dir, 'b', 'index.js'), error: expect.stringMatching(/twin.*already/) }]);
  });

  it.each([
    ['no default export', 'export const x = 1;\n', /default export/],
    ['unknown role', routerJs('r').replace("role: 'router'", "role: 'toaster'"), /role/],
    ['missing create', "export default { id: 'r', role: 'router', describe: 'd', async detect() { return { status: 'available' }; } };\n", /create/],
    ['bad id', routerJs('Bad Id'), /id/],
    ['a module that throws on import', "throw new Error('boom at import');\n", /boom at import/],
  ])('refuses a plugin with %s, and keeps loading the rest', async (_name, source, why) => {
    const dir = temp();
    writePlugin(dir, 'bad', source, 'index.js');
    writePlugin(dir, 'good', routerJs('good'), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.plugins.map((p) => p.definition.id)).toEqual(['good']);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]!.error).toMatch(why);
  });

  it('a directory without index.ts or index.js is an error', async () => {
    const dir = temp();
    writePlugin(dir, 'empty', 'x', 'README.md');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.errors).toEqual([{ path: join(dir, 'empty'), error: expect.stringMatching(/index\.ts or index\.js/) }]);
  });

  it('warns when the plugin dir is readable by group or other', async () => {
    const dir = temp();
    chmodSync(dir, 0o755);
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.warnings).toEqual([expect.stringMatching(/group\/other.*chmod 700/)]);
    chmodSync(dir, 0o700);
    expect((await loadCustomPlugins([dir], BUILTIN_IDS)).warnings).toEqual([]);
  });
});

describe('the plugin contract version (issue #3231)', () => {
  const declaring = (fields: string) => routerJs('versioned').replace("describe: 'js plugin',", `describe: 'js plugin', ${fields}`);

  it('loads a plugin that declares its own version and the contract of this hopper', async () => {
    const dir = temp();
    writePlugin(dir, 'versioned', declaring(`version: '1.4.0', contract: ${PLUGIN_CONTRACT},`), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.errors).toEqual([]);
    expect(r.plugins[0]!.definition).toMatchObject({ version: '1.4.0', contract: PLUGIN_CONTRACT });
  });

  it('loads a plugin that declares neither: it runs in compatibility mode', async () => {
    const dir = temp();
    writePlugin(dir, 'versioned', routerJs('versioned'), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.errors).toEqual([]);
    expect(compatibilityOf(r.plugins[0]!.definition.contract)).toEqual({ status: 'compatibility', reason: expect.stringMatching(/declares no contract/) });
  });

  it.each([
    ['a contract newer than this hopper', `contract: ${PLUGIN_CONTRACT + 1},`, /newer than this hopper.*update the hopper/],
    ['a contract older than the oldest this hopper runs', `contract: ${OLDEST_PLUGIN_CONTRACT - 1},`, /older than the oldest/],
    ['a contract that is no whole number', "contract: '1',", /contract must be a whole number/],
    ['a version that is no short text', "version: 'one two',", /version must be/],
    ['an empty version', "version: '',", /version must be/],
  ])('refuses a plugin with %s, and keeps loading the rest', async (_n, fields, why) => {
    const dir = temp();
    writePlugin(dir, 'bad', declaring(fields), 'index.js');
    writePlugin(dir, 'good', routerJs('good'), 'index.js');
    const r = await loadCustomPlugins([dir], BUILTIN_IDS);
    expect(r.plugins.map((p) => p.definition.id)).toEqual(['good']);
    expect(r.errors).toEqual([{ path: join(dir, 'bad', 'index.js'), error: expect.stringMatching(why) }]);
  });
});
