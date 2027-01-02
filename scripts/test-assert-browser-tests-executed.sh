#!/usr/bin/env bash
# Fixtures for scripts/assert-browser-tests-executed.sh.
#
# That script is a gate, and the failure mode of a gate is silent: a refusal that
# quietly stops matching keeps returning success, and the first symptom is a
# browser suite that has not run for a month. So every case below bends ONE thing
# about a known-good run, and asserts the script names that thing — the same
# shape scripts/test-should-arm-automerge.sh uses for the same reason.
#
# Each case builds a synthetic workspace in a temp dir and points the script at
# it with WORKSPACE_ROOT, so these never read this repo's real apps/e2e and can
# never red-light an unrelated PR.
#
# Run directly, or via `pnpm test:scripts` from the repo root.

set -uo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
subject="$script_dir/assert-browser-tests-executed.sh"

pass=0
fail=0

# Build a synthetic workspace.
#   $1 — root to build under
# Creates two ordinary specs, the opt-in auth specs, the grep-filtered
# @integration specs, and EVERY registered module (plain .ts files a spec imports
# — see REGISTERED_MODULES in the subject). The report has both ordinary specs
# and the modules running, the auth specs skipped, and the @integration specs
# absent entirely (grepInvert drops them from collection, so they never reach the
# report). That is the known-good run every case below bends exactly one thing
# about.
#
# The module list here MIRRORS the subject's, and must: the subject refuses a
# REGISTERED_MODULES entry that is not on disk, so a module added there and not
# here fails every case at once for a reason that has nothing to do with the
# thing each case is bending.
make_workspace() {
  local root=$1
  mkdir -p "$root/apps/e2e/tests/settings" "$root/apps/e2e/tests/chat" \
    "$root/apps/e2e/tests/conversation" "$root/apps/e2e/tests/dashboard-sidebar" \
    "$root/apps/e2e/tests/connections" "$root/apps/e2e/test-results"
  : >"$root/apps/e2e/tests/alpha.spec.ts"
  : >"$root/apps/e2e/tests/beta.spec.ts"
  : >"$root/apps/e2e/tests/settings/auth-login.spec.ts"
  : >"$root/apps/e2e/tests/settings/boot-cache-sign-out.spec.ts"
  : >"$root/apps/e2e/tests/chat/codex-session.spec.ts"
  : >"$root/apps/e2e/tests/chat/send-message.spec.ts"
  : >"$root/apps/e2e/tests/chat/compaction.ts"
  : >"$root/apps/e2e/tests/chat/composer-escape-and-ime.ts"
  : >"$root/apps/e2e/tests/chat/git-refusal-heading.ts"
  : >"$root/apps/e2e/tests/chat/held-process.ts"
  : >"$root/apps/e2e/tests/chat/interactive-prompts-one-card.ts"
  : >"$root/apps/e2e/tests/chat/interactive-prompts.ts"
  : >"$root/apps/e2e/tests/chat/live-turn-visibility.ts"
  : >"$root/apps/e2e/tests/chat/project-addons-notice.ts"
  : >"$root/apps/e2e/tests/chat/ref-link-chip.ts"
  : >"$root/apps/e2e/tests/chat/runtime-capability-parity.ts"
  : >"$root/apps/e2e/tests/chat/session-read-state.ts"
  : >"$root/apps/e2e/tests/connections/chat-connect-card.ts"
  : >"$root/apps/e2e/tests/connections/event-notifications.ts"
  : >"$root/apps/e2e/tests/connections/mcp-servers.ts"
  : >"$root/apps/e2e/tests/connections/mini-app-access.ts"
  : >"$root/apps/e2e/tests/connections/owner-management.ts"
  : >"$root/apps/e2e/tests/connections/session-access.ts"
  : >"$root/apps/e2e/tests/conversation/ask-anywhere.ts"
  : >"$root/apps/e2e/tests/conversation/ask-parks.ts"
  : >"$root/apps/e2e/tests/dashboard-sidebar/dorkbot-seed-survives-reload.ts"
  mkdir -p "$root/apps/e2e/tests/workbench"
  : >"$root/apps/e2e/tests/workbench/doc-frame-companion-browser.ts"
  : >"$root/apps/e2e/tests/workbench/doc-frame-outside-browser.ts"
  : >"$root/apps/e2e/tests/workbench/doc-frame-sdk-browser.ts"
  cat >"$root/apps/e2e/test-results/results.json" <<'JSON'
{
  "suites": [
    { "title": "alpha.spec.ts", "file": "alpha.spec.ts",
      "specs": [ { "title": "alpha runs", "file": "alpha.spec.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "beta.spec.ts", "file": "beta.spec.ts",
      "specs": [ { "title": "beta runs", "file": "beta.spec.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/compaction.ts", "file": "chat/compaction.ts",
      "specs": [ { "title": "the compaction module's suite runs", "file": "chat/compaction.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/composer-escape-and-ime.ts", "file": "chat/composer-escape-and-ime.ts",
      "specs": [ { "title": "the escape-and-ime module's suite runs", "file": "chat/composer-escape-and-ime.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/git-refusal-heading.ts", "file": "chat/git-refusal-heading.ts",
      "specs": [ { "title": "the git-refusal-heading module's suite runs", "file": "chat/git-refusal-heading.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/held-process.ts", "file": "chat/held-process.ts",
      "specs": [ { "title": "the held-process module's suite runs", "file": "chat/held-process.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/interactive-prompts-one-card.ts", "file": "chat/interactive-prompts-one-card.ts",
      "specs": [ { "title": "the interactive-prompts-one-card module's suite runs", "file": "chat/interactive-prompts-one-card.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/interactive-prompts.ts", "file": "chat/interactive-prompts.ts",
      "specs": [ { "title": "the interactive-prompts module's suite runs", "file": "chat/interactive-prompts.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/live-turn-visibility.ts", "file": "chat/live-turn-visibility.ts",
      "specs": [ { "title": "the live-turn-visibility module's suite runs", "file": "chat/live-turn-visibility.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/project-addons-notice.ts", "file": "chat/project-addons-notice.ts",
      "specs": [ { "title": "the project-addons-notice module's suite runs", "file": "chat/project-addons-notice.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/ref-link-chip.ts", "file": "chat/ref-link-chip.ts",
      "specs": [ { "title": "the ref-link-chip module's suite runs", "file": "chat/ref-link-chip.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/runtime-capability-parity.ts", "file": "chat/runtime-capability-parity.ts",
      "specs": [ { "title": "the parity module's suite runs", "file": "chat/runtime-capability-parity.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "chat/session-read-state.ts", "file": "chat/session-read-state.ts",
      "specs": [ { "title": "the module's suite runs", "file": "chat/session-read-state.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "workbench/doc-frame-companion-browser.ts", "file": "workbench/doc-frame-companion-browser.ts",
      "specs": [ { "title": "the doc-frame-companion-browser module's suite runs", "file": "workbench/doc-frame-companion-browser.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "workbench/doc-frame-outside-browser.ts", "file": "workbench/doc-frame-outside-browser.ts",
      "specs": [ { "title": "the doc-frame-outside-browser module's suite runs", "file": "workbench/doc-frame-outside-browser.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "workbench/doc-frame-sdk-browser.ts", "file": "workbench/doc-frame-sdk-browser.ts",
      "specs": [ { "title": "the doc-frame-sdk-browser module's suite runs", "file": "workbench/doc-frame-sdk-browser.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "dashboard-sidebar/dorkbot-seed-survives-reload.ts", "file": "dashboard-sidebar/dorkbot-seed-survives-reload.ts",
      "specs": [ { "title": "the second module's suite runs", "file": "dashboard-sidebar/dorkbot-seed-survives-reload.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "conversation/ask-anywhere.ts", "file": "conversation/ask-anywhere.ts",
      "specs": [ { "title": "the ask-anywhere module's suite runs", "file": "conversation/ask-anywhere.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "conversation/ask-parks.ts", "file": "conversation/ask-parks.ts",
      "specs": [ { "title": "the ask-parks module's suite runs", "file": "conversation/ask-parks.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "connections/owner-management.ts", "file": "connections/owner-management.ts",
      "specs": [ { "title": "the owner-management module's suite runs", "file": "connections/owner-management.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "connections/event-notifications.ts", "file": "connections/event-notifications.ts",
      "specs": [ { "title": "the event-notifications module's suite runs", "file": "connections/event-notifications.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "connections/chat-connect-card.ts", "file": "connections/chat-connect-card.ts",
      "specs": [ { "title": "the chat-connect-card module's suite runs", "file": "connections/chat-connect-card.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "connections/session-access.ts", "file": "connections/session-access.ts",
      "specs": [ { "title": "the session-access module's suite runs", "file": "connections/session-access.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "connections/mcp-servers.ts", "file": "connections/mcp-servers.ts",
      "specs": [ { "title": "the mcp-servers module's suite runs", "file": "connections/mcp-servers.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "connections/mini-app-access.ts", "file": "connections/mini-app-access.ts",
      "specs": [ { "title": "the mini-app-access module's suite runs", "file": "connections/mini-app-access.ts",
                   "tests": [ { "status": "expected" } ] } ] },
    { "title": "settings", "file": "settings/auth-login.spec.ts", "specs": [],
      "suites": [ { "title": "Auth", "file": "settings/auth-login.spec.ts",
                    "specs": [ { "title": "auth runs", "file": "settings/auth-login.spec.ts",
                                 "tests": [ { "status": "skipped" } ] } ] } ] },
    { "title": "settings", "file": "settings/boot-cache-sign-out.spec.ts", "specs": [],
      "suites": [ { "title": "Boot cache sign-out", "file": "settings/boot-cache-sign-out.spec.ts",
                    "specs": [ { "title": "sign-out forgets boot data", "file": "settings/boot-cache-sign-out.spec.ts",
                                 "tests": [ { "status": "skipped" } ] } ] } ] }
  ],
  "config": { "shard": null },
  "stats": { "expected": 22, "unexpected": 0, "flaky": 0, "skipped": 2 }
}
JSON
}

# Cut a workspace's known-good report into N shard reports, the way
# `playwright test --shard=i/N` would (DOR-1363).
#
# Round-robins the top-level suites and recomputes each shard's stats from the
# statuses it actually holds, so the union of the shards is byte-for-byte the
# same RUN as the single report — which is the point: every case below that
# passes a shard set is asserting the script reaches the same verdict from N
# reports as it does from one.
#
#   $1 — workspace root
#   $2 — shard count
# Writes apps/e2e/test-results/shard-<i>.json for i in 1..N.
make_shards() {
  python3 - "$1" "$2" <<'PY'
import json, sys
root, n = sys.argv[1], int(sys.argv[2])
d = json.load(open(f'{root}/apps/e2e/test-results/results.json'))

def statuses(suite):
    for spec in suite.get('specs', []):
        for t in spec.get('tests', []):
            yield t['status']
    for sub in suite.get('suites', []):
        yield from statuses(sub)

shards = [
    {'config': {'shard': {'current': i + 1, 'total': n}},
     'suites': [],
     'stats': {'expected': 0, 'unexpected': 0, 'flaky': 0, 'skipped': 0}}
    for i in range(n)
]
for idx, suite in enumerate(d['suites']):
    shard = shards[idx % n]
    shard['suites'].append(suite)
    for status in statuses(suite):
        shard['stats'][status] += 1
for i, shard in enumerate(shards):
    json.dump(shard, open(f'{root}/apps/e2e/test-results/shard-{i + 1}.json', 'w'))
PY
}

# Assert the script's exit status, and (when failing) that its message names the
# thing that was bent.
#   $1  — case name
#   $2  — workspace root
#   $3  — expected exit: 0 or 1
#   $4  — substring the output must contain (may be empty)
#   $5+ — report paths to pass through; none means the default single report
check() {
  local name=$1 root=$2 want=$3 needle=${4:-}
  shift 4 || shift $#
  local out status
  out=$(WORKSPACE_ROOT="$root" "$subject" "$@" 2>&1)
  status=$?

  if [ "$status" -ne "$want" ]; then
    printf 'FAIL  %s\n      expected exit %s, got %s\n      output: %s\n' \
      "$name" "$want" "$status" "$out"
    fail=$((fail + 1))
    return
  fi
  if [ -n "$needle" ] && [[ "$out" != *"$needle"* ]]; then
    printf 'FAIL  %s\n      exit %s was right, but the message never mentioned %s\n      output: %s\n' \
      "$name" "$status" "'$needle'" "$out"
    fail=$((fail + 1))
    return
  fi
  printf 'ok    %s\n' "$name"
  pass=$((pass + 1))
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# The known-good run. If this case ever fails, every refusal below is meaningless
# because the script is rejecting healthy input.
make_workspace "$tmp/healthy"
# The count is the FIXTURE's, not the real suite's — two ordinary specs plus one
# test per registered module — so it moves when make_workspace does and never
# because somebody added a browser test.
check 'a healthy run passes' "$tmp/healthy" 0 '25 test(s) executed'

# A spec on disk that the run never collected — the testIgnore/testMatch hole.
make_workspace "$tmp/uncollected"
: >"$tmp/uncollected/apps/e2e/tests/gamma.spec.ts"
check 'a spec the run never collected is named' "$tmp/uncollected" 1 'gamma.spec.ts'

# A spec parked outside testDir, where nothing will ever collect it.
make_workspace "$tmp/stray"
mkdir -p "$tmp/stray/apps/e2e/old"
: >"$tmp/stray/apps/e2e/old/legacy.spec.ts"
check 'a spec outside tests/ is named' "$tmp/stray" 1 'old/legacy.spec.ts'

# A directory another Playwright config collects (release-smoke, #4366) is not stray,
# but only while that config still declares it as its testDir.
make_workspace "$tmp/smoke"
mkdir -p "$tmp/smoke/apps/e2e/release-smoke"
: >"$tmp/smoke/apps/e2e/release-smoke/reply.spec.ts"
printf "export default defineConfig({\n  testDir: './release-smoke',\n});\n" >"$tmp/smoke/apps/e2e/playwright.release-smoke.config.ts"
check 'a spec under release-smoke/ with its own config is not stray' "$tmp/smoke" 0 ''
make_workspace "$tmp/smoke-noconfig"
mkdir -p "$tmp/smoke-noconfig/apps/e2e/release-smoke"
: >"$tmp/smoke-noconfig/apps/e2e/release-smoke/reply.spec.ts"
check 'release-smoke/ without its config fails' "$tmp/smoke-noconfig" 1 'does not declare testDir'
make_workspace "$tmp/smoke-moved"
mkdir -p "$tmp/smoke-moved/apps/e2e/release-smoke"
: >"$tmp/smoke-moved/apps/e2e/release-smoke/reply.spec.ts"
printf "export default defineConfig({\n  testDir: './elsewhere',\n});\n" >"$tmp/smoke-moved/apps/e2e/playwright.release-smoke.config.ts"
check 'release-smoke/ whose config points elsewhere fails' "$tmp/smoke-moved" 1 'does not declare testDir'

# Every test in a spec skipped — a dead webServer leg or an inverted skip guard.
make_workspace "$tmp/allskipped"
python3 - "$tmp/allskipped/apps/e2e/test-results/results.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
for s in d['suites']:
    if s['file'] == 'beta.spec.ts':
        s['specs'][0]['tests'][0]['status'] = 'skipped'
d['stats'] = {"expected": 2, "unexpected": 0, "flaky": 0, "skipped": 2}
json.dump(d, open(p, 'w'))
PY
check 'a spec whose tests all skipped is named' "$tmp/allskipped" 1 'beta.spec.ts'

# The opt-in spec RAN, so its exemption is stale.
make_workspace "$tmp/stale"
python3 - "$tmp/stale/apps/e2e/test-results/results.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
for s in d['suites']:
    if s['file'] == 'settings/auth-login.spec.ts':
        s['suites'][0]['specs'][0]['tests'][0]['status'] = 'expected'
d['stats'] = {"expected": 4, "unexpected": 0, "flaky": 0, "skipped": 0}
json.dump(d, open(p, 'w'))
PY
check 'a stale OPT_IN exemption is named' "$tmp/stale" 1 'OPT_IN_SPECS'

make_workspace "$tmp/staleBootCache"
python3 - "$tmp/staleBootCache/apps/e2e/test-results/results.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
for s in d['suites']:
    if s['file'] == 'settings/boot-cache-sign-out.spec.ts':
        s['suites'][0]['specs'][0]['tests'][0]['status'] = 'expected'
d['stats']['expected'] += 1
d['stats']['skipped'] -= 1
json.dump(d, open(p, 'w'))
PY
check 'a stale boot-cache auth exemption is named' "$tmp/staleBootCache" 1 'OPT_IN_SPECS'

# An @integration spec appears in the report — either E2E_INTEGRATION leaked
# into CI (spending real account credit per run) or the file gained an untagged
# test. Both the existing generic turn and the Codex account proof must be loud.
for filtered_spec in 'chat/send-message.spec.ts' 'chat/codex-session.spec.ts'; do
  fixture_name=${filtered_spec##*/}
  root="$tmp/filteredRan-${fixture_name%.spec.ts}"
  make_workspace "$root"
  python3 - "$root/apps/e2e/test-results/results.json" "$filtered_spec" <<'PY'
import json, sys
p, filtered_spec = sys.argv[1:]
d = json.load(open(p))
d['suites'].append({
    "title": "chat", "file": filtered_spec,
    "specs": [{"title": "drives a real turn", "file": filtered_spec,
               "tests": [{"status": "expected"}]}]})
d['stats'] = {"expected": 4, "unexpected": 0, "flaky": 0, "skipped": 1}
json.dump(d, open(p, 'w'))
PY
  check "a leaked @integration run is refused: $filtered_spec" "$root" 1 "$filtered_spec"
done

# An exemption naming a spec that no longer exists — a list nobody maintains.
make_workspace "$tmp/deadExemption"
rm "$tmp/deadExemption/apps/e2e/tests/chat/send-message.spec.ts"
check 'an exemption naming a deleted spec is refused' "$tmp/deadExemption" 1 'does not exist on disk'

# A report describing a checkout that is not this one — a stale results.json.
make_workspace "$tmp/staleReport"
rm "$tmp/staleReport/apps/e2e/tests/beta.spec.ts"
check 'a report naming a deleted spec is refused' "$tmp/staleReport" 1 'do not exist on disk'

# The Connections helpers register tests from plain .ts files. Their successful
# report entries above must not become exemptions: missing, skipped, and deleted
# variants must all remain failures.
for module in owner-management event-notifications chat-connect-card session-access mcp-servers mini-app-access; do
  for mode in missing skipped deleted; do
    root="$tmp/${module}Module-$mode"
    make_workspace "$root"
    if [ "$mode" = deleted ]; then
      rm "$root/apps/e2e/tests/connections/$module.ts"
    else
      python3 - "$root/apps/e2e/test-results/results.json" "$mode" "$module" <<'PYMODULE'
import json, sys
p, mode, name = sys.argv[1:]
d = json.load(open(p))
module = f'connections/{name}.ts'
if mode == 'missing':
    d['suites'] = [s for s in d['suites'] if s['file'] != module]
else:
    for suite in d['suites']:
        if suite['file'] == module:
            suite['specs'][0]['tests'][0]['status'] = 'skipped'
    d['stats']['skipped'] += 1
d['stats']['expected'] -= 1
json.dump(d, open(p, 'w'))
PYMODULE
    fi
    check "a $module module that is $mode is refused" \
      "$root" 1 "connections/$module.ts"
  done
done

# --- REGISTERED_MODULES, in both directions ---------------------------------
#
# A module is not a spec, so `find -name '*.spec.ts'` cannot police it. These
# four cases are what stops "not a spec" from quietly becoming "not checked".

# The module stops being registered — the import deleted, the register call
# dropped, the importing spec renamed. On disk and healthy-looking, absent from
# every run. This is the exact guarantee the list exists to preserve, and the
# case that would have passed if registered modules were simply waved through.
make_workspace "$tmp/moduleUnregistered"
python3 - "$tmp/moduleUnregistered/apps/e2e/test-results/results.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d['suites'] = [s for s in d['suites'] if s['file'] != 'chat/session-read-state.ts']
d['stats'] = {"expected": 2, "unexpected": 0, "flaky": 0, "skipped": 1}
json.dump(d, open(p, 'w'))
PY
check 'a registered module missing from the run is named' \
  "$tmp/moduleUnregistered" 1 'chat/session-read-state.ts'

# The module is collected but everything in it skipped — held to assertion 3
# exactly as a spec is, rather than counting as present-and-therefore-fine.
make_workspace "$tmp/moduleSkipped"
python3 - "$tmp/moduleSkipped/apps/e2e/test-results/results.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
for s in d['suites']:
    if s['file'] == 'chat/session-read-state.ts':
        s['specs'][0]['tests'][0]['status'] = 'skipped'
d['stats'] = {"expected": 2, "unexpected": 0, "flaky": 0, "skipped": 2}
json.dump(d, open(p, 'w'))
PY
check 'a registered module whose tests all skipped is named' \
  "$tmp/moduleSkipped" 1 'chat/session-read-state.ts'

# An entry naming a module that no longer exists — the same "list nobody
# maintains" refusal the exemption lists get.
make_workspace "$tmp/deadModule"
rm "$tmp/deadModule/apps/e2e/tests/chat/session-read-state.ts"
check 'a REGISTERED_MODULES entry naming a deleted file is refused' \
  "$tmp/deadModule" 1 'does not exist on disk'

# The mirror, and the reason the list is a door rather than an amnesty: a
# non-spec file in the report that nobody listed is still a stale report. Without
# this, "ignore anything that is not a *.spec.ts" would have been an equally
# green fix and a far worse one.
make_workspace "$tmp/unlistedModule"
python3 - "$tmp/unlistedModule/apps/e2e/test-results/results.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d['suites'].append({
    "title": "chat/rogue-module.ts", "file": "chat/rogue-module.ts",
    "specs": [{"title": "rogue runs", "file": "chat/rogue-module.ts",
               "tests": [{"status": "expected"}]}]})
d['stats'] = {"expected": 4, "unexpected": 0, "flaky": 0, "skipped": 1}
json.dump(d, open(p, 'w'))
PY
check 'a non-spec file in the report that nobody registered is refused' \
  "$tmp/unlistedModule" 1 'chat/rogue-module.ts'

# A spec file made ONLY of register calls, in the shape real reports have: the
# module's suite nested under the spec that loaded it, every test reporting the
# module's file. The spec ran those tests, so it passes — without crediting the
# loading file, it would read as a spec that collected nothing.
make_hosted() {
  local root=$1 status=$2
  make_workspace "$root"
  : >"$root/apps/e2e/tests/chat-mock-host.spec.ts"
  python3 - "$root/apps/e2e/test-results/results.json" "$status" <<'PY'
import json, sys
p, status = sys.argv[1], sys.argv[2]
d = json.load(open(p))
module = next(s for s in d['suites'] if s['file'] == 'chat/session-read-state.ts')
d['suites'].remove(module)
module['specs'][0]['tests'][0]['status'] = status
d['suites'].append({"title": "chat-mock-host.spec.ts", "file": "chat-mock-host.spec.ts",
                    "specs": [], "suites": [module]})
d['stats']['expected'] -= status == 'skipped'
d['stats']['skipped'] += status == 'skipped'
json.dump(d, open(p, 'w'))
PY
}
make_hosted "$tmp/hostedOnly" expected
check 'a spec made only of register calls counts its modules'"'"' tests' \
  "$tmp/hostedOnly" 0 '25 test(s) executed'

# The same spec with every registered test skipped: both the module and the spec
# that loaded it ran nothing, and the spec is not excused by the module's name.
make_hosted "$tmp/hostedSkipped" skipped
check 'a spec whose registered tests all skipped is named' \
  "$tmp/hostedSkipped" 1 'chat-mock-host.spec.ts'

# A failing test must not be certified as a healthy run.
make_workspace "$tmp/red"
python3 - "$tmp/red/apps/e2e/test-results/results.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d['stats']['unexpected'] = 1
d['suites'][0]['specs'][0]['tests'][0]['status'] = 'unexpected'
json.dump(d, open(p, 'w'))
PY
check 'a failed test fails the assertion' "$tmp/red" 1 'did not pass'

# Playwright's own tally and the per-test walk must agree. A report that counts
# a failure nothing can name is a report this gate refuses to certify, because
# the lane below can only excuse failures it can see.
make_workspace "$tmp/phantomRed"
python3 - "$tmp/phantomRed/apps/e2e/test-results/results.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d['stats']['unexpected'] = 1
json.dump(d, open(sys.argv[1], 'w'))
PY
check 'a failure nothing can name is refused' "$tmp/phantomRed" 1 'disagrees with itself'

# ---- the quarantine lane (plan §4.9 L1) ----
#
# These cases are the whole contract: an absorbed failure passes and is named,
# an unexcused failure still reds, a quarantined test that stopped running reds,
# a missing list is refused rather than guessed at, and an empty lane changes
# nothing at all.
make_workspace "$tmp/qAbsorbed"
python3 - "$tmp/qAbsorbed/apps/e2e/test-results/results.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d['stats']['unexpected'] = 1
d['stats']['expected'] -= 1
d['suites'][0]['specs'][0]['tests'][0]['status'] = 'unexpected'
json.dump(d, open(sys.argv[1], 'w'))
PY
printf 'alpha.spec.ts \xe2\x80\xba alpha runs\n' >"$tmp/qAbsorbed/quarantine.txt"
check 'a quarantined failure does not fail the build' "$tmp/qAbsorbed" 0 \
  'quarantine lane absorbed 1 failure' --quarantined "$tmp/qAbsorbed/quarantine.txt"

make_workspace "$tmp/qUnexcused"
python3 - "$tmp/qUnexcused/apps/e2e/test-results/results.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d['stats']['unexpected'] = 1
d['stats']['expected'] -= 1
d['suites'][0]['specs'][0]['tests'][0]['status'] = 'unexpected'
json.dump(d, open(sys.argv[1], 'w'))
PY
printf 'beta.spec.ts \xe2\x80\xba beta runs\n' >"$tmp/qUnexcused/quarantine.txt"
check 'a failure the lane does not name still fails' "$tmp/qUnexcused" 1 \
  'Not excused by the quarantine lane' --quarantined "$tmp/qUnexcused/quarantine.txt"

make_workspace "$tmp/qAbsent"
printf 'alpha.spec.ts \xe2\x80\xba a title nothing runs\n' >"$tmp/qAbsent/quarantine.txt"
check 'a quarantined test that stopped running is named' "$tmp/qAbsent" 1 \
  'QUARANTINED but did not RUN' --quarantined "$tmp/qAbsent/quarantine.txt"

# A quarantined test that is COLLECTED and then skipped is the same hole wearing
# a disguise: the lane says it is watching, and nothing is running.
make_workspace "$tmp/qSkipped"
python3 - "$tmp/qSkipped/apps/e2e/test-results/results.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
# A sibling test keeps the spec alive, so the "every test skipped" refusal does
# not fire first and this case tests the thing it means to.
d['suites'][0]['specs'].append({
    'title': 'alpha also does something else',
    'file': 'alpha.spec.ts',
    'tests': [{'status': 'expected'}],
})
d['suites'][0]['specs'][0]['tests'][0]['status'] = 'skipped'
d['stats']['skipped'] += 1
json.dump(d, open(sys.argv[1], 'w'))
PY
printf 'alpha.spec.ts \xe2\x80\xba alpha runs\n' >"$tmp/qSkipped/quarantine.txt"
check 'a quarantined test that was collected and skipped is named' "$tmp/qSkipped" 1 \
  'QUARANTINED but did not RUN' --quarantined "$tmp/qSkipped/quarantine.txt"

make_workspace "$tmp/qMissing"
check 'a missing quarantine list is refused, never assumed empty' "$tmp/qMissing" 1 \
  'no quarantine list at' --quarantined "$tmp/qMissing/nothing.txt"

make_workspace "$tmp/qEmpty"
: >"$tmp/qEmpty/quarantine.txt"
check 'an empty lane changes nothing' "$tmp/qEmpty" 0 '25 test(s) executed' \
  --quarantined "$tmp/qEmpty/quarantine.txt"

# The tally check must keep working WHILE the lane is absorbing. It used to be
# gated on nothing having been absorbed, which made it inert in exactly the runs
# the lane is active for: two of these three failures would have vanished.
make_workspace "$tmp/qTally"
python3 - "$tmp/qTally/apps/e2e/test-results/results.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d['stats']['unexpected'] = 3          # Playwright counted three
d['stats']['expected'] -= 1
d['suites'][0]['specs'][0]['tests'][0]['status'] = 'unexpected'   # the walk names one
json.dump(d, open(sys.argv[1], 'w'))
PY
printf 'alpha.spec.ts \xe2\x80\xba alpha runs\n' >"$tmp/qTally/quarantine.txt"
check 'the tally check still fires while the lane is absorbing' "$tmp/qTally" 1 \
  'disagrees with itself' --quarantined "$tmp/qTally/quarantine.txt"

# A spec that fails under two projects is two rows against .stats.unexpected and
# one quarantine id. Comparing the deduplicated set would red this healthy run.
make_workspace "$tmp/qTwoProjects"
python3 - "$tmp/qTwoProjects/apps/e2e/test-results/results.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
spec = d['suites'][0]['specs'][0]
spec['tests'] = [{'status': 'unexpected'}, {'status': 'unexpected'}]
d['stats']['unexpected'] = 2
d['stats']['expected'] -= 1
json.dump(d, open(sys.argv[1], 'w'))
PY
printf 'alpha.spec.ts \xe2\x80\xba alpha runs\n' >"$tmp/qTwoProjects/quarantine.txt"
check 'one spec failing under two projects is two rows, not a disagreement' \
  "$tmp/qTwoProjects" 0 'absorbed 2 failure' \
  --quarantined "$tmp/qTwoProjects/quarantine.txt"

# A failure that belongs to no test is never excusable.
make_workspace "$tmp/qTopError"
python3 - "$tmp/qTopError/apps/e2e/test-results/results.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d['errors'] = [{'message': 'chat.spec.ts: Cannot find module "./missing"'}]
json.dump(d, open(sys.argv[1], 'w'))
PY
printf 'alpha.spec.ts \xe2\x80\xba alpha runs\n' >"$tmp/qTopError/quarantine.txt"
check 'a global error the lane cannot name still reds the build' "$tmp/qTopError" 1 \
  'belong to no test' --quarantined "$tmp/qTopError/quarantine.txt"

# A big run whose quarantined test is the FIRST id. The membership checks used
# to pipe the whole id list into `grep -q`, which exits at the first match; the
# writer still had most of the list to send, died of SIGPIPE, and under pipefail
# a test that ran read as absent (DOR-2021: 1 in 62 local runs under load). With
# ~200KB of ids and the match on line one, the writer is certain to still be
# blocked on a full pipe when grep leaves, so the old form reds every time.
make_workspace "$tmp/qBigList"
python3 - "$tmp/qBigList/apps/e2e/test-results/results.json" "$tmp/qBigList/quarantine.txt" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d['stats']['unexpected'] = 1
d['stats']['expected'] -= 1
spec = d['suites'][0]['specs'][0]
spec['tests'][0]['status'] = 'unexpected'
pad = 'p' * 120
extra = [{'title': f'zz padding {i:04d} {pad}', 'file': 'alpha.spec.ts',
          'tests': [{'status': 'expected'}]} for i in range(1500)]
d['suites'][0]['specs'].extend(extra)
d['stats']['expected'] += len(extra)
json.dump(d, open(sys.argv[1], 'w'))
with open(sys.argv[2], 'w') as q:
    q.write('alpha.spec.ts › alpha runs\n')
    for e in extra:
        q.write(f"alpha.spec.ts › {e['title']}\n")
PY
check 'a quarantined test first in a big run is found, not read as absent' \
  "$tmp/qBigList" 0 'quarantine lane absorbed 1 failure' \
  --quarantined "$tmp/qBigList/quarantine.txt"

# No report at all — the suite never started, or --reporter replaced the json one.
make_workspace "$tmp/noreport"
rm "$tmp/noreport/apps/e2e/test-results/results.json"
check 'a missing report is refused' "$tmp/noreport" 1 'no Playwright JSON report'

# A report that exists but is not a Playwright report.
make_workspace "$tmp/garbage"
echo '{"hello":"world"}' >"$tmp/garbage/apps/e2e/test-results/results.json"
check 'a non-Playwright report is refused' "$tmp/garbage" 1 'not a Playwright JSON report'

# The zero-test run: a report Playwright really does write when a webServer leg
# times out (verified: stats all zero, exit 1). The gate must not certify it.
make_workspace "$tmp/empty"
cat >"$tmp/empty/apps/e2e/test-results/results.json" <<'JSON'
{ "suites": [], "config": { "shard": null },
  "stats": { "expected": 0, "unexpected": 0, "flaky": 0, "skipped": 0 } }
JSON
check 'a run that executed nothing is refused' "$tmp/empty" 1 'exist on disk but no test'

# A stats block that exists but lost its numeric fields — what a JSON-reporter
# shape change looks like. Before the guard, bash compared "" with -ne, printed
# "integer expression expected" to stderr, and the gate EXITED 0 having checked
# nothing: the fail-open this suite exists to make impossible. The suites here
# are the healthy workspace's, so only the stats shape is wrong — the refusal
# must come from the shape guard, not from a spec-set mismatch.
make_workspace "$tmp/statsless"
jq '.stats = {}' "$tmp/healthy/apps/e2e/test-results/results.json" \
  >"$tmp/statsless/apps/e2e/test-results/results.json"
check 'a stats block with no numbers is refused, not skipped past' \
  "$tmp/statsless" 1 'no longer carries numeric'

# --- SHARDING, in both directions -------------------------------------------
#
# CI cuts the suite three ways, so the gate's whole strength now rests on the
# union of N reports being a complete run. A shard that goes missing shrinks that
# union — and a shrunken union is exactly how this gate would certify a partial
# run while printing a healthy-looking total. These cases are what stops "the
# reports we happened to be handed" from silently becoming "the suite".

# The baseline: three shards that union to the known-good run must reach the same
# verdict, and the same count, as the single report does.
make_workspace "$tmp/sharded"
make_shards "$tmp/sharded" 3
sharded=$tmp/sharded/apps/e2e/test-results
check 'a healthy three-shard run passes' "$tmp/sharded" 0 '25 test(s) executed' \
  "$sharded/shard-1.json" "$sharded/shard-2.json" "$sharded/shard-3.json"

# The size CI actually runs (browser-test.yml's matrix, six since 2026-09-27).
# Nothing in the script names a count, and this is what proves it: six reports
# union to the same run, and five of six are refused by count, not certified.
make_workspace "$tmp/sharded6"
make_shards "$tmp/sharded6" 6
sharded6=$tmp/sharded6/apps/e2e/test-results
check 'a healthy six-shard run passes' "$tmp/sharded6" 0 '25 test(s) executed' \
  "$sharded6/shard-1.json" "$sharded6/shard-2.json" "$sharded6/shard-3.json" \
  "$sharded6/shard-4.json" "$sharded6/shard-5.json" "$sharded6/shard-6.json"
check 'a six-shard run missing one shard is refused by count' "$tmp/sharded6" 1 \
  'cut into 6 shards but only 5' \
  "$sharded6/shard-1.json" "$sharded6/shard-2.json" "$sharded6/shard-3.json" \
  "$sharded6/shard-4.json" "$sharded6/shard-5.json"

# And it must still be the same ASSERTION, not just the same total: a spec absent
# from every shard is a spec that did not run, and has to be named exactly as it
# is in an unsharded run.
make_workspace "$tmp/shardedGap"
python3 - "$tmp/shardedGap/apps/e2e/test-results/results.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d['suites'] = [s for s in d['suites'] if s['file'] != 'beta.spec.ts']
json.dump(d, open(p, 'w'))
PY
make_shards "$tmp/shardedGap" 3
shardedGap=$tmp/shardedGap/apps/e2e/test-results
check 'a spec missing from every shard is still named' "$tmp/shardedGap" 1 'beta.spec.ts' \
  "$shardedGap/shard-1.json" "$shardedGap/shard-2.json" "$shardedGap/shard-3.json"

# A failure in ONE shard must fail the union. The unsharded red case above only
# exercises a single report, so nothing there pins that the stats are SUMMED —
# reading `.[0].stats.unexpected` instead of `map(.stats.unexpected) | add`
# passes every other case in this file while letting a red shard 2 or 3 through.
make_workspace "$tmp/shardedRed"
make_shards "$tmp/shardedRed" 3
python3 - "$tmp/shardedRed/apps/e2e/test-results/shard-2.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d['suites'][0]['specs'][0]['tests'][0]['status'] = 'unexpected'
d['stats']['expected'] -= 1
d['stats']['unexpected'] += 1
json.dump(d, open(p, 'w'))
PY
shardedRed=$tmp/shardedRed/apps/e2e/test-results
check 'a failure in one shard fails the union' "$tmp/shardedRed" 1 'did not pass' \
  "$shardedRed/shard-1.json" "$shardedRed/shard-2.json" "$shardedRed/shard-3.json"

# A complete set of shards where one of them ran nothing. The totals still look
# healthy because its siblings cover the specs it should have run, so only a
# per-shard check names it.
make_workspace "$tmp/shardSilent"
make_shards "$tmp/shardSilent" 3
python3 - "$tmp/shardSilent/apps/e2e/test-results" <<'PY'
import json, sys
root = sys.argv[1]
empty = json.load(open(f'{root}/shard-2.json'))
whole = json.load(open(f'{root}/results.json'))
# Shard 3 picks up everything shard 2 was carrying, so the union is still the
# whole suite and every total is unchanged — the only thing wrong is that one
# shard executed nothing.
third = json.load(open(f'{root}/shard-3.json'))
third['suites'] += empty['suites']
for key in third['stats']:
    third['stats'][key] += empty['stats'][key]
empty['suites'] = []
empty['stats'] = {'expected': 0, 'unexpected': 0, 'flaky': 0, 'skipped': 0}
json.dump(third, open(f'{root}/shard-3.json', 'w'))
json.dump(empty, open(f'{root}/shard-2.json', 'w'))
assert whole  # the untouched whole-run report stays on disk for other cases
PY
shardSilent=$tmp/shardSilent/apps/e2e/test-results
check 'a shard that executed nothing is named' "$tmp/shardSilent" 1 'shards executed no tests' \
  "$shardSilent/shard-1.json" "$shardSilent/shard-2.json" "$shardSilent/shard-3.json"

# Two runners that cut the suite differently. The balanced-shard reporter
# computes the partition on every runner, so a disagreement shows up as one
# test in two shards: every spec is still present and every total is healthy,
# which is exactly why the union has to be checked for doubles as well as gaps.
make_workspace "$tmp/shardDoubled"
make_shards "$tmp/shardDoubled" 3
python3 - "$tmp/shardDoubled/apps/e2e/test-results" <<'PY'
import json, sys
root = sys.argv[1]
first = json.load(open(f'{root}/shard-1.json'))
second = json.load(open(f'{root}/shard-2.json'))
first['suites'].append(second['suites'][0])
first['stats']['expected'] += 1
json.dump(first, open(f'{root}/shard-1.json', 'w'))
PY
shardDoubled=$tmp/shardDoubled/apps/e2e/test-results
check 'a test that ran in two shards is named' "$tmp/shardDoubled" 1 'ran in more than one shard' \
  "$shardDoubled/shard-1.json" "$shardDoubled/shard-2.json" "$shardDoubled/shard-3.json"

# A shard whose artifact never arrived. Without the completeness check this is
# the dangerous case: two thirds of the suite would be certified while the
# missing third's specs read as "on disk but never ran" — a true statement with a
# misleading cause, on a good day, and a green gate on a bad one.
check 'a missing shard is refused by count' "$tmp/sharded" 1 'cut into 3 shards but only 2' \
  "$sharded/shard-1.json" "$sharded/shard-2.json"

# The same shard twice. The count matches, so only checking N would wave this
# through while a third of the suite went unchecked.
check 'a duplicated shard is refused' "$tmp/sharded" 1 'not 1..3 exactly' \
  "$sharded/shard-1.json" "$sharded/shard-2.json" "$sharded/shard-2.json"

# Reports from runs cut different ways — a stale artifact from before the matrix
# changed size.
make_workspace "$tmp/mixedTotals"
make_shards "$tmp/mixedTotals" 2
check 'shard reports that disagree on the shard count are refused' "$tmp/sharded" 1 \
  'disagree about how many shards' \
  "$sharded/shard-1.json" "$tmp/mixedTotals/apps/e2e/test-results/shard-2.json"

# A whole run and a shard together describe two different runs.
check 'a whole run mixed with a shard is refused' "$tmp/sharded" 1 'do not describe one run' \
  "$sharded/results.json" "$sharded/shard-1.json"

# Two whole runs: the second is a different run, and unioning them would let one
# run's coverage vouch for the other's.
check 'two whole-run reports are refused' "$tmp/sharded" 1 'whole-run reports were passed' \
  "$sharded/results.json" "$sharded/results.json"

# The field the completeness check reads is gone — what a reporter shape change
# looks like. It must fail closed, exactly as the stats guard does, rather than
# fall back to "assume it is a whole run".
make_workspace "$tmp/noShardField"
jq 'del(.config)' "$tmp/healthy/apps/e2e/test-results/results.json" \
  >"$tmp/noShardField/apps/e2e/test-results/results.json"
check 'a report with no .config.shard is refused, not assumed whole' \
  "$tmp/noShardField" 1 'no .config.shard field'

printf '\n%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
