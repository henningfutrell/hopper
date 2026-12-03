// The query of the financials' read (issue #3022, design.md "Financials"): `GET /api/usage/financials` takes it, and a usage
// sink that reads the financials (part 12) is checked and read with it. Pure.
import { z } from 'zod';
import { FINANCIAL_GROUPS, FINANCIAL_RANGES } from './financials.ts';
import { TAG_KEYS } from './usage-attribution.ts';

export const financialsQuery = z.object({
  range: z.enum(FINANCIAL_RANGES).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  by: z.enum(FINANCIAL_GROUPS).default('repo'),
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(),
  model: z.string().min(1).max(200).optional(),
  project: z.string().min(1).max(200).optional(),
  tag: z.enum(TAG_KEYS).optional(),
  key: z.string().min(1).max(500).optional(),
  format: z.enum(['json', 'csv']).default('json'),
}).refine((q) => q.by !== 'tag' || q.tag !== undefined, { message: 'by=tag needs tag' }).refine((q) => (q.range === 'custom') === (q.from !== undefined && q.to !== undefined) && (q.range === 'custom' || (q.from === undefined && q.to === undefined)), { message: 'a custom range needs from and to, and only a custom range takes them' });

export type FinancialsAsked = z.infer<typeof financialsQuery>;
