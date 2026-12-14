// A file-issue run (issues #472, #475, design.md "Run skills" and "Draft constraints"): the skill checked whole, the
// request checked against the user's draft scope — a repository of theirs, a text and a context within their limits —
// before the CLI runs, the context masked, the prompt to the user's AI CLI on stdin, locked down, and the draft checked:
// in the form asked for (issue #474: an answer that is not is refused in plain words), then masked, then checked
// against the constraints. The draft goes back to the user to read and edit; nothing goes to GitHub
// here. `draftIssue` runs the user's `claude` in print mode (src/plugins/claude-print.ts); on a machine (`wrap` with
// `ON_MACHINE`) in a fresh private dir there, removed after with claude's project dir for it. `draftIssueWith` takes
// any provider's turn: src/drafting/ runs the one the user picked on the machine they picked. `recordedDraftTurn` records
// a turn through the recorded agent-call API (issue #3319): one `supporting` record, caller `issue-drafts`, the prompt as sent
// (its context masked) and the answer's JSON. A turn of the claude CLI is routed (issue #3329 part 3): the agent routes pick
// its model and effort (caller `issue-drafts`, tier `strong`), and its fallback when that one fails.
import { z } from 'zod';
import type { AgentCallActor, AgentCallCallee, AgentCalls, AgentCallUse, RoutedAgent } from '../domain/agent-calls.ts';
import type { RouteOwn } from '../domain/agent-routes.ts';
import { claudePrint, type ClaudePrintOptions } from '../plugins/claude-print.ts';
import { checkDraft, checkRequest, maskDraft, repoRefusal, maskContext, type DraftFinding, type DraftScope, type DraftMask } from './constraints.ts';
import { FILE_ISSUE_JSON_SCHEMA, fileIssuePrompt, ISSUE_DRAFT, type FileIssueInput, type IssueDraft } from './file-issue.ts';
import { checkRunSkill, loadRunSkill, type RunSkill } from './index.ts';

export interface IssueDraftResult {
  /** The draft as masked: what the user reads and edits. */
  draft: IssueDraft;
  /** What the mask changed in the draft, by constraint, never the value: the user sees it, and the record keeps it. */
  masks: DraftMask[];
  /** What was masked in the context before it was sent, the same way. */
  contextMasks: DraftMask[];
  /** What the draft still breaks: the user sees it, and the text is checked again (`checkDraft`) before it is filed. */
  findings: DraftFinding[];
  /** The run skill the run used, to record with the draft. */
  skill: { name: string; id: string };
  model?: string;
}

/** What one provider's turn answered: its JSON, with the model that ran when it says; or why there is none. */
export type DraftAnswer = { answer: unknown; model?: string; use?: AgentCallUse } | { error: string };

/**
 * One provider's turn: the prompt, and the JSON Schema of the answer (a CLI that takes none is told the form in the prompt).
 * `agent`: the routed agent the turn runs on, over its own model and effort (issue #3329).
 */
export type DraftTurn = (prompt: string, jsonSchema: Record<string, unknown>, signal: AbortSignal, agent?: RoutedAgent) => Promise<DraftAnswer>;

/**
 * Who records a draft turn: the recorder, who asked (default: the hopper), the callee, and the time the turn may take.
 * `routed`: the turn's agent comes from the agent routes (a claude turn), its own model and effort filling what the route
 * leaves open.
 */
export interface DraftRecord { calls?: AgentCalls | undefined; actor?: AgentCallActor; callee: AgentCallCallee; timeoutMs?: number; routed?: { own: RouteOwn } }

/** The subsystem of a draft turn's agent-call record. */
export const DRAFT_CALLER = 'issue-drafts';

/** How a failed turn ended, by its error: the runs say `timed out` or `cancelled` (claude's print run: `timeout`, `aborted`). */
const endOf = (error: string): 'timeout' | 'cancelled' | 'error' =>
  (/\btim(?:ed out|eout)\b/.test(error) ? 'timeout' : /\b(?:cancelled|aborted)\b/.test(error) ? 'cancelled' : 'error');

/** `run`, recorded through `rec.calls`: the prompt, the answer's JSON, the model that ran, the outcome. No recorder: `run` alone. Never throws. */
export function recordedDraftTurn(rec: DraftRecord | undefined, run: DraftTurn): DraftTurn {
  const calls = rec?.calls;
  if (!calls || !rec) return run;
  return async (prompt, jsonSchema, signal) => {
    try {
      return await calls.record<DraftAnswer>({
        class: 'supporting', caller: { subsystem: DRAFT_CALLER, actor: rec.actor ?? { kind: 'hopper' } }, callee: rec.callee, prompt,
        ...(rec.timeoutMs !== undefined ? { timeoutMs: rec.timeoutMs } : {}), ...(rec.routed ? { route: { tier: 'strong' as const, own: rec.routed.own } } : {}),
      }, async (s, agent) => {
        const r = await run(prompt, jsonSchema, s, agent);
        if ('error' in r) return { value: r, outcome: endOf(r.error), error: r.error };
        return { value: r, text: JSON.stringify(r.answer), ...(r.model ? { callee: { model: r.model } } : {}), ...(r.use ? { use: r.use } : {}) };
      }, signal);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  };
}

export const NOT_A_DRAFT = 'the answer is not a draft in the form asked for (a title, a body and notes, as text)';

export async function draftIssueWith(
  run: DraftTurn, input: FileIssueInput, scope: DraftScope, signal: AbortSignal, skill: RunSkill = loadRunSkill('file-issue'),
): Promise<IssueDraftResult | { error: string }> {
  const refused = checkRunSkill(skill) ?? repoRefusal(input.repo, scope) ?? checkRequest(input);
  if (refused) return { error: refused };
  const context = input.context ? maskContext(input.context, scope) : undefined;
  const sent = { ...input, ...(context ? { context: context.text } : {}) };
  const r = await run(fileIssuePrompt(skill, sent), FILE_ISSUE_JSON_SCHEMA, signal);
  if ('error' in r) return r;
  const parsed = ISSUE_DRAFT.safeParse(r.answer);
  if (!parsed.success) return { error: NOT_A_DRAFT };
  const { draft, masks } = maskDraft({ ...parsed.data, repo: input.repo }, scope);
  const { repo: _repo, ...shown } = draft;
  return {
    draft: shown, masks, contextMasks: context?.masks ?? [], findings: checkDraft(draft, scope),
    skill: { name: skill.name, id: skill.id }, ...(r.model ? { model: r.model } : {}),
  };
}

export function draftIssue(
  o: Omit<ClaudePrintOptions, 'jsonSchema'>, input: FileIssueInput, scope: DraftScope, signal: AbortSignal,
  skill: RunSkill = loadRunSkill('file-issue'), rec?: Omit<DraftRecord, 'callee' | 'timeoutMs'>,
): Promise<IssueDraftResult | { error: string }> {
  const recorded: DraftRecord | undefined = rec && {
    ...rec, timeoutMs: o.timeoutMs, callee: { harness: 'claude-code', provider: 'anthropic', requestedModel: o.model, ...(o.effort ? { effort: o.effort } : {}) },
    routed: { own: { model: o.model, effort: o.effort } },
  };
  return draftIssueWith(recordedDraftTurn(recorded, async (prompt, jsonSchema, s, agent) => {
    const { effort: _own, ...base } = o;
    const opts = agent ? { ...base, model: agent.model ?? o.model, ...(agent.effort ? { effort: agent.effort } : {}) } : o;
    // Read as any object: the form is checked once, above, for every provider.
    const r: Record<string, unknown> = await claudePrint({ ...opts, jsonSchema }, z.record(z.string(), z.unknown()), prompt, s);
    if (typeof r.error === 'string' && Object.keys(r).length === 1) return { error: r.error };
    const { model, ...answer } = r;
    return { answer, ...(typeof model === 'string' ? { model } : {}) };
  }), input, scope, signal, skill);
}
