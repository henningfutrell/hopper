// The fake herdr's panes (fake-client.ts): their state, a new one, and the pane list as `herdr pane list` gives it
// (issue #1128, the machine's terminal). Apart from fake-client.ts for its size.
import type { AgentStatus, HerdrPane } from './client.ts';
import type { FakeHerdrOptions, FakeTurn } from './fake-options.ts';
import type { StartupScreen } from './fake-screens.ts';

export interface Pane {
  id: string;
  /** Its tab, and the title its terminal set (`openPane`). */
  tabId?: string;
  title?: string;
  /** Its tab's label, as `createTab` gave it. */
  label?: string;
  lines: string[];
  closed: boolean;
  /** Its terminal: a new one each time herdr restores the pane after a server restart (issue #1465). */
  terminal: string;
  agent?: string;
  kind?: 'claude' | 'omp';
  /** omp setup pages still to come. */
  ompSetups?: string[][];
  status: AgentStatus;
  seq: number;
  mode: 'none' | StartupScreen | 'startup' | 'late' | 'omp-setup';
  /** Startup screens still to come once the one on screen is answered. */
  dialogs?: StartupScreen[];
  /** Lines the shell prints after `lag` more waits (FakeHerdrOptions.worktreeLag). */
  pending?: { lines: string[]; lag: number };
  turn?: FakeTurn;
  step: number;
  ctrlC: number;
  sawDown: boolean;
  hidden?: string[];
  /** Text pasted into the input box, not submitted. */
  input?: string;
  /** Lines at the end of `lines` that are the dialog on screen (FakeTurn.dialog), removed when it closes. */
  dialogLines?: number;
  /** The shell runs in the job's scope (issue #410). */
  scoped?: boolean;
  /** What the last job worktree command made here, for the workspace command (issue #3490): the job's repository's remote. */
  jobRemote?: string;
  /** Looks left before Claude draws over its echoed launch line (FakeHerdrOptions.startupEcho). */
  echoPolls?: number;
  /** Looks left before the late dialog shows (FakeHerdrOptions.lateDialog). */
  lateIn?: number;
  /** Background work the last turn started, still running (FakeTurn.background). */
  background?: { work: string; polls: number; wakes?: boolean; prints?: string[] };
}

/** A pane at its shell: `lines` on screen; `title`, as a person's own terminal sets it. */
export const newPane = (id: string, tabId: string, lines: string[], title?: string): Pane =>
  ({ id, tabId, ...(title ? { title } : {}), lines: [...lines], closed: false, terminal: `term_${id}_0`, status: 'unknown', seq: 0, mode: 'none', step: 0, ctrlC: 0, sawDown: false });

/** The panes not closed, as herdr lists them: an agent's as `claude`, with its state. */
export const listedPanes = (panes: Iterable<Pane>): HerdrPane[] => [...panes].filter((p) => !p.closed).map((p) => ({
  paneId: p.id, tabId: p.tabId ?? p.id, workspaceId: p.id.split(':')[0]!, ...(p.title ? { title: p.title } : {}), ...(p.agent ? { agent: p.kind ?? 'claude', agentStatus: p.status } : { agentStatus: 'unknown' as const }),
}));

/** A scripted turn advances at each native status read, just as the fake machine's clock ticks. */
export function advancePane(p: Pane, o: FakeHerdrOptions, wake: (p: Pane) => void, settle: (p: Pane, status: AgentStatus) => void, exit: (p: Pane) => void): void {
  if (p.lateIn !== undefined && p.status !== 'blocked' && !p.turn && --p.lateIn <= 0) {
    p.lateIn = undefined;
    p.lines.push(...o.lateDialog!.lines);
    [p.dialogLines, p.mode] = [o.lateDialog!.lines.length, 'late'];
    return settle(p, 'blocked');
  }
  if (p.echoPolls !== undefined) {
    if (--p.echoPolls > 0) return;
    p.echoPolls = undefined;
    p.lines.push('✻ Welcome to Claude Code');
    settle(p, 'idle');
    return;
  }
  if (p.background && p.status === 'idle' && p.background.prints?.length) p.lines.push(p.background.prints.shift()!);
  if (p.background && p.status === 'idle' && --p.background.polls <= 0) {
    const { wakes } = p.background;
    p.background = undefined;
    if (wakes !== false) wake(p);
    return;
  }
  if (p.status !== 'working' || !p.turn) return;
  const t = p.turn;
  if (p.step < (t.steps?.length ?? 0)) {
    p.lines.push(t.steps![p.step++]!);
    return;
  }
  if (t.end === 'working') return;
  const timing = p.kind === 'omp' ? ' ⏱ 47ms · 20 tok this turn' : '✻ Cooked for 1s';
  if (t.hiddenUntilScrolled) p.hidden = [...t.output, timing];
  else p.lines.push(...t.output, timing);
  p.turn = undefined;
  if (t.background) p.background = { ...t.background, ...(t.background.prints ? { prints: [...t.background.prints] } : {}) };
  if (t.end === 'blocked' && t.dialog) { p.lines.push(...t.dialog); p.dialogLines = t.dialog.length; }
  if (t.end === 'exit') exit(p);
  else settle(p, t.end === 'blocked' ? 'blocked' : 'idle');
}
