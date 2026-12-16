#!/usr/bin/env bash
# Fixture suite for scripts/thin-pr-plan.sh, the planner of the thin pull
# request shadow lane (DOR-5579 step 4).
#
# The plan is evidence, not a gate, so the failures that matter are the ones
# that make the evidence wrong:
#
#   a plan that silently picks every suite   the shadow measures today's lane
#                                            again and proves nothing;
#   a plan that drops a file without saying  the miss counter cannot trace a
#                                            miss to the rule that caused it;
#   a plan that errors                       no artifact, no evidence.
#
# Hermetic: each case builds a throwaway git repository. No network, no pnpm.
#
#   bash scripts/test-thin-pr-plan.sh

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
plan=$repo_root/scripts/thin-pr-plan.sh

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.test
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.test
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null

pass=0
fail=0
bad() {
  fail=$((fail + 1))
  echo "FAIL: $*" >&2
}

# A small monorepo: a library (shared), an app that depends on it (server),
# an unrelated package (lone), a package with no test script (docsy) and the
# browser specs (e2e). The smoke scope is a stub that answers $SMOKE_ANSWER.
fresh_repo() {
  local repo
  repo=$(mktemp -d "$work/repo.XXXXXX")
  mkdir -p "$repo/packages/shared/src" "$repo/apps/server/src/__tests__" \
    "$repo/packages/lone/src" "$repo/packages/docsy/src" "$repo/apps/e2e/tests" \
    "$repo/scripts" "$repo/changelog/unreleased"
  echo '{ "name": "fixture", "private": true }' >"$repo/package.json"
  echo '{ "name": "@fx/shared", "scripts": { "build": "tsc", "test": "vitest run" } }' >"$repo/packages/shared/package.json"
  echo '{ "name": "@fx/server", "scripts": { "test": "vitest run" }, "dependencies": { "@fx/shared": "workspace:*" } }' >"$repo/apps/server/package.json"
  echo '{ "name": "@fx/lone", "scripts": { "test": "vitest run" } }' >"$repo/packages/lone/package.json"
  echo '{ "name": "@fx/docsy" }' >"$repo/packages/docsy/package.json"
  echo '{ "name": "@fx/e2e", "scripts": { "test": "playwright test" }, "devDependencies": { "@fx/shared": "workspace:*" } }' >"$repo/apps/e2e/package.json"
  echo 'export const a = 1;' >"$repo/packages/shared/src/a.ts"
  echo '{}' >"$repo/packages/shared/src/data.json"
  echo 'export const s = 1;' >"$repo/apps/server/src/app.ts"
  echo 'test("x", () => {});' >"$repo/apps/server/src/__tests__/app.test.ts"
  echo 'export const l = 1;' >"$repo/packages/lone/src/l.ts"
  echo 'export const d = 1;' >"$repo/packages/docsy/src/d.ts"
  echo 'test("y", () => {});' >"$repo/apps/e2e/tests/chat.spec.ts"
  echo 'export const h = 1;' >"$repo/apps/e2e/tests/helper.ts"
  echo 'echo hi' >"$repo/scripts/x.sh"
  # shellcheck disable=SC2016 # the stub expands SMOKE_ANSWER when it runs.
  printf '#!/usr/bin/env bash\necho "${SMOKE_ANSWER:-true}"\n' >"$work/smoke-stub.sh"
  {
    git -C "$repo" init -q -b main
    git -C "$repo" add -A
    git -C "$repo" commit -q -m base
  } >/dev/null 2>&1
  echo "$repo"
}

commit() { git -C "$1" add -A && git -C "$1" commit -q --allow-empty -m change >/dev/null; }

# run <repo> [base] [head] — the plan JSON for HEAD^..HEAD unless given.
run() {
  local repo=$1 base=${2:-HEAD^} head=${3:-HEAD}
  (cd "$repo" && SMOKE_SCOPE="$work/smoke-stub.sh" bash "$plan" "$base" "$head")
}

# expect <label> <plan json> <jq filter that must be true>
expect() {
  if jq -e "$3" >/dev/null 2>&1 <<<"$2"; then
    pass=$((pass + 1))
  else
    bad "$1: '$3' is not true of $2"
  fi
}

# --- a library change runs its own tests and its direct dependents' ---
repo=$(fresh_repo)
echo 'export const a = 2;' >"$repo/packages/shared/src/a.ts"
commit "$repo"
out=$(run "$repo")
expect 'library change' "$out" '.ok == true'
expect 'library change' "$out" '.unit.files == ["packages/shared/src/a.ts"]'
expect 'library change: owner and dependent, sorted, names paired' "$out" \
  '.unit.dirs == ["apps/server", "packages/shared"] and .unit.packages == ["@fx/server", "@fx/shared"]'
expect 'library change: e2e is never a unit package' "$out" '(.unit.dirs | index("apps/e2e")) == null'
expect 'library change: shared or server means two shards' "$out" '.unit.shards == 2'
expect 'library change: nothing ignored' "$out" '.ignored == []'

# --- an unrelated small package gets one shard and no dependents ---
repo=$(fresh_repo)
echo 'export const l = 2;' >"$repo/packages/lone/src/l.ts"
commit "$repo"
out=$(run "$repo")
expect 'lone package' "$out" '.unit.dirs == ["packages/lone"] and .unit.shards == 1'

# --- config, scripts, prose, non-code and deletions choose no test, and say why ---
repo=$(fresh_repo)
echo '{ "name": "fixture", "private": true, "x": 1 }' >"$repo/package.json"
echo 'echo bye' >"$repo/scripts/x.sh"
echo '- fixed' >"$repo/changelog/unreleased/f.md"
echo '{"a":1}' >"$repo/packages/shared/src/data.json"
git -C "$repo" rm -q packages/lone/src/l.ts
echo 'export const d = 2;' >"$repo/packages/docsy/src/d.ts"
commit "$repo"
out=$(run "$repo")
expect 'no-test changes' "$out" '.ok == true and .unit.files == [] and .unit.dirs == [] and .unit.shards == 0'
expect 'no-test changes: every path is listed' "$out" '(.ignored | length) == 6 and (.changed | length) == 6'
expect 'no-test changes: root config' "$out" '.ignored[] | select(.path == "package.json") | .why == "outside the workspace packages"'
expect 'no-test changes: non-code' "$out" '.ignored[] | select(.path == "packages/shared/src/data.json") | .why == "not a code module"'
expect 'no-test changes: deletion' "$out" '.ignored[] | select(.path == "packages/lone/src/l.ts") | .why | startswith("deleted")'
expect 'no-test changes: scriptless package nothing depends on' "$out" \
  '.ignored[] | select(.path == "packages/docsy/src/d.ts") | .why | startswith("its package has no test script")'

# --- a package with no tests of its own still reaches the packages that use it ---
repo=$(fresh_repo)
echo '{ "name": "@fx/lone", "scripts": { "test": "vitest run" }, "dependencies": { "@fx/docsy": "workspace:*" } }' >"$repo/packages/lone/package.json"
commit "$repo"
echo 'export const d = 3;' >"$repo/packages/docsy/src/d.ts"
commit "$repo"
out=$(run "$repo")
expect 'scriptless owner with a dependent' "$out" \
  '.unit.files == ["packages/docsy/src/d.ts"] and .unit.dirs == ["packages/lone"] and .unit.shards == 1 and .ignored == []'

# --- a name that could break a GitHub output line refuses the plan ---
repo=$(fresh_repo)
printf '{ "name": "@fx/shared\\nrun=true", "scripts": { "test": "vitest run" } }\n' >"$repo/packages/shared/package.json"
commit "$repo"
echo 'export const a = 4;' >"$repo/packages/shared/src/a.ts"
commit "$repo"
out=$(run "$repo")
expect 'unsafe package name' "$out" '.ok == false and (.reason | contains("plain npm name"))'

# --- browser: changed specs are listed; helpers are not unit work ---
repo=$(fresh_repo)
echo 'test("z", () => {});' >"$repo/apps/e2e/tests/chat.spec.ts"
echo 'export const h = 2;' >"$repo/apps/e2e/tests/helper.ts"
commit "$repo"
out=$(run "$repo")
expect 'browser change' "$out" '.browser.specs == ["apps/e2e/tests/chat.spec.ts"] and .browser.smoke == true'
expect 'browser change: helper is ignored, not a unit file' "$out" \
  '.unit.files == [] and (.ignored[] | select(.path == "apps/e2e/tests/helper.ts") | .why | startswith("a browser helper"))'

# --- the smoke scope's `false` stands the smoke down; anything else runs it ---
repo=$(fresh_repo)
echo 'export const l = 3;' >"$repo/packages/lone/src/l.ts"
commit "$repo"
out=$(cd "$repo" && SMOKE_ANSWER=false SMOKE_SCOPE="$work/smoke-stub.sh" bash "$plan" HEAD^ HEAD)
expect 'smoke scope false' "$out" '.browser.smoke == false'
out=$(cd "$repo" && SMOKE_ANSWER=garbage SMOKE_SCOPE="$work/smoke-stub.sh" bash "$plan" HEAD^ HEAD)
expect 'smoke scope unclear' "$out" '.browser.smoke == true'
out=$(cd "$repo" && SMOKE_SCOPE="$work/no-such-scope.sh" bash "$plan" HEAD^ HEAD)
expect 'smoke scope missing' "$out" '.browser.smoke == true'

# --- doubt: a plan that cannot be made says so, as JSON, and exits 0 ---
repo=$(fresh_repo)
out=$(cd "$repo" && bash "$plan" HEAD 2>/dev/null)
code=$?
expect 'wrong arguments' "$out" '.ok == false and (.reason | startswith("usage"))'
if [ "$code" -eq 0 ]; then pass=$((pass + 1)); else bad "wrong arguments: exit $code, want 0"; fi
out=$(cd "$repo" && bash "$plan" 0000000000000000000000000000000000000000 HEAD 2>/dev/null)
expect 'unknown base' "$out" '.ok == false and .reason == "cannot resolve the base"'
out=$(cd "$repo" && bash "$plan" HEAD HEAD 2>/dev/null)
expect 'empty diff is an empty plan, not an error' "$out" '.ok == true and .changed == [] and .unit.shards == 0'

# --- thin-pr-unit.sh: never fails, and writes down what happened ---
unit=$repo_root/scripts/thin-pr-unit.sh
plan_file=$work/plan.json
echo '{"ok":true,"unit":{"files":["packages/shared/src/a.ts"],"packages":["@fx/server","@fx/shared"],"dirs":["apps/server","packages/shared"],"shards":2}}' >"$plan_file"
# A runner that asks the graph for one package, prints a whole-suite line for
# the other, and fails: what a red shard looks like.
cat >"$work/runner-red.sh" <<'EOF'
#!/usr/bin/env bash
[ "$PACKAGES" = '@fx/server @fx/shared' ] && [ "$DIRS" = 'apps/server packages/shared' ] || { echo "bad pairing: $PACKAGES / $DIRS"; exit 3; }
mkdir -p "$THIN_ROOT/apps/server" && (cd "$THIN_ROOT/apps/server" && $RELATED_TESTS cfg a.ts) >/dev/null
echo 'pr-related-tests: @fx/shared runs its whole suite: it owns a changed source file and no test imports it'
exit 1
EOF
# shellcheck disable=SC2016 # the stub expands PWD when it runs.
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$PWD/src/__tests__/app.test.ts"\n' >"$work/related-stub.sh"
unit_out=$work/unit-red
(cd "$work" && PR=7 PR_HEAD=abc THIN_RUNNER="bash $work/runner-red.sh" THIN_RELATED="bash $work/related-stub.sh" bash "$unit" "$plan_file" 1/2 "$unit_out" >/dev/null 2>&1)
code=$?
if [ "$code" -eq 0 ]; then pass=$((pass + 1)); else bad "a red shard: thin-pr-unit.sh exited $code, want 0"; fi
timing=$(cat "$unit_out/unit-timing.json" 2>/dev/null)
expect 'red shard: exit code kept' "$timing" '.exit_code == 1 and .timed_out == false and .pr == 7 and .shard == "1/2"'
expect 'red shard: whole-suite fallback named' "$timing" \
  '.whole == [{"package": "@fx/shared", "why": "it owns a changed source file and no test imports it"}]'
expect 'red shard: chosen tests recorded with their package' "$timing" \
  '.chosen == ["apps/server\tsrc/__tests__/app.test.ts"]'

# A runner that outlives the time limit is stopped and recorded as such.
if command -v timeout >/dev/null 2>&1 || command -v gtimeout >/dev/null 2>&1; then
  printf '#!/usr/bin/env bash\nsleep 5\n' >"$work/runner-slow.sh"
  (cd "$work" && THIN_TIMEOUT=1s THIN_RUNNER="bash $work/runner-slow.sh" bash "$unit" "$plan_file" 1/1 "$work/unit-slow" >/dev/null 2>&1)
  expect 'slow shard: timed out, still recorded' "$(cat "$work/unit-slow/unit-timing.json" 2>/dev/null)" \
    '.exit_code == 124 and .timed_out == true'
fi

# A plan with no unit files runs nothing and still writes a record.
echo '{"ok":true,"unit":{"files":[],"packages":[],"dirs":[],"shards":0}}' >"$work/empty-plan.json"
(cd "$work" && THIN_RUNNER="false" bash "$unit" "$work/empty-plan.json" 1/1 "$work/unit-empty" >/dev/null 2>&1)
expect 'empty plan: nothing ran' "$(cat "$work/unit-empty/unit-timing.json" 2>/dev/null)" '.exit_code == null and .seconds == 0'

# A missing plan (a failed download) is recorded the same way, never as green.
(cd "$work" && THIN_RUNNER="false" bash "$unit" "$work/no-such-plan.json" 1/1 "$work/unit-missing" >/dev/null 2>&1)
expect 'missing plan: nothing ran' "$(cat "$work/unit-missing/unit-timing.json" 2>/dev/null)" '.exit_code == null and .packages == []'

echo "thin-pr-plan: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
