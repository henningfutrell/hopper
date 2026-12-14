// The keys from the command line. The TypeSafe API key (issue #657): read from stdin, never an argument. The master key's
// status (issue #685, design.md "The master key"): where the running daemon's key came from, its fingerprint, and whether a
// previous key is set; never the key. Its rotation (issue #659, "Rotating the master key"): the one answer that carries a
// key — the new one, once, to stdout, never to the log. Grants (issue #881, design.md "Grants and refresh tokens"): mint one
// for an agent — box tokens with --box (issue #795) —, list them, revoke one or all; its tokens are printed once, by the mint.
import { parseArgs } from 'node:util';
import { UI_ROLES, type MasterKeyRotated, type MasterKeyView, type UiRole } from './domain/types.ts';
import { OperatorRefusal, usage, type Call } from './cli-operator-call.ts';

export const MASTER_KEY_USAGE = `  hopper master-key status                           the master key: where it came from (source), its fingerprint, whether
                                                     a previous key is set (previous), and how the host seals it (sealed);
                                                     never the key
  hopper master-key rotate [--host-seals]            a new master key: every secret sealed again under it in one transaction,
                                                     the running hopper on it; prints the new key once (key) — save it, and
                                                     give it as HOPPER_MASTER_KEY before the next start. The hopper's admin's.
                                                     --host-seals: the caller seals the new key to the host now (master-key.sh
                                                     rotate does); a key the host sealed rotates only so
  hopper master-key script                           print the host's master-key script (scripts/master-key.sh): it seals
                                                     the key to this host and unseals it at launch. No daemon needed`;

/**
 * `hopper master-key status`: GET /api/master-key, narrowed to the source, the fingerprint, `previous` and `sealed`.
 * `hopper master-key rotate`: POST /ui/api/master-key `rotate`, narrowed to the new key, its fingerprint and the counts.
 * (`hopper master-key script` needs no daemon: src/cli.ts.)
 */
export function masterKeyCall(args: string[]): Call {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { 'host-seals': { type: 'boolean' } } });
  if (positionals.length === 1 && positionals[0] === 'rotate') {
    const hostSeals = values['host-seals'] === true;
    return {
      role: 'admin', path: '/ui/api/master-key', body: async () => ({ action: 'rotate', ...(hostSeals ? { hostSeals } : {}) }),
      pick: (v) => {
        const { key, fingerprint, resealed, unreadable } = v as MasterKeyRotated;
        return { key, fingerprint, resealed, unreadable, next: 'save the key in a password manager now, then give it as HOPPER_MASTER_KEY before the next start: a start with the old key is refused' };
      },
    };
  }
  if (positionals.length !== 1 || positionals[0] !== 'status' || values['host-seals']) throw usage('master-key status | hopper master-key rotate [--host-seals] | hopper master-key script');
  return {
    role: 'viewer', path: '/api/master-key',
    pick: (v) => {
      const { source, fingerprint, previous, sealed } = v as MasterKeyView;
      return { source, fingerprint, previous, ...(sealed === undefined ? {} : { sealed }) };
    },
  };
}

const TYPESAFE_KEY_SET = 'typesafe-key set (the key on stdin, never as an argument)';

/** The key comes from stdin only: an argument would be in the shell's history and the process list. */
export function typesafeKeyCall(args: string[], stdin: () => string): Call {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [verb, ...extra] = positionals;
  if (verb === undefined) return { role: 'viewer', path: '/api/minor-decisions', pick: (v) => (v as { typesafeKey: unknown }).typesafeKey };
  if (verb === 'remove' && extra.length === 0) return { role: 'operator', path: '/ui/api/typesafe-key', body: async () => ({ action: 'remove' }) };
  if (verb !== 'set' || extra.length > 0) throw usage(verb === 'set' ? TYPESAFE_KEY_SET : `typesafe-key | hopper ${TYPESAFE_KEY_SET} | hopper typesafe-key remove`);
  const value = stdin().trim();
  if (!value) throw new OperatorRefusal('no key on stdin: pipe it in, e.g. hopper typesafe-key set < key-file');
  return { role: 'operator', path: '/ui/api/typesafe-key', body: async () => ({ action: 'set', value }) };
}

export const ANALYTICS_KEY_USAGE = `  hopper claude-analytics-key                        the Claude Analytics API key daily usage is read with: set or not, its last 4
                                                     characters, when; never the key
  hopper claude-analytics-key set                    set it from stdin (never as an argument): checked against each endpoint of the
                                                     Analytics API the source reads, then kept in the vault. The hopper's admin's
  hopper claude-analytics-key test                   ask each endpoint once with the key kept: its status and row count, never a row
  hopper claude-analytics-key remove                 remove it: daily usage is not read until a key is set`;

const ANALYTICS_KEY_SET = 'claude-analytics-key set (the key on stdin, never as an argument)';

/** `hopper claude-analytics-key [set|test|remove]` (issue #2966, #3311): the key from stdin only, as `typesafe-key set`. */
export function analyticsKeyCall(args: string[], stdin: () => string): Call {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const [verb, ...extra] = positionals;
  if (verb === undefined) return { role: 'viewer', path: '/api/claude-analytics-key' };
  if ((verb === 'remove' || verb === 'test') && extra.length === 0) return { role: 'admin', path: '/ui/api/claude-analytics-key', body: async () => ({ action: verb }) };
  if (verb !== 'set' || extra.length > 0) throw usage(verb === 'set' ? ANALYTICS_KEY_SET : `claude-analytics-key | hopper ${ANALYTICS_KEY_SET} | hopper claude-analytics-key test | hopper claude-analytics-key remove`);
  const value = stdin().trim();
  if (!value) throw new OperatorRefusal('no key on stdin: pipe it in, e.g. hopper claude-analytics-key set < key-file');
  return { role: 'admin', path: '/ui/api/claude-analytics-key', body: async () => ({ action: 'set', value }) };
}

export const TOKEN_USAGE = `  hopper token mint --label <who uses it> (--preset <id> | --scope <scope>) [--scope <scope> ...] [--holder <who keeps it>]
                    [--role viewer|operator|admin] [--days <1-365> | --no-expiry] [--minutes <5-15>] [--box] [--deny <name>]... [--jkt=<thumbprint>]
                    [--repo <owner/name>]... [--source <name>]...
                                                     mint a grant for an agent (issue #881): its refresh token and first access
                                                     token printed once. The agent trades the refresh token at
                                                     POST /ui/auth/token/refresh, each time for a new one. --scope: <area>:<act>,
                                                     <area>:*, *:<act> or *; --preset: a preset's scopes, and its box flag
                                                     unless --box (hopper token scopes names both); --no-expiry: an
                                                     admin's grant with no fixed end; --box: its tokens may do a box action
                                                     (start a job, run a command, merge, update); --preset delegate-approver
                                                     with --deny prod: a delegate approver that never approves prod (issue #1138);
                                                     --jkt=: bind it to the agent's key, its JWK SHA-256 thumbprint,
                                                     after = (a thumbprint can start with -): each refresh
                                                     and each use then needs a DPoP proof of that key (issue #892);
                                                     --repo, --source: limit what its tokens act on to the jobs, questions,
                                                     pull requests and items of these repositories and job sources (issue #892)
  hopper token scopes                                every scope a grant may hold, by area, with what it does, and the presets
  hopper token list                                  the user's live grants and exchanged API tokens, their other keys (the
                                                     metrics token, lane pool keys, signed webhooks, machine keys, the proxy
                                                     tokens of jobs at work), and the scopes there are; never a token
  hopper token edit <id> [--scope <scope>]... [--preset <id>] [--add-scope <scope>]... [--remove-scope <scope>]...
                    [--role viewer|operator|admin] [--box | --no-box] [--repo <owner/name>]... [--source <name>]... [--no-limits]
                                                     change a live grant's permissions in place (issue #3312): it keeps its
                                                     id, its refresh token, its API tokens and its key binding; its tokens
                                                     get the new permissions at their next request. --scope, --preset: replace
                                                     its scopes; --add-scope, --remove-scope: change single ones; --repo,
                                                     --source: replace that limit; --no-limits: end both. Only what is named
                                                     changes; checked as a mint is, the role at most yours
  hopper token usage <id> [--since <time>] [--until <time>] [--route <route|path|action>] [--result allowed|refused|lifecycle]
                     [--cursor <next>] [--limit <n>]
                                                     the key history of a grant, API token or other key (issue
                                                     #3407): who it belongs to, when and from where it was last used,
                                                     and each request made with it and each step of its life, newest
                                                     first; next is the --cursor of the next page. A revoked or
                                                     expired one keeps its history until the retention
  hopper token revoke <id>                           end one grant or API token, and every API token of it
  hopper token revoke-all                            end every grant and API token of the user
  hopper token device <code>                         the device grant request an agent shows this user code for (issue #892):
                                                     the grant it asks for, and who asked
  hopper token approve <code> [--role viewer|operator|admin]
                                                     approve it: the grant it asks for, minted for you when its agent polls
                                                     next; its role at most --role (admin by default)
  hopper token deny <code>                           deny it: its agent is told`;

const TOKEN_MINT = 'token mint --label <who uses it> (--preset <id> | --scope <scope>) [--scope <scope> ...] [--holder <who keeps it>] [--role viewer|operator|admin] [--days <1-365> | --no-expiry] [--minutes <5-15>] [--box] [--deny <name>]... [--jkt=<thumbprint>] [--repo <owner/name>]... [--source <name>]...';

const whole = (flag: string, v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new OperatorRefusal(`--${flag} ${v}: a whole number`);
  return n;
};

const TOKEN_EDIT = 'token edit <id> [--scope <scope>]... [--preset <id>] [--add-scope <scope>]... [--remove-scope <scope>]... [--role viewer|operator|admin] [--box | --no-box] [--repo <owner/name>]... [--source <name>]... [--no-limits]';

/** `hopper token edit <id>` (issue #3312): `POST /ui/api/api-tokens` `update`, only the fields the flags name, under an admin session. */
function tokenEditCall(args: string[]): Call {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      scope: { type: 'string', multiple: true }, preset: { type: 'string' }, 'add-scope': { type: 'string', multiple: true }, 'remove-scope': { type: 'string', multiple: true },
      role: { type: 'string' }, box: { type: 'boolean' }, 'no-box': { type: 'boolean' }, repo: { type: 'string', multiple: true }, source: { type: 'string', multiple: true }, 'no-limits': { type: 'boolean' },
    },
  });
  if (positionals.length !== 1 || Object.keys(values).length === 0) throw usage(TOKEN_EDIT);
  if (values.role !== undefined && !(UI_ROLES as readonly string[]).includes(values.role)) throw new OperatorRefusal(`--role ${values.role}: one of ${UI_ROLES.join(', ')}`);
  if (values.box && values['no-box']) throw new OperatorRefusal('--box and --no-box: name one');
  if (values['no-limits'] && (values.repo?.length || values.source?.length)) throw new OperatorRefusal('--no-limits and --repo or --source: name one');
  const limits = values['no-limits'] ? { repos: [], sources: [] }
    : values.repo?.length || values.source?.length ? { ...(values.repo?.length ? { repos: values.repo } : {}), ...(values.source?.length ? { sources: values.source } : {}) } : undefined;
  return {
    role: 'admin', path: '/ui/api/api-tokens',
    body: async () => ({
      action: 'update', id: positionals[0], ...(values.scope?.length ? { scopes: values.scope } : {}), ...(values.preset ? { preset: values.preset } : {}),
      ...(values['add-scope']?.length ? { addScopes: values['add-scope'] } : {}), ...(values['remove-scope']?.length ? { removeScopes: values['remove-scope'] } : {}),
      ...(values.role === undefined ? {} : { role: values.role }), ...(values.box ? { box: true } : values['no-box'] ? { box: false } : {}), ...(limits ? { limits } : {}),
    }),
  };
}

const TOKEN_USAGE_LINE = 'token usage <id> [--since <time>] [--until <time>] [--route <route|path|action>] [--result allowed|refused|lifecycle] [--cursor <next>] [--limit <n>]';
const USAGE_FILTERS = ['since', 'until', 'route', 'result', 'cursor', 'limit'] as const;

/** `hopper token usage <id>` (issue #3407): `GET /api/api-tokens/:id/usage` with the filters the flags name, under a viewer session. */
function tokenUsageCall(args: string[]): Call {
  let parsed: { values: Record<string, string | undefined>; positionals: string[] };
  try { parsed = parseArgs({ args, allowPositionals: true, options: Object.fromEntries(USAGE_FILTERS.map((k) => [k, { type: 'string' as const }])) }) as typeof parsed; } catch { throw usage(TOKEN_USAGE_LINE); }
  const [id, ...extra] = parsed.positionals;
  if (!id || extra.length) throw usage(TOKEN_USAGE_LINE);
  const query = new URLSearchParams();
  for (const k of USAGE_FILTERS) if (parsed.values[k] !== undefined) query.set(k, parsed.values[k]!);
  const q = query.toString();
  return { role: 'viewer', path: `/api/api-tokens/${encodeURIComponent(id)}/usage${q ? `?${q}` : ''}` };
}

/** `hopper token mint|edit|list|revoke|revoke-all|device|approve|deny`: `POST /ui/api/api-tokens` and `GET /api/api-tokens`, under a session of the role minted (admin by default). */
export function tokenCall(args: string[]): Call {
  if (args[0] === 'edit') return tokenEditCall(args.slice(1));
  if (args[0] === 'usage') return tokenUsageCall(args.slice(1));
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { label: { type: 'string' }, holder: { type: 'string' }, scope: { type: 'string', multiple: true }, preset: { type: 'string' }, role: { type: 'string' }, days: { type: 'string' }, 'no-expiry': { type: 'boolean' }, minutes: { type: 'string' }, box: { type: 'boolean' }, deny: { type: 'string', multiple: true }, jkt: { type: 'string' }, repo: { type: 'string', multiple: true }, source: { type: 'string', multiple: true } },
  });
  const [verb, ...rest] = positionals;
  const flags = Object.keys(values).length > 0;
  if (verb === 'list' && rest.length === 0 && !flags) return { role: 'viewer', path: '/api/api-tokens' };
  if (verb === 'scopes' && rest.length === 0 && !flags) return { role: 'viewer', path: '/api/scopes' };
  if (verb === 'revoke' && rest.length === 1 && !flags) return { role: 'viewer', path: '/ui/api/api-tokens', body: async () => ({ action: 'revoke', id: rest[0] }) };
  if (verb === 'revoke-all' && rest.length === 0 && !flags) return { role: 'viewer', path: '/ui/api/api-tokens', body: async () => ({ action: 'revoke-all' }) };
  if (verb === 'device' && rest.length === 1 && !flags) return { role: 'viewer', path: `/api/api-tokens/device/${encodeURIComponent(rest[0]!)}` };
  if (verb === 'deny' && rest.length === 1 && !flags) return { role: 'viewer', path: '/ui/api/api-tokens', body: async () => ({ action: 'deny-device', code: rest[0] }) };
  if (verb === 'approve' && rest.length === 1 && Object.keys(values).every((k) => k === 'role')) {
    if (values.role !== undefined && !(UI_ROLES as readonly string[]).includes(values.role)) throw new OperatorRefusal(`--role ${values.role}: one of ${UI_ROLES.join(', ')}`);
    return { role: (values.role ?? 'admin') as UiRole, path: '/ui/api/api-tokens', body: async () => ({ action: 'approve-device', code: rest[0] }) };
  }
  if (verb !== 'mint' || rest.length > 0) throw usage(`${TOKEN_MINT} | hopper ${TOKEN_EDIT} | hopper token list | hopper token scopes | hopper ${TOKEN_USAGE_LINE} | hopper token revoke <id> | hopper token revoke-all | hopper token device|approve|deny <code>`);
  if (!values.label?.trim() || (!values.scope?.length && !values.preset)) throw usage(TOKEN_MINT);
  if (values.role !== undefined && !(UI_ROLES as readonly string[]).includes(values.role)) throw new OperatorRefusal(`--role ${values.role}: one of ${UI_ROLES.join(', ')}`);
  if (values.days !== undefined && values['no-expiry']) throw new OperatorRefusal('--days and --no-expiry: name one');
  const minutes = whole('minutes', values.minutes);
  const days = values['no-expiry'] ? null : whole('days', values.days);
  const role = (values.role ?? 'admin') as UiRole;
  return {
    role, path: '/ui/api/api-tokens',
    body: async () => ({
      action: 'mint', label: values.label, ...(values.scope?.length ? { scopes: values.scope } : {}), ...(values.preset ? { preset: values.preset } : {}), role, ...(values.holder === undefined ? {} : { holder: values.holder }),
      ...(days === undefined ? {} : { days }), ...(minutes === undefined ? {} : { minutes }), ...(values.box ? { box: true } : {}),
      ...(values.deny ? { deny: values.deny } : {}), ...(values.jkt === undefined ? {} : { jkt: values.jkt }),
      ...(values.repo?.length || values.source?.length ? { limits: { ...(values.repo?.length ? { repos: values.repo } : {}), ...(values.source?.length ? { sources: values.source } : {}) } } : {}),
    }),
  };
}
