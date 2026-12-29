// The live asks of a machine's agent CLI for its models (issue #3500): what each CLI prints, read as its models, and the
// ask run on this machine with a stand-in CLI on PATH. Nothing is kept: each ask runs the CLI again.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { askModels, readModels } from '../../src/executors/model-offers.ts';
import type { MachineSnapshot } from '../../src/domain/types.ts';

describe('reading what a CLI printed', () => {
  it('reads Claude Code\'s initialize control response, aliases as it gives them', () => {
    const line = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: '1', response: { commands: [], models: [
      { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.6' }, { value: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'For complex work' },
    ] } } });
    expect(readModels('claude-code', `noise\n${line}\n`)).toEqual({ models: [
      { id: 'default', name: 'Default (recommended)', description: 'Opus 5.6' }, { id: 'claude-opus-5-5', name: 'Opus 5.5', description: 'For complex work' },
    ] });
    expect(readModels('claude-code', JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: {} } }))).toEqual({ unlisted: 'this Claude Code answers no model list' });
    expect(readModels('claude-code', JSON.stringify({ type: 'control_response', response: { subtype: 'error', error: 'bad' } }))).toEqual({ problem: 'it refused the initialize request: bad' });
    expect(readModels('claude-code', '')).toEqual({ problem: 'it gave no control response' });
  });

  it('reads Codex\'s catalog, its listed models only', () => {
    const doc = { models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list' }, { slug: 'codex-auto-review', visibility: 'hide' }] };
    expect(readModels('codex', JSON.stringify(doc))).toEqual({ models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }] });
    expect(readModels('codex', 'not json')).toEqual({ problem: 'its answer is not a JSON model list' });
  });

  it('reads omp\'s list, an empty one as no model offered', () => {
    expect(readModels('omp', '{"models":[]}')).toEqual({ models: [] });
    expect(readModels('omp', JSON.stringify({ models: ['a/b', { id: 'm1', provider: 'p' }, { model: 'q/m2' }] }))).toEqual({ models: [{ id: 'a/b' }, { id: 'p/m1' }, { id: 'q/m2' }] });
  });

  it('reads opencode\'s provider/model lines', () => {
    expect(readModels('opencode', 'opencode/big-pickle\n\nsome warning text\nanthropic/claude-opus-5-5\n')).toEqual({ models: [{ id: 'opencode/big-pickle' }, { id: 'anthropic/claude-opus-5-5' }] });
  });
});

describe('asking on this machine', () => {
  let dir: string | undefined;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });
  const local = { id: 'local' } as MachineSnapshot;
  const host = (path: string) => ({ sshAuth: () => ({}) as never, sshControlDir: '/nowhere', userEnv: { PATH: path }, client: () => undefined });

  it('runs the CLI and reads its answer; a CLI not on PATH is a problem, never a guess', async () => {
    dir = mkdtempSync(join(process.cwd(), '.model-offers-'));
    const bin = join(dir, 'opencode');
    writeFileSync(bin, '#!/bin/sh\n[ "$1" = models ] && printf "opencode/big-pickle\\nanthropic/claude-sonnet-5-6\\n"\n');
    chmodSync(bin, 0o755);
    const path = `${dir}:/usr/bin:/bin`;
    expect(await askModels(host(path), local, 'opencode', AbortSignal.timeout(20_000))).toEqual({ models: [{ id: 'opencode/big-pickle' }, { id: 'anthropic/claude-sonnet-5-6' }] });
    expect(await askModels(host(path), local, 'codex', AbortSignal.timeout(20_000))).toEqual({ problem: 'codex is not on its PATH' });
  }, 30_000);
});
