// `hopper workflow` (issue #3217, src/cli-operator-workflow.ts): each verb is the UI call it makes, and a bad line is the
// usage, before any daemon. test/integration/workflow-cli.test.ts sends these calls to the real daemon.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workflowCall } from '../../src/cli-operator-workflow.ts';

const none = async () => undefined;
const dir = mkdtempSync(join(tmpdir(), 'workflow-cli-'));
const DEFINITION = { kind: 'pipeline', name: 'ship', stages: [{ name: 'build', runner: 'job', input: { brief: 'Build it.' } }] };
const file = join(dir, 'ship.json');
writeFileSync(file, JSON.stringify(DEFINITION));
const inputFile = join(dir, 'input.json');
writeFileSync(inputFile, '{"ref":"main"}');

describe('hopper workflow (issue #3217)', () => {
  it('saves, lists, reads the versions of and removes a saved definition', async () => {
    const save = workflowCall(['save', file]);
    expect(save).toMatchObject({ role: 'operator', path: '/ui/api/workflows/definitions' });
    expect(await save.body!(none)).toEqual({ definition: DEFINITION });
    expect(workflowCall(['list'])).toEqual({ role: 'viewer', path: '/api/workflows/definitions' });
    expect(workflowCall(['versions', 'ship'])).toEqual({ role: 'viewer', path: '/api/workflows/definitions/ship' });
    const remove = workflowCall(['remove', 'ship']);
    expect(remove).toMatchObject({ role: 'operator', path: '/ui/api/workflows/definitions/ship/remove' });
    expect(await remove.body!(none)).toEqual({});
  });

  it('begins an instance of a saved definition or of a file, with its input', async () => {
    expect(await workflowCall(['begin', 'ship', '--key', 'ship-1']).body!(none)).toEqual({ workflow: { name: 'ship' }, key: 'ship-1' });
    expect(await workflowCall(['begin', 'ship', '--version', '0123456789abcdef', '--key', 'ship-1', '--input', '{"ref":"main"}']).body!(none))
      .toEqual({ workflow: { name: 'ship', version: '0123456789abcdef' }, key: 'ship-1', input: { ref: 'main' } });
    const begin = workflowCall(['begin', '--file', file, '--key', 'ship-2', '--input-file', inputFile]);
    expect(begin).toMatchObject({ role: 'operator', path: '/ui/api/workflows' });
    expect(await begin.body!(none)).toEqual({ definition: DEFINITION, key: 'ship-2', input: { ref: 'main' } });
  });

  it('lists, reads and aborts instances', async () => {
    expect(workflowCall(['instances'])).toEqual({ role: 'viewer', path: '/api/workflows' });
    expect(workflowCall(['show', 'a/b'])).toEqual({ role: 'viewer', path: '/api/workflows/a%2Fb' });
    expect(await workflowCall(['abort', 's-1']).body!(none)).toEqual({});
    const abort = workflowCall(['abort', 's-1', '--reason', 'not needed']);
    expect(abort).toMatchObject({ role: 'operator', path: '/ui/api/workflows/s-1/abort' });
    expect(await abort.body!(none)).toEqual({ reason: 'not needed' });
  });

  it('reads the workflow setting, and changes only the fields it names (admin)', async () => {
    expect(workflowCall(['settings'])).toMatchObject({ role: 'viewer', path: '/api/workflows' });
    expect(workflowCall(['settings']).pick!({ settings: { enabled: true } })).toEqual({ enabled: true });
    const change = workflowCall(['settings', '--enabled', 'on', '--session-wake', 'off']);
    expect(change).toMatchObject({ role: 'admin', path: '/ui/api/workflows/settings' });
    expect(await change.body!(none)).toEqual({ enabled: true, sessionWake: false });
  });

  it('sends a session message', async () => {
    const send = workflowCall(['send', 'job-1', '--key', 'build-passed-1', '--text', 'It passed.', '--generation', '2', '--wake']);
    expect(send).toMatchObject({ role: 'operator', path: '/ui/api/session-send' });
    expect(await send.body!(none)).toEqual({ to: 'job-1', key: 'build-passed-1', text: 'It passed.', generation: 2, wake: true });
    expect(await workflowCall(['send', 'job-1', '--key', 'build-passed-1', '--text-file', inputFile]).body!(none)).toEqual({ to: 'job-1', key: 'build-passed-1', text: '{"ref":"main"}' });
  });

  it.each([
    [[]], [['frob']], [['save']], [['list', 'x']], [['show']], [['versions', 'a', 'b']], [['list', '--key', 'k']],
    [['begin', 'ship']], [['begin', '--key', 'k']], [['begin', 'ship', '--file', 'f', '--key', 'k']], [['begin', '--file', 'f', '--version', '0123456789abcdef', '--key', 'k']],
    [['begin', 'ship', '--key', 'k', '--input', '{}', '--input-file', 'f']], [['send', 'job-1', '--text', 'x']], [['send', 'job-1', '--key', 'k']],
    [['send', '--key', 'k', '--text', 'x']], [['abort', 's-1', '--wake']],
  ])('%j is the usage', (args) => {
    expect(() => workflowCall(args)).toThrow(/^usage: hopper workflow/);
  });

  it('refuses a bad value before any call', () => {
    expect(() => workflowCall(['settings', '--enabled', 'yes'])).toThrow(/--enabled is on or off/);
    expect(() => workflowCall(['send', 'j', '--key', 'k', '--text', 'x', '--generation', '-1'])).toThrow(/--generation/);
    expect(() => workflowCall(['begin', 'ship', '--key', 'k', '--input', '[1]'])).toThrow(/--input: a JSON object/);
    expect(() => workflowCall(['begin', 'ship', '--key', 'k', '--input', '{'])).toThrow(/--input: not JSON/);
    expect(() => workflowCall(['save', join(dir, 'none.json')])).toThrow(/save .*none\.json/);
  });
});
