#!/usr/bin/env bash
# Fixture suite for scripts/publish-community-wait-for-release.sh (DOR-5713): a fake
# `gh` on PATH answers the release list from a JSON file through the script's
# own jq program, so the match itself is what is tested. Needs bash and jq.
#
#   bash scripts/test-publish-community-wait-for-release.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
script=$repo_root/scripts/publish-community-wait-for-release.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
pass=0
fail=0

check() { # name, expected, actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}

mkdir -p "$work/bin"
# `gh api --paginate <path> --jq <program>`: one page, $RELEASES, read by jq.
# FAKE_GH_FAIL=1 makes the call fail the way an API error does.
cat >"$work/bin/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>"$GH_CALLS"
[ "${FAKE_GH_FAIL:-}" = 1 ] && { echo 'HTTP 502: Bad Gateway' >&2; exit 1; }
[ "$1" = api ] || exit 2
program=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    --jq) program=$2; shift 2 ;;
    *) shift ;;
  esac
done
jq -r "$program" "$RELEASES"
EOF
chmod +x "$work/bin/gh"

release() { # id, tag, draft
  printf '{"id":%s,"tag_name":"%s","draft":%s}' "$1" "$2" "$3"
}

# run <releases json> [attempts]: prints "<status>|<stdout>|<stderr>".
run() {
  printf '%s' "$1" >"$work/releases.json"
  : >"$work/calls"
  local out err status
  out=$(PATH="$work/bin:$PATH" RELEASES="$work/releases.json" GH_CALLS="$work/calls" \
    COMMUNITY_RELEASE_WAIT_ATTEMPTS="${2:-3}" COMMUNITY_RELEASE_WAIT_SECONDS=0 \
    bash "$script" v0.158.1 dork-labs/dorkos 2>"$work/err")
  status=$?
  err=$(cat "$work/err")
  printf '%s|%s|%s' "$status" "$out" "$err"
}
calls() { grep -c . "$work/calls"; }

r=$(run "[$(release 11 v0.158.0 false),$(release 12 v0.158.1 true)]")
check 'a draft for the tag is found' '0|Release v0.158.1 found (draft, id 12).|' "$r"
check 'a draft is found on the first try' 1 "$(calls)"

r=$(run "[$(release 12 v0.158.1 false)]")
check 'a published release for the tag is found' '0|Release v0.158.1 found (published, id 12).|' "$r"

r=$(run "[$(release 13 v0.158.10 true),$(release 14 v0.158.11 false),$(release 15 v0.158 true)]")
check 'a tag that only starts or ends the same is never matched' 1 "${r%%|*}"
check 'it refuses after every attempt' 3 "$(calls)"
check 'it says it creates no release' yes \
  "$(grep -qF 'does not exist; refusing to create a notes-less release.' <<<"$r" && echo yes || echo no)"
check 'it says how far it got before giving up' yes \
  "$(grep -qF 'not found yet (attempt 2/3)' <<<"$r" && echo yes || echo no)"

r=$(run '[]' 1)
check 'no release at all is refused' 1 "${r%%|*}"
check 'a single attempt does not sleep or announce a retry' no \
  "$(grep -qF 'not found yet' <<<"$r" && echo yes || echo no)"

r=$(run "[$(release 12 v0.158.1 true),$(release 16 v0.158.1 true)]")
check 'two releases for one tag are refused at once' 1 "${r%%|*}"
check 'two releases are refused without waiting' 1 "$(calls)"

r=$(FAKE_GH_FAIL=1 run "[$(release 12 v0.158.1 true)]" 2)
check 'an API error is a miss, not a pass' 1 "${r%%|*}"
check 'an API error is retried' 2 "$(calls)"
check "the API's own message is shown" yes "$(grep -qF 'HTTP 502' <<<"$r" && echo yes || echo no)"

check 'it reads every page of the list' yes "$(grep -qF -- '--paginate' "$work/calls" && echo yes || echo no)"

for bad in 'v0.158.1"' 'v0.158' 'main'; do
  r=$(PATH="$work/bin:$PATH" bash "$script" "$bad" dork-labs/dorkos 2>&1)
  check "a tag like $bad never reaches jq" 1 "$?"
done
r=$(PATH="$work/bin:$PATH" bash "$script" v0.158.1 'dork-labs/dorkos/../x' 2>&1)
check 'a repository that is not owner/repo is refused' 1 "$?"

# The workflow waits through this script in its own job, never in the build.
wf=$repo_root/.github/workflows/publish-community.yml
# shellcheck disable=SC2016 # the workflow's own line, $ and all
check 'the workflow waits through this script' 1 "$(grep -c 'bash scripts/publish-community-wait-for-release.sh "$GITHUB_REF_NAME" "$GITHUB_REPOSITORY"' "$wf")"
check 'no gh release view loop is left in the workflow' 0 "$(grep -c 'gh release view' "$wf")"

echo "publish-community-wait-for-release fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
