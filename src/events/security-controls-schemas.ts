// The security controls' events (issue #3176, design.md "Security controls"): an admin's change of the setting, and a job's
// tool-less fencing (part 2). Part of
// EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { SECURITY_CONTROLS } from '../domain/security-controls.ts';
import { TRUST_LEVELS } from '../domain/trust-stamp.ts';

export const SECURITY_CONTROLS_EVENT_SCHEMAS = {
  'security_controls.changed': z.strictObject({ by: z.string(), orgs: z.number().int(), repos: z.number().int(), machines: z.number().int(), on: z.array(z.enum(SECURITY_CONTROLS)) }),
  'job.fenced': z.strictObject({
    source: z.string().optional(), trust: z.enum([...TRUST_LEVELS, 'none']).optional(), raw: z.boolean().optional(), flags: z.number().int().optional(),
    model: z.string().optional(), error: z.string().optional(), tries: z.number().int().optional(),
  }),
} as const;

/** Its part of the event reference (docs.ts). */
export const SECURITY_CONTROLS_EVENT_DOCS = {
  'security_controls.changed': 'An admin set the user\'s security controls (issue #3176, `POST /ui/api/security-controls`): `orgs`, `repos` and `machines`, how many of each scope set a control of their own; `on`, the controls on in any scope (`fencing`, `fencingRaw`, `toolPinning`, `mcpRegistry`, `a2aGateway`, `promptFilters`, `policyHook`). `by` is who. Never the scopes themselves: GET /api/security-controls reads them. It applies at the next use, with no restart.',
  'job.fenced': 'Tool-less fencing (issue #3176 part 2, the `fencing` security control on) read the job\'s untrusted text — its issue\'s title, body and comments, or its Signal\'s text — in a step with no tools, no MCP, no shell and no memory write, before the job started. Its summary, with its provenance, is the job\'s prompt in place of the raw text: `source`, the job source kind; `trust`, the job\'s trust level (`none` when its stamp did not verify); `raw`, the raw text is offered beside the summary (`fencingRaw`); `flags`, how many things the step left out and named; `model`, when the CLI said it. Or the step failed: `error`, why, and `tries`, how many times for this text; the job stays held, and the step is tried again after 10 minutes, 3 times at most. Never the text or the summary.',
} as const;

/** Its examples (examples.ts). */
export const SECURITY_CONTROLS_EVENT_EXAMPLES = {
  'security_controls.changed': { by: 'Pat', orgs: 1, repos: 2, machines: 0, on: ['fencing', 'toolPinning'] },
  'job.fenced': { source: 'github', trust: 'untrusted', raw: false, flags: 1, model: 'claude-haiku-4-5' },
} as const;
