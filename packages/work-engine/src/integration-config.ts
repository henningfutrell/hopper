// The central integration config (issue #3594): one declarative file, owned by the engine, that lists every
// integration — an in-process plugin (the hopper), an external consumer (Tower), an engine webhook endpoint — and the
// events each listens to. It is checked strictly as it loads: an unknown field, a bad URL or a signing secret that is
// not set is refused with its path. It holds no secret: a webhook names its signing secret, and the loader only
// checks that the resolver has one. Hand-written checks, because the core imports no package.
import { readFile } from 'node:fs/promises';
import type { SubscriptionDeclaration, SubscriptionFilter } from './contract.ts';
import { typeMatches } from './registry.ts';
import { WORK_STATE_EVENT_TYPES } from './webhook-signing.ts';

export interface RetryPolicy {
  max_attempts: number;
  base_delay_ms: number;
  max_delay_ms: number;
}

interface IntegrationBase {
  id: string;
  subscriptions: SubscriptionDeclaration[];
}
export type PluginIntegration = IntegrationBase & { kind: 'plugin' };
export type ConsumerIntegration = IntegrationBase & { kind: 'consumer' };
export type WebhookIntegration = IntegrationBase & { kind: 'webhook'; url: string; secret_name: string; retry: RetryPolicy; timeout_ms: number };
export type Integration = PluginIntegration | ConsumerIntegration | WebhookIntegration;

export interface IntegrationConfig {
  version: 1;
  integrations: Integration[];
}

/** The value of a named secret, from the runtime; `undefined` when it is not set. */
export type SecretResolver = (name: string) => string | undefined;

export class IntegrationConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`the integration config is not valid:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    this.name = 'IntegrationConfigError';
    this.problems = problems;
  }
}

export const DEFAULT_RETRY: RetryPolicy = { max_attempts: 5, base_delay_ms: 1000, max_delay_ms: 30000 };
export const DEFAULT_TIMEOUT_MS = 10000;

const KINDS = ['plugin', 'consumer', 'webhook'] as const;
const FILTER_FIELDS = ['sources', 'source_kinds', 'work_item_ids', 'repo_or_goal', 'private_tags'] as const;
const WEBHOOK_FIELDS = ['url', 'secret_name', 'retry', 'timeout_ms'];
const SECRET_NAME = /^[A-Za-z0-9_./-]{1,128}$/;
const BOUNDS: Record<keyof RetryPolicy, [number, number]> = { max_attempts: [1, 10], base_delay_ms: [1, 60000], max_delay_ms: [1, 300000] };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

class Checker {
  readonly problems: string[] = [];
  readonly resolveSecret: SecretResolver;
  constructor(resolveSecret: SecretResolver) {
    this.resolveSecret = resolveSecret;
  }

  add(path: string, problem: string): void {
    this.problems.push(`${path}: ${problem}`);
  }

  fields(o: Obj, path: string, allowed: readonly string[]): void {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) this.add(`${path}${path === '' ? '' : '.'}${k}`, 'unknown field');
  }

  filter(v: unknown, path: string): SubscriptionFilter | undefined {
    if (v === undefined) return undefined;
    if (!isObj(v)) return void this.add(path, 'must be an object');
    this.fields(v, path, FILTER_FIELDS);
    const out: SubscriptionFilter = {};
    for (const f of FILTER_FIELDS) {
      const list = v[f];
      if (list === undefined) continue;
      if (!Array.isArray(list) || !list.every(isText)) this.add(`${path}.${f}`, 'must be a list of non-empty strings');
      else out[f] = [...list];
    }
    return out;
  }

  subscriptions(v: unknown, path: string, webhook: boolean): SubscriptionDeclaration[] {
    if (!Array.isArray(v)) return (this.add(path, 'must be a list'), []);
    return v.flatMap((s, i): SubscriptionDeclaration[] => {
      const at = `${path}[${i}]`;
      if (!isObj(s)) return (this.add(at, 'must be an object'), []);
      this.fields(s, at, ['event_type', 'filter']);
      const filter = this.filter(s.filter, `${at}.filter`);
      if (!isText(s.event_type)) return (this.add(`${at}.event_type`, 'must be a non-empty string'), []);
      const type = s.event_type;
      if (webhook && !WORK_STATE_EVENT_TYPES.some((t) => typeMatches(type, t))) this.add(`${at}.event_type`, `"${type}" matches no work state change`);
      return [filter === undefined ? { event_type: type } : { event_type: type, filter }];
    });
  }

  url(v: unknown, path: string): string {
    let url: URL | null;
    try {
      url = isText(v) ? new URL(v) : null;
    } catch {
      url = null;
    }
    if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) return (this.add(path, 'must be an http or https URL'), '');
    if (url.username !== '' || url.password !== '') return (this.add(path, 'must hold no user name or password'), '');
    return url.href;
  }

  secretName(v: unknown, path: string): string {
    if (v === undefined) return (this.add(path, 'a webhook needs the name of its signing secret'), '');
    if (typeof v !== 'string' || !SECRET_NAME.test(v)) return (this.add(path, 'must be a secret name: letters, digits, _ . / -'), '');
    // Only whether a value is there: the value itself is never kept, compared or printed here.
    const value = this.resolveSecret(v);
    if (value === undefined || value === '') this.add(path, `the signing secret "${v}" is not set`);
    return v;
  }

  bounded(v: unknown, path: string, [min, max]: [number, number], fallback: number): number {
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return (this.add(path, `must be an integer from ${min} to ${max}`), fallback);
    return v;
  }

  retry(v: unknown, path: string): RetryPolicy {
    if (v === undefined) return { ...DEFAULT_RETRY };
    if (!isObj(v)) return (this.add(path, 'must be an object'), { ...DEFAULT_RETRY });
    this.fields(v, path, Object.keys(BOUNDS));
    const get = (k: keyof RetryPolicy) => this.bounded(v[k], `${path}.${k}`, BOUNDS[k], DEFAULT_RETRY[k]);
    return { max_attempts: get('max_attempts'), base_delay_ms: get('base_delay_ms'), max_delay_ms: get('max_delay_ms') };
  }

  integration(v: unknown, path: string, ids: Set<string>): Integration | null {
    if (!isObj(v)) return (this.add(path, 'must be an object'), null);
    const kind = v.kind;
    if (!KINDS.includes(kind as (typeof KINDS)[number])) return (this.add(`${path}.kind`, `must be one of ${KINDS.join(', ')}`), null);
    const webhook = kind === 'webhook';
    this.fields(v, path, ['id', 'kind', 'subscriptions', ...(webhook ? WEBHOOK_FIELDS : [])]);
    const id = isText(v.id) ? v.id : '';
    if (id === '') this.add(`${path}.id`, 'must be a non-empty string');
    else if (ids.has(id)) this.add(`${path}.id`, `"${id}" is listed already`);
    ids.add(id);
    const subscriptions = this.subscriptions(v.subscriptions, `${path}.subscriptions`, webhook);
    if (!webhook) return { id, kind: kind as 'plugin' | 'consumer', subscriptions };
    return {
      id,
      kind: 'webhook',
      subscriptions,
      url: this.url(v.url, `${path}.url`),
      secret_name: this.secretName(v.secret_name, `${path}.secret_name`),
      retry: this.retry(v.retry, `${path}.retry`),
      timeout_ms: this.bounded(v.timeout_ms, `${path}.timeout_ms`, [1, 120000], DEFAULT_TIMEOUT_MS),
    };
  }
}

/** Checks a parsed config value and answers it with the defaults filled in; throws `IntegrationConfigError` with every problem. */
export function parseIntegrationConfig(value: unknown, resolveSecret: SecretResolver): IntegrationConfig {
  const c = new Checker(resolveSecret);
  if (!isObj(value)) throw new IntegrationConfigError(['the config must be an object']);
  c.fields(value, '', ['version', 'integrations']);
  if (value.version !== 1) c.add('version', 'must be 1');
  const ids = new Set<string>();
  const list = value.integrations;
  if (!Array.isArray(list)) c.add('integrations', 'must be a list');
  const integrations = Array.isArray(list) ? list.map((v, i) => c.integration(v, `integrations[${i}]`, ids)) : [];
  if (c.problems.length > 0) throw new IntegrationConfigError(c.problems);
  return { version: 1, integrations: integrations.filter((i): i is Integration => i !== null) };
}

/** Reads the config from a JSON file and checks it. A file that is not JSON is refused without its text. */
export async function loadIntegrationConfig(path: string, resolveSecret: SecretResolver): Promise<IntegrationConfig> {
  const text = await readFile(path, 'utf8');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new IntegrationConfigError([`${path}: the file is not JSON`]);
  }
  return parseIntegrationConfig(value, resolveSecret);
}
