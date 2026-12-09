// Issue #1154: a checkpoint's parts are scrubbed of secrets and compressed again in a worker thread, so a long agent
// session does not hold the hopper's event loop. The worker's answer is the same as the scrub done in place.
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { scrubCheckpoint, scrubParts } from '../../src/engine/checkpoint-scrub.ts';

const GH = `ghp_${'a1B2'.repeat(9)}`;
const session = [JSON.stringify({ type: 'user', message: { content: `export GH_TOKEN=${GH}` } }), 'plain line', ''].join('\n');
const patch = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', `-old ${GH}`, `+new ${GH}`, ''].join('\n');
const taken = { patch: gzipSync(Buffer.from(patch, 'latin1')), session: gzipSync(Buffer.from(session, 'utf8')) };

describe('scrubbing a checkpoint off the event loop', () => {
  it('answers what the scrub in place answers', async () => {
    const off = await scrubCheckpoint(taken);
    const here = scrubParts(taken);
    expect(gunzipSync(off.patch).toString('latin1')).toBe(gunzipSync(here.patch).toString('latin1'));
    expect(gunzipSync(off.session!).toString('utf8')).toBe(gunzipSync(here.session!).toString('utf8'));
  });

  it('masks the secrets the session and the lines the patch adds hold; a removed line stays the base\'s', async () => {
    const off = await scrubCheckpoint(taken);
    const p = gunzipSync(off.patch).toString('latin1');
    expect(p).toContain(`-old ${GH}`);
    expect(p).not.toContain(`+new ${GH}`);
    expect(gunzipSync(off.session!).toString('utf8')).not.toContain(GH);
  });

  it('masks by value each vault secret delivered to the job (issue #1957), which no pattern knows', async () => {
    const held = 'correct horse battery';
    const parts = {
      patch: gzipSync(['--- a/x', '+++ b/x', `-old ${held}`, `+pw=${held}`, ''].join('\n')),
      session: gzipSync(`${JSON.stringify({ message: `it printed ${held}` })}\nplain ${held}\n`),
      held: [held],
    };
    const off = await scrubCheckpoint(parts);
    expect(gunzipSync(off.patch).toString('latin1')).toBe(['--- a/x', '+++ b/x', `-old ${held}`, '+pw=[vault secret, masked]', ''].join('\n'));
    expect(gunzipSync(off.session!).toString('utf8')).toBe(`${JSON.stringify({ message: 'it printed [vault secret, masked]' })}\nplain [vault secret, masked]\n`);
    expect(gunzipSync(scrubParts(parts).session!).toString('utf8')).not.toContain(held);
  });

  it('a checkpoint with no session answers none', async () => {
    const off = await scrubCheckpoint({ patch: taken.patch });
    expect(off.session).toBeUndefined();
  });

  it('rejects a part that is not gzip', async () => {
    await expect(scrubCheckpoint({ patch: Buffer.from('not gzip') })).rejects.toThrow();
  });

  // Issue #2302, part 6: a session's subagent logs are counted with it, a message both hold once, and never kept.
  it('counts the session\'s subagent logs with it, and keeps none of them', async () => {
    const msg = (id: string, out: number, text: string): string => JSON.stringify({ type: 'assistant', requestId: `r-${id}`, message: { id, model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: out } } });
    const parts = { patch: gzipSync(''), session: gzipSync(`${msg('m1', 10, 'main')}\n`), subagents: gzipSync(`${msg('m1', 10, 'main')}\n${msg('a1', 5, 'the subagent text')}\n`) };
    const off = await scrubCheckpoint(parts);
    expect(off.use!.models).toEqual([{ model: 'claude-opus-5-5', turns: 2, input: 2, output: 15, cacheRead: 0, cacheWrite: 0 }]);
    expect(gunzipSync(off.session!).toString('utf8')).not.toContain('the subagent text');
    expect(scrubParts({ ...parts, countOnly: true }).use!.models[0]!.output).toBe(15);
  });

  // Issue #3328: the read as a run ends gives the agent's final answer too, masked, off the event loop.
  it('answers the session\'s final answer, masked, only when asked', async () => {
    const text = 'promote it; the key ghp_' + 'a'.repeat(36) + ' and the vault value s3cret-value-1';
    const session = gzipSync(`${JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text }] } })}\n`);
    const off = await scrubCheckpoint({ patch: Buffer.alloc(0), session, countOnly: true, answer: true, held: ['s3cret-value-1'] });
    expect(off.answer).toMatch(/^promote it; the key /);
    expect(off.answer).not.toContain('a'.repeat(36));
    expect(off.answer).not.toContain('s3cret-value-1');
    expect(scrubParts({ patch: Buffer.alloc(0), session, countOnly: true }).answer).toBeUndefined();
  });
});
