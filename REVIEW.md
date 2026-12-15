# Review instructions

Review-only calibration for automated PR review of DorkOS. Read by Claude Code
Review (the managed GitHub product, if enabled) and injected into the
`claude-code-review` GitHub Actions workflow. General project context lives in
`AGENTS.md`; keep this file focused on what changes review behavior.

## How to review (process)

Work the diff like a senior engineer, not a linter:

1. Get the full diff and the changed-file list, with whatever command your harness
   gives you for it — the `claude-code-review` workflow pins that to a helper and
   says so in its prompt, so do not reach for `gh` there. Read the enclosing
   function or module around each hunk: a bug in an unchanged line of a touched
   function is in scope.
2. Trace outward. For every symbol the diff changes, removes, or renames, search the
   repo for its callers and references (the Grep tool).
3. Verify before posting. Every finding needs a `file:line` you actually read or
   searched for, never an inference from a name.
4. Rank, then cap. Order findings by severity and post the top ones within the nit
   cap.

## Failure modes worth hunting by name

Nearly every defect worth finding in this repo was found by hunting a **named
shape**, and almost none was visible by reading the diff. Run this list against
the change in front of you.

Three hunts need a shell, and the `claude-code-review` job has none (Grep and Glob
are all you get there). They are marked **[needs a shell]**. In that job, do not
skip them silently and do not claim them — post the concern as 🟡, naming the
exact command and the tree it should run against.

- **A trusted region interpolating untrusted strings.** A prompt, template or log
  line fences the untrusted part, then puts somebody's raw words outside the
  fence. The fix is never a better sanitizer. Hunt: for every string the change
  assembles, ask which fragments are somebody's words, and confirm each is inside
  the fence.
- **Declared, validated, documented, unreachable.** A config field the UI never
  renders, a frontmatter key nothing reads, a manifest path that stopped matching
  after a move, a value accepted and then silently emptied. Hunt: for each new
  field, flag or key, find the code path that reads it AND the surface that sets
  it.
- **Inert where it ships** _[needs a shell]_. A feature tested at every seam can
  be unable to run where it ships: a native addon missing from the install, a
  migrations folder that cannot resolve, a CSS token defined in a stylesheet that
  build never loads. Hunt: resolve every runtime dependency against each real
  install layout, with a positive control.
- **A comment is a claim.** A TSDoc asserting a security property, an invariant or
  "this never throws" is an unverified assertion. Hold every declarative comment
  to an assertion's bar, starting with the most reassuring one.
- **A fix that makes things worse while making it better.** Compare against the
  pre-change behavior on the inputs the old code handled (see the recovery-path
  section below).
- **Semantic conflict without markers** _[needs a shell]_. Your branch renames a
  string or reshapes a component, and another branch's tests assert the old one.
  Git reports no conflict. Under `review:deep` (otherwise the merge queue tests the
  combined tree), run the FULL suite on a tree holding both changes. The deletion
  sweep below is the diff-side half and works without a shell.
- **A clean auto-merge that composes two correct changes into a bug**
  _[needs a shell]_. When the PR touches a surface another in-flight PR also
  touches, test-merge the two and run the suite before calling either clean.
- **Environment false-reds that read as branch defects.** `333 files failed,
0 tests failed` is a stale `@dorkos/shared` dist. `No test files found` (a wrong
  path) and `No projects matched the filter` (a vitest project is filtered by its
  directory basename) say nothing about the branch. Read what the runner actually
  said before blaming the author.

Also named below, in their own sections: **assertions that cannot fail**, **the
zero-subject pass**, and **scope asserted from where you are working**.

## What Important (🔴) means here

Reserve 🔴 Important for findings that would break behavior, lose data, leak
secrets, or violate a non-negotiable architectural rule:

- Logic bugs, broken edge cases, and regressions in the changed code.
- Security issues: untrusted input reaching a shell, SQL, or filesystem path;
  secrets or PII in logs or error messages; a new route missing authorization.
- **DorkOS Hard Rule violations are 🔴, not nits:**
  - **FSD layers** — imports follow `shared ← entities ← features ← widgets`, no
    cross-feature model/hook imports, barrel imports only
    (`.claude/rules/fsd-layers.md`).
  - **SDK confinement** — each runtime SDK is imported only under its own adapter
    directory in `apps/server/src/services/runtimes/`:
    `@anthropic-ai/claude-agent-sdk` → `claude-code/`, `@openai/codex-sdk` →
    `codex/`, `@opencode-ai/sdk` → `opencode/`.
  - **`os.homedir()` ban** — server code resolves the data dir via
    `lib/dork-home.ts`. The declared carve-outs are NOT findings; the list is
    `.claude/rules/dork-home.md`.
  - **Marketplace rollback safety** — install failures roll back via a
    file-scoped target backup/restore, not git. A test on an install failure path
    asserts the target is restored (overwrite) or removed (fresh install), never
    that a git branch was reset (ADR-0304).

Architecture, naming, refactoring, and style suggestions are 🟡 Nit at most.

## Cap the nits

Report at most five 🟡 Nits per review. If you found more, say "plus N similar
items" in the summary. If everything you found is a Nit, open the summary with
"No blocking issues."

Never tell the author to file a follow-up issue. A finding is fixed in this PR,
or the author notes it as one `## Left out` line in the PR body. Only a Must
the PR can't fix becomes an issue, worked at once by the lead that found it (`contributing/prioritization.md`, "Review
findings").

## Do not report

- Anything CI already enforces: ESLint, Prettier and Tailwind class sorting, `tsc`
  type errors, Knip dead-code.
- Generated or vendored files: `pnpm-lock.yaml`, `docs/api/**`, and
  `apps/server/src/core-extensions/**` (runtime-compiled, excluded from
  tsc/eslint/prettier by design).
- Pure formatting opinions.

## Always check

- TSDoc **content** matches behavior (lint checks presence, not accuracy).
- New server routes are capabilities with an `http` surface
  (`contributing/api-reference.md`). A session's runtime comes from its binding in
  `runtimeRegistry` (ADR-0255), never a direct SDK import.
- A new process (a service, worker or sidecar) names the lifetime or trust level
  that differs from the server's (ADR `261124-150516`). One split off for a
  feature is 🔴.
- Space side and computer side stay apart: space-side code must not import
  computer-side internals (runtimes, workspaces, terminals), and the reverse. No
  lint holds this yet, so flag a new crossing as 🟡 and name the import. Starting
  a turn through `services/session/message-dispatcher.ts` or
  `launch/launch-session.ts` is allowed until the turn port exists.
- New space data lands with its contract and a conformance case the machine store
  passes; while the space code is frozen, the PR names the ticket for the space
  store's half (ADR `261122-173853`). Missing: 🟡.
- No dates or launch gates as reasons in docs, issues or code comments ("before
  launch", a target day for our own work): 🟡 (ADR `261124-150515`). A real outside
  deadline and a fact about the past stay.
- An API change fixes every caller in the same PR; a deprecated alias, a `Sunset`
  header or a kept old path is a finding (ADR `261123-170832`).
- New client data access goes through the `Transport` interface, not raw `fetch`.
- New or changed behavior has a test: client tests use a mock `Transport` via
  `TransportProvider`; server tests use `FakeAgentRuntime` from
  `@dorkos/test-utils`.
- New tests earn their place (`.claude/rules/testing.md`, "Is this test worth
  keeping?"): name the test and the question it fails. A PR that deletes tests
  with a stated reason is good work, not a risk.
- Dead code Knip can't see: unreachable branches, commented-out code, TODOs,
  half-finished migrations, exports kept alive only by stale callers.
- Client UI diffs: loading/empty/error states handled, keyboard-reachable
  controls with visible `focus-visible` styles, theme tokens instead of hardcoded
  hex.

## Deletions, renames, and moves (dangling-reference sweep)

The diff shows what was removed; it does not show what still points at it. For
any PR that deletes or renames files, paths, exports, config keys, hooks,
commands, or scripts:

- Enumerate every removed identifier: package name, file path, directory,
  exported symbol, command, hook, env key, label. **A changed user-visible string
  counts too**: a Playwright locator, fixture or snapshot matching the old copy
  breaks exactly like a renamed export, often in a directory the author never
  looked in.
- Search the whole post-merge tree for each one and confirm zero surviving
  references, in prose and config too: `*.md`, `*.json` manifests, `.github/`,
  `settings.json`, `CLAUDE.md` / `AGENTS.md`, `contributing/`, `docs/`.
- Search more than one token form: the package (`@scope/x`), the directory
  (`packages/x`), and the bare name (`x-thing`).
- The Grep and Glob tools are enough, including the dot-directories, which Grep
  descends into. (A bare `rg` skips hidden directories unless asked.)
- Every surviving reference to a removed thing is a finding: 🟡 at least, 🔴 if a
  runtime, build, or CI path resolves it.

When a PR touches a Playwright locator that matches on copy, flag it: prefer a
stable `data-testid`.

## Conventions to check (cheap, high-signal)

- Changelog entries live in **fragments** under `changelog/unreleased/`, not in
  `CHANGELOG.md`. A user-facing PR adds one, with bullets under the right Keep a
  Changelog heading. Any edit to `CHANGELOG.md` outside a `chore(release):` commit
  is a flag.
- A comment or docstring that describes the old behavior after the code changed
  is drift.
- When a PR edits a manifest (`decisions/manifest.json` and similar), confirm the
  on-disk files agree and the diff did not re-serialize unrelated entries.

## Path-specific focus

- `apps/server/src/services/runtimes/**`: each adapter directory is its SDK's
  import boundary. Behavior changes keep `runtimeConformance` (from
  `@dorkos/test-utils`) passing; changes to the `AgentRuntime` contract extend
  that suite.
- `apps/client/src/layers/**`: FSD import direction; barrel imports only.
- A new folder under `apps/server/src/services/` (a new server domain): the PR
  body must answer the core test (AGENTS.md, "Where the system is going", rule 1):
  does the core act on it, can only the core see it, or can a mini app not do it
  right? With no "yes", it belongs in a mini app or a schedule with a skill. A new
  domain whose body skips the questions, or answers them with no reason, is a 🟡
  finding that names the missing answer.
- `**/__tests__/**`: no arbitrary timeouts; mock at the Transport boundary.
- Config schema and migrations: a semver-keyed migration for any config change.
- `*.md`, `docs/**`, `contributing/**`: in scope for the dangling-reference sweep;
  stale internal links are findings.

## A passing test is not evidence the test works

A green suite says the assertions held, not that they would have failed. Passing
tests in this repo have certified bugs: a test pinning the exact hole a fix left
open, a `> 0` check satisfied by a different agent's notice, a `> 2` where the
answer was exactly 3.

When a PR's correctness rests on a test (a guard, a limit, a security boundary, a
race), do not report "covered". **Revert the fix and confirm the intended tests go
red, and nothing else does.** A fix whose removal breaks nothing is untested.

- **A bound where a number is knowable.** If the shape yields exactly N, assert N.
- **An assertion satisfied by the wrong subject.** "Some notice exists" is not
  "this agent's notice exists". Name the subject.
- **Where the test enters.** A test that calls a service directly is downstream of
  every decision the route made. The seam an exploit uses is often the seam no
  test crosses.

### Ask what the check counted, not what it concluded

A checker that answers "clean" having examined nothing is indistinguishable from
success:

- **A zero-subject pass.** `it.each([])` registers zero tests; an axe run that
  evaluated 1 node reports no violations; `vi.waitFor(() =>
expect(x).not.toHaveBeenCalled())` returns on its first poll. For any "X did not
  happen" assertion, also assert X was observable; for any scanner, assert how
  much it scanned.
- **A guard that enumerates from a literal list.** Guards enumerate from the
  source of truth (`schema.shape`, `readdirSync`), never from a list that must
  itself be remembered.
- **A selector that only exists in a mock.** Grep where a `data-testid` is
  stamped; if the only hits are `__tests__/`, the test queries a mock.
- **A mutation run with no green baseline.** "All mutants red" certifies nothing
  unless the unmutated suite first ran green and collected tests.

For UI diffs: **read the PR's `@smoke` result** (run a spec locally only to debug
one, through `pnpm heavy`), since e2e page objects are part of the change; and
treat **green browser tests as functional, not visual, evidence**: screenshot the
designed states and look at them.

## Cross the seam

The highest-yield move in this repo's reviews: **stop reading the diff and drive
the real thing.** Clean diffs with green suites have hidden a migration that
destroyed the whole config file, a picker that opened the wrong conversation on a
typo, and a name announced twice in the accessibility tree.

1. **Drive the real component or class** over asserting on a mock. A mock store
   cannot fail the way `conf` + Ajv fails, and **Zod strips unknown keys where Ajv
   rejects them**.
2. **Read the browser's accessibility tree**, not the JSX, for any naming or
   labelling claim. jsdom loads no CSS, so accessible names differ.
3. **Reproduce the user's sequence**, not the unit's contract: switch rooms
   mid-flight, type a typo, remove the item you had highlighted.

When a claim rests on a stored field being populated, **query the data**: a
feature wired correctly end to end shipped inert because 4 of 24 agents had the
field stored.

## When the code under review is a recovery path, ask whether it can fail

For code that runs **because something already went wrong** (a catch block, a
fallback, a repair, a retry, a migration's error branch), the first question is:
**can this itself fail, and what happens if it does?** A config-repair catch block
that "never throws" once took down boot on inputs the old code recovered from.

- **`typeof` is not validation.** A value that will be re-validated downstream
  must be validated against its **own** schema first (`min`, `format`, `enum`).
- **A multi-step repair is all-or-nothing, or explicitly resumable.** A loop of
  writes that throws partway leaves state that looks recovered and is not.

For any diff touching a recovery path: find every write, ask what validates it,
construct the input where validation says no, and run it. If the old code survived
what the new code dies on, that is a 🔴 regression.

## Verification bar

Behavior claims need a `file:line` citation, not an inference from a name. When
unsure whether a finding is real, leave it out or mark it 🟡 and state the
uncertainty. A false 🔴 costs the author a round trip.

## Re-review convergence

A full review fires when a PR is opened or marked ready, and again when the
author applies `re-review` (or asks via `@claude`); any other push runs the
Security lens only. When you re-review:

- Read your prior review comments. Treat addressed or resolved findings as done.
- Review only what changed since your last pass, and post only NEW or
  still-unaddressed 🔴 findings. A round of fixes should not trigger a fresh wave
  of nits.

## Review controls (labels)

`skip-review` (no review; the workflow never starts), `review:light` (only 🔴;
skip nits and the deletion sweep), `review:deep` (trace every caller, run the full
sweep), `re-review` (another pass; cleared after each run). When to use each: the
`creating-pull-requests` skill.

## Summary shape

Open the review body with a one-line tally (for example, `2 important, 3 nits`),
and lead with "No factual issues found" when that is the case.
