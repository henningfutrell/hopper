import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHerdrCliClient } from '../../src/executors/herdr/index.ts';

let dir: string;
let bin: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hopper-herdr-omp-cli-'));
  bin = join(dir, 'herdr.mjs');
  writeFileSync(bin, `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(join(dir, 'calls'))}, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.stdout.write(JSON.stringify({result:{type:'agent_started'}}));\n`, { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('herdr agent kinds', () => {
  it.each([undefined, 'claude', 'omp'] as const)('starts %s through the canonical kind flag, with agent arguments unchanged', async (kind) => {
    const client = createHerdrCliClient({ bin, session: 'hopper-test' });
    expect(await client.startAgent({ name: 'job', paneId: 'w1:p1', args: ['--auto-approve', '--model', 'p/m'], timeoutMs: 1000, ...(kind ? { kind } : {}) })).toEqual({ ok: true });
    expect(JSON.parse(readFileSync(join(dir, 'calls'), 'utf8'))).toEqual([
      '--session', 'hopper-test', 'agent', 'start', 'job', '--kind', kind ?? 'claude', '--pane', 'w1:p1', '--timeout', '1000', '--', '--auto-approve', '--model', 'p/m',
    ]);
  });

  it('delivers multiline omp prompts literally and submits Enter separately', async () => {
    const client = createHerdrCliClient({ bin, session: 'hopper-test' });
    const prompt = 'first line\nsecond line: $HOME "quoted"';
    await client.sendText('w1:p1', prompt);
    await client.sendKeys('w1:p1', ['enter']);
    expect(readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').map((s) => JSON.parse(s))).toEqual([
      ['--session', 'hopper-test', 'pane', 'send-text', 'w1:p1', prompt],
      ['--session', 'hopper-test', 'pane', 'send-keys', 'w1:p1', 'enter'],
    ]);
  });
});
