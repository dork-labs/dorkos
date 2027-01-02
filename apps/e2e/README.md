# @dorkos/e2e — Playwright browser tests

End-to-end browser tests for the DorkOS app and the marketing site.

For how to write and maintain tests, use the `browser-testing` skill and read
`GOTCHAS.md`. This file covers how to _run_ the suite, especially in an isolated
environment (a worktree, or any machine whose default ports are busy).

## Projects

- `chromium` — the main app suite, against the main leg. Runs every spec except the ones the test-mode
  and production projects below own, `tests/production/`, and the site specs
  (`marketplace.spec.ts`, `features.spec.ts`) unless the site leg is enabled;
  see below. Its `testIgnore` list must name every file a test-mode project
  claims, or that file's turns would bill a real model here.
- `chromium-mock` — the `chat-mock*.spec.ts` files only, one at a time, against a
  `TestModeRuntime` server (no real Claude API calls).
- `chromium-connections` — `tests/connections/`, also against the test-mode
  server: its `DORKOS_TEST_RUNTIME` gate is what makes the scripted
  `test-connector` provider exist, so these specs can walk the real save-key →
  connect → attach flow with no vendor anywhere.
- `chromium-streams`, `chromium-browser-driving`, `chromium-team-room`,
  `chromium-rooms-agents`, `chromium-bridge`, `chromium-extension-seams` — more
  test-mode projects, each for specs that would start a real, billable turn on
  the main leg or that share test-mode state and need their own worker
  limit. `testMatch` on each project in `playwright.config.ts` lists its files,
  and the comment above it says why it is separate.
- `chromium-production` — `tests/production/`, and the only project whose
  baseURL is the server's own port rather than a Vite one. It is how a browser
  here ever sees the shipped `Content-Security-Policy`; see below.
- `restart` — `tests/restart/`, no leg and no browser. The spec starts its own
  test-mode server on a throwaway home, kills it with `SIGKILL` and starts it
  again, then reads the chat back over HTTP (spec `turns-survive-restarts`
  §8, Tier B). It takes about two minutes, most of it waiting out the dead
  run's lease.

### Native OpenCode restart test

Use a Linux x64 environment with only loopback, built workspace dependencies, and the pinned
native OpenCode executable from `@dorkos/test-utils`. For a local container, use an init
process to reap orphaned children and launch it from the host through
`pnpm heavy`. Run the API-only check from the repository root inside the prepared environment.

```bash
pnpm --dir apps/e2e exec tsx opencode-native/run.ts
```

Two DorkOS server processes share a disposable home across a graceful restart. A local scripted
model confirms that the resumed chat receives its earlier conversation and a fresh chat receives
only its own input.

## webServer legs

Playwright's `webServer` array is global: whatever legs are listed boot for
every run, regardless of `--project`. The legs are:

| Leg                     | Default port | Env override                           | Readiness timeout |
| ----------------------- | ------------ | -------------------------------------- | ----------------- |
| API server              | 4245         | `DORKOS_COCKPIT_PORT`                  | 240s              |
| Vite client             | 4244         | `DORKOS_COCKPIT_VITE_PORT`             | 120s              |
| API server (test-mode)  | 4243         | `DORKOS_MOCK_PORT`                     | 241s              |
| Vite client (test-mode) | 4248         | `DORKOS_MOCK_VITE_PORT`                | 121s              |
| Marketing site          | 6244         | `DORKOS_SITE_PORT` (opt-in, see below) | 242s              |
| API server (production) | 4246         | `DORKOS_PROD_PORT` (opt-in, see below) | 243s              |

Every timeout is a distinct value on purpose (DOR-1243): Playwright's own
readiness-timeout error names only the millisecond number — `Timed out
waiting 180000ms from config.webServer.` — never the leg, so a distinct value
per leg is what lets that number be grepped straight back to this table.
See the comment on each leg in `playwright.config.ts` for the reasoning
behind its specific value.

Note the override names: the main leg reads `DORKOS_COCKPIT_PORT`, **not**
`DORKOS_PORT`. That is deliberate. `DORKOS_PORT` is what the root `.env` sets for
your own dev server (6242), turbo passes it through, and `pnpm test:browser` runs
under `dotenv` — so a leg reading it aimed itself at your dev stack from the repo
root. The leg passes `DORKOS_PORT` down to the server it starts; nothing outside
this suite reads the `DORKOS_COCKPIT_*` names.

## Every leg keeps its own data, and throws it away

All three API legs boot with a `DORK_HOME` under `/tmp`, keyed by that leg's port,
deleted before every boot:

| Leg                     | `DORK_HOME`                     |
| ----------------------- | ------------------------------- |
| API server              | `/tmp/dorkos-cockpit-<port>`    |
| API server (test-mode)  | `/tmp/dorkos-test-mode-<port>`  |
| API server (production) | `/tmp/dorkos-production-<port>` |

So a run cannot reach your data, and cannot inherit yesterday's rows. The main
leg used to have no `DORK_HOME` of its own, which meant it resolved the server's
dev default — `apps/server/.temp/.dork`, the same directory `pnpm dev` and
`pnpm dev:dogfood` read — and every default run wrote onboarding timestamps,
sidebar groups, rooms and agent registrations into live dev data (DOR-1223).
Keying each home by port is also what lets two runs on different ports coexist:
neither wipes the other's.

A spec still has to put back anything global it changes, because within one run
the whole suite shares these servers. "Restore what you found" means reading the
value first, not writing the schema default back over it: those two agree on a
freshly wiped home and nowhere else.

## The marketing-site leg is opt-in (`E2E_SITE`)

The site leg (`Next.js` + Turbopack + a fumadocs file watcher) is heavy, and only
the site specs need it: `marketplace.spec.ts` and `features.spec.ts` (the
`SITE_SPECS` list in `playwright.config.ts`), which point their baseURL at the
marketing site instead of the app. The leg boots only when `E2E_SITE=1`. When
it is off, those specs are skipped so they never hang on an unreachable site.

In CI the leg is on: the config defaults it on whenever `CI` is set (unless
`E2E_SITE=0`), and the gate that runs this suite —
`.github/workflows/browser-test.yml` — also sets `E2E_SITE=1` explicitly so its
coverage does not ride the conditional.

A sharded run boots the leg on **one shard only** (DOR-2360). Every shard still
collects the two site specs, so the duration-balanced cut stays identical on every
runner, and the balanced-shard reporter pins them to shard 1, the only shard that
starts `next dev`. The workflow tells each shard its index in `E2E_SHARD_INDEX`;
a sharded run without it fails at config load rather than guessing. The rule and
the measurement behind it are in `site-leg.ts`.

If you add another spec that targets the site, add it to `SITE_SPEC_FILES` in
`site-leg.ts`. `__tests__/site-leg.test.ts` fails if a spec under `tests/`
mentions `SITE_BASE_URL` or port 6244 and is not on that list.

## The legs' output reaches the log

Every leg pipes its output, but Playwright hands piped leg output to the
reporters, and none of CI's reporters prints output that belongs to no test. So
until DOR-2360 a leg that never came up left one line in the CI log, the timeout,
and nothing it had said. `reporters/webserver-legs-reporter.ts` prints each
leg's first 150 lines while the legs boot (prefixed with the leg's name,
timestamped by GitHub), then one summary line with each leg's first output
relative to the start of the run. Legs start one after another, so the gap
between two legs' first lines approximates the earlier leg's boot time. After the boot it goes quiet and keeps each leg's
last 40 lines, printed only if the run fails.

Leaving it off for app-only runs is not just a speed win. On a machine with
many recursive file watchers already running (several worktrees, several dev
servers), the site's watcher hits `EMFILE` ("too many open files"). Turbopack
then fails to discover the `src/app` routes, so every route — including `/` —
falls through to `_not-found` and returns **404**. The site leg's readiness gate
polls `/`, so it never clears and the whole run stalls for the leg's full
readiness timeout (242s — see the webServer legs table above). This is what
blocked isolated runs in DOR-407.

If you do need the site leg under watcher pressure, run it with polling watchers,
which avoids `EMFILE` entirely:

```bash
E2E_SITE=1 WATCHPACK_POLLING=true CHOKIDAR_USEPOLLING=1 pnpm --filter @dorkos/e2e e2e --project chromium
```

`apps/site/next.config.ts` also pins `turbopack.root` to the monorepo root, so a
nested-worktree checkout no longer watches the entire outer repo tree.

## The production leg is opt-in (`E2E_PROD`)

Every other leg serves the app from a Vite dev server, whose shell carries **no
`Content-Security-Policy` header at all**. The shipped policy (`SHELL_CSP` in
`apps/server/src/http/client-files.ts`) goes out only with the built shell an
`NODE_ENV=production` server serves — so until this leg existed, a directive that
broke a real browser surface was invisible to this whole suite. DOR-560 shipped
exactly that: a `connect-src` without `http:` makes the canvas report every
healthy dev server as unreachable, and `workbench/dev-server-preview.spec.ts`
would have stayed green through it forever.

The leg is one server under `NODE_ENV=production`, serving the built
client itself — no Vite in front of it, which is the point. It has to build
`@dorkos/client` before it can serve anything, so it boots only when `E2E_PROD=1`
(and in CI, where the config defaults it on unless `E2E_PROD=0`;
`.github/workflows/browser-test.yml` also sets it explicitly). `tests/production/`
is ignored by the `chromium` project unconditionally — those specs prove nothing
against a shell with no policy on it.

Keep what runs there small. It is a smoke subset by design: the shell booting,
and the canvas, whose reachability probe and preview frame both read a policy
refusal as an ordinary failure. Ordinary feature coverage belongs on the main
leg, where it is cheap. And never drive a turn there — that leg registers the
real Claude Code runtime.

## Tests that need real model credentials are off by default (`E2E_INTEGRATION`)

Specs tagged `@integration` start a real agent turn and wait for a model to
answer. They need model credentials, and they spend real money per run. A PR
runner has neither, so **they never run unless you ask for them** — in CI or on
your machine:

```bash
E2E_INTEGRATION=1 pnpm --filter @dorkos/e2e e2e --project chromium
```

Off by default everywhere, not just in CI. Forgetting the flag costs you a
skipped test; forgetting the opposite default costs you money.

Every server this suite starts runs on a throwaway `HOME` inside its `DORK_HOME`
(DOR-3587, `throwaway-home.ts`), so it never sees this computer's `claude` or
`codex` sign-in. These specs therefore need their credentials in the environment
(an API key), not a signed-in CLI.

Tag a spec `@integration` whenever it cannot pass without a live model. If you
can express it against `TestModeRuntime` instead, put it on the mock leg (next
section) and it runs everywhere.

If every test in a new spec is `@integration`-only, register its path in
`FILTERED_SPECS` in `scripts/assert-browser-tests-executed.sh` and add the same
file to that guard's synthetic fixtures. The default report omits the whole
file, so the inventory gate needs that explicit, self-tested exception.

A plain `.ts` module under `tests/` that a spec imports a `register…Tests`
function from must be listed in `REGISTERED_MODULES` in the same script;
`__tests__/registered-modules.test.ts` checks that list against the specs'
imports, in both directions, on every pull request that touches apps/e2e.

## Specs that need the sidebar to themselves (`@sole-sidebar`)

Most shared state in this suite is isolated by NAMING: `roomsApi` gives every
test a `run-<runId>` namespace, so two tests asserting on `#e2e-today-a-3f2c` and
`#e2e-today-b-91ab` never collide. That works for assertions about a room. It
does not work for assertions about the **sidebar panel**, because the panel draws
every room on the server — so the twenty-five channels `sidebar-bottom-slot.spec.ts`
seeds to overflow its list are drawn in the page `sidebar-groups.spec.ts` is
dragging in, whatever they are called. Measured at `--workers=3` on one server:

```
Error: Drag target is off screen (centre y=-553, viewport height 720).
```

The drop target had been pushed 553px above the fold by a neighbour's rows.
Nothing about the product was wrong and no rename would have helped. `ui.sidebar`
is shared the same way: `PATCH /api/config` replaces arrays, so the client sends
the **complete** section on every write and the last one wins — two pages folding
a section and creating a group at once are two whole-section writes.

So those specs take exclusion instead of a namespace. Pass the tag:

```ts
import { SOLE_SIDEBAR_TAG } from '../../fixtures/sole-access';

test.describe('Dashboard Sidebar — Sections @smoke', { tag: SOLE_SIDEBAR_TAG }, () => {
```

An automatic fixture (`fixtures/sole-access.ts`) then holds a machine-wide lock,
keyed on the leg's `baseURL`, for the length of the test — so the tagged specs run
one at a time while the other forty spec files keep running beside them at full
parallelism. `workers: 1` would buy the same correctness by making every
unrelated spec wait too. The time a test spends queueing is added back to its own
timeout, so a queue and a per-test deadline can coexist.

Under `CI` the lock is free: that run is already `workers: 1`, so it is never
contended.

`__tests__/sole-sidebar-tag.test.ts` is what keeps this from being a matter of
memory — a spec in `tests/dashboard-sidebar/` that carries neither the tag nor a
named exemption fails it.

## Adding a mock-server suite

`chromium-mock` matches the `chat-mock*.spec.ts` files and runs them on ONE worker,
and both are safety properties rather than tidiness. The test-mode server is
global mutable state — `POST /api/test/reset` wipes scenarios and **deletes every
tracked session's transcript**, and each of those files calls it before each of
its tests — while `fullyParallel` would otherwise schedule separate spec
**files** onto concurrent workers, and a neighbour would delete a transcript
mid-run. Every one of them starts with `useMockServer()`
(`tests/chat/mock-server.ts`): the shared reset, onboarding dismissal and agent
seed. There are several files rather than one so the browser shards can share the
suite out: one file is one unit the shard balancer never splits.

So a new mock-server suite takes one of these shapes:

- **Write it into one of the `chat-mock*.spec.ts` files.** The default, for a
  handful of tests.
- **Put it in a module that exports a register function**, and call that from one
  of those files. For a coherent feature suite worth finding by name.
  `tests/chat/session-read-state.ts` is the worked example. Name the module
  `*.ts`, never `*.spec.ts`: the extension keeps it off the main leg.
- **A new `chat-mock-<topic>.spec.ts`**, when the suite is big enough to be worth
  balancing on its own (a minute or more of CI time). Never a mock spec with any
  other name: the `chromium` project ignores this suite by the `chat-mock*.spec.ts`
  glob, and a mock suite that reached the main leg would bill real turns.

Either way the suite needs no new project and no new server leg.

## The suite turns on the features it tests

Outside `NODE_ENV=production`, scheduled tasks never fire on their own unless
`DORKOS_TASKS_ENABLED` is set, and Relay follows the stored `relay.enabled`
setting unless `DORKOS_RELAY_ENABLED` overrides it. The `API server` leg sets
both to `true` (the test-mode leg sets `DORKOS_RELAY_ENABLED`), so the specs
never depend on either default. Do not rely on your own `.env` for this — it is
untracked, so it would make "does this spec pass" a property of your machine.

## Isolated run recipe

Isolation from your DATA is not a recipe any more — every leg has its own
throwaway `DORK_HOME` (see above). What is left is port arithmetic: to run
alongside another run, or on a machine whose e2e ports are busy, move every leg.
`E2E_SITE` and `E2E_PROD` stay unset, so neither the site leg nor the production
leg boots — move `DORKOS_PROD_PORT` too if you turn the latter on.

```bash
# from apps/e2e
env -u E2E_SITE \
  DORKOS_COCKPIT_PORT=4255 DORKOS_COCKPIT_VITE_PORT=4254 \
  DORKOS_MOCK_PORT=4253 DORKOS_MOCK_VITE_PORT=4258 \
  DORKOS_PROD_PORT=4256 \
  pnpm exec playwright test tests/smoke/app-loads.spec.ts --project chromium
```

Notes:

- **Every run boots the mock leg, whichever spec you asked for.** The web
  servers are configured per-run, not per-project, so selecting a single `chromium`
  spec still starts the test-mode server and its Vite client. Moving the main leg's
  ports alone therefore is not an isolated run — the mock leg stays on 4243/4248
  and collides with any other worktree already there, failing a run whose specs
  never touch it.
- Move the mock ports too (`DORKOS_MOCK_PORT` / `DORKOS_MOCK_VITE_PORT`).
  No run adopts a server it did not start, so a leg whose port is already busy
  is a **startup error naming that port** — not, as it once was, a silent
  attachment to whatever was answering. Both legs key their `DORK_HOME` by port,
  so moving the ports is also what keeps two concurrent runs from wiping each
  other's data.
- **Do not set `DORK_HOME` yourself.** Each leg names its own on the command line
  it boots with, which wins over anything you export — and a `DORK_HOME` you
  chose would be a home nothing wipes.
- A never-onboarded `DORK_HOME` opens on the first-run wizard, which renders
  _instead of_ the app shell — so every spec would time out waiting for
  `[data-testid="app-shell"]`. `global-setup.ts` dismisses it on every API leg
  before the first spec runs, which is what makes a throwaway `DORK_HOME` usable
  at all. The one exception is the first-run journey (`first-run/`, its own
  `playwright.first-run.config.ts`), which needs that wizard: it boots its own
  never-onboarded servers, runs with `pnpm e2e:first-run`, and gates the merge
  queue as `browser-test.yml`'s `first-run` job.
- `--project chromium` runs the main app project; add `-g "<title>"` to run a
  single test by name.

## Why the API legs do not watch

Every API leg boots with `turbo run build` + a plain `tsx` — never
`turbo dev`, which is `tsx watch`.

On boot the server compiles each core extension to
`DORK_HOME/cache/extensions/server/_run/<id>.js` and `require()`s it. `tsx watch`
watches everything the process requires, so it treats that write as a source
change and restarts, which rewrites the file, which restarts again: a measured
~23 restarts in 45 seconds until the run dies.

The server's default `DORK_HOME` (`apps/server/.temp/.dork`) hid this by
accident, because `tsx` ignores dot-directories under its own cwd. Every leg now
keeps its home under `/tmp` instead, so the loop would be live for all of them if
any of them watched. Tests never edit source, so nothing is lost by not watching.

- Moving the site leg to another port takes two env vars, not one.
  `DORKOS_SITE_PORT` relocates the leg, and both site specs
  (`marketplace.spec.ts`, `features.spec.ts`) default their base URL to
  `http://localhost:6244` unless `SITE_BASE_URL` says otherwise — so set
  `DORKOS_SITE_PORT` and `SITE_BASE_URL` together.

## CI runs this suite in six shards

A whole run takes about 58 minutes (about 5 of boot, 53 of tests), so
`.github/workflows/browser-test.yml` cuts it six ways (`playwright test
--shard=i/6`) and runs the sixths side by side, in the merge queue and the
`main` canary. A pull request runs only the `@smoke` subset, on four
`browser-smoke` shards with no marketing-site leg. A queue build shows seven
checks, not one:

- **`browser-shard (1/6)` to `(6/6)`** — a sixth of the tests each. Each
  one boots every webServer leg its projects might need, because a shard does not
  know which projects it drew until after the config is loaded. The marketing-site
  leg is the exception: its two specs are pinned to shard 1, so shard 1 boots all
  six legs and the other shards boot five. A failing shard uploads its Playwright
  report as `playwright-report-shard-<n>` — traces, screenshots and videos.
- **`browser-test`** — the one that matters. It fails unless every shard passed,
  and it is where `scripts/assert-browser-tests-executed.sh` proves the suite
  really executed: no single shard sees every spec file, so the script takes every
  shard's JSON report and asserts against their union.

Local runs are never sharded — you always get the whole suite. If you need to
reproduce one shard exactly, pass the same flag: `pnpm --filter @dorkos/e2e e2e
--shard=2/6`. Add `--list` to see which spec files a shard draws without
running them.

### How the sixths are cut

Not by test count. `reporters/balanced-shard-reporter.ts` takes over
`--shard`: it weighs every spec file (per project) by how long it took in real
merge-queue runs, recorded in `reporters/shard-timings.json`, and deals the
files out heaviest first to whichever shard has the least so far. A file is
never split, so its `beforeAll` and serial tests run together. Each shard prints
one line with its estimate, for example `balanced shard 3/6: 17 of 101 spec
units, ~8.8 min of tests (shards: 8.8 / 8.8 / 8.8 / 8.8 / 8.8 / 8.8 min)`.

A new spec needs nothing: it is weighed at its project's average time per test.
Refresh the timings when those printed estimates drift away from the shards'
real times — `pnpm --filter @dorkos/e2e shard-timings` rebuilds the file from
the seven latest green queue runs (it needs `gh` signed in). The fan-in's
`assert-browser-tests-executed.sh` fails if any test ran in two shards.

### Measure startup before changing the budget

The JSON report includes `config.metadata.globalSetupTiming`: `startedAt`,
`finishedAt`, `durationMs`, and `status`. Global setup starts after Playwright's
web servers are ready and measures onboarding plus client warm-up. Use these
boundaries with `stats.startTime` and the earliest test result's `startTime`:

- Suite start to setup start: runner initialization and server startup together.
- Setup start to finish: onboarding and client warm-up (`durationMs` uses a
  monotonic clock).
- Setup finish to first test: test loading and worker startup.
- Individual result durations: test work, grouped by project and spec. Sum all
  attempts separately from the collected test count; retries add work.

Missing timing means setup was not observed. A `running` status means it did not
finish before the report was written. Neither means zero cost. Keep failed runs
in the comparison, check global errors and the suite exit code, and compare the
same test census before treating a slower run as a regression. JSON success
counts alone cannot excuse a global timeout. DOR-2189 and CI ledger
`260921-040000` record the investigation; the measurements do not change any
deadline or shard count.

## Common commands

```bash
pnpm --filter @dorkos/e2e e2e          # run all projects
pnpm --filter @dorkos/e2e e2e:ui       # Playwright UI mode
pnpm --filter @dorkos/e2e typecheck    # tsc --noEmit
pnpm test:browser                      # from repo root, via turbo + dotenv
```
