#!/usr/bin/env bash
# Fixture suite for scripts/ci/pm-go-paths.sh and scripts/ci/pm-go-paths.jq
# (DOR-5741): which changes touch PM-owned text, read against the repository's
# real ci/pm-go-paths.json, and the `label` step through a stubbed `gh`. Needs
# bash and jq.
#
#   bash scripts/test-pm-go-paths.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/ci/pm-go-paths.sh
tmp=$(mktemp -d -t pm-go-paths-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}

# files <path>...: a files list with no patches; `path=patch` gives a patch.
files() {
  local a
  for a in "$@"; do
    if [[ "$a" == *=* ]]; then
      jq -nc --arg f "${a%%=*}" --arg p "${a#*=}" '{filename: $f, patch: $p}'
    else
      jq -nc --arg f "$a" '{filename: $f, patch: "@@ -1 +1 @@\n-old\n+new"}'
    fi
  done | jq -s . >"$tmp/files.json"
}
# hits_of <path>...: the hits, one `case path` a line, then the exit code.
hits_of() {
  files "$@"
  out=$("$SCRIPT" hits "$tmp/files.json")
  rc=$?
}

# --- each PM case, from the real list ---
hits_of 'apps/site/src/app/(public)/cloud/privacy/page.tsx'
check 'the cloud privacy notice' "0 privacy-telemetry apps/site/src/app/(public)/cloud/privacy/page.tsx" "$rc $out"
hits_of 'apps/site/src/app/(public)/cloud/privacy/_notice/retention.ts'
check '... and its parts, at any depth' 0 "$rc"
hits_of 'apps/site/src/app/(public)/privacy/page.tsx'
check 'the site privacy page' "0 privacy-telemetry apps/site/src/app/(public)/privacy/page.tsx" "$rc $out"
hits_of 'apps/site/src/app/(public)/telemetry/_components/TelemetryEventTable.tsx'
check 'the telemetry page' 0 "$rc"
hits_of 'apps/site/src/app/(marketing)/marketplace/privacy/page.tsx'
check 'the marketplace privacy page' 0 "$rc"
hits_of docs/self-hosting/telemetry.mdx
check 'the self-hosting telemetry docs' 0 "$rc"
hits_of apps/client/src/layers/features/settings/ui/PrivacyTab.tsx
check 'the Settings privacy card' 0 "$rc"
hits_of apps/client/src/layers/features/settings/ui/privacy/ForgetInstallCard.tsx
check '... and its parts' 0 "$rc"
hits_of meta/ROADMAP.md
check 'the roadmap (whole file)' "0 roadmap-demo-claims meta/ROADMAP.md" "$rc $out"
hits_of 'apps/site/src/app/(public)/pricing/pricing-data.ts'
check 'the pricing data' "0 prices-plans apps/site/src/app/(public)/pricing/pricing-data.ts" "$rc $out"

# --- what is not PM text ---
hits_of 'apps/site/src/app/(public)/telemetry/__tests__/page.test.tsx'
check 'a test of a PM page is not PM text' 1 "$rc"
hits_of 'apps/site/src/app/(public)/pricing/__tests__/page.test.tsx'
check 'a pricing test is not PM text' 1 "$rc"
hits_of apps/site/src/app/api/telemetry/events/route.ts
check 'the telemetry API is code, not PM text' 1 "$rc"
hits_of 'apps/site/src/app/(public)Xprivacy/page.tsx'
check 'a parenthesis in a glob is itself, never a regex group' 1 "$rc"
hits_of 'apps/site/src/app/public/privacy/page.tsx'
check '... and must be there' 1 "$rc"
hits_of meta/ROADMAP.md.bak docs/self-hosting/telemetry.mdx.orig
check 'a look-alike name is not the file' 1 "$rc"
hits_of packages/db/drizzle/0001_x.sql apps/server/src/services/core/config-migrations/x.ts
check "migrations are Security's and QA's, never listed" 1 "$rc"
hits_of README.md
check 'an unrelated change: exit 1, nothing printed' "1 " "$rc $out"

# --- a rename counts under both paths ---
jq -nc '[{filename: "apps/site/src/app/(public)/legal/page.tsx", previous_filename: "apps/site/src/app/(public)/privacy/page.tsx"}]' >"$tmp/files.json"
out=$("$SCRIPT" hits "$tmp/files.json")
check 'moving a PM page out still counts' "privacy-telemetry apps/site/src/app/(public)/privacy/page.tsx" "$out"

# --- what an agent can call, read from the changed rows of the pin census ---
census=apps/server/src/services/core/capabilities/__tests__/capability-pin-census.json
# row <id> <tier> <mcp> [<area> [<audience>]]: one row as the census holds it.
row() {
  local id=$1 level=$2 mcp=$3 area=${4:--} audience=${5:--}
  printf '  "%s tier=%s area=%s audience=%s mcp=%s",' "$id" "$level" "$area" "$audience" "$mcp"
}
# census_of <-|+><row>...: the hits of a patch of the census with those lines.
census_of() {
  local patch='@@ -1,3 +1,3 @@
 [' l
  for l in "$@"; do patch+=$'\n'$l; done
  hits_of "$census=$patch"
}
hit="0 capability-id-tier $census"
census_of "+$(row chat.shout act in-session,external)"
check 'a new capability an MCP server lists' "$hit" "$rc $out"
census_of "-$(row chat.shout act in-session)"
check 'a removed one' "$hit" "$rc $out"
census_of "-$(row chat.shout act in-session)" "+$(row chat.yell act in-session)"
check 'a renamed one' "$hit" "$rc $out"
census_of "-$(row chat.shout observe external)" "+$(row chat.shout act external)"
check 'its tier changed' "$hit" "$rc $out"
census_of "+$(row chat.shout act -)"
check 'a new one no MCP server lists is not a hit' "1 " "$rc $out"
census_of "-$(row chat.shout act -)"
check '... nor a removed one' "1 " "$rc $out"
census_of "-$(row chat.shout observe -)" "+$(row chat.shout destructive -)"
check '... nor its tier changed' "1 " "$rc $out"
census_of "-$(row chat.shout act -)" "+$(row chat.shout act in-session)"
check 'mcp= from - to a server (an agent gains the call)' "$hit" "$rc $out"
census_of "-$(row chat.shout act in-session)" "+$(row chat.shout act -)"
check 'mcp= from a server to - (an agent loses the call)' "$hit" "$rc $out"
census_of "-$(row chat.shout act in-session)" "+$(row chat.shout act in-session,external)"
check 'which servers list it is not a hit' "1 " "$rc $out"
census_of "-$(row chat.shout act in-session)" "+$(row chat.shout act in-session messages person)"
check 'its area and audience are not a hit' "1 " "$rc $out"
census_of "-$(row a.x act in-session)" "-$(row b.x observe in-session)" "+$(row b.x observe in-session)" "+$(row a.x act in-session)"
check 'rows are paired by id: moved rows are not a hit' "1 " "$rc $out"
last=$(row chat.shout act in-session)
census_of "-${last%,}" "+$last" "+$(row z.last act -)"
check 'a comma gained by the last row is not a hit' "1 " "$rc $out"
census_of " $(row chat.shout act in-session)" "+$(row z.last act -)"
check 'an unchanged row (a context line) is not a hit' "1 " "$rc $out"
jq -nc --arg f "$census" '[{filename: $f}]' >"$tmp/files.json"
out=$("$SCRIPT" hits "$tmp/files.json")
check 'no patch from GitHub: unknown, so it counts' "$hit" "$? $out"
census_of '+  {"id": "chat.shout"},'
check 'a changed line that is no census row: unknown, so it counts' "$hit" "$rc $out"
jq -nc --arg f "$census" '[{filename: "elsewhere.json", previous_filename: $f}]' >"$tmp/files.json"
out=$("$SCRIPT" hits "$tmp/files.json")
check 'the census moved away counts' "$hit" "$? $out"
hits_of "apps/server/src/services/mesh/doors/agent-doors.ts=@@ -1 +1 @@
-  tier: 'observe',
+  tier: 'act',"
check 'server source is not read: the census is what changes with it' "1 " "$rc $out"
shout=$'@@ -1 +1,2 @@\n+'$(row chat.shout act in-session)
hits_of "$census=$shout" .claude/skills/mesh/SKILL.md
check 'an instruction file changed with it: the PM case does not apply' 1 "$rc"
hits_of "$census=$shout" AGENTS.md
check '... the root AGENTS.md counts as one' 1 "$rc"
hits_of "$census=$shout" meta/ROADMAP.md
check 'the roadmap is no instruction file: both cases count' "0 roadmap-demo-claims meta/ROADMAP.md
capability-id-tier $census" "$rc $out"
# The real census: every row is one the rule can read.
jq '[{filename: $f, patch: ([.[] | "+  " + tojson + ","] | join("\n"))}]' --arg f "$census" "$repo_root/$census" >"$tmp/files.json"
unread=$(jq -r -L "$repo_root/scripts/ci" 'include "pm-go-paths"; .[0].patch | split("\n")[] | select(contains("mcp=-\"")) | {patch: .} | select(pm_census_hit) | .patch' "$tmp/files.json")
check "the repository's census: every mcp=- row is read, and none is a hit" '' "$unread"
check "... and every other row, added, is a hit" "$(jq '[.[] | select(endswith("mcp=-") | not)] | length' "$repo_root/$census")" \
  "$(jq -r -L "$repo_root/scripts/ci" 'include "pm-go-paths"; [.[0].patch | split("\n")[] | {patch: .} | select(pm_census_hit)] | length' "$tmp/files.json")"
jq '(.cases[] | select(.rows != null)).rows = "other"' "$repo_root/ci/pm-go-paths.json" >"$tmp/list.json"
files "$census"
"$SCRIPT" hits "$tmp/files.json" "$tmp/list.json" 2>/dev/null
check 'a rows rule the module does not know: exit 2' 2 "$?"

# --- several cases, list order ---
hits_of meta/ROADMAP.md 'apps/site/src/app/(public)/privacy/page.tsx'
check 'every case it touches, in list order' "privacy-telemetry apps/site/src/app/(public)/privacy/page.tsx
roadmap-demo-claims meta/ROADMAP.md" "$out"

# --- the list names real files: a moved page must move its glob too ---
if git -C "$repo_root" rev-parse --git-dir >/dev/null 2>&1; then
  git -C "$repo_root" ls-files | jq -R . | jq -s . >"$tmp/tracked.json"
  stale=$(jq -r -L "$repo_root/scripts/ci" --slurpfile cfg "$repo_root/ci/pm-go-paths.json" --slurpfile t "$tmp/tracked.json" -n '
    include "pm-go-paths";
    [$cfg[0].cases[].paths[] as $g | select(any($t[0][]; pm_glob_any([$g])) | not) | $g] | join(", ")')
  check 'every glob in the list matches a tracked file' '' "$stale"
fi

# --- bad input ---
echo 'not json' >"$tmp/bad.json"
"$SCRIPT" hits "$tmp/bad.json" 2>/dev/null
check 'an unreadable files list: exit 2' 2 "$?"
files README.md
echo '{}' >"$tmp/list.json"
"$SCRIPT" hits "$tmp/files.json" "$tmp/list.json" 2>/dev/null
check 'a list with no cases: exit 2' 2 "$?"
"$SCRIPT" 2>/dev/null
check 'no command: usage, exit 2' 2 "$?"
"$SCRIPT" label abc 2>/dev/null
check 'a PR that is not a number: usage' 2 "$?"

# --- label, through a stubbed gh ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
case "$*" in
  *"--method POST"*"/labels"*) [ -z "${GH_WRITE_FAILS:-}" ] || exit 1; exit 0 ;;
  *"/pulls/"*"/files"*) f=files ;;
  *"/issues/"*"/labels"*) f=labels ;;
  *) exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
jq -r "$filter" "$FX/$f"
EOF
chmod +x "$tmp/gh"
mkdir -p "$tmp/fx"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" FX=$tmp/fx REPO=made-up/repo
printf '%s\n' '[{"filename":"meta/ROADMAP.md","patch":"@@ -1 +1 @@\n-a\n+b"}]' >"$tmp/fx/files"
echo '[{"name":"skip-changelog"}]' >"$tmp/fx/labels"
: >"$GH_LOG"
out=$("$SCRIPT" label 12)
check 'label: a PM change gets the label' 0 "$?"
check '... added once, by name' 'yes' "$(grep -qF -- '--method POST repos/made-up/repo/issues/12/labels -f labels[]=pm-go-needed' "$GH_LOG" && echo yes || echo no)"
check '... it reads every page of the files' yes "$(grep -qF -- '--paginate repos/made-up/repo/pulls/12/files?per_page=100' "$GH_LOG" && echo yes || echo no)"
echo '[{"name":"pm-go-needed"}]' >"$tmp/fx/labels"
: >"$GH_LOG"
"$SCRIPT" label 12 >/dev/null
check 'label: already there, nothing written' no "$(grep -qF -- '--method POST' "$GH_LOG" && echo yes || echo no)"
printf '%s\n' '[{"filename":"README.md","patch":"@@ -1 +1 @@\n-a\n+b"}]' >"$tmp/fx/files"
echo '[]' >"$tmp/fx/labels"
: >"$GH_LOG"
"$SCRIPT" label 12 >/dev/null
check 'label: no PM change, nothing written' no "$(grep -qF -- '--method POST' "$GH_LOG" && echo yes || echo no)"
echo '[{"filename":"README.md"},{"filename":"meta/ROADMAP.md"}]' >"$tmp/fx/files"
out=$(GH_WRITE_FAILS=1 "$SCRIPT" label 12)
check "label: a fork's read-only token warns and passes" 0 "$?"
check '... and says so' yes "$(grep -qF '::warning::pm-go-paths: could not add pm-go-needed to #12' <<<"$out" && echo yes || echo no)"
jq -nc --arg f "$census" --arg p "$shout" '[{filename: $f, patch: $p}]' >"$tmp/fx/files"
: >"$GH_LOG"
"$SCRIPT" label 12 >/dev/null
check 'label: an agent gains a call, labelled' yes "$(grep -qF -- '--method POST' "$GH_LOG" && echo yes || echo no)"
jq -nc --arg f "$census" --arg p "${shout/mcp=in-session/mcp=-}" '[{filename: $f, patch: $p}]' >"$tmp/fx/files"
: >"$GH_LOG"
"$SCRIPT" label 12 >/dev/null
check 'label: a row no MCP server lists, nothing written' no "$(grep -qF -- '--method POST' "$GH_LOG" && echo yes || echo no)"
jq -nc --arg f "$census" '[{filename: $f}]' >"$tmp/fx/files"
: >"$GH_LOG"
"$SCRIPT" label 12 >/dev/null
check 'label: the census with no patch, labelled' yes "$(grep -qF -- '--method POST' "$GH_LOG" && echo yes || echo no)"
rm "$tmp/fx/files"
out=$("$SCRIPT" label 12)
check 'label: unreadable files warn and pass, writing nothing' "0 yes" "$? $(grep -qF '::warning::' <<<"$out" && echo yes || echo no)"

echo "pm-go-paths: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
