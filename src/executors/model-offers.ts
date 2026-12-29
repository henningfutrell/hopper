// The models a machine's agent CLI offers now (issue #3500, design.md "The model setting"), asked live through the machine's
// own connection: this machine, ssh, or a client target's `/turn`, as the MCP check runs (mcp-probe.ts). Nothing is kept: each
// ask runs the CLI again. How each CLI says its models:
// - Claude Code: no `models` command. It starts in stream mode and is sent one `initialize` control request on stdin, and no
//   prompt; its control response carries `models`, each with `value`, `displayName` and `description`. Stdin then ends, and it
//   ends. The values are what `--model` takes; an alias such as `default` or `opus` is a value too, as the CLI gives it.
// - Codex: `codex debug models`, its model catalog as JSON: `models`, each with `slug`, `display_name` and `visibility`. Only
//   a model whose visibility is `list` is offered; a hidden one is not.
// - omp: `omp models ls --json`. An empty list is no model offered, never filled in.
// - opencode: `opencode models`, one `provider/model` a line.
// The PATH is the shell's own, then the login shell's, as an agent in a pane gets that one.
import { randomUUID } from 'node:crypto';
import type { ModelHarness, ModelOffer, ModelOffers, OfferedModel } from '../domain/model-settings.ts';
import type { MachineSnapshot } from '../domain/types.ts';
import { runOnMachine, type MachineRunHost } from './run-on.ts';
import { shellQuote } from './ssh.ts';

/** How long the CLI may take to say its models. */
const ASK_MS = 30_000;
const MARK = 'HOPPER_MODELS';
const NOT_FOUND = 'HOPPER_MODELS_NOT_FOUND';

const CLAUDE_INIT = JSON.stringify({ type: 'control_request', request_id: '1', request: { subtype: 'initialize' } });

/** The command that prints the CLI's models, and the CLI it runs. */
const ASKS: Readonly<Record<ModelHarness, { bin: string; command: string }>> = {
  'claude-code': { bin: 'claude', command: `printf '%s\\n' ${shellQuote(CLAUDE_INIT)} | claude -p --input-format stream-json --output-format stream-json --verbose` },
  codex: { bin: 'codex', command: 'codex debug models </dev/null' },
  omp: { bin: 'omp', command: 'omp models ls --json </dev/null' },
  opencode: { bin: 'opencode', command: 'opencode models </dev/null' },
};

/** The ask as one `sh` script, in a scratch dir of its own that goes when it ends. */
export function modelsScript(harness: ModelHarness): string {
  const { bin, command } = ASKS[harness];
  const dir = `/tmp/hopper-models-${randomUUID()}`, q = shellQuote(dir);
  return [
    `mkdir -m 700 ${q} || exit 1; trap 'rm -rf ${dir}' EXIT; cd ${q} || exit 1;`,
    // An interactive shell reads the terminal it is started on: only in a session of its own, for 5 seconds at most.
    `s=\${SHELL:-/bin/sh}; ask='printf "\\nHOPPER_PATH %s\\n" "$PATH"';`,
    'if command -v setsid >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then p=$(setsid -w timeout 5 "$s" -lic "$ask" </dev/null 2>/dev/null); else p=$("$s" -lc "$ask" </dev/null 2>/dev/null); fi;',
    'p=$(printf "%s\\n" "$p" | sed -n "s/^HOPPER_PATH //p" | tail -n 1); PATH=$PATH${p:+:$p}; export PATH;',
    `command -v ${bin} >/dev/null 2>&1 || { printf '\\n%s\\n' ${NOT_FOUND}; exit 0; };`,
    `printf '\\n%s\\n' ${MARK}; t=; command -v timeout >/dev/null 2>&1 && t='timeout 25'; $t sh -c ${shellQuote(command)}`,
  ].join(' ');
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const offered = (id: unknown, name?: unknown, description?: unknown): OfferedModel | undefined => {
  const i = text(id);
  if (!i) return undefined;
  const n = text(name), d = text(description);
  return { id: i, ...(n ? { name: n } : {}), ...(d ? { description: d } : {}) };
};
const kept = (list: (OfferedModel | undefined)[]): OfferedModel[] => {
  const seen = new Set<string>();
  return list.filter((m): m is OfferedModel => m !== undefined && !seen.has(m.id) && (seen.add(m.id), true));
};
const json = (s: string): unknown => { try { return JSON.parse(s); } catch { return undefined; } };

/** What `harness`'s CLI printed after the mark, read as its models. */
export function readModels(harness: ModelHarness, out: string): ModelOffer {
  if (harness === 'claude-code') {
    for (const line of out.split('\n')) {
      const m = json(line.trim()) as { type?: string; response?: { subtype?: string; error?: unknown; response?: { models?: unknown } } } | undefined;
      if (m?.type !== 'control_response') continue;
      if (m.response?.subtype !== 'success') return { problem: `it refused the initialize request: ${text(m.response?.error) ?? 'no reason given'}` };
      const models = m.response.response?.models;
      if (!Array.isArray(models)) return { unlisted: 'this Claude Code answers no model list' };
      return { models: kept(models.map((x: { value?: unknown; displayName?: unknown; description?: unknown }) => offered(x?.value, x?.displayName, x?.description))) };
    }
    return { problem: 'it gave no control response' };
  }
  if (harness === 'opencode') return { models: kept(out.split('\n').map((l) => l.trim()).filter((l) => /^[^\s/]+\/\S+$/.test(l)).map((l) => offered(l))) };
  const doc = json(out.trim()) as { models?: unknown } | undefined;
  if (!doc || !Array.isArray(doc.models)) return { problem: 'its answer is not a JSON model list' };
  if (harness === 'codex') {
    return { models: kept(doc.models.filter((m: { visibility?: unknown }) => m?.visibility === undefined || m.visibility === 'list')
      .map((m: { slug?: unknown; display_name?: unknown; description?: unknown }) => offered(m?.slug, m?.display_name, m?.description))) };
  }
  // omp: an entry is a name, or an object with its id (or model) and maybe its provider: `provider/id` then.
  return { models: kept(doc.models.map((m: unknown) => {
    if (typeof m === 'string') return offered(m);
    const o = (m ?? {}) as { id?: unknown; model?: unknown; name?: unknown; provider?: unknown; description?: unknown };
    const id = text(o.id) ?? text(o.model), provider = text(o.provider);
    return offered(id && provider && !id.includes('/') ? `${provider}/${id}` : id, o.name, o.description);
  })) };
}

/** The ask of `harness`'s CLI on `m`. Never throws: an ask that could not run is a `problem`. */
export async function askModels(host: MachineRunHost, m: MachineSnapshot, harness: ModelHarness, signal: AbortSignal): Promise<ModelOffer> {
  try {
    const out = await runOnMachine(host, m, modelsScript(harness), ASK_MS, signal);
    if (out === 'aborted') return { problem: 'the hopper stopped the ask' };
    if (out === 'timeout') return { problem: `it did not answer within ${ASK_MS / 1000} s` };
    const lines = out.stdout.split('\n');
    if (lines.includes(NOT_FOUND)) return { problem: `${ASKS[harness].bin} is not on its PATH` };
    const at = lines.lastIndexOf(MARK);
    if (at < 0) return { problem: `the ask did not run: ${out.stderr.trim().slice(-300) || 'no error text'}` };
    const said = lines.slice(at + 1).join('\n');
    if (out.exitCode !== 0 && !said.trim()) return { problem: `${ASKS[harness].bin} ended with exit code ${out.exitCode}: ${out.stderr.trim().slice(-300) || 'no error text'}` };
    return readModels(harness, said);
  } catch (e) {
    return { problem: (e as Error).message.slice(0, 300) };
  }
}

/** The live asks through the machines' own connections. */
export function createModelOffers(host: MachineRunHost): ModelOffers {
  return { offered: (m, harness, signal) => askModels(host, m, harness, signal ?? AbortSignal.timeout(ASK_MS + 5000)) };
}
