// A job's own proxy tokens are masked by value where its text is kept (issue #3391): a checkpoint's session and an
// agent-call record. The pattern for a 32-byte key masks a token's mac only when it holds an upper case letter, a lower
// case letter and a digit; about one mac in 1,500 has no digit, and that token stayed in the checkpoint as it was.
//
// Feature: a job's proxy token appears only where it is kept
//   Scenario: a token whose mac has no digit is masked by value
//   Scenario: a job moved away has a token for each move, and each is masked
import { describe, expect, it } from 'vitest';
import { proxyToken, proxyTokensOf } from '../../src/github-proxy/token.ts';
import { maskHeld, maskSecrets } from '../../src/secrets/mask.ts';

const USER = 'admin';
const JOB = 'job-1';
const macOf = (token: string): string => token.split('.')[2]!;

/** A link key whose token for JOB has a mac with no digit: the form the key pattern does not mask. */
function keyWithNoDigitMac(): string {
  for (let i = 0; i < 100_000; i++) {
    const key = `link-key-${i}`;
    if (!/[0-9]/.test(macOf(proxyToken(key, USER, JOB)))) return key;
  }
  throw new Error('no link key found');
}

describe("a job's own proxy tokens are masked by value (issue #3391)", () => {
  it('a token whose mac has no digit is masked by value', () => {
    const key = keyWithNoDigitMac();
    const token = proxyToken(key, USER, JOB);
    const line = `my token is ${token}`;
    // The gap: no pattern masks it.
    expect(maskSecrets(line)).toContain(token);
    expect(maskHeld(line, proxyTokensOf(key, USER, JOB, 0))).not.toContain(token);
  });

  it('a job moved away has a token for each move, and each is masked', () => {
    const tokens = proxyTokensOf('link-key', USER, JOB, 2);
    expect(tokens).toEqual([0, 1, 2].map((moves) => proxyToken('link-key', USER, JOB, moves)));
    const text = tokens.join(' ');
    for (const token of tokens) expect(maskHeld(text, tokens)).not.toContain(token);
  });
});
