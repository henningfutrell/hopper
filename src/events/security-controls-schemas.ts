// The security controls' events (issue #3176, design.md "Security controls"): an admin's change of the setting and of the MCP registry (part 7), and a job's
// tool-less fencing (part 2) and of a comment that ends a job's own wait (part 4), and a request card's read-only triage (part 3). Part of
// EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { SECURITY_CONTROLS } from '../domain/security-controls.ts';
import { TRUST_LEVELS } from '../domain/trust-stamp.ts';
import { TRIAGE_RANKS } from '../domain/triage.ts';
import { FENCED_READS, type FencedRead } from '../domain/fencing.ts';
import { PROMPT_FILTERS } from '../domain/prompt-filters.ts';

export const SECURITY_CONTROLS_EVENT_SCHEMAS = {
  'security_controls.changed': z.strictObject({ by: z.string(), orgs: z.number().int(), repos: z.number().int(), machines: z.number().int(), on: z.array(z.enum(SECURITY_CONTROLS)) }),
  'mcp_registry.changed': z.strictObject({ by: z.string(), servers: z.number().int(), all: z.boolean(), orgs: z.number().int(), repos: z.number().int(), machines: z.number().int() }),
  'job.fenced': z.strictObject({
    source: z.string().optional(), trust: z.enum([...TRUST_LEVELS, 'none']).optional(), raw: z.boolean().optional(), flags: z.number().int().optional(),
    model: z.string().optional(), error: z.string().optional(), tries: z.number().int().optional(), comment: z.string().optional(), op: z.enum(Object.keys(FENCED_READS) as [FencedRead, ...FencedRead[]]).optional(), link: z.string().optional(),
    filtered: z.array(z.enum(PROMPT_FILTERS)).optional(), gateways: z.array(z.string()).optional(),
  }),
  'source.request_triaged': z.strictObject({ source: z.string(), key: z.string(), rank: z.enum(TRIAGE_RANKS).optional(), flags: z.number().int().optional(), model: z.string().optional(), error: z.string().optional() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const SECURITY_CONTROLS_EVENT_DOCS = {
  'security_controls.changed': 'An admin set the user\'s security controls (issue #3176, `POST /ui/api/security-controls`): `orgs`, `repos` and `machines`, how many of each scope set a control of their own; `on`, the controls on in any scope (`fencing`, `fencingRaw`, `toolPinning`, `mcpRegistry`, `a2aGateway`, `promptFilters`, `policyHook`). `by` is who. Never the scopes themselves: GET /api/security-controls reads them. It applies at the next use, with no restart.',
  'mcp_registry.changed': 'An admin set the user\'s MCP registry (issue #3176 part 7, `POST /ui/api/mcp-registry`): `servers`, how many servers it defines; `all`, whether all the user\'s work has a list; `orgs`, `repos` and `machines`, how many of each scope name a list of their own. `by` is who. Never the servers or the lists: GET /api/mcp-registry reads them. It applies at the next start of a job, while the `mcpRegistry` security control is on for it.',
  'job.fenced': 'Tool-less fencing (issue #3176 part 2, the `fencing` security control on) read the job\'s untrusted text — its issue\'s title, body and comments, or its Signal\'s text — in a step with no tools, no MCP, no shell and no memory write, before the job started. Its summary, with its provenance, is the job\'s prompt in place of the raw text: `source`, the job source kind; `trust`, the job\'s trust level (`none` when its stamp did not verify); `raw`, the raw text is offered beside the summary (`fencingRaw`); `flags`, how many things the step left out and named; `model`, when the CLI said it. Or the step failed: `error`, why, and `tries`, how many times for this text; the job stays held, and the step is tried again after 10 minutes, 3 times at most. With `comment` (part 4), the step read the comment at that link, which ended the job\'s own wait (issue #2159), not the job\'s prompt: `trust` is the commenter\'s (`owner` for the user\'s own account, else `trusted`), and the job is told the summary; a step that failed (`error`) is not tried again, and the job is told only that a trusted account commented, and where. With `op` `issue.comments` too (part 5), the step read a comment the job read through the GitHub proxy (`hopper-gh issue comments`), written by an account other than the one that acts for the job: `trust` is `none`, the job got the summary in place of the comment\'s body, and a step that failed withheld the body; a comment read again with the same body takes no new step. With `op` `issue.view`, `pr.view` or `pr.reviews` and `link` (part 6), the step read an issue\'s or a pull request\'s body, or a review, at that link, which the job read through the GitHub proxy (`hopper-gh issue view`, `pr view`, `pr reviews`), written by an account other than the one that acts for the job, or with no author: the same as for a comment. With `filtered` (part 9, the `promptFilters` security control on), the prompt filters took something out of the job\'s untrusted text before the job started — the filters that did: `hidden-characters`, `hidden-comment`, `instruction-override`, `role-marker`, `secret-request`, `encoded-payload`; with no `flags`, fencing was off and the filtered text is the job\'s prompt, with no summary. With `filtered` and `comment` or `op` (part 12), the filters took something out of that comment or that text: with no `flags`, fencing was off and the job got the filtered text, recorded once for each text. With `gateways` (issue #3231 part 4), the gateway plugins, by instance name, that took a line out of that text after the filters. Never the text or the summary.',
  'source.request_triaged': 'Read-only triage (issue #3176 part 3, `POST /ui/api/triage`) read a request card\'s text — an untrusted issue\'s title and body, or a Signal\'s text — in the tool-less step: no tools, no MCP, no shell, no memory write. No job started, nothing was approved, nothing was written to GitHub. `source` and `key`, the card; `rank`, how urgent the step judged it (`critical`, `high`, `medium`, `low`); `flags`, how many things it left out of its summary; `model`, when the CLI said it. Or the step failed: `error`, why. Never the text, the summary or the reason: GET /api/triage reads them.',
} as const;

/** Its examples (examples.ts). */
export const SECURITY_CONTROLS_EVENT_EXAMPLES = {
  'mcp_registry.changed': { by: 'Pat', servers: 2, all: true, orgs: 0, repos: 1, machines: 0 },
  'security_controls.changed': { by: 'Pat', orgs: 1, repos: 2, machines: 0, on: ['fencing', 'toolPinning'] },
  'job.fenced': { source: 'github', trust: 'untrusted', raw: false, flags: 1, model: 'claude-haiku-4-5' },
  'source.request_triaged': { source: 'github', key: 'https://github.com/octo/tools/issues/7', rank: 'high', flags: 1, model: 'claude-haiku-4-5' },
} as const;
