// The usage receiver (issue #3019 part 4): with the receiver on for Claude Code, a herdr-claude job's Claude starts with
// settings that export its OpenTelemetry log events to the hopper as JSON, with the job's own proxy token as the header — read
// from its token file by a headers helper, so the token is in no variable —, and with prompt and response text off.
import { describe, expect, it } from 'vitest';
import { YOLO_SETTINGS, claudeArgsFor } from '../../src/executors/herdr/start.ts';
import { RECEIVER_HEADERS_HELPER, withUsageReceiver } from '../../src/executors/herdr/usage-receiver.ts';

const URL = 'https://hopper.example/job/otel/v1/logs';
const settingsOf = (args: string[]): Record<string, unknown> => JSON.parse(args[args.indexOf('--settings') + 1]!) as Record<string, unknown>;

describe('withUsageReceiver', () => {
  it('yolo: the export joins the yolo settings, in one --settings', () => {
    const args = withUsageReceiver(claudeArgsFor(true, ['--mcp-config', 'm.json']), URL);
    expect(args.filter((a) => a === '--settings')).toHaveLength(1);
    expect(args.slice(0, 1)).toEqual(['--dangerously-skip-permissions']);
    expect(args.slice(-2)).toEqual(['--mcp-config', 'm.json']);
    const s = settingsOf(args);
    expect(s.skipDangerousModePermissionPrompt).toBe(true);
    expect(s.otelHeadersHelper).toBe(RECEIVER_HEADERS_HELPER);
    expect(s.env).toEqual({
      CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp', OTEL_METRICS_EXPORTER: 'none', OTEL_TRACES_EXPORTER: 'none',
      OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json', OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: URL, OTEL_LOGS_EXPORT_INTERVAL: '5000',
      OTEL_LOG_USER_PROMPTS: '0', OTEL_LOG_ASSISTANT_RESPONSES: '0', OTEL_LOG_TOOL_DETAILS: '0', OTEL_LOG_RAW_API_BODIES: '0',
    });
  });

  it('the headers helper reads the job\'s token file; the token is in no setting', () => {
    expect(RECEIVER_HEADERS_HELPER).toContain('$HOPPER_TOKEN_FILE');
    expect(RECEIVER_HEADERS_HELPER).toContain('Authorization');
  });

  it('not yolo: the export is settings of its own', () => {
    const args = withUsageReceiver(claudeArgsFor(false, ['--allowedTools', 'Read']), URL);
    expect(args.slice(0, 2)).toEqual(['--allowedTools', 'Read']);
    expect(settingsOf(args).otelHeadersHelper).toBe(RECEIVER_HEADERS_HELPER);
  });

  it('settings the instance names as JSON keep theirs, the export\'s variables over their own', () => {
    const args = withUsageReceiver([`--settings=${JSON.stringify({ model: 'opus', env: { FOO: '1', OTEL_LOG_USER_PROMPTS: '1' } })}`], URL);
    expect(args).toHaveLength(2);
    const s = settingsOf(args);
    expect(s.model).toBe('opus');
    expect((s.env as Record<string, string>).FOO).toBe('1');
    expect((s.env as Record<string, string>).OTEL_LOG_USER_PROMPTS).toBe('0');
  });

  it('a settings file the instance names is left alone: no export, its log is read as before', () => {
    expect(withUsageReceiver(['--settings', 'mine.json'], URL)).toEqual(['--settings', 'mine.json']);
    expect(withUsageReceiver(claudeArgsFor(true, []), URL)).not.toContain(YOLO_SETTINGS);
  });
});
