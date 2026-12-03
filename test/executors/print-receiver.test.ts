// The usage receiver for a print-mode turn (issue #3019 part 5): with the receiver on for codex, a codex turn exports its
// OpenTelemetry log events to the hopper's URL as OTLP over HTTP with JSON, prompt text off, through `-c` overrides that rank
// over the machine's own config. The header is the job's proxy token, which a shell reads from the token file into the
// exporter's header variable just before codex starts: the token is in no argument and no variable the hopper keeps.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { printReceiver } from '../../src/executors/print-receiver.ts';

const URL_ = 'https://hopper.example/job/otel/v1/logs';
const env = (harnesses: string) => ({ HOPPER_OTEL_LOGS_URL: URL_, HOPPER_OTEL_HARNESSES: harnesses, HOPPER_TOKEN_FILE: '/scratch/token' });

describe('printReceiver', () => {
  it('codex with the receiver on: its config overrides point the export at the receiver, JSON, prompts and answers off, metrics and traces off', () => {
    const r = printReceiver('codex', env('claude-code,codex'));
    expect(r?.args).toEqual([
      '-c', `otel.exporter={otlp-http={endpoint="${URL_}",protocol="json"}}`, '-c', 'otel.log_user_prompt=false', '-c', 'otel.log_agent_responses=false',
      '-c', 'otel.metrics_exporter="none"', '-c', 'otel.trace_exporter="none"',
    ]);
    expect(JSON.stringify(r)).not.toContain('/scratch/token');
  });

  it('none for a harness the receiver does not read now, another agent, or a job given no receiver URL', () => {
    expect(printReceiver('codex', env('claude-code'))).toBeUndefined();
    expect(printReceiver('opencode', env('codex'))).toBeUndefined();
    expect(printReceiver('codex', { HOPPER_OTEL_HARNESSES: 'codex' })).toBeUndefined();
  });

  it('its launcher gives the command the token file\'s text as the exporter\'s header, and the token is in no argument', () => {
    const dir = mkdtempSync(join(process.env.TMPDIR ?? '.', 'print-receiver-'));
    const token = join(dir, 'token');
    writeFileSync(token, 'hpt_secret-token\n');
    const exec = printReceiver('codex', env('codex'))!.exec;
    const out = execFileSync(exec[0]!, [...exec.slice(1), 'sh', '-c', 'printf "%s|%s" "$OTEL_EXPORTER_OTLP_LOGS_HEADERS" "$#"', 'x'], { env: { PATH: process.env.PATH, HOPPER_TOKEN_FILE: token }, encoding: 'utf8' });
    expect(out).toBe('Authorization=Bearer hpt_secret-token|0');
    expect(exec.join(' ')).not.toContain('hpt_secret-token');
  });
});
