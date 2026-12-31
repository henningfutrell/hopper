// The built-in plugins that start a model on their own (issue #3319, docs/plugins.md "Agent and model calls"). A plugin asks
// a model through the host's recorded call (`ctx.agentCall`, or `ctx.recordCall` for a process of its own); the hopper
// cannot stop an in-process plugin from starting a model CLI or calling a provider itself, so this check lists every
// built-in plugin file that does, each with the reason its calls are still recorded. A new file that starts a model fails
// here until it is listed with its reason, or routed through the host's recorded call.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const PLUGINS = join(ROOT, 'src', 'plugins');

/** What starts a model: the locked-down claude runner, the job agent runners, a provider's SDK or its model endpoints. */
const STARTS_A_MODEL = [
  /\bclaude(?:Print|Argv)\(/, /\bprintAgentPlugin\(/, /\bcreateHerdrClaudeExecutor\(/,
  /@anthropic-ai\/sdk/, /from 'openai'/, /\/v1\/messages\b/, /\/chat\/completions\b/,
];

/** Each built-in plugin file that starts a model itself, and why its calls are recorded all the same. */
const KNOWN: Record<string, string> = {
  'src/plugins/claude-print.ts': 'the host\'s own runner: recordedPrint and agentCall record each run',
  'src/plugins/escalation-level/claude-cli/index.ts': 'recorded at the question and review services (recordedLevel)',
  'src/plugins/escalation-level/anthropic-api/index.ts': 'recorded at the question and review services (recordedLevel)',
  'src/plugins/router/gate-router/shim.ts': 'each run of its shim goes through ctx.recordCall',
  'src/plugins/executor/print-agent.ts': 'a job agent: its calls are the job\'s own (class job)',
  'src/plugins/executor/claude/index.ts': 'a job agent: its calls are the job\'s own (class job)',
  'src/plugins/executor/codex/index.ts': 'a job agent: its calls are the job\'s own (class job)',
  'src/plugins/executor/cursor-agent/index.ts': 'a job agent: its calls are the job\'s own (class job)',
  'src/plugins/executor/omp/index.ts': 'a job agent: its calls are the job\'s own (class job)',
  'src/plugins/executor/opencode/index.ts': 'a job agent: its calls are the job\'s own (class job)',
  'src/plugins/executor/herdr-claude/index.ts': 'a job agent: its calls are the job\'s own (class job)',
  'src/plugins/executor/herdr-omp/index.ts': 'a job agent: its calls are the job\'s own (class job)',
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(?:ts|py)$/.test(e.name) ? [p] : [];
  });
}

describe('built-in plugins that start a model on their own (issue #3319)', () => {
  it('are exactly the listed ones, each with the reason its calls are recorded', () => {
    const found = files(PLUGINS).filter((f) => STARTS_A_MODEL.some((re) => re.test(readFileSync(f, 'utf8')))).map((f) => relative(ROOT, f)).sort();
    expect(found).toEqual(Object.keys(KNOWN).sort());
  });

  it('the gate router records its shim through the host\'s recorded call', () => {
    expect(readFileSync(join(PLUGINS, 'router', 'gate-router', 'index.ts'), 'utf8')).toContain('recordCall: ctx.recordCall');
  });
});
