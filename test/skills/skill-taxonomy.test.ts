// Issue #3294 part 3: the built-in skill catalog is read through the behavior taxonomy. A skill the taxonomy leaves out is
// not in the catalog a job lists, and a job that asks for it is told no, with the reason. `work` is required.
import { describe, expect, it } from 'vitest';
import { proxyToken } from '../../src/github-proxy/index.ts';
import { createSkillBroker, type SkillUser } from '../../src/skills/index.ts';
import { catalogText } from '../../src/skills/catalog.ts';
import type { Job, NewEvent } from '../../src/domain/types.ts';

const KEY = 'test-link-key';
const bearer = `Bearer ${proxyToken(KEY, 'u1', 'job-1')}`;

function broker(skillsOn?: readonly string[]): { handle: (body: unknown) => Promise<{ status: number; text: string }>; events: NewEvent[] } {
  const events: NewEvent[] = [];
  const user = {
    id: 'u1',
    holds: () => true,
    job: (id: string) => (id === 'job-1' ? { id, status: 'running' } as unknown as Job : undefined),
    record: (e: NewEvent) => { events.push(e); },
    box: () => ({ secrets: [] }),
    ...(skillsOn ? { skillsOn: () => skillsOn } : {}),
  } as unknown as SkillUser;
  const b = createSkillBroker({ user: () => user, decide: () => Promise.reject(new Error('no access in this test')), log: () => {}, newId: () => 'r1' });
  return { handle: (body) => b.handle(bearer, body), events };
}

describe('the skill catalog under the behavior taxonomy', () => {
  it('lists only the skills the taxonomy names', async () => {
    const all = await broker().handle({});
    expect(all.text).toMatch(/^topology: /m);
    const some = await broker(['work', 'github', 'help']).handle({});
    expect(some.status).toBe(200);
    expect(some.text).toMatch(/^github: /m);
    expect(some.text).toMatch(/^work: /m);
    expect(some.text).not.toMatch(/^topology: /m);
    expect(some.text).not.toMatch(/^sandbox: /m);
    expect(catalogText(['help'])).toMatch(/^help: /m);
    expect(catalogText(['help'])).not.toMatch(/^github: /m);
  });

  it('refuses a skill the taxonomy leaves out, with the reason, and loads one it names', async () => {
    const b = broker(['work', 'help']);
    const no = await b.handle({ name: 'topology' });
    expect(no.status).toBe(403);
    expect(no.text).toMatch(/^no: the skill topology is off in the behavior taxonomy/);
    expect(b.events.at(-1)).toMatchObject({ type: 'skill.refused', jobId: 'job-1' });
    const sandbox = await b.handle({ name: 'sandbox', needs: 'read/cluster/prod', why: 'read the pods' });
    expect(sandbox.status).toBe(403);
    expect((await b.handle({ name: 'help' })).status).toBe(200);
  });

  it('reads an alias as the skill it names', async () => {
    expect((await broker(['work']).handle({ name: 'orchestrate' })).status).toBe(200);
  });

  it('leaves a skill the hopper does not have to its own answer', async () => {
    expect((await broker(['work']).handle({ name: 'no-such-skill' })).status).toBe(404);
  });
});
