// Issue #3217: `hopper workflow` through the real daemon. Each CLI call is sent as the operator CLI sends it (a session's
// header, the daemon's origin), so the CLI does each act the UI's Settings → Workflows does, through the same routes.
//
// Feature: Workflows from the command line
//   Scenario: a person turns workflows on, saves a definition, begins an instance of it, reads it, aborts it, sends a
//             session message, and removes the definition — each with `hopper workflow`
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { perform, sender } from '../../src/cli-operator-call.ts';
import { workflowCall } from '../../src/cli-operator-workflow.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { SESSION_HEADER } from '../../src/http/ui/guard.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createManualSource } from '../support/manual-source.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

/** `hopper workflow <args>` on the daemon: its answer, parsed. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read loose JSON
async function cli(a: TestApp, token: string, args: string[]): Promise<any> {
  const url = new URL(a.url);
  let printed = '';
  await perform(workflowCall(args), sender(url, { [SESSION_HEADER]: token, origin: url.origin }), { out: (text) => { printed += text; } });
  return JSON.parse(printed);
}

describe('hopper workflow through the routes (issue #3217)', () => {
  it('does each act the UI does: setting, save, begin, read, abort, send, remove', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    const a = t = await startTestApp({ dbPath: db.dbPath, source: createManualSource(), seams: { sagaPassMs: 100, workflowCheckMs: 50 } });
    const token = await a.login();
    const dir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'workflow-cli-'));
    const file = join(dir, 'hold.json');
    // One stage, a job that runs until it is cancelled, so the instance is still running when it is read and aborted.
    writeFileSync(file, JSON.stringify({ kind: 'pipeline', name: 'hold', stages: [{ name: 'wait', runner: 'job', input: { brief: `${JSON.stringify({ op: 'sleep', ms: 60_000 })}\nWait.`, executor: 'scripted' } }] }));

    expect(await cli(a, token, ['settings', '--enabled', 'on', '--session-send', 'on'])).toEqual({ enabled: true, sessionSend: true, sessionWake: false });
    expect(await cli(a, token, ['settings'])).toEqual({ enabled: true, sessionSend: true, sessionWake: false });

    const saved = await cli(a, token, ['save', file]);
    expect(saved).toMatchObject({ replayed: false, saved: { name: 'hold', kind: 'pipeline' } });
    expect((await cli(a, token, ['list'])).definitions).toEqual([expect.objectContaining({ name: 'hold', version: saved.saved.version, versions: 1 })]);
    expect((await cli(a, token, ['versions', 'hold'])).versions).toHaveLength(1);

    const begun = await cli(a, token, ['begin', 'hold', '--key', 'hold-1', '--input', '{"ref":"main"}']);
    expect(begun).toMatchObject({ name: 'hold', version: saved.saved.version, state: 'running' });
    expect((await cli(a, token, ['instances'])).instances).toEqual([expect.objectContaining({ id: begun.id })]);
    expect(await cli(a, token, ['show', begun.id])).toMatchObject({ id: begun.id, key: `${ADMIN_ID}/hold-1` });

    const target = await a.pull({ op: 'sleep', ms: 60_000 });
    await a.waitForStatus(target.id, 'running', 8000);
    const sent = await cli(a, token, ['send', target.id, '--key', 'from-the-cli', '--text', 'Hello from the command line.']);
    expect(sent).toMatchObject({ replayed: false, message: { key: 'from-the-cli', text: 'Hello from the command line.' } });
    expect(await cli(a, token, ['send', target.id, '--key', 'from-the-cli', '--text', 'Again.'])).toMatchObject({ replayed: true });

    expect(await cli(a, token, ['abort', begun.id, '--reason', 'not needed'])).toMatchObject({ id: begun.id });
    expect(await cli(a, token, ['remove', 'hold'])).toEqual({ name: 'hold', versions: 1 });
    expect((await cli(a, token, ['list'])).definitions).toEqual([]);
  });
});
