// The prompt filters on persistent instruction files (issue #3176 part 10, design.md "Prompt filters"). Pure. An agent
// reads its instruction files — `CLAUDE.md`, `AGENTS.md`, its rules, skills, hooks and MCP config — at the start of every
// later session, so a line a job pushes into one is a prompt for each job after it. With the `promptFilters` control on,
// the lines a push adds to these files pass the same filters as untrusted intake (prompt-filters.ts); a line a filter takes
// out refuses the push. Other files are not judged.
import { filterText, type PromptFilter } from './prompt-filters.ts';

/** A file name that is an agent's instructions wherever it is. */
const NAMES = /^(?:CLAUDE(?:\.local)?\.md|AGENTS(?:\.[^/]+)?\.md|GEMINI\.md|\.cursorrules|\.windsurfrules|\.clinerules|\.mcp\.json|copilot-instructions\.md)$/;
/** A directory whose files are an agent's settings, rules, skills, commands or hooks. */
const DIRS = /(?:^|\/)(?:\.claude|\.agents|\.codex|\.gemini|\.clinerules|\.cursor\/rules|\.windsurf\/rules|\.github\/instructions)\//;

/** Whether `path` (as git names it, from the repository's root) is a persistent instruction file. */
export function isInstructionFile(path: string): boolean {
  return NAMES.test(path.split('/').pop() ?? '') || DIRS.test(path);
}

/** One instruction file a push adds lines to that the filters took out, and those filters. */
export interface FilteredFile { path: string; filters: PromptFilter[] }

/** The instruction files among `added` (each file's added lines) in which a filter found something, by path. */
export function filterInstructionLines(added: Record<string, readonly string[]>): FilteredFile[] {
  return Object.keys(added).filter(isInstructionFile).sort()
    .map((path) => ({ path, filters: filterText(added[path]!.join('\n')).hits }))
    .filter((f) => f.filters.length > 0);
}

/** The refusal a job's git shows: the files, the filters, and what to do. */
export function instructionFilterReason(filtered: readonly FilteredFile[]): string {
  const files = filtered.map((f) => `${f.path} (${f.filters.join(', ')})`).join(', ');
  return `the hopper's prompt filter refused lines this push adds to instruction files: ${files}. Take those lines out, commit, and push again`;
}
