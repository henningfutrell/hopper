# Writing a hopper plugin

Short guide for authors. The contract is `docs/design.md` "Plugin contract"; the words are
`docs/glossary.md`; the types are `src/plugins/sdk.ts` (`hopper/plugin`).

## Where it lives

- One directory per plugin under the **plugin dir**, `$HOPPER_PLUGIN_DIR/<id>/`, holding `index.ts` (run by Node's type stripping) or `index.js`.
- The plugin dir has no default. Set `HOPPER_PLUGIN_DIR` (in `daemon.env` on the host install;
  e.g. `/srv/hopper/plugins`) to use custom plugins; unset, there are none.
- Loaded at daemon start. A broken plugin is refused with its error in `/api/plugins`; the daemon
  still starts. A custom id equal to a built-in id is refused.
- It runs only once the plugins config names it. The plugins config is a config record in the
  database, edited in the UI: Plugins → the role → **Add** an instance of it (a list role)
  or select it (a one-instance role), then set its options in the instance form. Every option is
  edited there, command-bearing ones too. An instance is `{ "name": <instance>, "plugin": <id>,
  "options": { … } }` in the role's section (`router`, `queueSorter`, `escalationLevels`,
  `executors`, `jobSources`, `machines`, `usageSources`, `notifiers`, `vaultBackends`, `memoryBackend`, `monitors`, `browserDrivers`, `gateways`, `policies`, `taxonomy`, `advisors`, `uiChecks`, `signalFormats`, `changeClassifiers`). Every change applies when it is
  saved, without a restart; the escalation levels are a list in order, lowest first.

## From the plugin store

A new hopper reads the default plugin store, which the hopper's Pages site publishes
(`https://henningfutrell.github.io/hopper/plugin-store.git`: the example plugins of this repository). An
admin of the hopper names another git repository holding `plugin-store.yaml`, goes back to the default,
or sets none, on the **Plugin store** card (Plugins view). The change is kept in the database and applies
at once, without a restart (design.md "Plugin store"). The card lists what the plugin store offers and installs it:
Install, Update (the store's directory changed), Remove (refused while the plugins config names it).
An installed plugin is a custom plugin like any other; it runs once the plugins config names it. It needs no
plugin dir: what is installed is kept in the database and its code is unpacked into the work dir,
restored from the plugin store at start, so an ephemeral container keeps its plugins. A plugin in the
plugin dir is never replaced or removed from the UI.

This repository is a plugin store: its `plugin-store.yaml` lists `examples/plugins/`. To publish your
own, list each plugin in a repository's `plugin-store.yaml`, then name the repository on the card:

```yaml
version: 1
plugins:
  - { id: my-plugin, role: executor, describe: What it does, path: plugins/my-plugin }
```

`path` is the plugin's directory (with its `index.ts` or `index.js`); its module must declare the same
`id` and `role`. No `npm install` runs: a store plugin imports `node:` builtins and its own files, or
ships its `node_modules`.

## How to write one

Start from `examples/plugins/<role>/<id>/index.ts` — one minimal runnable plugin per role. Copy
the directory into the plugin dir and change it.

- Default export: `{ id, role, describe, version?, contract?, options?, detect, choices?, create } satisfies PluginDefinition<'<role>', Options>`.
  Give the options type (second parameter) so `options` is typed in `create`.
- Declare `version` (your plugin's own version, such as `1.0.0`, no spaces) and `contract: 1` (the plugin contract
  version it is written for, design.md "One plugin model"). The Plugins view shows both on the Custom plugins card. A
  contract newer than the hopper's, or older than the oldest it runs, is refused at load and at a plugin store install.
  With no `contract`, the plugin runs in compatibility mode, and the UI says so.
- Import from hopper **type-only**: `import type { … } from 'hopper/plugin'` (erased at
  runtime). Otherwise only `node:` builtins, unless the directory ships its own `node_modules`.
- Erasable TypeScript only (no enums, namespaces, parameter properties); relative imports carry `.ts`.
- `options: (z) => z.object({ … })` uses the `z` passed in (zod 4). Give **every option a default**:
  the catalogue and `plugin:check` parse `{}`.
- `create(ctx, options)`: `ctx` has `clock`, `logger`, `env(name)`, `dataDir`, `scratchDir`, `instanceName`, plus
  the role's own fields (a job source's `knownKeys`/`rerunnable`/`rejections`, a machine source's `executors()` and
  `target(machine)` — the hopper's own way to reach an attached machine (issue #74)). The router
  gets nothing more: its advice is always applied (issue #211). A usage source's `poll` must answer at once from what it already has (every Decision polls it); it may add `state()` (when it last read, why it has no readings, its account) and `stop()`. It may also add `collect({ since, lookbackFrom, signal })` and so be a **usage collector** (issue #3076 part 6, design.md "Usage pull, part 6"): it answers `{ calls, watermark, more? }`, the model calls (`CollectedCall`: the counts and identifiers of a usage event, with `harness`, `provider`, `account`, `machineId` where it knows them) after the watermark it is given (undefined at the first, then read from `lookbackFrom`), and its new watermark, any string of its own. It must not call a model; it reads only what the user already granted. While an admin has it on (Settings → Usage pull), the hopper calls it every interval and keeps the calls as usage events of no job. The fixture `test/plugins/fixture-usage-collector/index.js` is a whole collector. A reading limits every job unless it names `executors`: the executor instances whose jobs its budget limits — one agent framework's, so another framework's jobs run on. A job source and a machine source must call themselves
  `ctx.instanceName`.
- A **queue sorter** (`examples/plugins/queue-sorter/word-first/`) gets every waiting job with its
  effective priority and returns job ids, synchronously, once per Decision. Ids it leaves out run
  after the ones it names, in the decider's own order. It never holds a job.
  A throw, or anything but distinct ids of the jobs it was given, falls back to the built-in
  `priority` for that call (shown in `/api/plugins` `queueSorter.fallback`). It is also the
  **pre-sort** of the queue gate: given the jobs not yet accepted, its order is the Pre-sorted column,
  and an optional `reject(entries)` returns `{ jobId, reason }[]` — the jobs it turns away. The gate
  auto-accepting applies them as jobs arrive; in review they are shown, and Accept pre-sort applies
  them. A throw, or anything but `{ jobId, reason }` of the given jobs, rejects nothing for that call.
  `word-first` shows both.
- A **memory backend** (issue #3174 part 3, design.md "The memory backend") keeps the repository memory entries:
  `list(repo?)`, `get(id)`, `put(entry)`, `remove(id)`, synchronously, each entry kept whole. Its `ctx.memoryDatabase` is
  the hopper's own database store, the built-in `database`. A backend kept elsewhere loads its copy in `create` and answers
  from it. A throw is answered by the database for that call (shown in `/api/plugins` `memoryBackend.fallback`).
- A **taxonomy** (issue #3294, design.md "The behavior taxonomy", `examples/plugins/taxonomy/json-taxonomy/`) gives the
  **behavior taxonomy**: `taxonomy()` answers `{ roles, catalogs }`, each entry `{ id, title }`. It may leave a role out, which turns that
  role off (no instance of it runs; the router, the queue sorter and the memory backend run their built-in one), but not
  `executor` or `taxonomy`. It names only
  roles and behaviors the hopper implements; it may leave a catalog entry out, which turns that behavior off (a UI audit check
  not run, a Signal format refused, a change kind's files read as code, an advice action read as `proceed_full`, a skill not
  offered to a job, a harmless UI audit action that then needs the target's allow list), and give each its own title. A
  catalog it leaves out keeps all its entries on; a catalog it names with no entries is all off. It cannot leave out `code`,
  `sensitive`, `proceed_full`, the `work` skill, a policy point or a gateway boundary. It is read once when the instance is built. A throw, no answer in 10 s, or a taxonomy the checks refuse is stood in for by the
  built-in `default-taxonomy` (shown in `/api/plugins` `taxonomy.fallback`).
- A **monitor** (issue #3231 part 2, design.md "The monitor role", `examples/plugins/monitor/http-status/`) reads one target
  for a job that waits with `on: monitor <instance> <target>`. `watch(target)` answers `{ fields, url?, ended? }`: `fields`
  are at most 32 short values (a string of at most 200 characters, a finite number, a boolean or null) — never a secret, and
  a hash of long text, never the text —; `ended` says, in a few words, that the target is gone or done. The hopper makes the
  fingerprint and wakes the job when a field changes or the target ended. An optional `check(target)` refuses a target before
  any read. A throw, or no answer in 30 s, is a broken check, tried again later. Read only what the options name: a target
  is the job's text, so never fetch a URL a job names as it is.
- A **browser driver** (issue #3231 part 3, design.md "The browser-driver role", `examples/plugins/browser-driver/json-browser/`)
  is how the UI audit loop reaches a browser. `browser` says which kind of browser server it speaks to (`playwright`,
  `puppeteer`, `selenium`); `connect(endpoint)` opens one session on the server at `endpoint` and answers a `BrowserDriver`
  (`open(url)`, `act(action)`, `close()`, and the optional `fillSecret(selector, value)`, issue #3232 part 9), each of `open`
  and `act` answering a `UiObservation`. `fillSecret` types a target's login into one field: never log or keep the value. A
  driver without it runs only targets with no login. Never start a browser in the
  plugin: the server runs in a box or on Kubernetes, and its caller names the endpoint. The hopper checks each answer (at most
  1000 controls a page, no page text but the title) and ends a call after 60 s.
  The built-in `playwright` driver (issue #3232 part 7, `src/plugins/browser-driver/playwright/`) connects Playwright's own
  client to a Playwright browser server (`scripts/browser-server/Dockerfile`) of the same version. The built-in `puppeteer`
  driver (part 8) connects `puppeteer-core` to a Chrome DevTools endpoint, and the built-in `selenium` driver asks a WebDriver
  server (a Selenium hub or node) for a session through `selenium-webdriver`; each is a target's driver only while an admin
  turned it on in Settings → UI audit. All three send the same page reader (`src/plugins/browser-driver/observe-dom.ts`).
- A **gateway** (issue #3231 part 4, design.md "The gateway role", `examples/plugins/gateway/deny-list/`) judges untrusted
  text after the hopper's prompt filters, while the `promptFilters` security control covers the job. `inspect(request)`
  answers `{ remove: [{ line, label }] }`: the lines to take out, by index from 0, each with a short label (lowercase letters,
  digits and `-`). The hopper replaces each with a marker that names your instance and the label; you cannot rewrite text.
  `boundaries` says which boundaries you judge (absent: `intake`). A throw, an answer out of bounds, or no answer in 30 s
  holds the job: the gateway fails closed. Run a guard model in a box or on Kubernetes, never in the plugin's process.
- A **policy** (issue #3176 part 19, design.md "The policy hook", `examples/plugins/policy/policy-rules/`) permits or forbids
  a job's act at a decision point, while the `policyHook` security control is on: `a2a` (a job's session message, park or
  pick-up of another job) and `mcp-relay` (a job's call to an MCP server through the relay). `decide(request)` gets Cedar's
  shape — `principal`, `action`, `resource`, `context` — and answers `{ decision: 'permit' | 'forbid', reason? }` (reason at
  most 200 characters). `points` says which points you decide (absent: all). The hopper's own checks run first; you can only
  forbid more. A throw, an answer out of bounds, or no answer in 5 s forbids the act. Run a Cedar or Dogwood engine in the
  plugin, or call one in a box.
- An **advisor** (issue #3293, design.md "The advisor role", `examples/plugins/advisor/a11y-reviewer/`) is a persona the UI
  audit loop asks about each UI state it visits. `persona` says who it is: `title`, `focus` (`design`, `accessibility`,
  `security`, `content`, `other`), `summary`, `references` and `profile`. `review(subject)` gets the state's route and UI
  observation (with `pageHeight`, `viewportHeight` and `colors` when the driver measured them) and answers
  `{ findings: [{ rule, problem, why, alternative, reframe? }] }`: at most 20, each part at most 300 characters, no person's
  name (a finding can become an issue). `subjects: []` turns it off. A throw, an answer out of bounds, or no answer in 30 s
  gives no finding; the slice is kept. The built-in `designer` is the default; run a model in a box or call a service, never
  in the plugin's process.
- A **UI check** (issue #3294 part 5, design.md "The UI check role", `examples/plugins/ui-check/title-check/`) is what the UI
  audit loop looks for on each visit of a UI state. `inspect(visit)` gets the target, the state (`id`, `route`, `visits`,
  `neverEnabled`, `via`), the UI observation, the target's `slowMs` and how many actions the safe-action guard allows there,
  and answers at once `[{ detail, onFrom? }]`: at most 50, each `detail` 1–1000 characters, which the hopper scrubs to 300.
  `onFrom: true` puts the finding on the state the visit came from (a broken link is on the page that holds it). It does no
  I/O and answers no promise: a check that must read or ask something is an advisor. A throw or an answer out of bounds gives
  no finding on that visit; the slice is kept. The nine mechanical checks (`console-error`, `failed-request`, `broken-link`,
  `dead-end`, `accessibility`, `layout`, `slow-state`, `never-enabled`, `needs-role`) are bundled plugins of this role, each
  named after its check, and the default. A target's `checks` names the instances it runs; never `advisor`.
- A **Signal format** (issue #3294 part 6, design.md "The Signal format role", `examples/plugins/signal-format/bearer-alert/`)
  says how a signed webhook's deliveries are signed and what their body is. It gives `header` (lower case), `secretFrom`
  (`hopper` or `provider`), `signed(secret, body, signature, at?)` (only `true` holds; `at` has the headers and the time now),
  `read(json, headers, secret?)` (`{ delivery }`, `{ skip }`, `{ answer }` or `{ error }`) and, if the service shows the
  answer, `acknowledge(kept)`. It answers at once and does no I/O. A signature check that throws or answers anything but
  `true` does not hold; a read that throws or answers out of bounds is a 400, never a Signal. A delivery has the bounds of the
  hopper's own JSON (`id` printable ASCII up to 200, `title` up to 300, at most 20 links and 20 labels). The nine formats
  (`hopper`, `sentry`, `pagerduty`, `cloudwatch`, `dynatrace`, `slack`, `teams`, `zoom`, `transcript`) are bundled plugins of
  this role, each named after its format, and the default. A `signed-webhook` job source's `format` names the instance.
- A **change classifier** (issue #3294 part 7, design.md "The change classifier role",
  `examples/plugins/change-classifier/path-prefixes/`) says what kind of change a followed pull request is. It gives
  `contentNeeded(rule, files)` (the changed files whose lines it needs; the hopper reads them) and `classify(rule, files,
  lines)` (`{ kind, why }`, the kind one of `docs`, `tests`, `low_risk`, `code`, `sensitive`). It answers at once and does no
  I/O. A throw, a promise, no answer or another kind makes the change `sensitive`; why is kept to five reasons of 300
  characters. The built-in change kinds are the bundled plugin `change-kinds`, the default. A change rule's `classifier`
  (Yolo mode → change rules) names the instance; the kind's merge gate stays the rule's.

## Agent and model calls

A plugin that asks a model uses `ctx.agentCall(ask)` (issue #3317, design.md "Agent-call records"). Do not call a provider's
API or start an agent CLI yourself: the hopper keeps a record of each call made through this function, and a call made
another way is not in the audit.

- `ask`: `prompt`, `tier` (`cheap`, the default, or `strong`; issue #3329), `model` and `effort` (optional: the plugin's own
  wish, a model name or alias the local `claude` CLI takes), `jsonSchema` (the
  literal draft-07 JSON Schema of the answer, an object), `timeoutMs` (default 180000), `signal` (optional), and where the
  call belongs when it is made for one job: `jobId`, `repo` (`owner/name`), `issue`, `project`.
- The hopper runs the prompt through the local, signed-in `claude` CLI in print mode, locked down: no tools, no MCP, no
  settings, no session, in the plugin's scratch dir. The answer is bound to `jsonSchema`.
- The hopper's **agent routes** (Settings → Agent routes, design.md "Agent routes") pick the model and effort for the plugin's
  caller `plugin:<id>` and its tier, else those of `plugin:*`. A route that names no model takes the ask's, else the tier's
  (`haiku`, `sonnet`). When the routed agent fails, the call takes the route's fallback, and the record says so. Name a tier, and
  leave the model to the route.
- It answers `{ output, model, costUsd }` — the schema-valid output, the model that served it and the cost in USD when the
  CLI said it —, or `{ error }`. It never throws.
- The record: class `supporting`, caller `plugin:<id>` with the hopper as the actor, callee `claude-code` with the model asked
  for and the model that served it, the prompt and the answer scrubbed of secrets, the tokens, the cost, the time and the
  outcome (`answered`, `error`, `timeout`, `cancelled`). An admin turns recording off, or sets the retention and the size cap,
  in Settings → Agent calls. Off, the call still runs.

A plugin that must make a model call itself — a process of its own that asks a model, as the gate router's Python shim does
— wraps it in `ctx.recordCall(ask, run)` (issue #3319). It is only for a call that `agentCall` cannot make.

- `ask`: `prompt` (what the model is asked, with the facts it is given), `harness`, `provider`, `model` and `effort` (what
  it asks, each optional), `timeoutMs` (default 1800000), `signal`, and `jobId`, `repo`, `issue`, `project` when the call is
  made for one job. `tier` (`cheap` or `strong`, issue #3329): for a call on the local `claude` CLI (harness `claude-code` or
  none), the agent routes pick its agent, as for `agentCall`; `model` and `effort` then fill only what the route leaves open.
- `run(signal, agent)` makes the call — with a tier, with `agent.model` and `agent.effort` when they are set — and answers `{ value, text, error, outcome, model, costUsd }`: `value` is what `recordCall`
  answers; `text` is the answer as the record keeps it; `outcome` is `answered`, `error`, `timeout` or `cancelled` (default:
  `error` when `error` is set, else `answered`).
- The record is as for `agentCall`: class `supporting`, caller `plugin:<id>`. A throw of `run` is recorded (`timeout` for an
  error named `TimeoutError`) and thrown again.

The rule: a plugin calls an agent or a model only through `agentCall` or `recordCall`. The hopper cannot stop a plugin in its
own process from starting a model CLI or calling a provider, so the rule is checked for the built-in plugins:
`test/plugins/model-starters.test.ts` lists each built-in plugin file that starts a model itself, with the reason its calls
are recorded (the executors are job agents, the escalation levels are recorded at their services, the gate router uses
`recordCall`). A new file that starts a model fails that test until it is routed or listed with its reason.

## Secrets

A plugin reads a secret from the runtime: `ctx.env(name)` in `create` (call it at each use, not once,
so a rotated secret applies), `sys.env(name)` in `detect`. It answers the variable `name`, or the
mounted file the variable `<name>_FILE` names (design.md "Secrets"); it throws when both are set or
the file cannot be read. Name the variable with a command-bearing option, so the UI marks it and
only an admin changes it. Never read a secret file of your own, and never store a secret.

## Command-bearing options

Mark every option that names a program, its arguments, a working directory, an interpreter, a
sourced file, or where a credential is read or sent, with `.meta({ commandBearing: true })`. The
UI edits it like any option, admin only, and marks it "runs a command" (design.md "UI and
mutation").

## Machine options

An option that names the machine a part runs on is marked `.meta({ machine: true })` and has no
default. The UI picks it from the configured machines (this one is the `local` machine in that list,
never an implicit default), and an edit or an added instance naming no configured machine is refused.
Find the machine with the context's `machine(id)`; one with no `ssh`, `docker` or `client` is this
machine (issue #174). A config stored before a machine was picked may lack it: the context's
`machines()` lists every machine, so the part can pick one as it runs, and say which (issue #442). An
escalation level also gets `escalationMachine()`, the default escalation machine, and the request's
`jobMachine`; a level that picked its machine returns it on its reply as `machine: { id, why }`. A usage
source and an escalation level also get `client(machine)`, how to reach a client target's client (issues #366, #482).
An escalation level that runs the local, signed-in `claude` CLI sets `harness: 'claude-code'` on its instance (issue #3329,
design.md "Agent routes, part 2"): the agent routes then pick its agent per call, and its request carries `agent` — `model`,
and `effort` when the route names one —, which it must run in place of its own model and effort. A level with no `harness`,
or another one, runs as its options say, and gets no `agent`.

## Detection

`detect(sys, options)` → `available` | `unavailable` + reason | `needs-setup` + reason + the command
to run. Use the kit (`which`, `version`, `succeeds`, `output`, `exists`, `readable`, `pythonImports`, `env`).
Cheap: never a paid model call, never a GUI program (`which` only). Only a job source, a notifier or a vault backend
that needs setup still runs; any other role's must be `available`.

## Option choices

`choices(sys)` → `{ [option]: { value, label?, description? }[] }`, optional: the values an option
may take, read from the system with the same kit (the models a CLI offers). The UI then offers them
as a select instead of a typed value. Run at start and on rescan; the same limits as `detect`.
Leave it out, return `{}` or throw, and the option is typed.

## Check it

From a hopper checkout (it needs the dev dependencies):

```sh
npm run plugin:check $HOPPER_PLUGIN_DIR      # or one plugin's directory
```

It type-checks with `hopper/plugin` mapped to the checkout's `src/plugins/sdk.ts`, then runs the
real loader, parses the options from `{}` and runs `detect`: one line per plugin, exit 1 on any
failure. `unavailable` / `needs-setup` are reported, not failures. For an editor, `install.sh` writes
`$HOPPER_PLUGIN_DIR/tsconfig.json` mapping `hopper/plugin` to the installed SDK, only when
`HOPPER_PLUGIN_DIR` is set in `daemon.env`.
