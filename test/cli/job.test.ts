// Issue #3403: every `hopper job <verb> <id>` takes a short id, resolved to the full id before the action's route; `job
// show` says the hold that applies now and its next actions, also when the stored hold is stale; `job list` lists every job.
import { describe, expect, it } from 'vitest';
import { STALE_STAMP_HOLD, jobCall, jobShown } from '../../src/cli-operator-job.ts';
import { QUARANTINED_HOLD } from '../../src/domain/trust-stamp.ts';
import { OperatorRefusal, perform, type Getter } from '../../src/cli-operator-call.ts';

const ID = '3aa9f9d2-1111-4000-8000-000000000000';
const job = (over: Record<string, unknown> = {}) => ({ id: ID, status: 'held', spec: { goal: 'g' }, ...over });
const getter = (j: Record<string, unknown>, startHold: string | null, level: string | null = 'untrusted'): Getter => async (path) => {
  if (path === `/api/jobs/${ID}/stamp`) return { jobId: ID, level, startHold };
  if (path === '/api/jobs/3aa9f9d2' || path === `/api/jobs/${ID}`) return j;
  throw new Error(`unexpected ${path}`);
};

describe('hopper job with a short id (issue #3403)', () => {
  it('resolves the short id, then posts the action to the full id', async () => {
    for (const verb of ['approve-trust', 'unquarantine', 'cancel', 'gate-pass']) {
      const call = jobCall([verb, '3aa9f9d2']);
      expect(await call.post!(getter(job(), null))).toEqual({ path: `/ui/api/jobs/${ID}/${verb}`, body: {} });
    }
    expect(jobCall(['gate-pass', '3aa9f9d2']).role).toBe('admin');
    // A full id is posted as it is, with no read first.
    expect(await jobCall(['rerun', ID]).post!(async () => { throw new Error('no read'); })).toEqual({ path: `/ui/api/jobs/${ID}/rerun`, body: {} });
    const accept = jobCall(['accept', '3aa9f9d2']);
    const get: Getter = async (path, body) => (path === '/api/queue' ? { waiting: [{ id: 'other' }, { id: ID }] } : getter(job(), null)(path, body));
    expect(await accept.body!(get)).toEqual({ jobIds: ['other', ID] });
  });
});

describe('hopper job show (issue #3403)', () => {
  it('a job whose quarantine was lifted but whose trust is too low: holdNow is the trust hold, next is approve-trust', async () => {
    const trustHold = 'trust stamp untrusted is below approved (edit:text): held; a person approves its trust on the job, or cancels it';
    const shown = await jobShown('3aa9f9d2', getter(job({ holdReason: QUARANTINED_HOLD }), trustHold));
    expect(shown).toMatchObject({ id: ID, holdReason: QUARANTINED_HOLD, holdNow: trustHold, trust: { level: 'untrusted', startHold: trustHold } });
    expect((shown.next as { command: string }[]).map((a) => a.command)).toEqual([`hopper job approve-trust ${ID}`, `hopper job cancel ${ID}`]);
  });

  it('a stamp hold the stamp no longer gives says so, with no action to take', async () => {
    const shown = await jobShown(ID, getter(job({ holdReason: QUARANTINED_HOLD }), null, 'approved'));
    expect(shown).toMatchObject({ holdNow: STALE_STAMP_HOLD, next: [] });
  });

  it('a held job of another hold gives its next actions; a running job none', async () => {
    const held = await jobShown(ID, getter(job({ holdReason: 'awaiting acceptance' }), null, 'approved'));
    expect(held.holdNow).toBeUndefined();
    expect((held.next as { command: string }[])[0]!.command).toBe(`hopper job accept ${ID}`);
    expect(await jobShown(ID, getter(job({ status: 'running' }), null, 'approved'))).not.toHaveProperty('next');
  });
});

describe('hopper job list (issue #3403)', () => {
  it('reads GET /api/jobs, and gives each job its full id, short id and a held one\'s next actions', () => {
    const call = jobCall(['list', '--status', 'held,running', '--limit', '5']);
    expect([call.role, call.path]).toEqual(['viewer', '/api/jobs?status=held%2Crunning&limit=5']);
    expect(jobCall(['list']).path).toBe('/api/jobs');
    const listed = call.pick!({ jobs: [job({ holdReason: QUARANTINED_HOLD, source: { title: 'T' } }), job({ status: 'running' })] }) as Record<string, unknown>[];
    expect(listed[0]).toMatchObject({ id: ID, shortId: '3aa9f9d2', status: 'held', title: 'T', next: [{ command: `hopper job unquarantine ${ID}` }, {}] });
    expect(listed[1]).not.toHaveProperty('next');
    expect(() => jobCall(['list', 'extra'])).toThrow();
  });
});

describe('hopper job pick-up --fresh-session (issue #3577)', () => {
  it('sends freshSession true to the re-queue route with the flag, and an empty body without it', async () => {
    const none: Getter = async () => { throw new Error('no read'); };
    expect(await jobCall(['pick-up', ID, '--fresh-session']).post!(none)).toEqual({ path: `/ui/api/jobs/${ID}/requeue`, body: { freshSession: true } });
    expect(await jobCall(['pick-up', ID]).post!(none)).toEqual({ path: `/ui/api/jobs/${ID}/requeue`, body: {} });
  });

  it('refuses --fresh-session on other verbs', () => {
    for (const verb of ['park', 'rerun', 'cancel', 'show', 'end-wait']) expect(() => jobCall([verb, ID, '--fresh-session'])).toThrow(/pick-up <id> \[--fresh-session\]/);
  });

  it('a refusal for want of a fresh-session confirmation names --fresh-session', () => {
    const call = jobCall(['pick-up', ID]);
    const refused = 'refused (409): job x has no agent session to resume: re-queued, it starts a fresh session in its kept work tree, told its question and answer; confirm with freshSession';
    expect(call.refused!(refused)).toMatch(`hopper job pick-up ${ID} --fresh-session`);
    expect(call.refused!('refused (409): other')).toBe('refused (409): other');
  });

  it('perform prints the refusal with the hint', async () => {
    const send: Getter = async () => { throw new OperatorRefusal('refused (409): job x has no agent session to resume; confirm with freshSession'); };
    await expect(perform(jobCall(['pick-up', ID]), send, { out: () => {} })).rejects.toThrow(`hopper job pick-up ${ID} --fresh-session`);
  });
});
