// The usage receiver for a print-mode turn (issue #3019 part 5, design.md "Usage events"): with the receiver on for codex,
// a codex turn exports its OpenTelemetry log events to the hopper (OTLP over HTTP, JSON), with metrics and traces off and
// the text of prompts and answers off, through `-c` overrides that rank over the machine's own config.toml. The header is
// the job's own proxy token: a shell reads the token file into the exporter's header variable just before codex starts, so
// the token is in no argument, no variable the hopper keeps, and no saga data. codex-cli 0.173 sends its export at exit,
// before the turn's answer is read, so the receiver keeps a turn's calls first.
import { OTEL_HARNESSES_VARIABLE, OTEL_LOGS_URL_VARIABLE } from '../domain/otel-usage.ts';
import { PROXY_TOKEN_VARIABLE } from '../github-proxy/script.ts';
import type { PrintAgent } from './print-agents.ts';

/** How a turn exports: the CLI's own arguments to add, and the launcher to put before its command. */
export interface PrintReceiver { args: string[]; exec: string[] }

/** The launcher: the token file's text as the OTLP exporter's header, then the command, with its arguments as given. */
const EXEC = ['sh', '-c', `OTEL_EXPORTER_OTLP_LOGS_HEADERS="Authorization=Bearer $(cat "$${PROXY_TOKEN_VARIABLE}")" exec "$@"`, 'hopper-otel'];

/** The agents whose turns export, by the receiver harness each is. */
const AGENTS: Partial<Record<PrintAgent, { harness: string; args(url: string): string[] }>> = {
  codex: {
    harness: 'codex',
    args: (url) => [
      '-c', `otel.exporter={otlp-http={endpoint="${url}",protocol="json"}}`, '-c', 'otel.log_user_prompt=false', '-c', 'otel.log_agent_responses=false',
      '-c', 'otel.metrics_exporter="none"', '-c', 'otel.trace_exporter="none"',
    ],
  },
};

/** How `agent`'s turn exports, given the job's variables; undefined: the receiver does not read its harness now. */
export function printReceiver(agent: PrintAgent, env: Readonly<Record<string, string | undefined>>): PrintReceiver | undefined {
  const a = AGENTS[agent], url = env[OTEL_LOGS_URL_VARIABLE];
  if (!a || !url || !env[OTEL_HARNESSES_VARIABLE]?.split(',').includes(a.harness)) return undefined;
  return { args: a.args(url), exec: EXEC };
}
