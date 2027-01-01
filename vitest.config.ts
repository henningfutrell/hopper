import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { containerRuntime, testExclude } from './test/support/host-services.ts';

export default defineConfig({
  // The UI's own alias, so happy-dom tests can render ui/src (test/ui/questions.test.ts).
  resolve: { alias: { '@': fileURLToPath(new URL('./ui/src', import.meta.url)) } },
  test: {
    // packages/work-engine keeps its own tests beside its src/ (issue #3592).
    include: ['test/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
    // HOPPER_TEST_HOST_SERVICES=0 leaves out the tests that need docker, sshd or LDAP (the pull request check, issue #672);
    // no container runtime leaves out every test that starts a container, and says so (issue #1038).
    // The cloud acceptance tests (issue #1956) run on their own: `npm run test:cloud`, vitest.cloud.config.ts. So do the
    // crash tests (issue #1954): `npm run test:crash`, vitest.crash.config.ts.
    exclude: [
      ...testExclude(process.env, { runtime: containerRuntime(process.env), say: (line) => console.warn(line) }),
      'test/cloud-acceptance/**',
      'test/crash/**',
    ],
    testTimeout: 15000,
    pool: 'forks',
    // One run root as TMPDIR, and teardown of all the run left (test/support/run.ts, first: its
    // teardown runs last); one Postgres for the run (test/support/postgres.ts); isolated HOME and
    // loopback-only fetch in every worker (test/support/isolate.ts); 45 s for each test under test/integration/
    // (test/support/integration-timeout.ts, issue #2948).
    globalSetup: ['test/support/run.ts', 'test/support/postgres.ts'],
    setupFiles: ['test/support/isolate.ts', 'test/support/integration-timeout.ts'],
  },
});
