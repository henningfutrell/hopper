// `hopper guide` (issue #3403, design.md "The hopper guide"): what the hopper can do, and what a person or an agent with
// no prior context does in each case — how to run the CLI, how to name a job, what to read, why a job is held and the
// command that clears each hold, who may run it, and how to update the hopper. Needs no database: it prints text only.
import { holdActions } from './domain/hold-actions.ts';
import { HERDR_INSTALL_PATH } from './domain/herdr-install.ts';
import { QUARANTINED_HOLD, STAMP_MISSING } from './domain/trust-stamp.ts';
import { SHORT_ID_LENGTH } from './domain/job-id-start.ts';
import { PUBLISHED_IMAGE } from './update/update-commands.ts';

/** One line of the holds table: the start of the hold reason, and the first command `holdActions` gives for it. */
function holdLine(reason: string, example: string): string {
  const [first] = holdActions('<id>', example);
  return `  - "${reason}"\n      ${first!.command}\n      who: ${first!.who}`;
}

const HOLDS = [
  holdLine('quarantined by a person', QUARANTINED_HOLD),
  holdLine('trust stamp <level> is below <level> (…): held; a person approves its trust on the job', 'trust stamp untrusted is below approved (edit:text): held; a person approves its trust on the job, or cancels it'),
  holdLine('trust stamp <level> is below <level>: held; a person approves its item in Intake', 'trust stamp untrusted is below approved: held; a person approves its item in Intake, or cancels it'),
  holdLine('queued before trusted origins', 'queued before trusted origins: held until its issue is judged'),
  holdLine('trust stamp … (intake strictness …)', 'trust stamp approved is below trusted (intake strictness strict at the repository): held'),
  holdLine('no trust stamp / its trust stamp does not match the job', STAMP_MISSING),
  holdLine('its item changed since the snapshot', 'its item changed since the snapshot: keep the original, accept the new text, or cancel'),
  holdLine('awaiting acceptance', 'awaiting acceptance'),
  holdLine('held by problem: <title>', 'held by problem: <title>'),
  holdLine('held at the blast-radius gate', 'held at the blast-radius gate: <why>'),
  holdLine('any other hold (no free lane, a machine, a budget, a sandbox)', 'no free lane'),
].join('\n');

export const GUIDE = `hopper guide: what the hopper can do, and what to do in each case.
For a person or an agent with no prior context. Each command below prints JSON.

1. RUN THE CLI
  The CLI runs where the hopper runs: in its container. The host has no "hopper" command, so a bare "hopper"
  there (WSL too) gives "command not found". On the host of a compose install:
    podman exec "$(podman ps -q --filter label=com.docker.compose.service=hopper)" hopper <command>
  or, in the folder that holds compose.yaml:
    podman compose exec hopper hopper <command>
  With Docker, use docker in place of podman. From Windows: scripts/hopper.cmd or scripts/hopper.ps1
  (docs/deploy.md "The hopper CLI from Windows"). On Kubernetes:
    kubectl exec -n <namespace> deploy/hopper -- hopper <command>
  Without the database (another machine, or an agent): a grant. A person mints it with
    hopper token mint --label <who uses it> --preset <id> [--box]
  Keep its refresh token in a file (mode 600), set HOPPER_REFRESH_TOKEN_FILE to that file and HOPPER_URL to the
  hopper. Then the operator actions act with that grant. Exit codes: 0 done, 2 refused or wrong usage (the
  message says why and what to do), 1 a failure.

2. NAME A JOB
  A job's id is a UUID. Every "hopper job <verb> <id>" takes the full id or the short id: its first
  ${SHORT_ID_LENGTH} characters or more, as the UI shows it. Fewer than ${SHORT_ID_LENGTH} characters name no job.
  Find a job's id:
    hopper job list [--status held]       every job, newest first, in any state: id, shortId, status, title
    hopper queue list                     the waiting jobs only (queued and held), first to run first
    hopper search <words>                 every job, by its words
  With more than one user, --user <id> names whose jobs.

3. READ (the viewer role; these change nothing)
    hopper job list | hopper job show <id> | hopper job stamp <id>
    hopper queue list | hopper waiting list | hopper question list | hopper intake list
    hopper problem list | hopper handoff list | hopper failure list | hopper prs | hopper repo list
  API: GET /api/queue, GET /api/jobs, GET /api/jobs/<id or short id>, GET /api/jobs/<id>/stamp.

4. WHY A JOB IS HELD, AND WHAT CLEARS IT
  hopper job show <id> says:
    holdReason   why the hopper held the job at its last decision step
    trust        the job's trust level, and the hold its trust stamp gives now (startHold)
    holdNow      the hold that applies now, when it is not holdReason (for example, a quarantine was lifted)
    next         each action that clears the hold: what it does, its command, its route, and who may run it
  hopper queue list and hopper job list give "next" for each held job too.
  A quarantine and a lowered trust are two holds. "unquarantine" lifts only the quarantine: the job gets back
  the trust level it had before. When that level is too low too (for example "untrusted (edit:text)"), the
  next hold is the trust hold, and "approve-trust" clears it. Run hopper job show <id> again after each action.
  Each hold, and the first command that clears it:
${HOLDS}
  Each hold also clears with "hopper job cancel <id>": the job ends with no work done.

5. WHO MAY ACT
  viewer: reads. operator: the job actions, questions, intake, problems. admin: settings, the gate, keys.
  The CLI in the hopper's container acts as the operator CLI, with the database's trust.
  An agent with a grant acts within that grant's role and scopes. A box action (start a job, approve a job's
  trust, lift a quarantine, approve an intake card, run a command, merge) also needs a grant minted with
  --box. An agent that holds such a grant may run these actions itself: it does not need a person's click.
  A job's own proxy token is no grant: a job never clears a hold, of its own or of another job.

6. UPDATE THE HOPPER
  On the host, not in the container:
    podman run --rm --pull=always ${PUBLISHED_IMAGE}:<channel> hopper update skill
  prints the update steps: the one update command, which backs up the database first, the checks after it,
  and how to go back (the image before, and the database restore). The running hopper serves the same text
  at GET /api/update/skill. On Kubernetes, the same command prints the helm steps.
    hopper update drift                   after an update: how the running stack differs from its compose file
  Channels and promotion: docs/deploy.md "Update channels and promotion".

7. ADD A MACHINE, AND INSTALL HERDR
  herdr-claude, herdr-omp and omp jobs run only where herdr is installed. Without it the hopper answers 412 with the code
  "herdr-required", on a job, on a refused edit and as a problem. Each names the one line to run on that machine
  (Linux, macOS, or a WSL2 distro), as the user its jobs run as:
    curl -fsSL '<hopper URL>${HERDR_INSTALL_PATH}' | sh
  It installs herdr, puts it on PATH and checks it. Run it as often as you like. It worked only when its last line
  starts with "herdr-install: ok". Do not install herdr another way. Then do what the refusal says: save the edit
  again, or hopper problem resolve <id>, which runs the held jobs again.
  To add a computer: run that line there first, then the line that Machines, Add machine shows.

8. MORE
  hopper help: every command. The API reference: /docs/ on the running hopper.
  docs/deploy.md, docs/design.md, docs/glossary.md.
`;
