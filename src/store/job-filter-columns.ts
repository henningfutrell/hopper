// The fields a job or failure list filters on, as generated columns (issue #1154). Each filter on a field of the JSON
// body made Postgres cast every row's body to JSON (about 20 KB a job) on every list, while the event loop waited for
// the answer. Postgres computes a generated column at each write of its row, whoever writes it: the build before, which
// names only `status` and `body`, keeps them right too.
import { HELPER_RUN_LABELS } from '../domain/helper-runs.ts';

const GENERATED = (expr: string) => `GENERATED ALWAYS AS (${expr}) STORED`;

export const JOB_FILTER_COLUMNS = `
  ALTER TABLE jobs
    ADD COLUMN follow TEXT ${GENERATED("body::jsonb->'sourceState'->'source'->>'follow'")},
    ADD COLUMN pull_request TEXT ${GENERATED("body::jsonb->'sourceState'->'source'->>'pullRequest'")},
    ADD COLUMN assessed BOOLEAN ${GENERATED("body::jsonb->'assessment' IS NOT NULL")},
    ADD COLUMN dismissed BOOLEAN ${GENERATED("body::jsonb->'dismissedAt' IS NOT NULL")};
  ALTER TABLE failures
    ADD COLUMN problem_id TEXT ${GENERATED("body::jsonb->>'problemId'")},
    ADD COLUMN outcome TEXT ${GENERATED("body::jsonb->>'outcome'")};
  CREATE INDEX failures_problem_id ON failures (problem_id)`;

/**
 * Whether the job is a helper run (issue #3580, `isHelperRun`): its item has the label of a helper. SQL of the labels as they
 * are now: a new helper label needs a migration of its own. The jobs read (`GET /api/jobs`) leaves them out by this.
 */
export const HELPER_RUN_SQL = `COALESCE(${HELPER_RUN_LABELS.map((l) => `(body::jsonb->'source'->'labels') @> '${JSON.stringify([l])}'::jsonb`).join(' OR ')}, false)`;

/** Tenant migration 142 (issue #3580): the `helper_run` column. */
export const JOB_HELPER_RUN_COLUMN = `ALTER TABLE jobs ADD COLUMN IF NOT EXISTS helper_run BOOLEAN ${GENERATED(HELPER_RUN_SQL)}`;
