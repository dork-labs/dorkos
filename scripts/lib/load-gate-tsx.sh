# shellcheck shell=bash
# load-gate-tsx.sh — which tsx and turn.ts a --job uses to join the app's line
# for heavy jobs (sourced by scripts/heavy-run-lock.sh).
#
# A new worktree has no node_modules until its install runs, and that install
# is the first heavy job run in it. Before Dec 1 such a checkout had no tsx, so
# its --job skipped the line ("no tsx in this checkout") and ran beside
# whatever held the slot: 44 worktrees were made on Nov 30, and ops traced load
# and swap jumps to it. Now a checkout without its own tsx uses the main
# checkout's tsx and turn.ts (the first entry of `git worktree list`), so the
# install waits its turn like any other job. Only when neither has a tsx does it
# fall through to the lock alone, as before. It never refuses: that would block
# the very install that gives a checkout its tsx.
#
# load_gate_tsx <repo_root>
#   Sets TSX and TURN_TS and returns 0, or prints why to stderr and returns 1
#   (the caller then falls through to its lock alone).
#
#   DORKOS_LOAD_GATE_TSX         a tsx to use as is, with <repo_root>'s turn.ts
#   DORKOS_LOAD_GATE_MAIN_ROOT   the main checkout, in place of asking git
#                                (fixtures)
#
# Fixtures: scripts/test-load-gate-tsx.sh.

# TSX and TURN_TS are read by the caller.
# shellcheck disable=SC2034
load_gate_tsx() {
  local root=$1 main
  TURN_TS="$root/scripts/load-gate/turn.ts"
  if [ -n "${DORKOS_LOAD_GATE_TSX:-}" ]; then
    TSX=$DORKOS_LOAD_GATE_TSX
  else
    TSX="$root/node_modules/.bin/tsx"
  fi
  [ -x "$TSX" ] && return 0
  if [ -z "${DORKOS_LOAD_GATE_TSX:-}" ]; then
    main=${DORKOS_LOAD_GATE_MAIN_ROOT:-$(git -C "$root" worktree list --porcelain 2>/dev/null |
      sed -n '1s/^worktree //p')}
    if [ -n "$main" ] && [ "$main" != "$root" ] && [ -x "$main/node_modules/.bin/tsx" ] &&
      [ -f "$main/scripts/load-gate/turn.ts" ]; then
      TSX="$main/node_modules/.bin/tsx"
      TURN_TS="$main/scripts/load-gate/turn.ts"
      echo "[heavy-run-lock] no tsx in this checkout yet — waiting in the app's line through the main checkout's ($main)." >&2
      return 0
    fi
  fi
  echo "[heavy-run-lock] no tsx in this checkout or the main checkout — not waiting in the app's line for heavy jobs." >&2
  return 1
}
