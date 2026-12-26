#!/usr/bin/env bash
# Remove the temp folders our test suites made and never cleaned up from the
# per-user temp folder ($TMPDIR, /var/folders/<xx>/<id>/T on macOS).
#
# Why this exists: on 2026-10-01 this Mac's $TMPDIR held about 46,000 top-level
# entries and grew by about 4,000 a day. Most were `mkdtemp` folders from
# vitest suites that never removed them (migration fixtures, boundary roots,
# error-report homes), and since every one of them is written, read and then
# left behind, about 60% of the machine's file-system events came from there.
# Fixing each leaking test is the real cure; this is the backstop for the ones
# not fixed yet and the ones a crashed or killed test run strands.
#
# What it removes, and the conditions that ALL have to hold:
#
#   shape     a top-level entry of $TMPDIR (never deeper) whose name is one of
#             the ALLOWLIST prefixes below, then `-`, then exactly six letters
#             or digits: the shape Node's `mkdtemp(prefix + '-')` makes. Or one
#             of the UUID_ALLOWLIST prefixes, then `-`, then one lowercase
#             UUID: the shape `join(tmpdir(), prefix + '-' + randomUUID())`
#             makes. Any other name is never looked at, however old. Symlinks
#             are skipped.
#   age       nothing inside it, at any depth down to $MAX_DEPTH, and not the
#             entry itself, was modified within the age floor (default 24 h).
#             A folder some part of which we cannot read is kept.
#   unused    no process on the machine has a file open under it, or its
#             working directory in it, according to one `lsof` taken right
#             before removal. If `lsof` is missing or fails, nothing is removed.
#
# Vitest's transform caches go under the same age and unused rules, with their
# own shape. Vitest makes each one as `join(tmpdir(), nanoid())`, a name of 21
# letters, digits, `_` or `-` with no prefix. Other things could be named like
# that, so the contents have to fit too: folders named `ssr` or `client`, at
# least one, holding only files named by 40 lowercase hex digits. One other
# entry keeps the whole folder. Vitest removes its cache on a clean close, so an
# old one is from a killed run. (A watch run left idle past the age floor would
# lose its cache too, and needs a restart.)
#
# Node's compile cache, $TMPDIR/node-compile-cache, is trimmed file by file,
# because nothing else prunes it. A file goes only if it is a regular file in
# Node's own `v<version>-<arch>-<hash>-<uid>/<hash>` shape, was last modified
# before the age floor, and is not open in any process. The folders stay. Node
# writes a missing file again the next time it needs it.
#
# Never removed, by construction: anything outside $TMPDIR (the root is checked
# before anything runs, every candidate is `$TMPDIR/<one name>` with no slash in
# the name, `find` never follows symlinks and `rm -rf` removes a symlink, never
# what it points to), and anything that fits none of the shapes above, such as
# the system and app folders com.apple.* and TemporaryItems.
#
# Exit status: 0 when the sweep ran (also when nothing matched). 1 when a step
# failed: lsof could not be read, a listing failed, or a removal failed. 2 on
# bad usage, when not run by bash, or when $TMPDIR is unset or is not the
# per-user temp folder.
#
# Usage:
#   sweep-test-tmp.sh [--dry-run] [--min-age-hours N] [--prefix-file FILE]
#
#   --dry-run          print what would be removed; remove nothing
#   --min-age-hours N  age floor (default 24, or $DORKOS_TMP_SWEEP_MIN_AGE_HOURS)
#   --prefix-file FILE extra prefixes, one per line (`#` comments and blank lines
#                      ignored), for test suites that live outside this repo.
#                      Each must be 3 or more of [A-Za-z0-9._-] and is matched
#                      literally, with the same `-XXXXXX` suffix rule.
#
# The root check: $TMPDIR must resolve (symlinks followed) to exactly
# /private/var/folders/<a>/<b>/T, a directory the current user owns. That is
# what macOS hands every user; anything else (unset, /, /tmp, a home folder,
# a subfolder of T) is refused. The one exception is the fixture suite: with
# DORKOS_TMP_SWEEP_FIXTURE_ROOT=1 a root that contains a file named
# .dorkos-tmp-sweep-fixture is accepted too, so the tests can run on Linux CI
# against a fake folder. A real temp folder never holds that file.
#
# Scheduling: the LaunchAgent template at
# scripts/launchd/ai.dorkos.docker-orphan-sweep.plist.example runs this sweep
# first and the Docker orphan sweep second, every six hours, so a sleeping
# Docker never stops the temp sweep. launchd does not always set $TMPDIR, so the
# template fills it from `getconf DARWIN_USER_TEMP_DIR` when it is missing.
#
# Written for the bash 3.2 that ships as /bin/bash on macOS (no associative
# arrays, no mapfile), because that is the shell launchd runs it with.
#
# Tested by scripts/test-sweep-test-tmp.sh (a fake root, a stub lsof).

# Bash only, and not bash pretending to be sh (macOS's /bin/sh is bash in POSIX
# mode, which accepts this file and then differs in small ways nobody tested).
case ":${SHELLOPTS:-}:" in *:posix:*) posix=1 ;; *) posix=0 ;; esac
if [ -z "${BASH_VERSION:-}" ] || [ "$posix" = 1 ]; then
  echo "sweep-test-tmp.sh: run it with bash (e.g. /bin/bash $0)" >&2
  exit 2
fi
set -euo pipefail
export LC_ALL=C

# Prefixes this repo's own test suites pass to mkdtemp, each verified against
# the call that makes it. Bash ERE fragments, anchored and suffixed below, so
# keep them narrow: a prefix here is a promise that every folder of that shape
# in $TMPDIR is a test's leftover. Add one only with the test that makes it.
ALLOWLIST=(
  # packages/db migration tests: a copy of the migrations folder per test.
  'dorkos-0[0-9]{3}'
  'dorkos-before-[0-9]{1,4}'
  # apps/server marketplace-mcp tool tests: a directory-boundary root per test.
  'mcp-install-boundary'
  'mcp-uninstall-boundary'
  'mcp-uninstall-notify'
  'mcp-integration-staged'
  'tool-install-staged'
  'approval-flow-staged'
  'tier-act-staged'
  # apps/server config, error-report, route and service tests.
  'dorkos-pre-579'
  'dorkos-post-579'
  'dorkos-invalid-579'
  'srv-err'
  'route-err'
  'term-route'
  'term-test'
  'term-ws'
  'dorkos-adapters'
  'dorkos-persist'
  'agent-defaults'
  'dorkos-otel'
  'dorkos-ai-obs'
  'dorkos-move-route-test'
  'dorkos-move-staging-test'
  'dorkos-move-parts-test'
  'dork-probe-route'
  'dorkos-mcp-tool-server'
  'dorkos-recording'
  'dorkos-raw-auth'
  'dork-ext-approval'
  'dorkos-plugin-ext-approval'
  'dorkos-orphan'
  'dorkos-root'
  'dorkos-config-reconcile'
  'dorkos-route-room'
  'skills-watcher-home'
  'skills-watcher-repo'
  'status-hydration'
  'dork-app-actions'
  'task-watcher'
  # packages/*: cli, mesh, relay, harness.
  'cli-err'
  'doctor-file'
  'mesh-denial-test'
  'relay-sqlite-test'
  'harness-gitignore-home'
  'harness-gitignore-repo'
  'harness-claudeonly'
  # apps/space integration tests.
  'erasure-journal'
  'erasure-backup'
  'community-admin-blobs'
  # scripts/ and .claude/scripts/ tests.
  'check-any'
  'check-any-bare'
  'docs-coverage-map'
  'origin-janitor'
  'community-release-assets'
  'smoke-e2e-[a-z0-9-]{1,40}'
  # The rest were added on 2026-12-26.
  # apps/server route, http, startup and computer entry tests.
  'computer-entry'
  'confirm-front-door'
  'dork-found-route-dork'
  'dork-found-route-home'
  'dorkos-chain-parity'
  'dorkos-config-route'
  'dorkos-contract'
  'dorkos-contract-dist'
  'dorkos-contract-renamed'
  'dorkos-contract-renamed-nouns'
  'dorkos-contract-unclaimed'
  'dorkos-default-stop-e2e'
  'dorkos-load-gate-routes'
  'dorkos-person-reads'
  'dorkos-program-keys'
  'dorkos-received-message-http'
  'dorkos-record-pr-http'
  'dorkos-remote-off'
  'dorkos-replay-boot'
  'dorkos-seeded-agent'
  'dorkos-sessions-routes'
  'dorkos-test-owner'
  'dorkos-tls-home'
  'dorkos-writes-back'
  'entry-scan'
  'front-door-step-up'
  'kept-earlier'
  'marketplace-doors-work'
  'owner-bar-moves'
  'permission-views'
  'send-file-root'
  # apps/server runtime tests.
  'claude-room'
  'codex-credits-as'
  'codex-linux-globs'
  'codex-tool-turn'
  'codex-turn-config'
  'doe-project'
  'dorkos-custody'
  'guard-service'
  'home-deny-server-writes'
  'oc-command-ctx'
  'opencode-tool-turn'
  'own-folder-watch'
  'own-plan'
  # apps/server room, chat, session, run, task and turn-power tests.
  'chat-link-lines'
  'dorkos-agent-att'
  'dorkos-external-agent'
  'dorkos-external-marks'
  'dorkos-room-files'
  'dorkos-room-refresh'
  'dorkos-teammate-mark-bo'
  'dorkos-teammate-mark-tasks'
  'hand-over-now'
  'handoff-clock'
  'marked-post-hold'
  'move-runtime'
  'quiet-pass'
  'report-one-card'
  'report-restart'
  'restart-porter'
  'room-real-door'
  'unrecorded-chat-dork'
  # apps/server, every other service's tests.
  'account-card'
  'account-card-home'
  'checkbox-authority'
  'community-administer'
  'computer-rules'
  'confirmed-marketplace-fixture'
  'doc-render-cache'
  'dorkos-account-link'
  'dorkos-audit-update'
  'dorkos-gen-ai'
  'dorkos-relay-other'
  'gate-action-id'
  'install-fetch-binding'
  'launch-check'
  'not-staging'
  'space-image'
  'space-web'
  'withdraw-card-home'
  'withdraw-card-staged'
  # packages/* and apps/desktop tests.
  'ci-steward-fixture'
  'desktop-telemetry-id'
  'doe-compact'
  'doe-lock'
  'dorkos-empty-home'
  'dorkos-harness-sync-test'
  'snapshot-off-thread'
  # scripts/ and .claude/scripts/ tests.
  'chromium-age'
  'deprecations-due'
  'docs-staleness'
  'docs-staleness-repo'
  'dorkos-pr-plan'
  'stamp-notes'
)

# Prefixes whose folders end in a UUID instead of mkdtemp's six characters.
# Same promise as above: every folder of that shape is a run's leftover.
UUID_ALLOWLIST=(
  # The managed-browser acceptance runs (PR #2686) mint a whole DorkOS data
  # folder per run, browser download included (about 400 MB), as
  # $TMPDIR/public-native-<uuid>, and keep it. 42 of them piled up by
  # 2026-10-10. The fixtures require the `public-native-` prefix; the UUID
  # suffix is what the acceptance runs have been seen to mint.
  'public-native'
)

DRY_RUN=0
MIN_AGE_HOURS="${DORKOS_TMP_SWEEP_MIN_AGE_HOURS:-24}"
PREFIX_FILE=""
# How deep the age check looks. Test leftovers are a few levels deep; a cap
# keeps one pathological tree from making the sweep crawl.
MAX_DEPTH=8

usage() {
  echo "usage: $0 [--dry-run] [--min-age-hours N] [--prefix-file FILE]" >&2
}

errors=0
note_error() {
  echo "error: $*" >&2
  errors=$((errors + 1))
}

human_kb() {
  awk -v k="$1" 'BEGIN {
    b = k * 1024; split("B kB MB GB TB", u, " "); i = 1
    while (b >= 1000 && i < 5) { b /= 1000; i++ }
    if (i == 1) printf "%dB\n", b; else printf "%.2f%s\n", b, u[i]
  }'
}

# The physical path of the temp root, or a refusal. Exit 2 from main on refusal.
resolve_root() {
  local raw="${TMPDIR:-}" phys
  if [[ -z "$raw" ]]; then
    echo "$0: TMPDIR is not set; refusing to sweep" >&2
    return 1
  fi
  if ! phys="$(cd -P -- "$raw" 2>/dev/null && pwd -P)"; then
    echo "$0: TMPDIR ($raw) is not a directory; refusing to sweep" >&2
    return 1
  fi
  if [[ "${DORKOS_TMP_SWEEP_FIXTURE_ROOT:-}" == 1 && -f "$phys/.dorkos-tmp-sweep-fixture" ]]; then
    echo "$phys"
    return 0
  fi
  if ! [[ "$phys" =~ ^/private/var/folders/[A-Za-z0-9_+-]+/[A-Za-z0-9_+-]+/T$ ]]; then
    echo "$0: TMPDIR ($raw -> $phys) is not the per-user temp folder under /var/folders; refusing to sweep" >&2
    return 1
  fi
  if [[ ! -O "$phys" ]]; then
    echo "$0: $phys is not owned by $(id -un); refusing to sweep" >&2
    return 1
  fi
  echo "$phys"
}

# One ERE alternation of every allowed prefix: the built-in list plus the
# literal ones from --prefix-file (dots escaped), each with mkdtemp's suffix,
# then the UUID-suffixed list.
build_pattern() {
  local alt="" ualt="" p line
  for p in "${ALLOWLIST[@]}"; do alt="${alt:+$alt|}$p"; done
  # The `+` form: an empty array is "unbound" under bash 3.2's `set -u`.
  for p in ${UUID_ALLOWLIST[@]+"${UUID_ALLOWLIST[@]}"}; do ualt="${ualt:+$ualt|}$p"; done
  if [[ -n "$PREFIX_FILE" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      line="${line%%#*}"
      line="$(printf '%s' "$line" | tr -d '[:space:]')"
      [[ -z "$line" ]] && continue
      if ! [[ "$line" =~ ^[A-Za-z0-9._-]{3,}$ ]]; then
        echo "$0: bad prefix in $PREFIX_FILE: '$line' (3 or more of A-Z a-z 0-9 . _ -)" >&2
        return 1
      fi
      alt="$alt|${line//./\\.}"
    done <"$PREFIX_FILE"
  fi
  # No UUID branch at all when its list is empty: an empty `()` group would
  # make any bare `-<uuid>` name a candidate.
  local uuid_branch=""
  if [[ -n "$ualt" ]]; then
    uuid_branch="|($ualt)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
  fi
  echo "^(($alt)-[A-Za-z0-9]{6}$uuid_branch)$"
}

# Top-level names under $1 (one per line) that are on the list $2 names, read
# from stdin: every path under the root maps to its first component.
top_level_names() {
  local root="$1"
  awk -v r="$root/" 'index($0, r) == 1 { s = substr($0, length(r) + 1); sub(/\/.*/, "", s); if (s != "") print s }' | sort -u
}

# The names in file $2 that, under root $1, hold a Vitest transform cache and
# nothing else. The header says what one looks like.
vitest_caches() {
  local root="$1" names="$2" name dir odd hex=""
  while ((${#hex} < 40 * 8)); do hex="${hex}[0-9a-f]"; done
  while IFS= read -r name; do
    dir="$root/$name"
    [[ -d "$dir/ssr" && ! -L "$dir/ssr" ]] || [[ -d "$dir/client" && ! -L "$dir/client" ]] || continue
    # Print everything that does not belong in a cache. Only a find that
    # succeeded and printed nothing, not even an error, proves it is one.
    # A bracket never matches a slash, so each -path fits one depth only.
    if odd="$(find -P "$dir" -mindepth 1 \
      ! \( -type d \( -path "$dir/ssr" -o -path "$dir/client" \) \) \
      ! \( -type f \( -path "$dir/ssr/$hex" -o -path "$dir/client/$hex" \) \) \
      -print 2>&1)" && [[ -z "$odd" ]]; then
      echo "$name"
    fi
  done <"$names" | sort -u
}

# Remove the old files in Node's compile cache under root $1, using the lsof
# listing in the work folder $2 and the age floor in minutes, $3.
trim_node_cache() {
  local root="$1" work="$2" minutes="$3"
  local cache="$root/node-compile-cache" verb=removed count kb=0
  if ((DRY_RUN)); then verb="would remove"; fi
  [[ -d "$cache" && ! -L "$cache" && -O "$cache" ]] || return 0
  # A name with a newline would print as two lines, and the first could be a
  # neighbour's name, so those are left out.
  if ! find -P "$cache" -mindepth 2 -maxdepth 2 -type f ! -mmin "-$minutes" ! -path $'*\n*' -print >"$work/node.old" 2>"$work/node.err"; then
    note_error "could not list $cache: $(head -3 "$work/node.err")"
    return 0
  fi
  # The optional `.XXXXXX` is a half-written file a killed process left behind.
  awk -v r="$cache/" '
    index($0, r) == 1 && substr($0, length(r) + 1) ~ /^v[0-9][0-9.]*-[a-z0-9_]+-[0-9a-f]+-[0-9]+\/[0-9a-f]+(\.[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9])?$/
  ' "$work/node.old" | sort -u >"$work/node.shaped"
  sed -n 's/^n//p' "$work/lsof" | sed "s|^/var/folders/|/private/var/folders/|" | sort -u >"$work/node.open"
  comm -23 "$work/node.shaped" "$work/node.open" >"$work/node.remove"
  count="$(wc -l <"$work/node.remove" | tr -d ' ')"
  if ((count > 0)); then
    kb="$(tr '\n' '\0' <"$work/node.remove" | xargs -0 du -k 2>/dev/null | awk '{ t += $1 } END { print t + 0 }')" || true
    if ((!DRY_RUN)) && ! tr '\n' '\0' <"$work/node.remove" | xargs -0 rm -f -- 2>"$work/node.err"; then
      note_error "could not remove every old file in $cache: $(head -3 "$work/node.err")"
      return 0
    fi
  fi
  echo "node compile cache: $verb $count files older than ${MIN_AGE_HOURS}h ($(human_kb "${kb:-0}"))"
}

main() {
  while (($# > 0)); do
    case "$1" in
      --dry-run) DRY_RUN=1 ;;
      --min-age-hours)
        [[ $# -ge 2 ]] || { usage; return 2; }
        MIN_AGE_HOURS="$2"
        shift
        ;;
      --prefix-file)
        [[ $# -ge 2 ]] || { usage; return 2; }
        PREFIX_FILE="$2"
        shift
        ;;
      -h | --help)
        usage
        return 0
        ;;
      *)
        usage
        return 2
        ;;
    esac
    shift
  done
  # No leading zeros (octal) and a bounded size (overflow): both would shrink
  # the floor, which is the deleting direction.
  if ! [[ "$MIN_AGE_HOURS" =~ ^(0|[1-9][0-9]{0,5})$ ]]; then
    echo "$0: --min-age-hours takes a whole number of hours, 0 to 999999, with no leading zeros" >&2
    return 2
  fi
  if [[ -n "$PREFIX_FILE" && ! -r "$PREFIX_FILE" ]]; then
    echo "$0: cannot read --prefix-file $PREFIX_FILE" >&2
    return 2
  fi

  local root pattern
  root="$(resolve_root)" || return 2
  pattern="$(build_pattern)" || return 2

  local work
  work="$(mktemp -d "${root}/dorkos-tmp-sweep.XXXXXXXX")" || {
    echo "error: could not make a work folder" >&2
    return 1
  }
  # shellcheck disable=SC2064 # expand now: $work is fixed for this run
  trap "rm -rf -- '$work'" EXIT

  local mode=""
  if ((DRY_RUN)); then mode="(dry run) "; fi
  echo "test tmp sweep ${mode}at $(date -u +%Y-%m-%dT%H:%M:%SZ) in $root"

  # 1. Every top-level directory or regular file (never a symlink), by name.
  if ! find "$root" -mindepth 1 -maxdepth 1 \( -type d -o -type f \) -print >"$work/all" 2>"$work/find.err"; then
    note_error "could not list $root: $(head -3 "$work/find.err")"
    return 1
  fi
  local total
  total="$(wc -l <"$work/all" | tr -d ' ')"
  top_level_names "$root" <"$work/all" >"$work/names"
  # grep -E exits 1 on no match and 2 on a real error; only 2 is a failure.
  local rc=0
  grep -E -- "$pattern" "$work/names" >"$work/candidates" || rc=$?
  if ((rc > 1)); then
    note_error "could not match names against the allowlist"
    return 1
  fi
  # Vitest caches, by name and contents. A name the allowlist already took is
  # not looked at twice.
  grep -E '^[A-Za-z0-9_-]{21}$' "$work/names" | comm -23 - "$work/candidates" >"$work/nanoids" || true
  vitest_caches "$root" "$work/nanoids" >"$work/vitest"
  sort -u -o "$work/candidates" "$work/candidates" "$work/vitest"
  local candidates
  candidates="$(wc -l <"$work/candidates" | tr -d ' ')"

  # 2. Young: anything under a candidate (or the candidate itself) modified
  #    within the floor. One find over all candidates, never following links.
  #    A path find could not read keeps its whole entry.
  local minutes=$((MIN_AGE_HOURS * 60))
  : >"$work/young.paths"
  : >"$work/unreadable.paths"
  if [[ -s "$work/candidates" ]]; then
    rc=0
    # xargs appends its arguments last, and find wants its paths first, so the
    # paths go through a tiny bash that puts them in front of the expression.
    sed "s|^|$root/|" "$work/candidates" | tr '\n' '\0' |
      xargs -0 /bin/bash -c 'find -P "$@" -maxdepth '"$MAX_DEPTH"' -mmin -'"$minutes"' -print' find \
        >"$work/young.paths" 2>"$work/age.err" || rc=$?
    if ((rc != 0)) || [[ -s "$work/age.err" ]]; then
      # Every complaint must name a path under the root, so we know which entry
      # to keep. Anything else and we cannot tell what is safe: remove nothing.
      # BSD find writes `find: /p: reason`, GNU find `find: '/p': reason`.
      sed -n -E "s|^find: '?(/[^']*)'?: [^:]*$|\\1|p" "$work/age.err" >"$work/unreadable.paths"
      if [[ "$(wc -l <"$work/unreadable.paths")" -ne "$(wc -l <"$work/age.err")" ]] ||
        awk -v r="$root/" 'index($0, r) != 1 { bad = 1 } END { exit !bad }' "$work/unreadable.paths"; then
        note_error "the age check failed in a way we cannot attribute; removed nothing: $(head -3 "$work/age.err")"
        return 1
      fi
    fi
  fi
  top_level_names "$root" <"$work/young.paths" >"$work/young"
  top_level_names "$root" <"$work/unreadable.paths" >"$work/unreadable"

  # 3. In use: one lsof for the whole machine, taken after the age check so it
  #    is as close to removal as it can be. Names (n) and working directories
  #    are both reported as n-lines in field output.
  if ! command -v lsof >/dev/null 2>&1; then
    note_error "lsof is not installed, so we cannot tell what is in use; removed nothing"
    return 1
  fi
  rc=0
  lsof -n -P -w -F n >"$work/lsof" 2>/dev/null || rc=$?
  # lsof exits 1 for many soft reasons (a process that exited mid-scan) while
  # still printing everything else. Empty output is the failure we cannot use.
  if ((rc > 1)) || ! grep -q '^n' "$work/lsof"; then
    note_error "lsof did not answer (exit $rc); removed nothing"
    return 1
  fi
  # lsof reports physical paths; the root is physical too. Also accept the
  # /var spelling in case a process opened it that way.
  sed -n 's/^n//p' "$work/lsof" | sed "s|^/var/folders/|/private/var/folders/|" |
    top_level_names "$root" >"$work/inuse"

  # 4. The removable set: candidates that are neither young, unreadable nor in use.
  sort -u "$work/young" "$work/unreadable" "$work/inuse" >"$work/keep"
  comm -23 "$work/candidates" "$work/keep" >"$work/remove"
  local n_young n_unread n_inuse n_remove
  n_young="$(comm -12 "$work/candidates" "$work/young" | wc -l | tr -d ' ')"
  n_unread="$(comm -12 "$work/candidates" "$work/unreadable" | wc -l | tr -d ' ')"
  n_inuse="$(comm -12 "$work/candidates" "$work/inuse" | wc -l | tr -d ' ')"
  n_remove="$(wc -l <"$work/remove" | tr -d ' ')"

  # 5. Sizes (for the log), then remove one by one.
  : >"$work/sizes"
  if [[ -s "$work/remove" ]]; then
    sed "s|^|$root/|" "$work/remove" | tr '\n' '\0' |
      xargs -0 du -P -sk 2>/dev/null >"$work/sizes" || true
  fi
  local removed=0 name out
  : >"$work/removed"
  while IFS= read -r name; do
    # Belt and braces: one path component, no traversal, not a symlink.
    [[ -n "$name" && "$name" != */* && "$name" != . && "$name" != .. ]] || continue
    [[ -L "$root/$name" ]] && continue
    if ((DRY_RUN)); then
      echo "$name" >>"$work/removed"
      removed=$((removed + 1))
      continue
    fi
    if ! out="$(rm -rf -- "${root:?}/$name" 2>&1)"; then
      note_error "could not remove $root/$name: $out"
      continue
    fi
    echo "$name" >>"$work/removed"
    removed=$((removed + 1))
  done <"$work/remove"

  # 6. The log: one line per prefix, then the totals.
  local verb=removed
  if ((DRY_RUN)); then verb="would remove"; fi
  # du prints `<kb><tab><path>`; every removed name is a Vitest cache or ends in
  # `-XXXXXX` or in `-<uuid>`, so the prefix is the name minus its last seven
  # characters, or minus its last 37 when it ends in a UUID.
  local by_prefix freed_kb
  by_prefix="$(awk -F '\t' -v r="$root/" '
    FILENAME == ARGV[1] { vitest[$0] = 1; next }
    FILENAME == ARGV[2] { if (index($2, r) == 1) kb[substr($2, length(r) + 1)] = $1; next }
    {
      u = 0
      if (match($0, /-[0-9a-f]+-[0-9a-f]+-[0-9a-f]+-[0-9a-f]+-[0-9a-f]+$/) && RLENGTH == 37) {
        m = substr($0, RSTART)
        u = substr(m, 10, 1) == "-" && substr(m, 15, 1) == "-" && substr(m, 20, 1) == "-" && substr(m, 25, 1) == "-"
      }
      if ($0 in vitest) p = "Vitest caches"
      else if (u) p = substr($0, 1, RSTART - 1) "-*"
      else p = substr($0, 1, length($0) - 7) "-*"
      c[p]++; s[p] += kb[$0]; t += kb[$0] }
    END { for (p in c) printf "%d\t%d\t%s\n", c[p], s[p], p; printf "TOTAL\t%d\n", t }
  ' "$work/vitest" "$work/sizes" "$work/removed")"
  freed_kb="$(awk -F '\t' '$1 == "TOTAL" { print $2 }' <<<"$by_prefix")"
  awk -F '\t' '$1 != "TOTAL"' <<<"$by_prefix" | sort -t "$(printf '\t')" -k1,1nr |
    while IFS="$(printf '\t')" read -r count kb prefix; do
      [[ -n "$prefix" ]] || continue
      echo "  $verb $count $prefix ($(human_kb "$kb"))"
    done
  echo "test tmp: $verb $removed of $candidates allowlisted entries ($(human_kb "${freed_kb:-0}")); kept $n_young younger than ${MIN_AGE_HOURS}h, $n_inuse in use, $n_unread unreadable; $total top-level entries before"
  if ((n_remove != removed)) && ((errors == 0)); then
    echo "note: $((n_remove - removed)) entries were skipped as symlinks or odd names"
  fi

  # 7. Node's compile cache, file by file.
  trim_node_cache "$root" "$work" "$minutes"

  if ((errors > 0)); then
    echo "test tmp sweep: finished with $errors error(s)" >&2
    return 1
  fi
}

main "$@"
