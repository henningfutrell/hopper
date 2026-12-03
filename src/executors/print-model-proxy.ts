// The model proxy for a print-mode turn (issue #3108, design.md "Usage events"): with the proxy on for opencode, an opencode
// turn calls its `anthropic` and `openai` providers through the hopper (`/job/model/<provider>`), set by opencode's own
// config (`OPENCODE_CONFIG_CONTENT`, which ranks over the machine's config files) as each provider's `baseURL`. The harness's
// sign-in goes on as it is. The job's proxy token goes in a header of its own: a shell reads the token file into a variable
// just before opencode starts, and the config names that variable (`{env:…}`), so the token is in no argument, no config
// text the hopper keeps, and no saga data. A config the job's payload sets is kept, with only those two providers' base URL
// and header set over it.
import { MODEL_PROXY_HARNESSES_VARIABLE, MODEL_PROXY_TOKEN_HEADER, MODEL_PROXY_URL_VARIABLE, type ProxyProvider } from '../domain/model-proxy.ts';
import { PROXY_TOKEN_VARIABLE } from '../github-proxy/script.ts';
import type { PrintAgent } from './print-agents.ts';

/** The variable the launcher puts the job's proxy token in, for opencode's config to read. */
export const MODEL_PROXY_TOKEN_VARIABLE = 'HOPPER_MODEL_PROXY_TOKEN';
/** opencode's variable for config text, merged over its config files. */
export const OPENCODE_CONFIG_VARIABLE = 'OPENCODE_CONFIG_CONTENT';

/** How a turn calls through the proxy: the variables to set for the CLI, and the launcher to put before its command. */
export interface PrintModelProxy { env: Record<string, string>; exec: string[] }

/** The launcher: the token file's text as the variable, then the command, with its arguments as given. */
const EXEC = ['sh', '-c', `${MODEL_PROXY_TOKEN_VARIABLE}="$(cat "$${PROXY_TOKEN_VARIABLE}")" exec "$@"`, 'hopper-model-proxy'];
const PROVIDERS: readonly ProxyProvider[] = ['anthropic', 'openai'];

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});

/** opencode's config with each proxied provider's base URL and token header set over `given` (the payload's, when JSON). */
export function opencodeProxyConfig(url: string, given: string | undefined): string {
  let config: Json = {};
  try { config = obj(given ? JSON.parse(given) : {}); } catch { /* not JSON: opencode would refuse it too; ours stands alone */ }
  const provider = { ...obj(config.provider) };
  for (const p of PROVIDERS) {
    const was = obj(provider[p]), options = obj(was.options);
    provider[p] = { ...was, options: { ...options, baseURL: `${url}/${p}/v1`, headers: { ...obj(options.headers), [MODEL_PROXY_TOKEN_HEADER]: `{env:${MODEL_PROXY_TOKEN_VARIABLE}}` } } };
  }
  return JSON.stringify({ ...config, provider });
}

/** How `agent`'s turn calls through the proxy, given the job's variables and the payload's; undefined: the proxy is off for it. */
export function printModelProxy(agent: PrintAgent, env: Readonly<Record<string, string | undefined>>, payload: Readonly<Record<string, string | undefined>> = {}): PrintModelProxy | undefined {
  const url = env[MODEL_PROXY_URL_VARIABLE];
  if (agent !== 'opencode' || !url || !env[MODEL_PROXY_HARNESSES_VARIABLE]?.split(',').includes('opencode')) return undefined;
  return { env: { [OPENCODE_CONFIG_VARIABLE]: opencodeProxyConfig(url, payload[OPENCODE_CONFIG_VARIABLE]) }, exec: EXEC };
}
