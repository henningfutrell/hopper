// gate-router, recorded (issue #3319): each run of gate_shim.py is one call through the host's recorded call
// (`ctx.recordCall`) — the options (the advice actions), the facts (the job state the gates read) and the gates Jev answers;
// the pick, its reason and who answered each gate. A verdict the facts fix asks no model, and nothing is recorded. Against
// the stand-in grok-bot-jev checkout and the fake `claude` on PATH, as gate-router.test.ts; Jev off.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Job, JobSpec } from '../../src/domain/types.ts';
import { hopperSshAuth } from '../../src/executors/ssh.ts';
import { parseOptions } from '../../src/plugins/options.ts';
import gateRouter from '../../src/plugins/router/gate-router/index.ts';
import type { PluginContext, PluginRecordAnswer, PluginRecordAsk } from '../../src/plugins/sdk.ts';
import { fixedClock } from './support.ts';

const CHECKOUT = join(import.meta.dirname, 'fixtures', 'grok-bot-jev');
const CLAUDE = join(import.meta.dirname, 'fake-claude.mjs');
const KEYS = ['CLAUDECODE', 'FAKE_CLAUDE_OUT', 'FAKE_CLAUDE_STRUCTURED', 'TYPESAFE_API_KEY', 'PYTHONPATH', 'PATH'];
const saved: Record<string, string | undefined> = {};
let dataDir: string;

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  dataDir = mkdtempSync(join(tmpdir(), 'jh-jev-record-'));
  process.env.FAKE_CLAUDE_OUT = join(dataDir, 'claude.json');
  process.env.FAKE_CLAUDE_STRUCTURED = JSON.stringify({
    choices: { intent: { choice: 'lookup', probabilities: { lookup: 0.8, coding: 0.2 } } },
    nouls: { reuse_cache: 0.1, needs_subagent: 0.2, stop_retry: 0.3 }, scores: { complexity: 1 },
  });
  process.env.CLAUDECODE = '1';
  const bin = join(dataDir, 'bin');
  mkdirSync(bin);
  symlinkSync(CLAUDE, join(bin, 'claude'));
  process.env.PATH = `${bin}:${saved.PATH ?? ''}`;
  delete process.env.TYPESAFE_API_KEY;
  delete process.env.PYTHONPATH;
});
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(dataDir, { recursive: true, force: true });
});

const makeJob = (spec: Partial<JobSpec> = {}): Job => ({
  id: 'job-1', spec: { executor: 'noop', payload: {}, ...spec }, priority: 50, status: 'queued', approved: false,
  createdAt: '2026-10-03T12:00:00.000Z', updatedAt: '2026-10-03T12:00:00.000Z', attempts: 0,
});

type Seen = { ask: PluginRecordAsk; answer?: PluginRecordAnswer<unknown> };

async function router(seen: Seen[]) {
  const recordCall: PluginContext['recordCall'] = async (ask, run) => {
    const call: Seen = { ask };
    seen.push(call);
    const a = await run(new AbortController().signal);
    call.answer = a;
    return a.value;
  };
  const ctx = {
    clock: fixedClock, logger: { info() {}, warn() {} }, dataDir, userEnv: {}, sshAuth: () => hopperSshAuth({ env: () => undefined, dataDir }),
    agentCall: async () => ({ error: 'no model call in this test' }), recordCall, secretName: (n: string) => n, scratchDir: dataDir, instanceName: 'jev', env: (n: string) => process.env[n],
  };
  const o = parseOptions(gateRouter, { jevPath: CHECKOUT });
  if (!o.ok) throw new Error(o.error);
  return gateRouter.create(ctx, o.options as never);
}

describe('gate-router, recorded (issue #3319)', () => {
  it('records each run of the shim: the options, the facts and the gates; the pick and its reason', async () => {
    const seen: Seen[] = [];
    const advice = await (await router(seen)).advise(makeJob({ goal: 'check the deploy status', kind: 'lookup', meta: { sources_found: 2 } }));
    expect(advice).toMatchObject({ source: 'gate-router' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.ask).toMatchObject({ harness: 'claude-code', provider: 'anthropic', model: 'haiku', timeoutMs: 60_000, jobId: 'job-1' });
    expect(JSON.parse(seen[0]!.ask.prompt)).toEqual({
      options: expect.arrayContaining(['proceed_full', 'run_deterministic', 'ask_human']),
      facts: { goal: 'check the deploy status', kind: 'lookup', sources_found: 2 }, jevGates: ['intent', 'reuse_cache', 'stop_retry'],
    });
    expect(JSON.parse(seen[0]!.answer!.text!)).toMatchObject({ pick: advice.action, reason: advice.reason, gatesAsked: true, gatesBy: { intent: 'claude' } });
  });

  it('a verdict the facts fix asks no model: nothing is recorded', async () => {
    const seen: Seen[] = [];
    expect(await (await router(seen)).advise(makeJob({ meta: {} }))).toMatchObject({ action: 'proceed_full', details: { decidedBy: 'facts' } });
    expect(seen).toEqual([]);
  });
});
