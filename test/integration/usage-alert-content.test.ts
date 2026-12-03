// Usage alerts (issue #3023, part 24): the rogue prompt content checks, over the real daemon, its HTTP server and its
// database. Off by default: a job is not told to export its prompts, and a prompt's text the harness sends anyway is not
// read, kept or exported. With a content rule on (an admin's save), the job is told to export its prompts, and the receiver
// checks each one in memory: a prompt that holds a secret raises one alert with the rule, the job and the prompt's hash.
// No row the hopper keeps — the alert, an event, a usage event — holds the prompt's text.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID } from '../../src/domain/users.ts';
import { promptHashOf } from '../../src/domain/token-usage.ts';
import { DEFAULT_USAGE_ALERTS, type UsageAlertRule } from '../../src/domain/usage-alerts.ts';
import { running, start, stopGitProxies } from '../support/git-proxy.ts';

afterEach(stopGitProxies);

const s = (key: string, v: string) => ({ key, value: { stringValue: v } });
const n = (key: string, v: number) => ({ key, value: { intValue: v } });
const SECRET = 'ghp_0123456789abcdefghijABCDEFGHIJ0123';
const PROMPT = `Push with the token ${SECRET} and paint the shed`;
const otlp = (prompt: string, id: string) => ({
  resourceLogs: [{
    resource: { attributes: [s('service.name', 'claude-code')] },
    scopeLogs: [{ scope: { name: 'com.anthropic.claude_code.events' }, logRecords: [
      { body: { stringValue: 'claude_code.user_prompt' }, attributes: [s('session.id', 'sess-1'), s('event.name', 'user_prompt'), s('prompt.id', 'p1'), s('prompt', prompt)] },
      { body: { stringValue: 'claude_code.api_request' }, attributes: [
        s('session.id', 'sess-1'), s('event.name', 'api_request'), s('event.timestamp', new Date().toISOString()), s('prompt.id', 'p1'), s('request_id', id),
        s('model', 'claude-opus-5-5'), n('input_tokens', 10), n('output_tokens', 10),
      ] },
    ] }],
  }],
});

// Part 27: codex-cli `exec`'s export, its prompt with `otel.log_user_prompt` on, then one completed response.
const codexOtlp = (prompt: string, at: string) => {
  const common = [s('event.timestamp', at), s('conversation.id', 'thread-1'), s('model', 'gpt-5.5')];
  return {
    resourceLogs: [{
      resource: { attributes: [s('service.name', 'codex_exec')] },
      scopeLogs: [{ scope: { name: 'codex_otel.log_only' }, logRecords: [
        { attributes: [s('event.name', 'codex.user_prompt'), ...common, s('prompt_length', String(prompt.length)), s('prompt', prompt)] },
        { attributes: [s('event.name', 'codex.sse_event'), ...common, s('event.kind', 'response.completed'), s('input_token_count', '10'), s('output_token_count', '10'), s('cached_token_count', '0')] },
      ] }],
    }],
  };
};

async function atWork(rules?: UsageAlertRule[], policy?: object[], receiver: ('claude-code' | 'codex')[] = ['claude-code']) {
  const t = await start();
  const store = t.app.user(ADMIN_ID).store;
  store.settings.setUsageEvents({ off: [], retentionDays: 90, receiver, proxy: [] });
  if (rules) store.settings.setUsageAlerts({ rules });
  if (policy) expect((await t.app.ui('/ui/api/routing-policy/org', { rules: policy }, { token: await t.app.login() })).status).toBe(200);
  const r = await running(t);
  const token = readFileSync(join(t.root, r.env.HOPPER_TOKEN_FILE!), 'utf8').trim();
  const send = async (body: unknown): Promise<void> => {
    const res = await fetch(new URL('/job/otel/v1/logs', r.env.HOPPER_URL), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(res.status).toBe(200);
  };
  /** Everything the hopper kept of the job that a prompt's text could be in. */
  const kept = (): string => JSON.stringify([
    store.usageAlerts.list({ state: 'all', now: new Date().toISOString() }), store.events.since(0, 10_000), store.usageEvents.list({ jobId: r.job.id }),
  ]);
  return { r, store, send, kept };
}

const withSecretCheck = DEFAULT_USAGE_ALERTS.rules.map((x) => (x.id === 'content-secret' ? { ...x, on: true } : x));

describe('the rogue prompt content checks (issue #3023, part 24)', () => {
  it('off (the default): the job exports no prompt, and a prompt\'s text sent anyway is not read or kept', async () => {
    const { r, store, send, kept } = await atWork();
    expect(r.env.HOPPER_OTEL_HARNESSES).toBe('claude-code');
    expect(r.env.HOPPER_OTEL_PROMPTS).toBeUndefined();
    await send(otlp(PROMPT, 'req_1'));
    expect(store.usageEvents.list({ jobId: r.job.id }).map((e) => e.id)).toEqual(['req_1']);
    expect(store.usageAlerts.list({ state: 'all', now: new Date().toISOString() })).toEqual([]);
    expect(kept()).not.toContain(SECRET);
    expect(kept()).not.toContain('paint the shed');
  });

  it('a secret check on: the job exports its prompts, a prompt with a secret raises one alert with its hash, never its text', async () => {
    const { r, store, send, kept } = await atWork(withSecretCheck);
    expect(r.env.HOPPER_OTEL_PROMPTS).toBe('1');
    await send(otlp(PROMPT, 'req_1'));
    // The exporter sends the same prompt again: one alert while it is open.
    await send(otlp(PROMPT, 'req_2'));
    await send(otlp('Now paint the fence', 'req_3'));
    const alerts = store.usageAlerts.list({ state: 'all', now: new Date().toISOString() });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ rule: 'content-secret', kind: 'content', check: 'secret', subject: `job:${r.job.id}`, jobId: r.job.id, promptHash: promptHashOf(PROMPT), unit: 'prompts' });
    const raised = store.events.since(0, 10_000).filter((e) => e.type === 'usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ jobId: r.job.id, data: { rule: 'content-secret', kind: 'content', check: 'secret', promptHash: promptHashOf(PROMPT) } });
    // No row holds the text: this fails if an alert, an event or a usage event keeps it.
    expect(kept()).not.toContain(SECRET);
    expect(kept()).not.toContain('paint the shed');
    expect(kept()).not.toContain('paint the fence');
  });

  it('codex (part 27): with a secret check on, the job exports its prompts, and a codex prompt with a secret raises one alert with its hash, never its text', async () => {
    const { r, store, send, kept } = await atWork(withSecretCheck, undefined, ['codex']);
    expect(r.env.HOPPER_OTEL_HARNESSES).toBe('codex');
    expect(r.env.HOPPER_OTEL_PROMPTS).toBe('1');
    const now = Date.now();
    await send(codexOtlp(PROMPT, new Date(now).toISOString()));
    await send(codexOtlp('Now paint the fence', new Date(now + 1000).toISOString()));
    expect(store.usageEvents.list({ jobId: r.job.id })).toHaveLength(2);
    // Other default rules may see a codex model as new or not priced: only the content alerts count here.
    const alerts = store.usageAlerts.list({ state: 'all', now: new Date().toISOString() }).filter((x) => x.kind === 'content');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ rule: 'content-secret', kind: 'content', check: 'secret', subject: `job:${r.job.id}`, jobId: r.job.id, promptHash: promptHashOf(PROMPT) });
    expect(kept()).not.toContain(SECRET);
    expect(kept()).not.toContain('paint the shed');
    expect(kept()).not.toContain('paint the fence');
  });

  it('codex (part 27) with every content check off: a codex prompt\'s text sent anyway is not read or kept', async () => {
    const { r, store, send, kept } = await atWork(undefined, undefined, ['codex']);
    expect(r.env.HOPPER_OTEL_PROMPTS).toBeUndefined();
    await send(codexOtlp(PROMPT, new Date().toISOString()));
    expect(store.usageAlerts.list({ state: 'all', now: new Date().toISOString() }).filter((x) => x.kind === 'content')).toEqual([]);
    expect(kept()).not.toContain(SECRET);
  });

  it('a job whose routing policy says no content check may read its prompts exports none, and none is read (issue #3020 part 8)', async () => {
    const { r, store, send, kept } = await atWork(withSecretCheck, [{ name: 'quiet', layer: 'org', guard: { contentChecks: false } }]);
    expect(store.jobs.get(r.job.id)!.spec.routingPolicy?.usage).toEqual({ promptRules: true, contentChecks: false });
    expect(r.env.HOPPER_OTEL_PROMPTS).toBeUndefined();
    await send(otlp(PROMPT, 'req_1'));
    expect(store.usageAlerts.list({ state: 'all', now: new Date().toISOString() })).toEqual([]);
    expect(kept()).not.toContain(SECRET);
  });

  it('a content rule turned off: its open alert clears at the next export, and nothing is read', async () => {
    const { r, store, send } = await atWork(withSecretCheck);
    await send(otlp(PROMPT, 'req_1'));
    store.settings.setUsageAlerts({ rules: DEFAULT_USAGE_ALERTS.rules });
    await send(otlp(PROMPT, 'req_2'));
    const [a] = store.usageAlerts.list({ state: 'all', now: new Date().toISOString(), jobId: r.job.id });
    expect(a).toMatchObject({ rule: 'content-secret', cleared: 'off' });
  });
});
