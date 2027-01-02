#!/usr/bin/env bash
# Prove that a Playwright run actually executed browser tests.
#
# --help
# Purpose: prove a Playwright run executed the browser tests it should have, not
#          a run that exited 0 having dropped or skipped specs.
# Runs in: the required `browser-test` job, and test.yml's merge-group fan-in.
# To fix:  read the spec it names: a filter (testIgnore, testMatch, grep) dropped
#          it, or it skipped. A quarantined test that did not run fails too.
# Usage:   scripts/assert-browser-tests-executed.sh [--quarantined <file>] [<results.json>...]
# --help end
#
# WHY THIS EXISTS. This is scripts/assert-tests-executed.sh's argument applied to
# a different runner. That script exists because `turbo test` can replay a cache
# hit in 280ms and print "successful"; read its header for the reasoning, which
# is not repeated here. Playwright has its own ways of exiting 0 having proved
# nothing, and they are worse because there is no cache to blame.
#
# What Playwright already catches, so this does not: a testDir that resolves to
# NOTHING at all. `playwright test` on an empty testDir prints "Error: No tests
# found" and exits 1 (verified on 1.59.1). The dangerous case is the partial one:
#
#   * A spec silently dropped from the run. `projects[].testIgnore` /
#     `testMatch` / `grepInvert` are hand-edited filters, and apps/e2e's are
#     non-trivial — the chat-mock*.spec.ts files are ignored by one project and matched by
#     the other, the two site specs are ignored unless the marketing-site leg is
#     booted, and every test in send-message.spec.ts is grep-filtered by its
#     @integration tag. Widen one of those by accident and a file stops running
#     while the run still says "N passed" and exits 0. Verified: a config with
#     `testIgnore: ['**/beta.spec.ts']` over a two-spec tree reports "1 passed"
#     and exits 0.
#   * Everything in a spec skipped. Skips are not failures. A `test.skip()` guard
#     whose condition inverted, or a `beforeAll` that gave up, turns a suite into
#     skips and the run stays green.
#   * A spec file that moved out of testDir. It is still in the repo, still
#     imported by nothing, and simply never collected.
#
# So this reads Playwright's JSON report and asserts, against the FILESYSTEM
# rather than against Playwright's own opinion of what it should have run:
#
#   0. The reports handed in are a COMPLETE run — see "SHARDING" below.
#   1. No *.spec.ts lives outside apps/e2e/tests, which is the only testDir the
#      config declares. A spec anywhere else is dead weight nothing runs.
#   2. Every *.spec.ts under apps/e2e/tests appears in the report — except the
#      FILTERED_SPECS, which must NOT appear at all (see that list). The
#      expectation comes from `find`, so adding a spec keeps the assertion
#      honest with nobody remembering to update a number.
#   3. Every collected spec ran at least one test that was not skipped — except
#      the specs in OPT_IN_SPECS, which must have run NONE.
#   4. At least one test executed overall, and none failed — except the tests
#      named in --quarantined, whose failures are absorbed by the quarantine
#      lane (see QUARANTINE below).
#
# QUARANTINE (plan §4.9 L1). `--quarantined <file>` names the tests the CI
# Steward quarantine lane is currently absorbing, one `<spec> › <title>` per
# line, as `ci-steward quarantine-list --runner playwright --lines` writes them.
#
# `--runner playwright` on that command is load-bearing, not tidiness. These
# lines carry no runner, so a vitest entry reaching this file would read as a
# spec that must appear in the Playwright reports, and the "still runs" check
# below would fail every queue build from the first vitest quarantine onwards.
# The workflow knows which runner it is; the list is filtered there.
#
# It changes exactly two things and nothing else:
#
#   * a failure of a named test does not fail assertion 4 — it is printed, and
#     raised as an annotation, so an absorbed failure costs visibility, not
#     nothing. A failure of any OTHER test fails exactly as it always did;
#   * a named test that does not appear in the run AT ALL fails the gate. That
#     is the interlock that stops quarantine from becoming the reason a test
#     silently stopped running: the lane's whole claim is that a quarantined
#     test still runs and is still reported, and this is where that claim is
#     checked against the reports rather than trusted.
#
# Quarantine never removes a spec from the run, so assertions 0-3 are untouched
# by it: nothing is skipped, ignored or grep-filtered, and the union is exactly
# the union it would be with an empty lane.
#
# A SPEC FILE IS NOT THE ONLY THING THAT DECLARES TESTS. apps/e2e has a second
# sanctioned shape, documented in its README under "Adding a mock-server suite":
# a plain `*.ts` MODULE exporting a register function, which a spec file imports
# and calls. The mock-server projects need it — `POST /api/test/reset` deletes
# every tracked session's transcript and `fullyParallel` puts separate spec FILES
# on concurrent workers, so a suite needing a transcript to survive cannot be its
# own spec; registering it into a chat-mock*.spec.ts file puts it on that
# project's one sequential worker.
# Playwright reports such tests against the file that DECLARED them, so they
# arrive in the report under a name `find -name '*.spec.ts'` will never produce.
#
# Those modules are enumerated in REGISTERED_MODULES and held to exactly the
# standard a spec is: present on disk, present in the report, and having run
# something. What they are NOT is a hole — a reported file that is neither a spec
# on disk nor on that list still trips the stale-report check, so the list is the
# single sanctioned door rather than a general amnesty for non-spec files.
#
# All three lists are self-policing in both directions: a listed entry that stops
# matching its exemption fails as loudly as an unlisted file that starts needing
# one, and an entry naming a file that no longer exists fails too.
#
# Deliberately NOT a hard-coded total. "92 tests" goes stale the first time
# somebody adds a test, and a gate whose expectation is stale gets edited to
# match reality rather than the other way round.
#
# SHARDING (DOR-1363). CI cuts the suite N ways (six since 2026-09-27) with
# `playwright test --shard=i/N`, so NO SINGLE RUN'S REPORT CONTAINS EVERY SPEC —
# assertion 2 read against one shard would name the rest of the suite as missing. The reports
# are therefore unioned: this script takes one path per shard and treats their
# combined contents as the run. Every assertion below is then exactly the
# assertion it always was, over the whole suite.
#
# That union is only trustworthy if the set of reports is complete, which is
# assertion 0. A shard whose artifact failed to upload, was downloaded twice, or
# came from an older run with a different matrix size would otherwise quietly
# shrink the union — and shrinking the union is the one way to make this gate
# certify a partial run, i.e. the exact failure it exists to prevent. So:
#
#   * Playwright records its own `--shard=i/N` in the report as `.config.shard`
#     (`{current, total}` when sharded, `null` when not; the key is always
#     present — verified against 1.59.1 by running a scratch suite both ways).
#     The reports must agree on N, there must be N of them, and their `current`
#     values must be exactly 1..N with no gaps and no duplicates.
#   * A report from an unsharded run must arrive alone. A whole run plus
#     anything else describes two different runs, not one.
#   * Every shard must have executed something OF ITS OWN. A complete set whose
#     totals look healthy can still hide one shard that ran nothing at all.
#
# Nothing about the CI workflow's artifact names or layout is encoded here: the
# reports carry their own identity, so this stays true whatever the workflow
# calls them and however many shards it grows to.
#
# Usage:
#   scripts/assert-browser-tests-executed.sh [--quarantined <file>] [<results.json>...]
#
# With no argument it reads apps/e2e/test-results/results.json, where the `json`
# reporter in apps/e2e/playwright.config.ts writes.
#
# NOTE: `--reporter=<x>` on the `playwright test` command line REPLACES the
# config's reporter list rather than adding to it, so a run invoked that way
# writes no JSON and this script has nothing to read. The CI job never passes
# `--reporter`.
#
# Paths in the report's `.file` are relative to Playwright's rootDir, which for
# this config is apps/e2e/tests (the common ancestor of every project's testDir)
# — NOT the package root. Both sides of every comparison below are normalized to
# that, which is why assertion 1 exists: it is what makes "relative to tests/"
# a complete description of the suite.
#
# WORKSPACE_ROOT overrides where apps/e2e and the report are looked up, so
# scripts/test-assert-browser-tests-executed.sh can drive this against synthetic
# trees in a temp dir; keeping the fixtures off this repo's real state is what
# stops them red-lighting unrelated PRs.

# --help (DOR-4950). A gate checked out alone, as the PR-side gates are, runs without it.
gate_help="$(dirname "$0")/lib/gate-help.sh"
# shellcheck source=lib/gate-help.sh
[ ! -r "$gate_help" ] || . "$gate_help"

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
workspace_root=${WORKSPACE_ROOT:-$repo_root}
e2e_root="$workspace_root/apps/e2e"
tests_dir="$e2e_root/tests"

# Specs expected to be COLLECTED but to run ZERO tests, with the reason each is
# exempt.
#
# Self-policing: assertion 3 fails if a listed spec DOES execute (the exemption
# went stale) as well as if an unlisted spec executes nothing. Adding a name here
# to turn a red job green is a visible act, not a silent one.
#
#   settings/auth-login.spec.ts — gated on DORKOS_E2E_AUTH. It mutates global
#     auth state (creates an owner, flips "require login"), so it is opt-in by
#     design; its own file header says so, and says what wiring it into CI would
#     need. Nothing sets DORKOS_E2E_AUTH, so it skips everywhere.
#   settings/boot-cache-sign-out.spec.ts — same auth-state mutation and opt-in
#     flag; verifies two-tab cleanup and public-computer idle sign-out against
#     a fresh throwaway server with boot persistence enabled.
OPT_IN_SPECS=(
  'settings/auth-login.spec.ts'
  'settings/boot-cache-sign-out.spec.ts'
)

# Specs expected to be entirely ABSENT from the report.
#
# Every test in these files carries the @integration tag, and the chromium
# project's `grepInvert: /@integration/` (apps/e2e/playwright.config.ts) drops
# them from COLLECTION unless E2E_INTEGRATION=1. Unlike a skip, a grep-filtered
# test never reaches the report at all — which is why these cannot live in
# OPT_IN_SPECS, whose members must appear with zero executed. @integration
# specs drive a REAL model with real credentials and spend money per run, so a
# PR runner must never execute them.
#
# Self-policing both ways: if one of these appears in the report at all, either
# E2E_INTEGRATION leaked into CI (billing somebody on every PR) or the file
# gained an untagged test and the exemption is stale. Both fail loudly.
#
#   chat/send-message.spec.ts — one describe block, tagged @integration: real
#     agent turns awaiting real model responses.
#   chat/codex-session.spec.ts — real Codex account discovery, model selection,
#     two model turns, and durable session replay. It requires a connected Codex
#     account and intentionally runs only when E2E_INTEGRATION=1 is explicit.
FILTERED_SPECS=(
  'chat/codex-session.spec.ts'
  'chat/send-message.spec.ts'
)

# Modules that declare tests without being spec files — see the header.
#
# Held to a spec's standard, not exempted from it. Each entry must exist on
# disk, must appear in the report, and must have run at least one test that was
# not skipped: they join `expected_specs` below, which is what hands them
# assertions 2 and 3 unchanged. So a module that silently stops being registered
# — the import deleted, the register call dropped, the spec that imports it
# renamed — fails exactly as loudly as a spec that stops being collected, which
# is the guarantee this gate exists for.
#
# And each must NOT be named `*.spec.ts`. That is not tidiness: every directory
# these modules live in is also a COCKPIT-leg directory, so the extension is the
# only thing keeping a test-mode module off the leg that drives a real, billable
# runtime. A rename would both put it there and double-count it here; refusing
# the name keeps the two facts from drifting apart.
#
#   chat/compaction.ts — compaction end to end: the boundary a person can see,
#     live and after a reload (DOR-1215). Registered into chat-mock-session.spec.ts for
#     both of that suite's reasons: it drives `/compact` and the `compacting-hold`
#     scenario, which exist only behind DORKOS_TEST_RUNTIME, and it reloads the
#     page mid-test, so its transcript has to outlive that file's
#     `POST /api/test/reset`. Its neighbours in tests/chat/ are cockpit specs
#     driving a real runtime, so the extension is what keeps three turns per run
#     off the machine's own `claude` sign-in.
#   chat/session-read-state.ts — cross-device read state for chat sessions
#     (DOR-1040). Registered into chat-mock-session.spec.ts, which is what puts it on
#     the mock project's one worker and out of reach of a concurrent reset.
#   dashboard-sidebar/dorkbot-seed-survives-reload.ts — the Ask DorkBot seed
#     still naming an errored session after a page load (DOR-1136). Registered
#     into chat-mock-session.spec.ts for both reasons at once: it drives the `error`
#     scenario, which exists only behind DORKOS_TEST_RUNTIME, and it needs a
#     session to outlive that file's `POST /api/test/reset`. Its neighbours in
#     tests/dashboard-sidebar/ are ordinary cockpit specs, which is exactly why
#     the extension matters here.
#   workbench/doc-frame-sdk-browser.ts, doc-frame-companion-browser.ts and
#     doc-frame-outside-browser.ts — a page in the canvas browser talking to its
#     agent (DOR-2665): the installed SDK's receipts, the visual companion flow,
#     and a served frame that leaves DorkOS. Registered into
#     browser-driving.spec.ts, whose served pages and preview proxy they drive.
#   chat/interactive-prompts.ts — the prompts a turn STOPS on: tool approvals,
#     the batch bar, AskUserQuestion, MCP elicitation (capability rows
#     I-01…I-04, DOR-1214). Registered into chat-mock-prompts.spec.ts because every one
#     of its turns PARKS waiting for an answer, and that file's `POST
#     /api/test/reset` tears down every tracked session — a parked turn on a
#     concurrent worker would be disposed mid-click. Its scenarios exist only
#     behind DORKOS_TEST_RUNTIME, and tests/chat/ is a cockpit-leg directory, so
#     the extension is doing the same job it does for session-read-state.ts.
#   chat/interactive-prompts-one-card.ts — one approval card at a time: several
#     tools wait behind one card, and a reader keeps their place while it comes
#     and goes. Registered into chat-mock-prompts.spec.ts for the reasons above:
#     its turns park too, and its scenarios exist only behind DORKOS_TEST_RUNTIME.
#   chat/live-turn-visibility.ts — what a live turn shows while it runs and how
#     Stop settles it (C-10, R-05, R-06, R-07, DOR-1214). Registered into
#     chat-mock-turns.spec.ts, with the same extension rule: it holds a turn open across several assertions
#     using step barriers, which only survives on the mock project's sequential worker.
#   chat/runtime-capability-parity.ts — the cockpit reading a runtime's DECLARED
#     capability descriptors rather than Claude-shaped ones (L-10, ADR-0256).
#     Registered into chat-mock-turns.spec.ts because this leg is the only place a
#     browser can see a runtime that is not Claude Code at all: real Codex and
#     OpenCode need model credentials a PR runner must not have, so
#     TestModeRuntime's deliberately divergent permission-mode ids and its
#     `supportsCostTracking: false` are the whole available surface. Same
#     directory as the two chat modules above, and the extension matters for the
#     same reason — `tests/chat/` is otherwise a cockpit-leg directory.
#   chat/project-addons-notice.ts — the lasting note that a project's own
#     OpenCode add-ons are off (DOR-4404). Registered into chat-mock-turns.spec.ts:
#     its `project-addons-off` scenario exists only behind DORKOS_TEST_RUNTIME,
#     and it reloads the page to prove the note survives, so it needs that
#     file's sequential worker. Same `tests/chat/` extension rule as above.
#   connections/owner-management.ts and connections/event-notifications.ts —
#     owner review, permission changes, notification delivery, and session
#     access. Registered into connections.spec.ts on its sequential worker
#     because those tests share connection credentials and reset state.
#   connections/mcp-servers.ts — the Connections page's MCP servers tab: a
#     person adds a server, turns it off and on, and removes it (DOR-3213).
#     Registered into connections.spec.ts on the same sequential worker, since
#     it writes the one server list this computer's agents share.
#   connections/mini-app-access.ts — the one page where a person lets a mini app
#     read a connected app (DOR-3547). Registered into connections.spec.ts for
#     the same reason: it needs the scripted provider's accounts, which that
#     file resets before every test.
#   chat/git-refusal-heading.ts — a known Codex Git refusal names the next step,
#     live and after a durable replay, on phone and desktop (DOR-4534). Registered
#     into chat-mock-session.spec.ts: its `codex-git-refusal` scenario exists only
#     behind DORKOS_TEST_RUNTIME, and the same `tests/chat/` extension rule applies.
#   chat/ref-link-chip.ts — a `/r/dork:chat:` link in a reply draws the chat's
#     live chip (DOR-5202, #4334). Registered into chat-mock-session.spec.ts: the
#     test-mode runtime echoes the link back, which exists only behind
#     DORKOS_TEST_RUNTIME, and the same `tests/chat/` extension rule applies.
REGISTERED_MODULES=(
  'chat/compaction.ts'
  'chat/composer-escape-and-ime.ts'
  'chat/git-refusal-heading.ts'
  'chat/held-process.ts'
  'chat/interactive-prompts-one-card.ts'
  'chat/interactive-prompts.ts'
  'chat/live-turn-visibility.ts'
  'chat/project-addons-notice.ts'
  'chat/ref-link-chip.ts'
  'chat/runtime-capability-parity.ts'
  'chat/session-read-state.ts'
  'connections/chat-connect-card.ts'
  'connections/event-notifications.ts'
  'connections/mcp-servers.ts'
  'connections/mini-app-access.ts'
  'connections/owner-management.ts'
  'connections/session-access.ts'
  'conversation/ask-anywhere.ts'
  'conversation/ask-parks.ts'
  'dashboard-sidebar/dorkbot-seed-survives-reload.ts'
  'workbench/doc-frame-companion-browser.ts'
  'workbench/doc-frame-outside-browser.ts'
  'workbench/doc-frame-sdk-browser.ts'
)

fail() {
  printf 'assert-browser-tests-executed: %s\n' "$1" >&2
  exit 1
}

command -v jq >/dev/null 2>&1 || fail 'jq is required but was not found on PATH.'

quarantined_file=''
while [ $# -gt 0 ]; do
  case "$1" in
  --quarantined)
    quarantined_file=${2:-}
    [ -n "$quarantined_file" ] || fail '--quarantined needs a file.'
    [ -f "$quarantined_file" ] || fail "no quarantine list at $quarantined_file.
The workflow writes it with \`ci-steward quarantine-list --lines\`, which always
succeeds and writes an empty file when nothing is quarantined. A MISSING file
means that step did not run, and this gate will not guess which it was."
    shift 2
    ;;
  --*) fail "unknown option: $1" ;;
  *) break ;;
  esac
done

# One `<spec> › <title>` per line; blank lines and blanks are ignored, so an
# empty lane is an empty file rather than a special case.
quarantined=''
if [ -n "$quarantined_file" ]; then
  quarantined=$(grep -v '^[[:space:]]*$' "$quarantined_file" || true)
fi

# Membership is read from a here-string, never `printf ... | grep -q`: grep -q
# leaves at the first match, the writer still sending a long list dies of
# SIGPIPE, and under pipefail a match reads as a miss (DOR-2021).
is_quarantined() {
  [ -n "$quarantined" ] || return 1
  grep -Fxq -- "$1" <<<"$quarantined"
}

# One path per shard, or none for the single default report. See SHARDING above.
reports=("$@")
[ ${#reports[@]} -gt 0 ] || reports=("$e2e_root/test-results/results.json")

for report in "${reports[@]}"; do
  if [ ! -f "$report" ]; then
    fail "no Playwright JSON report at $report.
The run produced no machine-readable result, so it proved nothing. Either the
suite never started, or it was invoked with a --reporter flag that replaced the
config's json reporter."
  fi

  jq -e '.stats' "$report" >/dev/null 2>&1 ||
    fail "$report is not a Playwright JSON report (no .stats)."
done

# 0. The reports handed in must together be ONE COMPLETE RUN — see SHARDING.
shard_totals=''
shard_currents=''
silent_shards=''
whole_runs=0
for report in "${reports[@]}"; do
  jq -e '.config | has("shard")' "$report" >/dev/null 2>&1 ||
    fail "$report has no .config.shard field.
Playwright records which shard a run was (or that it was not one) there, and
this gate refuses to union reports it cannot tell apart. The JSON reporter's
shape has drifted (version bump?); update this script's shard handling in the
same change."
  if [ "$(jq -r '.config.shard == null' "$report")" = 'true' ]; then
    whole_runs=$((whole_runs + 1))
  else
    shard_totals="$shard_totals$(jq -r '.config.shard.total' "$report")"$'\n'
    shard_currents="$shard_currents$(jq -r '.config.shard.current' "$report")"$'\n'
    # Every shard must have run something OF ITS OWN. The union's total is
    # checked further down, but a total says nothing about which report
    # contributed it: a shard that executed nothing while its siblings covered
    # the suite between them is caught today only by the accident of how
    # `--shard` happened to split the files. That is the one shape where the set
    # of reports is complete, the total is healthy, and one shard's share of the
    # suite still never ran — so it is named here, per shard, rather than left to luck.
    ran_here=$(jq -r '
      [ .suites[] | recurse(.suites[]?) | .specs[]? | .tests[]?
        | select(.status != "skipped") ] | length
    ' "$report" 2>/dev/null) || fail "could not read $report — unexpected JSON shape."
    [ "$ran_here" -gt 0 ] || silent_shards="$silent_shards  shard $(jq -r '.config.shard.current' "$report") ($report)"$'\n'
  fi
done

if [ "$whole_runs" -gt 0 ] && [ "$whole_runs" -ne "${#reports[@]}" ]; then
  fail "these reports do not describe one run: $whole_runs of ${#reports[@]} came from an
unsharded run and the rest from a sharded one. Pass either a single whole-run
report or one report per shard, never a mixture."
fi

if [ "$whole_runs" -gt 1 ]; then
  fail "$whole_runs whole-run reports were passed. An unsharded report already covers the
entire suite, so a second one describes a DIFFERENT run — unioning them would
let one run's coverage vouch for another's."
fi

if [ "$whole_runs" -eq 0 ]; then
  declared_total=$(printf '%s' "$shard_totals" | sort -u)
  if [ "$(printf '%s\n' "$declared_total" | wc -l | tr -d ' ')" -ne 1 ]; then
    fail "these shard reports disagree about how many shards the run had: $(printf '%s' "$declared_total" | tr '\n' ' ')
They are from different runs, or the matrix changed size mid-run. Either way the
union is not one suite."
  fi
  if [ "${#reports[@]}" -ne "$declared_total" ]; then
    fail "the run was cut into $declared_total shards but only ${#reports[@]} report(s) were passed.
The missing shard's tests would read as specs that exist on disk and never ran,
so this refuses here instead, where the cause is nameable. Check that every
shard uploaded its results.json."
  fi
  seen=$(printf '%s' "$shard_currents" | sort -n | tr '\n' ' ')
  wanted=$(seq 1 "$declared_total" | tr '\n' ' ')
  if [ "$seen" != "$wanted" ]; then
    fail "the shard reports are not 1..$declared_total exactly: got [ $seen], wanted [ $wanted].
A repeated shard would count one shard's share of the suite twice and leave
another shard's share unchecked."
  fi
  # No test may run in two shards. The cut is made by a custom reporter
  # (apps/e2e/reporters/balanced-shard-reporter.ts) that every shard computes
  # independently, so a partition that came out differently on two runners
  # would run some tests twice and — the half that matters — others never.
  # Missing files are assertion 2's; this is the other symptom, and the only
  # one visible from the reports. A test's identity is its project plus
  # Playwright's spec id (a hash of file and title path), so tests a loop
  # generates from one line stay distinct.
  doubled=$(
    for report in "${reports[@]}"; do
      jq -r '.suites[] | recurse(.suites[]?) | .specs[]? | . as $s
             | .tests[]? | "[\(.projectName)] \($s.file) › \($s.title) (\($s.id))"' "$report" | sort -u
    done | sort | uniq -d
  )
  if [ -n "$doubled" ]; then
    fail "these tests ran in more than one shard:
$(printf '%s\n' "$doubled" | sed 's/^/  /')
The shards disagreed about how the suite was cut, so the union counts these
twice and may be missing others entirely. Every shard must compute the same
partition from the same inputs — check that apps/e2e/reporters/shard-timings.json
and the collected test list were identical on every runner."
  fi
  # Last, because a structural problem above explains itself better than its
  # symptom does.
  if [ -n "$silent_shards" ]; then
    fail "these shards executed no tests at all:
${silent_shards%$'\n'}
Their share of the suite went unrun while the other shards made the totals look
healthy. This is what a dead webServer leg on one runner, or a shard whose whole
range was filtered away, looks like from outside."
  fi
fi

[ -d "$tests_dir" ] || fail "no test directory at $tests_dir.
That is either the wrong root or a broken checkout — either way this run proved
nothing."

# Exemptions must name files that still exist. An entry for a deleted spec is a
# list nobody is maintaining, and the next real exemption gets waved past it.
for entry in "${OPT_IN_SPECS[@]}" "${FILTERED_SPECS[@]}"; do
  [ -f "$tests_dir/$entry" ] || fail "an exemption names a spec that does not exist on disk: $entry
Remove it from OPT_IN_SPECS/FILTERED_SPECS in this script."
done

# The same rule for registered modules, plus the one about their name — see
# REGISTERED_MODULES for why the extension is load-bearing rather than cosmetic.
for entry in "${REGISTERED_MODULES[@]}"; do
  [ -f "$tests_dir/$entry" ] || fail "a registered module does not exist on disk: $entry
Remove it from REGISTERED_MODULES in this script, or restore the file."
  case "$entry" in
  *.spec.ts) fail "a registered module is named like a spec file: $entry
REGISTERED_MODULES is for modules a spec IMPORTS, which must not be collected as
specs themselves — in a cockpit-leg directory that is what keeps a test-mode
suite off the leg that drives a real, billable runtime. Either rename it back to
a plain .ts module, or drop it from this list because it is now an ordinary
spec." ;;
  esac
done

# 1. Nothing may sit outside the one testDir this config declares, except a
# directory another Playwright config collects on purpose and runs somewhere
# else: apps/e2e/release-smoke/ is playwright.release-smoke.config.ts's
# testDir, run by Release Publish's smoke job (#4366). Each such directory must
# have that config, and the config must still point at it, or the exception
# itself fails.
OTHER_COLLECTED_DIRS=(release-smoke)
for d in "${OTHER_COLLECTED_DIRS[@]}"; do
  [ -d "$e2e_root/$d" ] || continue
  cfg="$e2e_root/playwright.$d.config.ts"
  if ! { [ -f "$cfg" ] && grep -Eq "testDir: *['\"]\./${d}['\"]" "$cfg"; }; then
    fail "apps/e2e/$d/ is excused as another config's testDir, but playwright.$d.config.ts does not declare testDir './$d'. Fix the config or drop $d from OTHER_COLLECTED_DIRS."
  fi
done
prune=(-not -path './node_modules/*' -not -path './tests/*')
for d in "${OTHER_COLLECTED_DIRS[@]}"; do prune+=(-not -path "./$d/*"); done
stray=$(cd "$e2e_root" && find . -name '*.spec.ts' "${prune[@]}" | sed 's|^\./||' | sort)
if [ -n "$stray" ]; then
  fail "these spec files are outside apps/e2e/tests, so nothing collects them:
$(printf '%s\n' "$stray" | sed 's/^/  /')
Move them under tests/ or delete them. A spec file no run can reach is not a
test, it is a file that looks like one."
fi

disk_specs=$(cd "$tests_dir" && find . -name '*.spec.ts' | sed 's|^\./||' | sort)
[ -n "$disk_specs" ] || fail "found no *.spec.ts under $tests_dir."

# Every spec in the run, with how many of its tests were NOT skipped.
# `.tests[].status` is Playwright's per-test outcome: expected | unexpected |
# flaky | skipped. Anything that is not "skipped" means a browser really ran it.
#
# Summed across the shard reports rather than concatenated: a file can appear in
# more than one shard (`--shard` splits by test group, and a file with several
# groups can straddle a boundary), and a file counted twice at zero would read as
# a suite that ran when it did not.
#
# A test counts for the file that DECLARED it (`.specs[].file`) and, when that
# is a registered module, for the spec file that LOADED it too (the top-level
# suite's `.file`). That second credit is what lets a spec file consist only of
# register calls, as the `chat-mock-*.spec.ts` files do: its tests all report
# under their modules' names, yet it is the file that ran them. Each test is
# credited to a given file once. The third column counts only the declaring
# credit, so the run's total counts each test once.
raw_rows=''
for report in "${reports[@]}"; do
  rows=$(jq -r '
    [ .suites[] as $top | $top | recurse(.suites[]?) | .specs[]?
      | { file, top: $top.file,
          ran: ([ .tests[]? | select(.status != "skipped") ] | length) } ] as $specs
    | ( [ $specs[] | { f: .file, ran, own: .ran } ]
        + [ $specs[] | select(.top != null and .top != .file) | { f: .top, ran, own: 0 } ] )
    | group_by(.f)[]
    | "\(.[0].f)\t\(map(.ran) | add)\t\(map(.own) | add)"
  ' "$report" 2>/dev/null) || fail "could not read $report — unexpected JSON shape."
  raw_rows="$raw_rows$rows"$'\n'
done

report_rows=$(printf '%s' "$raw_rows" |
  awk -F'\t' 'NF == 3 { ran[$1] += $2; own[$1] += $3 }
    END { for (f in ran) printf "%s\t%s\t%s\n", f, ran[f], own[f] }' |
  sort)

report_specs=$(printf '%s\n' "$report_rows" | cut -f1 | sort)

is_filtered() {
  local needle=$1 entry
  for entry in "${FILTERED_SPECS[@]}"; do
    [ "$entry" = "$needle" ] && return 0
  done
  return 1
}

# The @integration specs must be absent from the report entirely — see
# FILTERED_SPECS for why presence, not failure, is the alarm here.
present_filtered=''
while IFS= read -r spec; do
  [ -n "$spec" ] || continue
  is_filtered "$spec" && present_filtered="$present_filtered  $spec"$'\n'
done <<<"$report_specs"
if [ -n "$present_filtered" ]; then
  fail "these spec files are @integration-only (FILTERED_SPECS) and must be
absent from a default run, but the report contains them:
${present_filtered%$'\n'}
Either E2E_INTEGRATION was set for this run — which drives a real model and
spends real credit, and must stay a deliberate local act — or the file gained a
test without the @integration tag, in which case remove it from FILTERED_SPECS."
fi

# What the report is EXPECTED to contain: everything on disk minus the
# grep-filtered specs, whose absence was just verified, PLUS the registered
# modules — which is the whole of their special handling. Folding them in here
# rather than checking them apart is what holds them to assertions 2 and 3
# verbatim: missing from the report, or present having run nothing, and the
# existing refusals name them.
expected_specs=''
while IFS= read -r spec; do
  [ -n "$spec" ] || continue
  is_filtered "$spec" || expected_specs="$expected_specs$spec"$'\n'
done <<<"$disk_specs"
for entry in "${REGISTERED_MODULES[@]}"; do
  expected_specs="$expected_specs$entry"$'\n'
done
expected_specs=$(printf '%s' "$expected_specs" | sort -u)

# What the report is ALLOWED to contain at all. Registered modules are the only
# non-spec names admitted; anything else the report mentions is still a stale
# report. Deliberately NOT `expected_specs`: a FILTERED_SPEC that appears has
# already been refused above with a message about billing, and folding it in
# here would replace that with a vaguer one.
known_files=$(printf '%s\n' "$disk_specs" "${REGISTERED_MODULES[@]}" | sort -u)

# 2. Nothing expected may be missing from the run.
missing=$(comm -23 <(printf '%s\n' "$expected_specs") <(printf '%s\n' "$report_specs"))
if [ -n "$missing" ]; then
  fail "these test files exist on disk but no test from them appears in the run:
$(printf '%s\n' "$missing" | sed 's/^/  /')
Playwright collected nothing from them and still exited 0. Check the projects'
testMatch/testIgnore/grepInvert filters, whether the file was renamed, and —
for the site specs — whether the marketing-site leg booted on shard 1, the only
shard it boots on (E2E_SITE, E2E_SHARD_INDEX; apps/e2e/site-leg.ts). For a
REGISTERED_MODULES entry, check that the spec file which imports it still calls
its register function: a dropped call takes the whole suite out of every run
while leaving the module on disk looking healthy."
fi

# The mirror: something ran that is not on disk means the report describes a
# different checkout — most often a stale results.json left by an earlier run,
# which would let a deleted spec keep certifying itself.
extra=$(comm -13 <(printf '%s\n' "$known_files") <(printf '%s\n' "$report_specs"))
if [ -n "$extra" ]; then
  fail "the run reports test files that do not exist on disk:
$(printf '%s\n' "$extra" | sed 's/^/  /')
This report does not describe this checkout — most likely a stale
test-results/results.json left over from an earlier run.
If one of these IS a real file that declares tests without being a *.spec.ts —
a module a spec imports and registers — it belongs in REGISTERED_MODULES, which
holds it to the same standard rather than waving it through."
fi

# 3. Per-spec: exactly the opt-in specs may have executed nothing.
is_opt_in() {
  local needle=$1 entry
  for entry in "${OPT_IN_SPECS[@]}"; do
    [ "$entry" = "$needle" ] && return 0
  done
  return 1
}

silent=''
stale_exemption=''
total_ran=0
while IFS=$'\t' read -r file ran own; do
  [ -n "$file" ] || continue
  total_ran=$((total_ran + own))
  if is_opt_in "$file"; then
    [ "$ran" -gt 0 ] && stale_exemption="$stale_exemption  $file ($ran executed)"$'\n'
  else
    [ "$ran" -eq 0 ] && silent="$silent  $file"$'\n'
  fi
done <<<"$report_rows"

if [ -n "$silent" ]; then
  fail "these spec files were collected but every one of their tests was skipped:
${silent%$'\n'}
A suite that skips is not a suite that passes. This is what a dead webServer leg,
a failed beforeAll, or a stray test.skip() looks like from outside."
fi

if [ -n "$stale_exemption" ]; then
  fail "these spec files are listed in OPT_IN_SPECS as never running, but ran:
${stale_exemption%$'\n'}
The exemption is stale. Remove it from OPT_IN_SPECS so the spec is held to the
same standard as every other."
fi

# 4. Totals, taken from Playwright's own tally rather than the per-spec walk, so
# a disagreement between the two surfaces here.
#
# The shape is asserted BEFORE the fields are read. Without this, a report
# whose .stats exists but lost its numeric fields (a reporter version changing
# shape) makes every [ -ne ] below evaluate against an empty string — bash
# prints "integer expression expected" to stderr and carries on, and the gate
# certifies a run it never actually checked. A guard that can fail open on the
# input drifting is the exact class this script exists to close.
for report in "${reports[@]}"; do
  jq -e '.stats | (has("expected") and has("unexpected") and has("flaky") and has("skipped"))
         and ([.expected, .unexpected, .flaky, .skipped] | all(type == "number"))' \
    "$report" >/dev/null 2>&1 || fail "the report's .stats block is missing or no longer carries numeric
expected/unexpected/flaky/skipped fields ($report). Playwright's JSON reporter
shape has drifted (version bump?); this gate refuses to certify a report it
cannot read. Update this script's stats handling in the same change that bumps
the reporter."
done
# Summed over the shards, so every total below describes the whole run.
read -r stat_expected stat_unexpected stat_flaky stat_skipped < <(
  jq -rs '[ (map(.stats.expected) | add),
            (map(.stats.unexpected) | add),
            (map(.stats.flaky) | add),
            (map(.stats.skipped) | add) ] | @tsv' "${reports[@]}"
)

[ "$total_ran" -gt 0 ] || fail "the run executed zero tests."

# Every test the run mentions, and every one that failed, by the same
# `<spec> › <title>` identity the quarantine list uses. Read per test rather
# than from .stats, because the lane has to name what it absorbed and .stats
# only counts.
# NOT-SKIPPED on purpose. A quarantined test that Playwright collected and then
# skipped — a `test.skip`, a guard whose condition inverted, a `beforeAll` that
# gave up — is a test the lane claims to be watching and nothing is running. It
# must read as absent, or quarantine becomes a way to park a test out of the
# suite while the list says it is fine.
all_ids=$(
  for report in "${reports[@]}"; do
    jq -r '[ .suites[] | recurse(.suites[]?) | .specs[]? ][]
           | . as $s | .tests[]? | select(.status != "skipped")
           | "\($s.file) › \($s.title)"' "$report"
  done | sort -u
)
# Two readings of the same failures, and the difference matters.
#
# `failed_rows` is one line per failing TEST RUN — a spec that fails under two
# projects is two — which is what `.stats.unexpected` counts, so the two are
# comparable. `failed_ids` is the unique set of `<spec> › <title>`, which is what
# the quarantine list names. Comparing the deduplicated set against .stats would
# red a healthy run the first time one spec failed under two projects.
failed_rows=$(
  for report in "${reports[@]}"; do
    jq -r '[ .suites[] | recurse(.suites[]?) | .specs[]? ][]
           | . as $s | .tests[]? | select(.status == "unexpected")
           | "\($s.file) › \($s.title)"' "$report"
  done
)
failed_count=$(printf '%s' "$failed_rows" | grep -c '' || true)
failed_ids=$(printf '%s' "$failed_rows" | sort -u)

# A quarantined test must still RUN and still be REPORTED. Absent from the run
# means the lane stopped watching it, which is the one thing quarantine must
# never quietly buy.
if [ -n "$quarantined" ]; then
  absent=''
  while IFS= read -r q; do
    [ -n "$q" ] || continue
    # A here-string, not a pipe: see is_quarantined for the SIGPIPE it avoids.
    grep -Fxq -- "$q" <<<"$all_ids" || absent="$absent  $q"$'\n'
  done <<<"$quarantined"
  if [ -n "$absent" ]; then
    fail "these tests are QUARANTINED but did not RUN in this suite:
${absent%$'\n'}
A quarantined test still runs and is still reported; it just cannot fail the
build. Missing — or collected and then skipped — means it was renamed, deleted,
filtered out or guarded away, and the lane is now watching nothing. Release it
(pnpm ci:quarantine remove) or restore the test."
  fi
fi

# Assertion 4, with the lane applied: a failure that is not quarantined fails,
# exactly as before.
# Partitioned over ROWS, not over the unique set, so the counts printed below
# are the counts Playwright itself reported. The lists are deduplicated only for
# display, where a name repeated per project reads as noise.
absorbed=''
unexcused=''
if [ -n "$failed_rows" ]; then
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if is_quarantined "$f"; then
      absorbed="$absorbed  $f"$'\n'
    else
      unexcused="$unexcused  $f"$'\n'
    fi
  done <<<"$failed_rows"
fi

if [ -n "$unexcused" ]; then
  fail "$stat_unexpected test(s) failed. The suite ran; it did not pass.
Not excused by the quarantine lane:
$(printf '%s' "$unexcused" | sort -u)"
fi

# Playwright's own tally against the walk, ALWAYS — never "unless the lane
# absorbed something". Gating this on an empty `$absorbed` made the refusal
# inert in exactly the runs the lane is active for, which is the one place it
# had to keep working: a report that counts three failures while naming one
# would have had two of them silently disappear.
if [ "$stat_unexpected" -ne "$failed_count" ]; then
  fail "Playwright counted $stat_unexpected failure(s) and the per-test walk of the same
report(s) named $failed_count. The report disagrees with itself, so this gate refuses
to certify it — and refuses to excuse anything from it, quarantined or not."
fi

# Global failures with no test behind them: a config error, a worker crash, a
# spec file that would not load. A quarantine entry names a TEST, so none of
# these is excusable, whatever else the run did.
top_errors=$(
  for report in "${reports[@]}"; do
    jq -r '(.errors // []) | length' "$report"
  done | awk '{ n += $1 } END { print n + 0 }'
)
if [ "$top_errors" -ne 0 ]; then
  fail "Playwright reported $top_errors error(s) that belong to no test — a spec that did
not load, a worker that died, a config error. The lane can only excuse a named
test, so this fails whatever the shards said."
fi

expected_count=$(printf '%s\n' "$expected_specs" | wc -l | tr -d ' ')
if [ "$whole_runs" -eq 0 ]; then
  run_shape="$declared_total shard(s)"
else
  run_shape='1 unsharded run'
fi
printf 'assert-browser-tests-executed: %s test(s) executed across %s test file(s), %s of them registered module(s), over %s (%s expected, %s flaky, %s skipped across %s opt-in spec(s); %s @integration spec(s) confirmed absent).\n' \
  "$total_ran" "$expected_count" "${#REGISTERED_MODULES[@]}" "$run_shape" \
  "$stat_expected" "$stat_flaky" "$stat_skipped" "${#OPT_IN_SPECS[@]}" "${#FILTERED_SPECS[@]}"

# Failures the quarantine lane absorbed. Named and annotated for the same
# reason retried passes are: an absorbed failure must cost visibility rather
# than nothing, and a test that keeps appearing here is debt to close, not a
# lane to widen.
if [ -n "$absorbed" ]; then
  printf 'assert-browser-tests-executed: WARNING — the quarantine lane absorbed %s failure(s):\n' \
    "$(printf '%s' "$absorbed" | grep -c '')"
  printf '%s' "$absorbed" | sort -u
  if [ -n "${GITHUB_ACTIONS:-}" ]; then
    printf '::warning title=quarantine lane absorbed a browser failure::%s quarantined test(s) failed and did not fail this build — see the assert step log for names, and ci/ledger for the entry that says to fix or delete each one.\n' \
      "$(printf '%s' "$absorbed" | grep -c '')"
  fi
fi

# Flaky tests passed on a retry, so they do not fail this gate — but a retry
# budget is exactly what quietly turns a real intermittent failure into a green
# check (the workflow's header carries the argument for the current budget of
# one). Name them so every absorbed retry is visible in the job log rather than
# silent; a test that keeps appearing here is the signal to fix it or go to
# zero retries.
if [ "$stat_flaky" -ne 0 ]; then
  printf 'assert-browser-tests-executed: WARNING — %s test(s) only passed on a retry:\n' "$stat_flaky"
  jq -r '
    [ .suites[] | recurse(.suites[]?) | .specs[]? ][]
    | . as $s | .tests[]? | select(.status == "flaky")
    | "  \($s.file) › \($s.title)"
  ' "${reports[@]}"
  # On a runner, a printf in a green job's collapsed step log is honest but
  # effectively invisible. A workflow command turns each absorbed retry into a
  # PR annotation, so pass-on-retry is seen without anyone opening the log.
  if [ -n "${GITHUB_ACTIONS:-}" ]; then
    printf '::warning title=browser suite passed on retry::%s test(s) only passed on a retry — see the assert step log for names. A test that keeps appearing here is the signal to fix it or drop the retry budget to zero.\n' "$stat_flaky"
  fi
fi
