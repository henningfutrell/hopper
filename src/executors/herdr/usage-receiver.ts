// The usage receiver (issue #3019 part 4, design.md "Usage events"): with it on for Claude Code, a herdr-claude job's Claude
// starts with settings that export its OpenTelemetry log events to the hopper (OTLP over HTTP, JSON), with metrics and traces
// off and the text of prompts, responses, tool details and API bodies off whatever the machine's own settings say. The
// header is the job's own proxy token, read from its token file by Claude's headers helper as the exporter sends: the token
// is in no variable and no setting. Given on the command line, as the yolo settings are: a repository's own settings cannot
// point the export elsewhere, and the machine's user settings rank below it. Part 24 of issue #3023: the text of its prompts
// is exported too, only while a content check is on (HOPPER_OTEL_PROMPTS); responses, tool details and API bodies never.
import { OTEL_HARNESSES_VARIABLE, OTEL_LOGS_URL_VARIABLE, OTEL_PROMPTS_VARIABLE } from '../../domain/otel-usage.ts';

/** Claude's headers helper: the job's proxy token as the receiver's header. Claude runs it with a shell. */
export const RECEIVER_HEADERS_HELPER = 'printf \'{"Authorization":"Bearer %s"}\' "$(cat "$HOPPER_TOKEN_FILE")"';

/** The variables of Claude's export to `url`; `prompts`: with the text of its prompts. */
export const receiverEnv = (url: string, prompts = false): Record<string, string> => ({
  CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp', OTEL_METRICS_EXPORTER: 'none', OTEL_TRACES_EXPORTER: 'none',
  OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json', OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: url, OTEL_LOGS_EXPORT_INTERVAL: '5000',
  OTEL_LOG_USER_PROMPTS: prompts ? '1' : '0', OTEL_LOG_ASSISTANT_RESPONSES: '0', OTEL_LOG_TOOL_DETAILS: '0', OTEL_LOG_RAW_API_BODIES: '0',
});

/** Where a job's Claude exports to, and whether with its prompts, from the job's variables; undefined: it does not export. */
export const receiverOf = (env: Readonly<Record<string, string | undefined>>): { url: string; prompts: boolean } | undefined => {
  const url = env[OTEL_LOGS_URL_VARIABLE];
  return url && env[OTEL_HARNESSES_VARIABLE]?.split(',').includes('claude-code') ? { url, prompts: env[OTEL_PROMPTS_VARIABLE] === '1' } : undefined;
};

const SETTINGS = '--settings';

const objectOf = (text: string): Record<string, unknown> | undefined => {
  try { const v: unknown = JSON.parse(text); return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined; } catch { return undefined; }
};

/**
 * Claude's arguments with the export to `url` in its settings: joined to the settings the arguments give as JSON (the yolo
 * settings), its variables over theirs; else as settings of their own. Settings the arguments give as a file are left alone,
 * with no export: the session log still reads the job's calls.
 */
export function withUsageReceiver(args: readonly string[], url: string, prompts = false): string[] {
  const join = (theirs: Record<string, unknown>): string => {
    const env = typeof theirs.env === 'object' && theirs.env !== null ? theirs.env as Record<string, unknown> : {};
    return JSON.stringify({ ...theirs, env: { ...env, ...receiverEnv(url, prompts) }, otelHeadersHelper: RECEIVER_HEADERS_HELPER });
  };
  const at = args.findIndex((a) => a === SETTINGS || a.startsWith(`${SETTINGS}=`));
  if (at < 0) return [...args, SETTINGS, join({})];
  const inline = args[at]!.startsWith(`${SETTINGS}=`);
  const theirs = objectOf(inline ? args[at]!.slice(SETTINGS.length + 1) : args[at + 1] ?? '');
  if (!theirs) return [...args];
  return [...args.slice(0, at), SETTINGS, join(theirs), ...args.slice(at + (inline ? 1 : 2))];
}
