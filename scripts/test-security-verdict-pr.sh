#!/usr/bin/env bash
# Fixture suite for .github/scripts/security-verdict-pr.sh: which pull request a
# finished review run judged, from the run's own list or, when GitHub left it
# empty (a PR into a branch other than main), from the one open same-repo PR
# whose head is the commit. A stubbed `gh` (GH=...) answers the commit's pull
# requests through the script's own --jq filter and logs each call. Needs bash
# and jq.
#
#   bash scripts/test-security-verdict-pr.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/.github/scripts/security-verdict-pr.sh
wf=$repo_root/.github/workflows/security-verdict.yml
tmp=$(mktemp -d -t security-verdict-pr-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0

# FAKE_PULLS is the JSON array GitHub returns for the commit; FAKE_FAIL=1 fails the read.
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
[ "$1" = api ] || { echo "stub gh: unexpected $*" >&2; exit 1; }
[ -n "${FAKE_FAIL:-}" ] && exit 1
filter=.
while [ $# -gt 0 ]; do
  [ "$1" = --jq ] && { filter=$2; break; }
  shift
done
jq -rc "$filter" <<<"${FAKE_PULLS:-[]}"
EOF
chmod +x "$tmp/gh"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo

H=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
OTHER=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
pull() { # number state head-sha head-repo
  printf '{"number":%s,"state":"%s","head":{"sha":"%s","repo":{"full_name":"%s"}}}' "$1" "$2" "$3" "$4"
}

out=""
rc=0
run() {
  : >"$GH_LOG"
  out=$("$SCRIPT" "$@" 2>&1)
  rc=$?
}
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n        output:   %s\n' \
      "$1" "$2" "$3" "$out" >&2
  fi
}
calls() { grep -c . "$GH_LOG"; }

# --- the run's own list, as before ---
PRS="[$(pull 12 open $H made-up/repo)]" FAKE_PULLS="[$(pull 99 open $H made-up/repo)]" run $H
check 'the run lists the PR: that number' '0 12' "$rc $out"
check '... without asking GitHub' 0 "$(calls)"
PRS="[$(pull 12 open $OTHER made-up/repo)]" FAKE_PULLS="[$(pull 13 open $H made-up/repo)]" run $H
check 'the run lists another head only: the lookup decides' '0 13' "$rc $out"
# The run's own list is GitHub's same-repo list; this path reads it as before.
PRS="[$(pull 14 open $H someone/fork)]" FAKE_PULLS='[]' run $H
check 'the run lists the head: that number, as before' '0 14' "$rc $out"

# --- no pull_requests in the run (a PR into another branch) ---
export PRS='[]'
FAKE_PULLS="[$(pull 5800 open $H made-up/repo)]" run $H
check 'no list, exactly one open same-repo PR at the head: that number' '0 5800' "$rc $out"
check '... asked for the commit, every page' yes \
  "$(grep -qF -- "--paginate repos/made-up/repo/commits/$H/pulls" "$GH_LOG" && echo yes || echo no)"
PRS='null' FAKE_PULLS="[$(pull 5800 open $H made-up/repo)]" run $H
check 'a null list reads as an empty one' '0 5800' "$rc $out"
FAKE_PULLS='[]' run $H
check 'no list, no PR: nothing, exit 0' '0 ' "$rc $out"
FAKE_PULLS="[$(pull 1 open $H made-up/repo),$(pull 2 open $H made-up/repo)]" run $H
check 'no list, two open PRs at the head: nothing' '0 ' "$rc $out"
FAKE_PULLS="[$(pull 7 open $H someone/fork)]" run $H
check 'no list, a fork head: nothing' '0 ' "$rc $out"
FAKE_PULLS="[$(pull 7 closed $H made-up/repo)]" run $H
check 'no list, a closed PR: nothing' '0 ' "$rc $out"
FAKE_PULLS="[$(pull 7 open $OTHER made-up/repo)]" run $H
check 'no list, an open PR whose head moved on: nothing' '0 ' "$rc $out"
FAKE_PULLS="[$(pull 7 open $H made-up/repo),$(pull 8 closed $H made-up/repo),$(pull 9 open $H someone/fork)]" run $H
check 'no list, one open same-repo PR among others: that number' '0 7' "$rc $out"
FAKE_PULLS="[$(pull 7 open $H made-up/repo),$(pull 7 open $H made-up/repo)]" run $H
check 'the same PR twice (two pages) is still one' '0 7' "$rc $out"
FAKE_PULLS="[{\"number\":7,\"state\":\"open\",\"head\":{\"sha\":\"$H\",\"repo\":null}}]" run $H
check 'no list, a head whose repository is gone: nothing' '0 ' "$rc $out"
FAKE_PULLS="[{\"number\":7,\"state\":\"open\",\"head\":null}]" run $H
check 'no list, a PR with no head: nothing' '0 ' "$rc $out"
FAKE_FAIL=1 run $H
check 'the lookup cannot be read: exit 2, no number' 2 "$rc"
unset PRS

# --- usage ---
run
check 'no head is a usage error' 2 "$rc"
run abc
check 'a short head is a usage error' 2 "$rc"
run $H $H
check 'two arguments is a usage error' 2 "$rc"

# --- the workflow runs main's copy of this, and only for its PR number ---
check 'security-verdict.yml sparse-checks out the helper' yes \
  "$(grep -qE '^ +\.github/scripts/security-verdict-pr\.sh$' "$wf" && echo yes || echo no)"
check 'security-verdict.yml asks the helper for the PR' yes \
  "$(grep -qF 'bash .github/scripts/security-verdict-pr.sh "$HEAD_SHA"' "$wf" && echo yes || echo no)"
check 'the checkout is main'"'"'s' yes \
  "$(grep -qF 'ref: ${{ github.event.repository.default_branch }}' "$wf" && echo yes || echo no)"

echo "security-verdict-pr fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
