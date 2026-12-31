import { describe, expect, it } from 'vitest';
import { ompInputBoxText, ompSetupScreen, readOmpTurn } from '../../src/executors/herdr/omp-screen.ts';

const BAND = ' π > ⬢ fake-1 > 📁 /work > ◫ 20/128K ▶────────';
const box = (input = '') => [BAND, input, '╰─                    ⇧⇥ to change thinking effort'];
const screen = (...lines: string[]) => [...lines, ...box()].join('\n');

describe('omp pane text', () => {
  it('reads completion and its pull request link above the native status-band composer', () => {
    const turn = readOmpTurn(screen(' Paint the shed', '', ' Painted blue.', ' https://github.com/example/repo/pull/42', ' HOPPER_DONE', ' ⏱ 47ms · 20 tok this turn'), 'Paint the shed');
    expect(turn).toMatchObject({ lastMarker: 'done', assistantText: 'Painted blue.\nhttps://github.com/example/repo/pull/42', anchorFound: true });
  });

  it.each(['HOPPER_ASK', 'HOPPER_QUESTION'])('reads %s as a question, not a Claude dialog', (marker) => {
    expect(readOmpTurn(screen('task anchor', '', 'Which colour?', marker), 'task anchor'))
      .toMatchObject({ lastMarker: 'question', assistantText: 'Which colour?' });
  });

  it('reads a blocked report as a wait with its reason', () => {
    expect(readOmpTurn(screen('task anchor', '', 'HOPPER_BLOCKED', 'for: the deployment window', 'until: tomorrow'), 'task anchor'))
      .toMatchObject({ lastMarker: 'wait', wait: { for: 'the deployment window', until: 'tomorrow' } });
  });

  it('does not treat the echoed protocol, composer input, or previous turn as completion', () => {
    expect(readOmpTurn(screen('HOPPER_DONE', 'task anchor'), 'task anchor').lastMarker).toBeNull();
    expect(readOmpTurn(['task anchor', 'Still working.', ...box('HOPPER_DONE')].join('\n'), 'task anchor').lastMarker).toBeNull();
    expect(readOmpTurn(screen('task anchor', 'HOPPER_DONE'), 'task anchor', 1).lastMarker).toBeNull();
  });

  it('keeps Markdown rules in an answer and does not truncate a later marker', () => {
    expect(readOmpTurn(screen('task anchor', 'Summary', '────────────────', 'HOPPER_DONE'), 'task anchor'))
      .toMatchObject({ lastMarker: 'done', assistantText: 'Summary\n────────────────' });
  });

  it('reads a wrapped anchor and an off-screen anchor without dropping the current answer', () => {
    expect(readOmpTurn(screen('a long', ' task anchor', 'Done.', 'HOPPER_DONE'), 'a long task anchor')).toMatchObject({ anchorFound: true, lastMarker: 'done', assistantText: 'Done.' });
    expect(readOmpTurn(screen('Done.', 'HOPPER_DONE'), 'off screen')).toMatchObject({ anchorFound: false, lastMarker: 'done', assistantText: 'Done.' });
  });

  it.each(['HOPPER_FAILED no network', 'HOPPER_PROPOSAL', 'HOPPER_RESEARCH_REPORT', 'HOPPER_AUTH_PENDING'])('keeps the shared protocol marker %s', (marker) => {
    expect(readOmpTurn(screen('task anchor', 'The report.', marker, ...(marker === 'HOPPER_AUTH_PENDING' ? ['tool: codex', 'url: https://example.test/device', 'code: ABCD-EFGH'] : [])), 'task anchor').lastMarker).not.toBeNull();
  });

  it('recognizes empty and unsent input in the native status-band composer', () => {
    expect(ompInputBoxText(box().join('\n'))).toBe('');
    expect(ompInputBoxText(box('a prompt not yet submitted').join('\n'))).toBe('a prompt not yet submitted');
    expect(ompInputBoxText('Setup step 1 of 2\nSelect provider\nEsc skip')).toBeUndefined();
  });

  it.each(['Sign in to your providers', 'Choose your default model', 'Choose glyph mode', 'Choose composer shape', 'Pick a theme', 'Keep omp up to date'])('recognizes the safely skippable setup step: %s', (title) => {
    expect(ompSetupScreen(`omp\nSetup step 1 of 6\n${title}`)).toMatchObject({ dismissible: true });
  });

  it('does not dismiss an unrelated permission dialog or text merely discussing setup', () => {
    expect(ompSetupScreen('Allow deleting the repository?\nEsc cancel')).toBeUndefined();
    expect(ompSetupScreen('I updated the setup documentation.')).toBeUndefined();
    expect(ompSetupScreen('omp\nSetup step 7 of 7\nUnknown approval')).toMatchObject({ dismissible: false });
  });
});
