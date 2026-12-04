// Issue #483: a job blocked on something only a person or the outside world can do ends its turn with
// HOPPER_WAITING and what it waits for. The screen reads it as the job's own wait: never a question, never a
// status note.
import { describe, expect, it } from 'vitest';
import { PROTOCOL_LINES, WAIT_LINE } from '../../src/job-rules/index.ts';
import { FOOTER_ANCHOR, STATUS_NOTE_NUDGE, readTurn } from '../../src/executors/herdr/screen.ts';
import { outcomeOf } from '../../src/executors/print-agent.ts';

const ECHO = ['❯ Push the branch.', `  ${FOOTER_ANCHOR}`];
const WAIT = [
  '● The fix is committed and tested. The push needs write access.',
  '  HOPPER_WAITING',
  '  for: write access to the repository',
  '  until: a background poll of git push --dry-run, which ends when it works',
];
const END = ['✻ Worked for 4s', '──────────────', '❯ ', '──────────────'];
const screen = (...parts: string[][]): string => parts.flat().join('\n');

describe('the wait marker', () => {
  it('the protocol tells a job how to wait, and never to open a question only to wait', () => {
    // Issue #1510: the delivery line names HOPPER_WAITING too; the wait line is the one that tells how.
    expect(PROTOCOL_LINES).toContain(WAIT_LINE);
    const line = WAIT_LINE;
    expect(line).toContain('for:');
    expect(line).toContain('until:');
    expect(line).toContain('Never open a question only to wait');
    // Issue #1037: a wait on its own command names it so in until:.
    expect(line).toContain('until: own command <its id> ends');
    // Issue #1210: a poll is no own command, and a job does not poll for what the hopper does by itself.
    expect(line).toContain('A poll is never a command of your own');
    expect(line).toContain('Never wait in a loop for the hopper to tend, rebase or merge a pull request');
    expect(FOOTER_ANCHOR).toContain('HOPPER_FAILED');
  });

  it('the status note nudge names it', () => {
    expect(STATUS_NOTE_NUDGE).toContain('HOPPER_WAITING');
  });

  it('a turn that ends with it is a wait, with what it waits for and how it will know', () => {
    const turn = readTurn(screen(ECHO, WAIT, END), FOOTER_ANCHOR);
    expect(turn.lastMarker).toBe('wait');
    expect(turn.wait).toEqual({ for: 'write access to the repository', until: 'a background poll of git push --dry-run, which ends when it works' });
    expect(turn.assistantText).toBe('The fix is committed and tested. The push needs write access.');
  });

  it('until: may be left out; markdown around the marker and the field still reads', () => {
    const turn = readTurn(screen(ECHO, ['● Blocked.', '  **HOPPER_WAITING**', '  - For: `a review of the pull request`'], END), FOOTER_ANCHOR);
    expect(turn.lastMarker).toBe('wait');
    expect(turn.wait).toEqual({ for: 'a review of the pull request' });
  });

  it('a check: line names when the hopper checks next, or a time to wake at (issue #1694)', () => {
    const turn = readTurn(screen(ECHO, ['● Waiting on the deploy window.', '  HOPPER_WAITING', '  for: the deploy window', '  on: outside: gated: the deploy window', '  check: after 2h'], END), FOOTER_ANCHOR);
    expect(turn.wait).toEqual({ for: 'the deploy window', on: 'outside: gated: the deploy window', check: 'after 2h' });
    expect(outcomeOf('Waiting.\nHOPPER_WAITING\nfor: the checks\non: pr 8 checks\ncheck: in 10m', 'm', 'c')).toEqual({ kind: 'wait', wait: { for: 'the checks', on: 'pr 8 checks', check: 'in 10m' } });
    expect(WAIT_LINE).toContain('check: in <time>');
    expect(WAIT_LINE).toContain('pr <number> change');
    expect(WAIT_LINE).toContain('check: after <time>');
  });

  it('a field the terminal wrapped goes on to its next line, and the fields after it still read (issue #2090)', () => {
    const wrapped = ['● Waiting on the trunk merge.', '  HOPPER_WAITING', '  for: the trunk merge of PR #95 in Some-Org/infra-code, after which the', '  deploy runs', '  on: outside: gated: trunk merge of PR #95 in Some-Org/infra-code', '  until: a background poll of its state'];
    expect(readTurn(screen(ECHO, wrapped, END), FOOTER_ANCHOR).wait).toEqual({
      for: 'the trunk merge of PR #95 in Some-Org/infra-code, after which the deploy runs',
      on: 'outside: gated: trunk merge of PR #95 in Some-Org/infra-code',
      until: 'a background poll of its state',
    });
    expect(outcomeOf('Waiting.\nHOPPER_WAITING\nfor: the trunk merge of\nPR #95\non: outside: gated: the merge', 'm', 'c'))
      .toEqual({ kind: 'wait', wait: { for: 'the trunk merge of PR #95', on: 'outside: gated: the merge' } });
  });

  it('a wait that names nothing it waits for is no wait: the turn is a status note', () => {
    const turn = readTurn(screen(ECHO, ['● Blocked.', '  HOPPER_WAITING'], END), FOOTER_ANCHOR);
    expect(turn.lastMarker).toBeNull();
  });

  it('markers up to `markersAfter` lines of the turn are the wait already taken: the job went on after it', () => {
    const before = readTurn(screen(ECHO, WAIT), FOOTER_ANCHOR);
    const after = readTurn(screen(ECHO, WAIT, ['● The poll ended: access is granted. Pushed the branch.'], END), FOOTER_ANCHOR, before.outputLines);
    expect(after.lastMarker).toBeNull();
    expect(after.lastLine).toBe('The poll ended: access is granted. Pushed the branch.');
    const done = readTurn(screen(ECHO, WAIT, ['● Pushed.', '  HOPPER_DONE'], END), FOOTER_ANCHOR, before.outputLines);
    expect(done.lastMarker).toBe('done');
  });
});

describe('the wait marker in a print-mode agent\'s answer', () => {
  it('is a wait, with what it waits for, never a status note', () => {
    const text = 'The push needs write access.\nHOPPER_WAITING\nfor: write access to the repository\nuntil: a person grants it';
    expect(outcomeOf(text, 'm', 'c')).toEqual({ kind: 'wait', wait: { for: 'write access to the repository', until: 'a person grants it' } });
  });

  it('without for: it is a status note', () => {
    expect(outcomeOf('Blocked.\nHOPPER_WAITING', 'm', 'c')).toEqual({ statusNote: 'Blocked.\nHOPPER_WAITING' });
  });
});
