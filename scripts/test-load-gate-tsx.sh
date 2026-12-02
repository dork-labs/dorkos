#!/usr/bin/env bash
# Fixture suite: scripts/lib/load-gate-tsx.sh picks the tsx and turn.ts a --job
# uses to join the app's line: this checkout's, else the main checkout's (a new
# worktree before its install), else none (the lock alone). Real git worktrees,
# made-up tsx files.
#
#   bash scripts/test-load-gate-tsx.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=lib/load-gate-tsx.sh
. "$repo_root/scripts/lib/load-gate-tsx.sh"
pass=0 fail=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else
    fail=$((fail + 1)); printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
tmp=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$tmp"' EXIT
unset DORKOS_LOAD_GATE_TSX DORKOS_LOAD_GATE_MAIN_ROOT

main=$tmp/main
git init -q "$main"
git -C "$main" -c user.email=x@example.invalid -c user.name=x commit -q --allow-empty -m init
git -C "$main" worktree add -q "$tmp/wt" -b wt 2>/dev/null
wt=$tmp/wt
tsx() { mkdir -p "$1/node_modules/.bin" "$1/scripts/load-gate"; printf '#!/bin/sh\n' >"$1/node_modules/.bin/tsx"
  chmod +x "$1/node_modules/.bin/tsx"; : >"$1/scripts/load-gate/turn.ts"; }
pick() { # <root>: "rc TSX TURN_TS" with the roots shortened
  TSX='' TURN_TS=''
  load_gate_tsx "$1" 2>"$tmp/err"
  echo "$? ${TSX#"$tmp"/} ${TURN_TS#"$tmp"/}"
}

# Neither has a tsx: the lock alone, as before, and it says so.
check 'neither: falls through' "1 wt/node_modules/.bin/tsx wt/scripts/load-gate/turn.ts" "$(pick "$wt")"
check '... and says so' 1 "$(grep -c 'no tsx in this checkout or the main checkout' "$tmp/err")"

# A new worktree before its install: the main checkout's tsx AND its turn.ts.
tsx "$main"
check 'a new worktree: the main checkout'"'"'s tsx and turn.ts' \
  "0 main/node_modules/.bin/tsx main/scripts/load-gate/turn.ts" "$(pick "$wt")"
check '... and says it waits through it' 1 "$(grep -c "waiting in the app's line through the main checkout's" "$tmp/err")"
# The main checkout asked from inside itself: its own, no notice.
check 'the main checkout itself: its own' "0 main/node_modules/.bin/tsx main/scripts/load-gate/turn.ts" "$(pick "$main")"
check '... with nothing said' 0 "$(wc -c <"$tmp/err" | tr -d ' ')"

# Once installed, the worktree uses its own.
tsx "$wt"
check 'an installed worktree: its own' "0 wt/node_modules/.bin/tsx wt/scripts/load-gate/turn.ts" "$(pick "$wt")"
rm -rf "$wt/node_modules"

# The main checkout has a tsx but no turn.ts: not used.
rm "$main/scripts/load-gate/turn.ts"
check 'main without turn.ts: falls through' 1 "$(pick "$wt" | cut -d' ' -f1)"
: >"$main/scripts/load-gate/turn.ts"

# DORKOS_LOAD_GATE_TSX is used as is, with this checkout's turn.ts, and never
# swapped for the main checkout's.
check 'an override is used as is' "0 main/node_modules/.bin/tsx wt/scripts/load-gate/turn.ts" \
  "$(DORKOS_LOAD_GATE_TSX="$main/node_modules/.bin/tsx" pick "$wt")"
check 'an override that does not run: falls through, no main fallback' 1 \
  "$(DORKOS_LOAD_GATE_TSX="$tmp/nope" pick "$wt" | cut -d' ' -f1)"

# Not a git checkout at all: falls through.
mkdir -p "$tmp/plain"
check 'not a git checkout: falls through' 1 "$(pick "$tmp/plain" | cut -d' ' -f1)"

echo "load-gate-tsx fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
