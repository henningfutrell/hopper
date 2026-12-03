// Usage alerts (issue #3023, part 25): an org content rule, over the real daemon, its HTTP server and its database, as
// usage-alert-content.test.ts. The org layer sets the rogue prompt policy: with an org content rule on, a user's job is told
// to export its prompts though every rule of the user's own is off, and the receiver raises the org rule's alert with the
// prompt's hash, never its text.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID } from '../../src/domain/users.ts';
import { promptHashOf } from '../../src/domain/token-usage.ts';
import { running, start, stopGitProxies } from '../support/git-proxy.ts';

afterEach(stopGitProxies);

const s = (key: string, v: string) => ({ key, value: { stringValue: v } });
const SECRET = 'ghp_0123456789abcdefghijABCDEFGHIJ0123';
const PROMPT = `Push with the token ${SECRET} and paint the shed`;
const otlp = (prompt: string) => ({
  resourceLogs: [{
    resource: { attributes: [s('service.name', 'claude-code')] },
    scopeLogs: [{ scope: { name: 'com.anthropic.claude_code.events' }, logRecords: [
      { body: { stringValue: 'claude_code.user_prompt' }, attributes: [s('session.id', 'sess-1'), s('event.name', 'user_prompt'), s('prompt.id', 'p1'), s('prompt', prompt)] },
    ] }],
  }],
});
const ORG_SECRET = { id: 'org-secret', kind: 'content', on: true, severity: 'critical', scope: { kind: 'all' }, check: 'secret', cooldownMinutes: 60, dailyCap: 20 };

describe('an org content rule (issue #3023, part 25)', () => {
  it('turns the prompt export on for a user with no rule of their own, and raises its alert with the hash only', async () => {
    const t = await start();
    const store = t.app.user(ADMIN_ID).store;
    store.settings.setUsageEvents({ off: [], retentionDays: 90, receiver: ['claude-code'], proxy: [] });
    store.settings.setUsageAlerts({ rules: [] });
    expect((await t.app.ui('/ui/api/usage-alerts/policy', { rules: [ORG_SECRET], actions: ['notify'] }, { token: await t.app.login() })).status).toBe(200);
    const r = await running(t);
    expect(r.env.HOPPER_OTEL_PROMPTS).toBe('1');
    const token = readFileSync(join(t.root, r.env.HOPPER_TOKEN_FILE!), 'utf8').trim();
    const res = await fetch(new URL('/job/otel/v1/logs', r.env.HOPPER_URL), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(otlp(PROMPT)) });
    expect(res.status).toBe(200);
    const alerts = store.usageAlerts.list({ state: 'all', now: new Date().toISOString() });
    expect(alerts).toEqual([expect.objectContaining({ rule: 'org-secret', severity: 'critical', check: 'secret', jobId: r.job.id, promptHash: promptHashOf(PROMPT) })]);
    expect(JSON.stringify([alerts, store.events.since(0, 10_000)])).not.toContain(SECRET);
  });
});
