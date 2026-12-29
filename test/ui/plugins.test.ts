// The Plugins view's model (design.md "Settled in slice 7"): which status an instance shows, and
// the whole options object one Save sends — drafts over what is configured, command-bearing options
// like any other (issue #198: a command-bearing option is edited from the UI).
import { describe, expect, it } from 'vitest';
import { appliedMessage, collectOptions, customPlugins, fieldKind, instanceState, isListRole, newInstance, pluginShown, roleOff, roleTabs, roleTitle, roleWords, shippedPlugins, toggleEdit, type OptionsSchema } from '../../ui/src/model/plugins.ts';
import type { PluginsReport, Role } from '../../src/domain/types.ts';

const SCHEMA: OptionsSchema = {
  type: 'object',
  properties: {
    cwd: { type: 'string', commandBearing: true },
    pollMs: { type: 'integer', default: 1000 },
    trust: { type: 'boolean' },
    mode: { type: 'string', enum: ['a', 'b'] },
    authors: { type: 'array', items: { type: 'string' } },
    extra: { type: 'object' },
  },
};

describe('fieldKind', () => {
  it('an option the plugin lists choices for is a choice, whatever its type; command-bearing is an ordinary field', () => {
    const choices = [{ value: 'opus' }, { value: 'haiku' }];
    expect(fieldKind({ type: 'string' }, choices)).toBe('choice');
    expect(fieldKind({ type: 'string' }, [])).toBe('string');
    expect(fieldKind({ type: 'string' })).toBe('string');
    expect(fieldKind({ type: 'string', commandBearing: true }, choices)).toBe('choice');
    expect(fieldKind({ type: 'string', commandBearing: true })).toBe('string');
  });
});

describe('collectOptions', () => {
  it('keeps configured values with no draft', () => {
    expect(collectOptions({ cwd: '/w', pollMs: 500, unknown: 1 }, SCHEMA, {})).toEqual({ cwd: '/w', pollMs: 500, unknown: 1 });
  });

  it('takes a command-bearing value from the draft like any other', () => {
    const out = collectOptions({ cwd: '/w', pollMs: 500, unknown: 1 }, SCHEMA, { cwd: '/elsewhere' });
    expect(out).toEqual({ cwd: '/elsewhere', pollMs: 500, unknown: 1 });
  });

  it('converts drafts by schema type; an emptied field is left out (its default applies)', () => {
    const out = collectOptions({ pollMs: 500 }, SCHEMA, {
      pollMs: '', trust: true, mode: 'b', authors: ' owner \n\n other ', extra: '{"k":1}',
    });
    expect(out).toEqual({ trust: true, mode: 'b', authors: ['owner', 'other'], extra: { k: 1 } });
    expect(collectOptions({}, SCHEMA, { pollMs: '250' })).toEqual({ pollMs: 250 });
  });

  it('refuses JSON that does not parse, naming the option', () => {
    expect(() => collectOptions({}, SCHEMA, { extra: '{nope' })).toThrow(/extra: not valid JSON/);
  });
});

describe('fieldKind', () => {
  it('picks an input per JSON Schema type', () => {
    const p = SCHEMA.properties!;
    expect([p.cwd, p.pollMs, p.trust, p.mode, p.authors, p.extra].map((x) => fieldKind(x!))).toEqual(
      ['string', 'number', 'boolean', 'enum', 'lines', 'json'],
    );
  });
});

describe('instanceState', () => {
  const report = {
    router: { instance: { name: 'gate-router', plugin: 'gate-router' }, active: 'pass-through', fallback: true, reason: 'no python' },
    escalationLevels: [
      { instance: { name: 'level-1', plugin: 'claude-cli' }, detection: { status: 'available' }, active: 'claude-cli' },
      { instance: { name: 'level-2', plugin: 'claude-cli' }, detection: { status: 'unavailable', reason: 'no claude' }, active: null, reason: 'no claude' },
    ],
    executors: { instances: [{ instance: { name: 'test', plugin: 'test' }, detection: { status: 'available' }, active: 'test' }] },
    jobSources: { instances: [{ instance: { name: 'github', plugin: 'github-gh' }, detection: { status: 'unavailable', reason: 'no gh' }, active: null, reason: 'no gh' }] },
    machines: { instances: [{ instance: { name: 'local', plugin: 'local' }, detection: { status: 'available' }, active: 'local' }] },
    usageSources: { instances: [] },
    notifiers: { instances: [] },
    vaultBackends: { instances: [] }, monitors: { instances: [] }, browserDrivers: { instances: [] }, gateways: { instances: [] }, policies: { instances: [] }, advisors: { instances: [] },
  } as unknown as PluginsReport;

  it('a live role: active, or the fallback answering', () => {
    expect(instanceState(report, 'router', 'gate-router')).toMatchObject({ tone: 'warn', label: 'fallback: pass-through', reason: 'no python' });
  });

  it('an escalation level: active, or cannot run (it escalates every question)', () => {
    expect(instanceState(report, 'escalation-level', 'level-1')).toMatchObject({ tone: 'ok', label: 'active' });
    expect(instanceState(report, 'escalation-level', 'level-2')).toMatchObject({ tone: 'bad', label: 'cannot run', reason: 'no claude' });
    expect(instanceState(report, 'escalation-level', 'new-one')).toMatchObject({ tone: 'warn', label: 'loading' });
  });

  it('every list role is live (issues #74, #142, #356): active, cannot run (with the reason), or applying; never restart pending', () => {
    expect(instanceState(report, 'job-source', 'github')).toMatchObject({ tone: 'bad', label: 'cannot run', reason: 'no gh' });
    expect(instanceState(report, 'notifier', 'new-one')).toEqual({ tone: 'warn', label: 'applying' });
    expect(instanceState(report, 'usage-source', 'new-one')).toEqual({ tone: 'warn', label: 'applying' });
    expect(instanceState(report, 'machine-source', 'local')).toMatchObject({ tone: 'ok', label: 'active' });
    expect(instanceState(report, 'executor', 'test')).toMatchObject({ tone: 'ok', label: 'active' });
    expect(instanceState(report, 'executor', 'just-added')).toEqual({ tone: 'warn', label: 'applying' });
  });

  it('a saved edit says it applied, and when', () => {
    expect(appliedMessage('Removed github', undefined)).toBe('Removed github: applied');
    expect(appliedMessage('Removed github', '2026-10-07T10:00:00.000Z')).toMatch(/^Removed github: applied at \S/);
  });
});

describe('adding an instance (issue #4)', () => {
  const report = {
    instances: [{ role: 'executor', instance: { name: 'test', plugin: 'test' } }, { role: 'job-source', instance: { name: 'github', plugin: 'github-gh' } }],
  } as unknown as PluginsReport;

  it('only the list roles take added and removed instances', () => {
    expect(['escalation-level', 'executor', 'job-source', 'usage-source', 'notifier', 'router', 'queue-sorter', 'machine-source'].map((r) => isListRole(r as Role))).toEqual(
      [true, true, true, true, true, false, false, true],
    );
  });

  it('the name typed, trimmed; empty: the plugin id', () => {
    expect(newInstance(report, 'executor', 'herdr-claude', '  laptop ')).toEqual({ name: 'laptop' });
    expect(newInstance(report, 'executor', 'herdr-claude', '')).toEqual({ name: 'herdr-claude' });
  });

  it('a name the role already has is refused, naming it; the same name in another role is not', () => {
    expect(newInstance(report, 'executor', 'test', '')).toEqual({ name: 'test', problem: 'an executor is already named test' });
    expect(newInstance(report, 'executor', 'github-gh', 'github')).toEqual({ name: 'github' });
  });
});

// Issue #142 (owner decision: users never edit the plugins config by hand): every shipped plugin of a list role is
// enabled or disabled from the Plugins view. Enable adds one instance under the plugin's id with its
// defaults; disable removes its one instance. Machines are attached in the Machines view.
describe('shipped plugins', () => {
  const plugin = (id: string, role: string, detection: Record<string, unknown> = { status: 'available' }, builtin = true) =>
    ({ id, role, describe: `${id} does things`, builtin, detection, options: {} });
  const report = {
    config: { version: 'v1' },
    instances: [
      { role: 'executor', instance: { name: 'test', plugin: 'test' } },
      { role: 'executor', instance: { name: 'claude-a', plugin: 'herdr-claude' } },
      { role: 'executor', instance: { name: 'claude-b', plugin: 'herdr-claude' } },
      { role: 'machine-source', instance: { name: 'local', plugin: 'local' } },
    ],
    plugins: [
      plugin('test', 'executor'), plugin('herdr-claude', 'executor'), plugin('cursor-agent', 'executor'),
      plugin('command', 'executor', { status: 'needs-setup', reason: 'set its options' }),
      plugin('github-gh', 'job-source', { status: 'unavailable', reason: 'gh not found' }),
      plugin('local', 'machine-source'), plugin('gate-router', 'router'), plugin('mine', 'executor', { status: 'available' }, false),
    ],
  } as unknown as PluginsReport;

  it('the built-in plugins of the list roles but machines: enabled when an instance names them, and whether a click can change that', () => {
    expect(shippedPlugins(report)).toEqual([
      { id: 'test', role: 'executor', describe: 'test does things', enabled: true, instances: ['test'] },
      { id: 'herdr-claude', role: 'executor', describe: 'herdr-claude does things', enabled: true, instances: ['claude-a', 'claude-b'], blocked: '2 instances: remove them below' },
      { id: 'cursor-agent', role: 'executor', describe: 'cursor-agent does things', enabled: false, instances: [] },
      { id: 'command', role: 'executor', describe: 'command does things', enabled: false, instances: [], blocked: 'set its options' },
      { id: 'github-gh', role: 'job-source', describe: 'github-gh does things', enabled: false, instances: [], blocked: 'gh not found' },
    ]);
  });

  it('the edit a switch sends: add under the plugin id, or remove its one instance; none when blocked', () => {
    const [test, herdr, cursor] = shippedPlugins(report);
    expect(toggleEdit(report, cursor!)).toEqual({ action: 'add', role: 'executor', plugin: 'cursor-agent', name: 'cursor-agent', version: 'v1' });
    expect(toggleEdit(report, test!)).toEqual({ action: 'remove', role: 'executor', name: 'test', version: 'v1' });
    expect(toggleEdit(report, herdr!)).toBeNull();
  });
});

// Issue #3467: what detection found on this host, an agent CLI's version with it, is shown with the plugin.
describe('a shipped plugin says what was found of it', () => {
  const plugin = (id: string, detection: object) => ({ id, role: 'executor', describe: id, builtin: true, detection, options: { type: 'object', properties: {} } });
  const report = {
    config: { version: 'v1' }, instances: [],
    plugins: [plugin('omp', { status: 'available', detail: '/usr/bin/omp (omp/19.8.9)' }), plugin('test', { status: 'available' }), plugin('command', { status: 'unavailable', reason: 'not here' })],
  } as unknown as PluginsReport;

  it('the detail of an available plugin; none when detection gives none', () => {
    expect(shippedPlugins(report).map((p) => p.found)).toEqual(['/usr/bin/omp (omp/19.8.9)', undefined, undefined]);
  });
});

// Issue #174: a plugin with a machine option is never added without its machine.
describe('a shipped plugin that runs on a machine', () => {
  const report = {
    config: { version: 'v1' },
    instances: [{ role: 'machine-source', instance: { name: 'local', plugin: 'local' } }],
    plugins: [{
      id: 'claude-plan', role: 'usage-source', describe: 'usage', builtin: true, detection: { status: 'available' },
      options: { type: 'object', properties: { machine: { type: 'string', machine: true } }, required: ['machine'] },
    }],
  } as unknown as PluginsReport;

  it('is not switched on: it is added where its machine is picked', () => {
    const [plan] = shippedPlugins(report);
    expect(plan).toMatchObject({ id: 'claude-plan', enabled: false, blocked: 'runs on a machine: add it under Usage sources, picking the machine' });
    expect(toggleEdit(report, plan!)).toBeNull();
  });

  it('a machine option is always a choice, even before any machine is listed', () => {
    expect(fieldKind({ type: 'string', machine: true } as never)).toBe('choice');
  });
});

// Issue #444: the escalation levels are edited in Question gates alone, so no shipped-plugin switch adds or
// removes one.
describe('escalation levels: one editor', () => {
  const machineSchema = { type: 'object', properties: { model: { type: 'string' }, machine: { type: 'string', machine: true } }, required: ['machine'] };
  const report = {
    config: { version: 'v1' },
    instances: [
      { role: 'escalation-level', instance: { name: 'level-1', plugin: 'claude-cli', options: { machine: 'local' } } },
      { role: 'escalation-level', instance: { name: 'level-2', plugin: 'claude-cli', options: { model: 'opus' } } },
    ],
    escalationLevels: [
      { instance: { name: 'level-1', plugin: 'claude-cli' }, detection: { status: 'available' }, active: 'claude-cli' },
      { instance: { name: 'level-2', plugin: 'claude-cli' }, detection: { status: 'available' }, active: null, reason: 'invalid options for claude-cli: machine: Invalid input' },
    ],
    plugins: [
      { id: 'claude-cli', role: 'escalation-level', describe: 'claude -p', builtin: true, detection: { status: 'available' }, options: machineSchema },
      { id: 'anthropic-api', role: 'escalation-level', describe: 'the API', builtin: true, detection: { status: 'available' }, options: {} },
      { id: 'test', role: 'executor', describe: 'test', builtin: true, detection: { status: 'available' }, options: {} },
    ],
  } as unknown as PluginsReport;

  it('the shipped plugins leave the escalation-level plugins out, as they do machines', () => {
    expect(shippedPlugins(report).map((p) => p.id)).toEqual(['test']);
  });

});

// Issue #3231: each custom plugin, with its own version and how this hopper runs its contract.
describe('customPlugins', () => {
  const report = {
    plugins: [
      { id: 'pass-through', role: 'router', describe: 'pass', builtin: true, contract: 1, compatibility: { status: 'current' } },
      { id: 'mine', role: 'executor', describe: 'mine', builtin: false, path: '/p/mine/index.ts', version: '1.2.0', contract: 1, compatibility: { status: 'current' } },
      { id: 'old', role: 'notifier', describe: 'old', builtin: false, path: '/p/old/index.js', compatibility: { status: 'compatibility', reason: 'declares no contract version: run as contract 1' } },
    ],
  } as unknown as PluginsReport;

  it('lists the custom plugins only: the version each runs, and whether it runs as it is or in compatibility mode', () => {
    expect(customPlugins(report)).toEqual([
      { id: 'mine', role: 'executor', path: '/p/mine/index.ts', version: '1.2.0', mode: 'contract 1', tone: 'ok' },
      { id: 'old', role: 'notifier', path: '/p/old/index.js', version: 'no version', mode: 'compatibility mode', tone: 'warn', reason: 'declares no contract version: run as contract 1' },
    ]);
  });
});

describe('a role\'s title (issue #3294)', () => {
  it('is the behavior taxonomy\'s, else the built-in one', () => {
    const report = { taxonomy: { taxonomy: { roles: [{ id: 'executor', title: 'Agents' }], catalogs: {} } } } as unknown as PluginsReport;
    expect(roleTitle(report, 'executor')).toBe('Agents');
    expect(roleTitle(report, 'taxonomy')).toBe('Behavior taxonomy');
    expect(roleTitle(undefined, 'memory-backend')).toBe('Memory backend');
  });

  // Part 4: a role the taxonomy leaves out is off; with no report yet, none is.
  it('a role the taxonomy leaves out is off', () => {
    const report = { taxonomy: { taxonomy: { roles: [{ id: 'executor', title: 'Agents' }, { id: 'taxonomy', title: 'Names' }], catalogs: {} } } } as unknown as PluginsReport;
    expect(roleOff(report, 'executor')).toBe(false);
    expect(roleOff(report, 'advisor')).toBe(true);
    expect(roleOff(undefined, 'advisor')).toBe(false);
  });

  it('the taxonomy is a one-instance role whose state is its fallback', () => {
    const report = {
      taxonomy: { instance: { name: 'mine', plugin: 'json-taxonomy' }, detection: { status: 'available' }, active: 'default-taxonomy', fallback: true, reason: 'its taxonomy is refused' },
    } as unknown as PluginsReport;
    expect(isListRole('taxonomy')).toBe(false);
    expect(instanceState(report, 'taxonomy', 'mine')).toMatchObject({ tone: 'warn', label: 'fallback: default-taxonomy', reason: 'its taxonomy is refused' });
  });
});

describe('finding a plugin (issue #3505)', () => {
  it('shows a plugin under its own role tab or All, when one of its words holds the search, case ignored', () => {
    expect(pluginShown({ role: 'all', query: '' }, 'executor', 'claude')).toBe(true);
    expect(pluginShown({ role: 'executor', query: '' }, 'executor')).toBe(true);
    expect(pluginShown({ role: 'notifier', query: '' }, 'executor', 'claude')).toBe(false);
    expect(pluginShown({ role: 'all', query: 'CLAU' }, 'executor', 'herdr-claude', undefined)).toBe(true);
    expect(pluginShown({ role: 'all', query: 'slack' }, 'executor', 'herdr-claude', 'runs Claude')).toBe(false);
  });

  it('names a tab for each role of the report, in its order, with its instance count, and finds a block by its plugins', () => {
    const report = {
      roles: ['router', 'executor'], instances: [{ role: 'executor', instance: { name: 'cc', plugin: 'herdr-claude' } }],
      plugins: [{ id: 'cursor-agent', role: 'executor', describe: 'Cursor', builtin: true, detection: { status: 'available' }, options: {} }],
    } as unknown as PluginsReport;
    expect(roleTabs(report).map((t) => [t.role, t.count])).toEqual([['router', 0], ['executor', 1]]);
    expect(roleWords(report, 'executor')).toEqual(expect.arrayContaining(['cc', 'herdr-claude', 'cursor-agent', 'Cursor']));
  });
});
