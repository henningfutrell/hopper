// Stuck problems (issue #3348, design.md "Stuck problems"): no problem holds jobs for good. A problem with no check of its
// own — here a cause a person named, with the hold decision — whose cause nothing saw again for the stuck time lets one
// probe job through. The probe finishes: the problem resolves by its probe, and every job it holds runs. The probe fails
// the same way: the problem stays open, the failure counts, and no other job starts.
//
// Feature: a stuck problem lets a probe job through
//   Scenario: the probe finishes
//     Then the problem resolves by its probe, and the jobs it held run
//   Scenario: the probe fails the same way
//     Then the problem stays open, its probes count 1, and the other held job stays held
//
// Feature: a Login expired problem checks itself
//   Scenario: the usage source of its machine reads the agent signed in
//     Then the problem resolves by its check, though the check never saw the agent signed out, and the held job runs
import { afterEach, describe, expect, it } from 'vitest';
import type { SettableUsageSource } from '../../src/domain/ports.ts';
import type { Account, FailuresView, Problem } from '../../src/domain/types.ts';
import { signatureOf } from '../../src/failures/signature.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
let cleanup: (() => void) | undefined;

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  cleanup?.();
});

const MESSAGE = 'HOPPER_FAILED the seat lost its toolchain';
const failuresOf = async (a: TestApp): Promise<FailuresView> => (await a.api<FailuresView>('GET', '/api/failures')).body;

/** A hold problem of a named cause, with no check of its own. */
async function openProblem() {
  const db = tempDbPath();
  cleanup = db.cleanup;
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(4) } });
  apps.push(a);
  const token = await a.login();
  const named = await a.ui('/ui/api/failures/causes', { signature: signatureOf(MESSAGE).signature, name: 'Seat toolchain', decision: 'hold' }, { token });
  expect(named.status).toBe(200);
  const failed = await a.pull({ op: 'fail', message: MESSAGE });
  await a.waitForStatus(failed.id, 'failed');
  const problem = await waitFor(async () => (await failuresOf(a)).problems.find((p) => p.status === 'open' && p.jobIds.includes(failed.id)), { what: 'its problem' });
  expect(problem).toMatchObject({ decision: 'hold', title: expect.stringMatching(/^Seat toolchain/) });
  expect(problem.confirmedAt).toBe(problem.openedAt);
  return { a, problem };
}

/** Its cause last seen `agoMin` minutes ago: the sweep, which runs by itself, finds it stuck from now on. */
const seenAgo = (a: TestApp, problem: Problem, agoMin: number): void => {
  const ago = new Date(Date.now() - agoMin * 60_000).toISOString();
  a.user().store.problems.update(problem.id, { openedAt: ago, confirmedAt: ago });
};

const problemOf = (a: TestApp, id: string): Problem => a.user().store.problems.get(id)!;
const viewOf = async (a: TestApp, id: string) => (await failuresOf(a)).problems.find((p) => p.id === id);

describe('a stuck problem (issue #3348)', () => {
  it('lets one probe job through; it finishes, so the problem resolves by its probe and the held jobs run', async () => {
    const { a, problem } = await openProblem();
    const held = await a.pull({ op: 'echo' });
    expect((await a.waitForStatus(held.id, 'held')).holdReason).toBe(`held by problem: ${problem.title}`);
    expect((await viewOf(a, problem.id))?.stuck).toBeUndefined();

    seenAgo(a, problem, 120);
    await a.user().failures.sweep();
    await a.waitForStatus(held.id, 'finished');
    const resolved = await waitFor(async () => (await a.events('types=failure.resolved')).find((e) => e.data.problemId === problem.id), { what: 'the problem resolved' });
    expect(resolved.data).toMatchObject({ by: 'probe', released: 1 });
    expect(problemOf(a, problem.id)).toMatchObject({ status: 'resolved', resolvedBy: 'probe', probedAt: expect.any(String) });
  });

  it('a probe that fails the same way keeps the problem, counts it, and holds the other jobs', async () => {
    const { a, problem } = await openProblem();
    const probe = await a.pull({ op: 'fail', message: MESSAGE });
    await a.waitForStatus(probe.id, 'held');
    const other = await a.pull({ op: 'echo' });
    await a.waitForStatus(other.id, 'held');

    seenAgo(a, problem, 120);
    expect((await viewOf(a, problem.id))?.stuck).toBe(true);
    await a.user().failures.sweep();
    await a.waitForStatus(probe.id, 'failed');
    const after = await waitFor(async () => { await a.user().failures.sweep(); const p = problemOf(a, problem.id); return p.probes === 1 ? p : undefined; }, { what: 'the probe counted' });
    expect(after).toMatchObject({ status: 'open', jobIds: expect.arrayContaining([probe.id]) });
    expect(after.probe).toBeUndefined();
    // Its cause was seen just now: not stuck, and no next probe yet.
    expect((await viewOf(a, problem.id))?.stuck).toBeUndefined();
    await a.user().failures.sweep();
    expect(problemOf(a, problem.id).probe).toBeUndefined();
    expect((await a.job(other.id)).status).toBe('held');
  });

  it('a problem whose cause was seen within the stuck time lets no probe through', async () => {
    const { a, problem } = await openProblem();
    const held = await a.pull({ op: 'echo' });
    await a.waitForStatus(held.id, 'held');
    seenAgo(a, problem, 10);
    await a.user().failures.sweep();
    expect(problemOf(a, problem.id).probe).toBeUndefined();
    expect((await a.job(held.id)).status).toBe('held');
  });
});

describe('a Login expired problem (issue #3348)', () => {
  it('resolves by its check once the usage source of its machine reads the agent signed in', async () => {
    let account: Account = { service: 'claude', detail: { machine: 'local' } };
    const source: SettableUsageSource = { name: 'claude-local', poll: async () => [], set: () => [], state: () => ({ account, accountReadAt: new Date().toISOString() }) };
    const db = tempDbPath();
    cleanup = db.cleanup;
    const a = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(4) }, seams: { perUser: () => ({ fakeUsage: source }) } });
    apps.push(a);
    const failed = await a.pull({ op: 'fail', message: 'claude: Not logged in · Please run /login' });
    const problem = await waitFor(async () => (await failuresOf(a)).problems.find((p) => p.status === 'open' && p.jobIds.includes(failed.id)), { what: 'its problem' });
    expect(problem).toMatchObject({ causeId: 'login-expired', decision: 'hold' });
    const held = await a.pull({ op: 'echo' });
    await a.waitForStatus(held.id, 'held');
    // No identity read: the check cannot tell, and the problem stays.
    await a.user().failures.sweep();
    expect(problemOf(a, problem.id).status).toBe('open');

    account = { service: 'claude', identity: 'seat@example.com', detail: { machine: 'local' } };
    await a.user().failures.sweep();
    const resolved = await waitFor(async () => (await a.events('types=failure.resolved')).find((e) => e.data.problemId === problem.id), { what: 'the problem resolved' });
    expect(resolved.data).toMatchObject({ by: 'check' });
    await a.waitForStatus(held.id, 'finished');
  });
});
