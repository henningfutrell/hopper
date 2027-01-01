import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IntegrationConfigError, loadIntegrationConfig, parseIntegrationConfig } from '../src/index.ts';

const SECRET = 'not-a-real-signing-secret-0123456789';
const secrets = (name: string): string | undefined => (name === 'TOWER_HOOK_SECRET' ? SECRET : undefined);

const valid = () => ({
  version: 1,
  integrations: [
    { id: 'hopper', kind: 'plugin', subscriptions: [{ event_type: 'work_item.*', filter: { source_kinds: ['github'] } }] },
    { id: 'tower', kind: 'consumer', subscriptions: [{ event_type: '*' }] },
    {
      id: 'tower-hook',
      kind: 'webhook',
      url: 'http://127.0.0.1:9/hook',
      secret_name: 'TOWER_HOOK_SECRET',
      subscriptions: [{ event_type: 'work_item.state_changed', filter: { repo_or_goal: ['goal:weekly report'] } }],
    },
  ],
});

function problemsOf(value: unknown): string[] {
  try {
    parseIntegrationConfig(value, secrets);
  } catch (error) {
    if (error instanceof IntegrationConfigError) return error.problems;
    throw error;
  }
  return [];
}

describe('the central integration config', () => {
  it('reads every integration with its subscriptions, and gives a webhook its default retry and timeout', () => {
    const config = parseIntegrationConfig(valid(), secrets);
    expect(config.integrations.map((i) => [i.id, i.kind])).toEqual([
      ['hopper', 'plugin'],
      ['tower', 'consumer'],
      ['tower-hook', 'webhook'],
    ]);
    expect(config.integrations[2]).toMatchObject({
      url: 'http://127.0.0.1:9/hook',
      secret_name: 'TOWER_HOOK_SECRET',
      retry: { max_attempts: 5, base_delay_ms: 1000, max_delay_ms: 30000 },
      timeout_ms: 10000,
    });
  });

  it('keeps no secret value in what it reads', () => {
    expect(JSON.stringify(parseIntegrationConfig(valid(), secrets))).not.toContain(SECRET);
  });

  it('refuses unknown fields, at every level, by their path', () => {
    const c = valid() as Record<string, unknown> & ReturnType<typeof valid>;
    c.extra = true;
    (c.integrations[0] as Record<string, unknown>).handler = 'x';
    ((c.integrations[0]!.subscriptions[0] as { filter: Record<string, unknown> }).filter).labels = ['a'];
    expect(problemsOf(c)).toEqual([
      'extra: unknown field',
      'integrations[0].handler: unknown field',
      'integrations[0].subscriptions[0].filter.labels: unknown field',
    ]);
  });

  it('refuses an invalid webhook URL: not http or https, not a URL, or with a user name or password in it', () => {
    const with_ = (url: string) => {
      const c = valid();
      c.integrations[2]!.url = url;
      return problemsOf(c);
    };
    expect(with_('ftp://127.0.0.1/hook')).toEqual(['integrations[2].url: must be an http or https URL']);
    expect(with_('not a url')).toEqual(['integrations[2].url: must be an http or https URL']);
    expect(with_('http://user:pw@127.0.0.1/hook')).toEqual(['integrations[2].url: must hold no user name or password']);
  });

  it('refuses a signed webhook whose secret is not set, or that names none, and never prints a secret', () => {
    const c = valid();
    c.integrations[2]!.secret_name = 'NO_SUCH_SECRET';
    expect(problemsOf(c)).toEqual(['integrations[2].secret_name: the signing secret "NO_SUCH_SECRET" is not set']);
    const d = valid() as { integrations: Record<string, unknown>[] };
    delete d.integrations[2]!.secret_name;
    expect(problemsOf(d)).toEqual(['integrations[2].secret_name: a webhook needs the name of its signing secret']);
    const e = valid();
    e.integrations[2]!.url = 'gopher://x';
    let message = '';
    try {
      parseIntegrationConfig(e, secrets);
    } catch (error) {
      message = `${String(error)} ${JSON.stringify(error)}`;
    }
    expect(message).toContain('integrations[2].url');
    expect(message).not.toContain(SECRET);
  });

  it('refuses a duplicate id, an unknown kind, a webhook field on a plugin and a bad subscription', () => {
    const c = valid() as { version: number; integrations: Record<string, unknown>[] };
    c.integrations.push({ id: 'tower', kind: 'consumer', subscriptions: [] });
    c.integrations.push({ id: 'x', kind: 'queue', subscriptions: [] });
    c.integrations.push({ id: 'y', kind: 'plugin', url: 'http://127.0.0.1/', subscriptions: [{ event_type: '' }] });
    expect(problemsOf(c)).toEqual([
      'integrations[3].id: "tower" is listed already',
      'integrations[4].kind: must be one of plugin, consumer, webhook',
      'integrations[5].url: unknown field',
      'integrations[5].subscriptions[0].event_type: must be a non-empty string',
    ]);
  });

  it('refuses a webhook subscription to an event that is no work state change, and a retry out of bounds', () => {
    const c = valid() as { integrations: Record<string, unknown>[] };
    c.integrations[2]!.subscriptions = [{ event_type: 'job.started' }, { event_type: 'link.*' }];
    c.integrations[2]!.retry = { max_attempts: 50 };
    expect(problemsOf(c)).toEqual([
      'integrations[2].subscriptions[0].event_type: "job.started" matches no work state change',
      'integrations[2].retry.max_attempts: must be an integer from 1 to 10',
    ]);
  });

  it('refuses a version other than 1', () => {
    expect(problemsOf({ ...valid(), version: 2 })).toEqual(['version: must be 1']);
  });

  it('loads a JSON file, and says so when it is not JSON, without its text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wecfg-'));
    const good = join(dir, 'integrations.json');
    writeFileSync(good, JSON.stringify(valid()));
    expect((await loadIntegrationConfig(good, secrets)).integrations).toHaveLength(3);
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, `{ "secret": "${SECRET}" `);
    const error = await loadIntegrationConfig(bad, secrets).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IntegrationConfigError);
    expect(String(error)).toContain('is not JSON');
    expect(String(error)).not.toContain(SECRET);
  });
});
