#!/usr/bin/env bash
# Run a heavy local command under a HOST-WIDE cap on how many of them may run at
# once (DOR-2160, made host-wide in DOR-3274).
#
#   bash scripts/heavy-run-lock.sh [--job | --tests] <command> [args...]
#                                           (--tests: a --job that is a full or
#                                           multi-file test run; lower load bar)
#   pnpm heavy <command> [args...]          (the same, with --job)
#   bash scripts/heavy-run-lock.sh [--job] --hold <pid> [description...]
#                                           (hold a slot for <pid>'s lifetime;
#                                           what a bare `turbo` run uses, via
#                                           scripts/heavy-turbo-slot.mjs)
#   bash scripts/heavy-run-lock.sh --label <label> [--tests] <command> [args...]
#                                           (a --job that waits its turn in the
#                                           ORDER line; see scripts/lib/heavy-order.sh)
#   bash scripts/heavy-run-lock.sh --label <label> --hold <pid>
#                                           (keep <label>'s place in the line,
#                                           and a slot, for <pid>'s lifetime)
#   bash scripts/heavy-run-lock.sh --done <label>
#                                           (leave the line: a job that ran
#                                           outside this script)
#   bash scripts/heavy-run-lock.sh --status (the line, who runs, the stale check)
#   bash scripts/heavy-run-lock.sh --list | --insert | --move | --remove ...
#                                           (write the line by command, never
#                                           by hand; scripts/lib/heavy-order-write.sh;
#                                           an --insert with no position goes where
#                                           its ticket ranks: lib/heavy-order-rank.sh)
#
# It forwards the command's output and exit code unchanged, so on a quiet
# machine it is invisible: the first slot is free and the command starts. The
# one exception: a run stopped by INT or QUIT exits 128+n even when the command
# itself exited 0 (see "A SIGNAL NEVER BECOMES A PASS" below).
#
# WHY THIS EXISTS
#
# This box runs several agents and the operator's own dev server on 14 cores.
# One full build, typecheck or test sweep keeps about one worker per core, so
# four at once is four machines' worth of work on one. That has been measured
# twice: a load average around 500 with the kernel killing processes for memory
# (DOR-2160), and on 2026-10-24 a load of ~40 with 12 GB of disk gone that
# panicked the Mac and took the whole team down for hours (DOR-3274).
#
# The first version capped one command (the commit lint) per CLONE, in the
# clone's git common dir. The panic came from jobs it never saw: builds and
# typechecks run by hand, other clones, other repos. So the slots now live in
# one directory per user on the host, `/tmp/dorkos-heavy-locks-<uid>`, which
# every worktree, clone and agent on the machine shares, and the root `build`,
# `typecheck`, `test` and `verify` scripts take a slot too. Since DOR-3274
# Phase 2 a bare `turbo build`, `typecheck`, `test` or `lint` does as well: each
# of those tasks depends on `@dorkos/heavy-slot#slot`, which holds a slot
# for the turbo process's life (`--hold`). That directory is used only if it is
# a real directory this user owns (DOR-3509).
#
# HOW A SLOT IS HELD: BY A PROCESS, NOT BY A FILE
#
# A slot is an exclusive `flock` on `<dir>/slot-<k>`. macOS has no `flock(1)`,
# so a small perl sidecar (perl ships with macOS and every Linux CI image) takes
# the lock and holds it for as long as this wrapper is alive, then exits. The
# kernel drops a flock when the last descriptor on it closes, so:
#
#   * a holder that dies in ANY way (SIGKILL, a kernel OOM kill, a crash)
#     releases its slot at once. There is no stale lock to detect, no pid to
#     second-guess, no reclaim race and nothing to clean up. The slot files
#     stay on disk, but a file nobody has locked means "free";
#   * the sidecar watches this wrapper's pid and exits within a fifth of a
#     second of it going, so the wrapper's own death releases the slot too;
#   * the wrapped command is never handed the lock descriptor, so a daemon it
#     leaves behind (turbo's, esbuild's) cannot keep a slot forever.
#
# WHAT IT GUARANTEES, AND WHAT IT REFUSES TO
#
# It caps concurrency. It does NOT promise a slot, because a wait that can last
# forever is a wait that gets bypassed. Every path out is bounded:
#
#   * A slot is free -> take it, run, release it on exit.
#   * Every slot is held -> QUEUE. Waiters line up on `<dir>/queue` (a blocking
#     flock, so they are served roughly in arrival order) and the one at the
#     head takes the next free slot. While waiting, it prints what it waits on:
#     each holder's pid, age, command and directory.
#   * The wait bound runs out -> RUN ANYWAY, loudly, and record it as
#     `lock_timeout`. A commit's lint waits `heavy_lock_wait_seconds` (45 s);
#     a `--job` (a build, typecheck or full test run) waits
#     `heavy_job_wait_seconds` (30 min), because a job running uncapped is the
#     very thing that panicked the host.
#
# IT NEVER DEADLOCKS. A slot is released by the holder's death, a wait is
# bounded, and a nested call (`pnpm verify` running lint, a build inside a test
# script) sees DORKOS_HEAVY_SLOT_HELD and runs straight through rather than
# waiting on the slot its own parent holds. turbo's strict env mode drops that
# variable inside a task, so a call whose ANCESTOR holds a slot is nested too.
#
# IT NEVER BLOCKS CI. With `CI` set (GitHub Actions sets it) it runs the command
# directly: a runner is one job on its own machine, and nothing there shares it.
#
# A HEAVY JOB WAITS FOR THE LOAD, THEN REFUSES. THE COMMIT GATE NEVER DOES.
#
# Slots cap how many heavy runs this wrapper starts, not how busy the machine
# is: on 2026-11-15 a load of about 40, mostly from work no slot covers, held
# QA's gates for hours. So a `--job` (a build, typecheck, full test run, shot or
# Playwright run) first reads the 1-minute load average. Over
# `local.heavy_max_load` (24) it waits, re-reading every
# `local.heavy_load_poll_seconds` (30 s), for up to
# `local.heavy_load_wait_seconds` (10 min). If the load is still over, it
# REFUSES with exit 75 (EX_TEMPFAIL: try again later), printing the load and
# the slot holders, and runs nothing. A job waiting on the load holds no slot.
#
# The split is deliberate, and it is the one place this wrapper refuses:
#
#   * A job is work an agent or a person chose to start now and can start
#     later. Refusing it costs a retry; running it at load 40 cost the team a
#     night.
#   * The commit gate (no --job) is never load-checked and keeps the rule
#     below: degrade, never refuse. A gate that refuses is a gate that gets
#     skipped, with `--no-verify`, and that is worse than a slow commit.
#
# Not load-checked either: a nested call (its parent already passed), CI, and
# `--hold` (a bare `turbo` run's slot; its helper never fails a run, so a
# refusal there would only lose the slot). A load that cannot be read lets the
# job through. `DORKOS_HEAVY_LOCK=0` is still the way out, and is now recorded.
#
# IT DEGRADES RATHER THAN REFUSES, except for the load guard above. No perl, an
# unwritable lock directory, one that is a symlink or someone else's, or a
# sidecar that dies before answering each print one line and run the command
# uncapped: this wraps gates, and a gate that refuses to run is a gate that
# gets skipped. The load guard lives in the sidecar, after those checks, so a
# run that already lost its cap this way is not load-checked either.
#
# HARD RULE 7. The lock kills nothing. The sidecar asks whether a pid exists
# with `kill 0`, which sends no signal, and it signals no process at all. The
# app's line (below) signals exactly one process, its own helper, by the pid it
# started: to pass on a signal this shell received, or to give up on a start
# that hung.
#
# ENVIRONMENT
#   DORKOS_HEAVY_SLOTS          concurrent heavy runs allowed (ci/config.yaml
#                               local.heavy_run_slots; 3 if that cannot be read)
#   DORKOS_HEAVY_WAIT_SECONDS   how long to wait for a slot before running
#                               anyway; defaults to local.heavy_lock_wait_seconds,
#                               or local.heavy_job_wait_seconds with --job
#   DORKOS_HEAVY_POLL_SECONDS   how often the head of the queue retries (1)
#   DORKOS_HEAVY_LOCK_DIR       where the slots live (/tmp/dorkos-heavy-locks-<uid>)
#   DORKOS_HEAVY_LOCK=0         switch the cap and the load guard off for one
#                               run (recorded as a `lock_off` note)
#   DORKOS_HEAVY_PERL           the perl to use (perl); the fixtures point it at
#                               a missing path to prove the no-perl fallback
#   DORKOS_HEAVY_MAX_LOAD       the 1-minute load a --job waits under
#                               (local.heavy_max_load; 24)
#   DORKOS_HEAVY_TEST_MAX_LOAD  the same for --tests (local.heavy_test_max_load;
#                               16). A bare `vitest run` from the repo root
#                               waits on the same number (scripts/lib/load-wait.ts)
#   DORKOS_IGNORE_LOAD=1        skip the load wait for one run, keeping the slot
#                               cap; printed, and recorded as `load_ignored`
#   DORKOS_HEAVY_LOAD_WAIT_SECONDS  how long a --job waits for the load to drop
#                               before exit 75 (local.heavy_load_wait_seconds; 600)
#   DORKOS_HEAVY_LOAD_POLL_SECONDS  how often it re-reads the load
#                               (local.heavy_load_poll_seconds; 30)
#   DORKOS_HEAVY_LOADAVG_CMD    a command that prints the load, in place of
#                               /proc/loadavg or `sysctl -n vm.loadavg`; the
#                               fixtures use it to fake one
#   DORKOS_LOAD_GATE_LINE=0     a --job skips the app's line for heavy jobs
#                               (see "THE APP'S LINE" below), keeping this lock;
#                               recorded as a `line_off` note
#   DORKOS_LOAD_GATE_TSX        the tsx that runs scripts/load-gate/turn.ts (else
#                               this checkout's, else the main checkout's); its own DORKOS_LOAD_GATE_*
#                               overrides are listed in that file
#   DORKOS_LOAD_GATE_START_SECONDS  how long the helper may take to reach the
#                               line before this lock runs the job alone (60)
#   DORKOS_LOAD_GATE_IN_TURN    set by the helper on the copy of this script it
#                               runs inside the turn; not for people
#   DORKOS_LOAD_GATE_CALLER_NODE_PATH, DORKOS_LOAD_GATE_CALLER_NODE_PATH_SET
#                               the caller's NODE_PATH, carried past the tsx
#                               shim and restored for the command; not for people
#   DORKOS_HEAVY_ORDER_DIR      the folder holding the order file
#                               ($DORK_HOME/load-gate, else ~/.dork/load-gate)
#   DORKOS_HEAVY_ORDER_STALE_SECONDS  how long the top label may sit with no
#                               live run before it moves down one place (900)
#   DORKOS_HEAVY_NOTIFY         a program run as `<it> <label> <note>` after a
#                               move; from the caller's environment only
#   DORKOS_HEAVY_SECOND_SWAP_MAX_MB  the second label in line may start only
#                               while swap used is under this
#                               (local.heavy_second_swap_max_mb; 12288)
#   DORKOS_HEAVY_SECOND_FREE_MIN_PCT  ...and free memory is at least this
#                               (local.heavy_second_free_min_pct; 40)
#   DORKOS_HEAVY_SECOND_SWAP_GROWTH_MAX_MB  ...and swap grew at most this
#                               since a reading 10 to 30 minutes old (local.heavy_second_swap_growth_max_mb; 512)
#   DORKOS_HEAVY_SECOND_MAX_LOAD  ...and the 5-minute load is under this
#                               (local.heavy_second_max_load; 16)
#   DORKOS_HEAVY_SECOND_DISK_MIN_GB  ...and free disk is at least this
#                               (local.heavy_second_disk_min_gb; 50)
#   DORKOS_HEAVY_MACHINE_CMD    test only: a command that prints "<swap MB> <free %>
#                               <5-minute load> <free disk GB>", in place of
#                               macOS's sysctl, memory_pressure and df; the
#                               fixtures use it to fake all four
#   DORKOS_HEAVY_DISK_FLOOR_GB  a heavy job refuses (exit 75) under this much free
#                               disk (local.heavy_disk_floor_gb; 25)
#   DORKOS_HEAVY_DISK_ALERT_GB  ...and runs with a warning and the top growers
#                               under this (local.heavy_disk_alert_gb; 30)
#   DORKOS_HEAVY_DISK_CMD, DORKOS_HEAVY_GROWERS_CMD, DORKOS_HEAVY_DISK_ROOTS,
#   DORKOS_HEAVY_DISK_DU_SECONDS
#                               test hooks and the measuring bound for the disk
#                               floor (scripts/lib/heavy-disk.sh)
#   DORKOS_HEAVY_LABEL          set for the copy run inside the app's line, so
#                               waiters see the label; not for people
# scripts/test-load-gate-turn.sh drives the app's line.
# The fixture suite (scripts/test-heavy-run-lock.sh) drives every path through
# them with second-scale values.
#
# WHAT IT RECORDS
#
# Waiting and giving up are both facts about this machine that no exit status
# carries, so both are written to the local timings as `O` note lines against
# the running hook command (`ci_steward_note`, packages/ci-steward/bin/time-wrap.sh):
# `lock_wait <seconds>` when a slot cost a measurable wait, and `lock_timeout
# <seconds>` when the wait bound ran out and the command ran uncapped. The load
# guard adds `load_wait <seconds>` when a job waited for the load, and
# `load_refused <load>` (whole part) when it gave up with exit 75; `lock_off`
# marks a run that switched everything off. The disk floor adds `disk_low <GB>`
# and `disk_refused <GB>`. Outside a hook the note function is
# a no-op, so this script stays usable by hand.

set -uo pipefail

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(CDPATH='' cd -- "$here/.." && pwd)

# --label <label>, --done <label>, --status and the write commands (--list,
# --insert, --move, --remove): the ORDER line (DOR-4209, DOR-4901, DOR-5079), in
# scripts/lib/heavy-order.sh and scripts/lib/heavy-order-write.sh. They come
# first on the line. A label is checked against ORDER_LABEL_RE everywhere.
label=''
order_cmd=''
case "${1:-}" in
  --label | --done)
    [ "$1" = --done ] && order_cmd='done'
    label=${2:-}
    label=$(printf '%s' "$label" | awk '{ $1 = $1; print }')
    if [ -z "$label" ]; then
      echo "heavy-run-lock.sh: $1 needs a label" >&2
      exit 2
    fi
    shift 2
    # `--label <label> -- <command>` is the old order script's form; take the
    # `--` so a caller can swap scripts without rewriting its line (DOR-5079).
    [ -z "$order_cmd" ] && [ "${1:-}" = -- ] && shift
    ;;
  --status)
    order_cmd=status
    shift
    ;;
  --list | --insert | --move | --remove)
    order_cmd='write'
    ;;
  -h | --help)
    # shellcheck source=lib/heavy-order-write.sh
    . "$here/lib/heavy-order-write.sh"
    order_usage
    exit 2
    ;;
esac

job=0
if [ "${1:-}" = --job ]; then
  job=1
  shift
fi
# --tests: a --job that is a full or multi-file test run (DOR-4646). It waits
# for the load under the lower `local.heavy_test_max_load` (16) instead of
# `local.heavy_max_load` (24): test runs are the heavy job agents start most
# often, and the one most often started at a load that cannot take it.
tests=0
if [ "${1:-}" = --tests ]; then
  job=1
  tests=1
  shift
fi

# --hold <pid> <description...>: take a slot for ANOTHER process's lifetime and
# return as soon as it is taken, running nothing. scripts/heavy-turbo-slot.mjs
# uses it so a bare `turbo build` holds a slot for as long as that turbo runs
# (DOR-3274 Phase 2). The description is only what waiters are told.
hold_pid=''
if [ "${1:-}" = --hold ]; then
  case ${2:-} in
    '' | *[!0-9]*)
      echo "heavy-run-lock.sh: --hold needs a pid" >&2
      exit 2
      ;;
  esac
  hold_pid=$2
  shift 2
  [ "$#" -eq 0 ] && set -- "pid ${label:-$hold_pid}"
fi
# A labelled run is a heavy job: it waits for the load like one.
[ -n "$label" ] && [ -z "$order_cmd" ] && job=1

order_on=0
if [ -n "$label" ] || [ -n "$order_cmd" ]; then
  # shellcheck source=lib/heavy-order.sh
  . "$here/lib/heavy-order.sh"
  # shellcheck source=lib/heavy-order-write.sh
  . "$here/lib/heavy-order-write.sh"
  # shellcheck source=lib/heavy-order-rank.sh
  . "$here/lib/heavy-order-rank.sh"
  [ -n "$label" ] && { order_valid label "$label" || exit 2; }
  order_dir=$(heavy_order_dir)
  if order_dir_ready "$order_dir"; then
    order_init "$order_dir"
    order_on=1
  fi
fi

if [ "$order_cmd" = write ]; then
  # Writing needs a real order folder: going on without one would change nothing.
  [ "$order_on" = 1 ] || exit 2
  order_command "$@"
  exit $?
fi
if [ "$order_cmd" = 'done' ]; then
  if [ "$order_on" = 0 ]; then
    echo "[heavy] order: no usable order folder, so there is no line to leave."
    exit 0
  fi
  order_done_command "$label"
  exit $?
fi
if [ "$order_cmd" = status ]; then
  if [ "$order_on" = 0 ]; then
    echo "[heavy] order: no usable order folder, so there is no line."
    exit 0
  fi
  order_status
  exit 0
fi

if [ "$#" -eq 0 ]; then
  echo "heavy-run-lock.sh: no command given" >&2
  exit 2
fi

[ -n "$label" ] && export DORKOS_HEAVY_LABEL="$label"

# Notes are best-effort and must never fail a gate, exactly as the time-wrap's
# own writes are. Sourcing is guarded so a checkout without the file still runs.
# shellcheck source=../packages/ci-steward/bin/time-wrap.sh
if [ -r "$repo_root/packages/ci-steward/bin/time-wrap.sh" ]; then
  . "$repo_root/packages/ci-steward/bin/time-wrap.sh"
fi
if ! command -v ci_steward_note >/dev/null 2>&1; then
  ci_steward_note() { :; }
fi

# The default numbers live in ci/config.yaml so they are in the fenced file the
# steward reads, not only in a script. Read with sed rather than a YAML parser
# because this runs before (and without) any node_modules;
# packages/ci-steward/src/__tests__/local.test.ts pins the fallbacks below to
# the config so a fallback can never quietly become the real value.
config_number() {
  sed -n "s/^  $1: *\([0-9][0-9]*\).*/\1/p" "$repo_root/ci/config.yaml" 2>/dev/null | head -n 1
}

SLOTS="${DORKOS_HEAVY_SLOTS:-$(config_number heavy_run_slots)}"
SLOTS="${SLOTS:-3}"
GATE_WAIT_SECONDS="$(config_number heavy_lock_wait_seconds)"
GATE_WAIT_SECONDS="${GATE_WAIT_SECONDS:-45}"
JOB_WAIT_SECONDS="$(config_number heavy_job_wait_seconds)"
JOB_WAIT_SECONDS="${JOB_WAIT_SECONDS:-1800}"
if [ "$job" = 1 ]; then
  WAIT_SECONDS="${DORKOS_HEAVY_WAIT_SECONDS:-$JOB_WAIT_SECONDS}"
else
  WAIT_SECONDS="${DORKOS_HEAVY_WAIT_SECONDS:-$GATE_WAIT_SECONDS}"
fi
POLL_SECONDS="${DORKOS_HEAVY_POLL_SECONDS:-1}"
PERL="${DORKOS_HEAVY_PERL:-perl}"
# The load guard, for a --job only (see "A HEAVY JOB WAITS FOR THE LOAD" above).
MAX_LOAD="${DORKOS_HEAVY_MAX_LOAD:-$(config_number heavy_max_load)}"
MAX_LOAD="${MAX_LOAD:-24}"
TEST_MAX_LOAD="${DORKOS_HEAVY_TEST_MAX_LOAD:-$(config_number heavy_test_max_load)}"
TEST_MAX_LOAD="${TEST_MAX_LOAD:-16}"
[ "$tests" = 1 ] && MAX_LOAD=$TEST_MAX_LOAD
LOAD_WAIT_SECONDS="${DORKOS_HEAVY_LOAD_WAIT_SECONDS:-$(config_number heavy_load_wait_seconds)}"
LOAD_WAIT_SECONDS="${LOAD_WAIT_SECONDS:-600}"
LOAD_POLL_SECONDS="${DORKOS_HEAVY_LOAD_POLL_SECONDS:-$(config_number heavy_load_poll_seconds)}"
LOAD_POLL_SECONDS="${LOAD_POLL_SECONDS:-30}"
# The order line's second label may start beside the top only under these (DOR-5073).
SECOND_SWAP_MAX_MB="${DORKOS_HEAVY_SECOND_SWAP_MAX_MB:-$(config_number heavy_second_swap_max_mb)}"
SECOND_SWAP_MAX_MB="${SECOND_SWAP_MAX_MB:-12288}"
SECOND_FREE_MIN_PCT="${DORKOS_HEAVY_SECOND_FREE_MIN_PCT:-$(config_number heavy_second_free_min_pct)}"
SECOND_FREE_MIN_PCT="${SECOND_FREE_MIN_PCT:-40}"
SECOND_SWAP_GROWTH_MAX_MB="${DORKOS_HEAVY_SECOND_SWAP_GROWTH_MAX_MB:-$(config_number heavy_second_swap_growth_max_mb)}"
SECOND_SWAP_GROWTH_MAX_MB="${SECOND_SWAP_GROWTH_MAX_MB:-512}"
SECOND_MAX_LOAD="${DORKOS_HEAVY_SECOND_MAX_LOAD:-$(config_number heavy_second_max_load)}"
SECOND_MAX_LOAD="${SECOND_MAX_LOAD:-16}"
SECOND_DISK_MIN_GB="${DORKOS_HEAVY_SECOND_DISK_MIN_GB:-$(config_number heavy_second_disk_min_gb)}"
SECOND_DISK_MIN_GB="${SECOND_DISK_MIN_GB:-50}"
# The disk floor for every heavy job (scripts/lib/heavy-disk.sh).
DISK_FLOOR_GB="${DORKOS_HEAVY_DISK_FLOOR_GB:-$(config_number heavy_disk_floor_gb)}"
DISK_FLOOR_GB="${DISK_FLOOR_GB:-25}"
DISK_ALERT_GB="${DORKOS_HEAVY_DISK_ALERT_GB:-$(config_number heavy_disk_alert_gb)}"
DISK_ALERT_GB="${DISK_ALERT_GB:-30}"
check_load=0
[ "$job" = 1 ] && [ -z "$hold_pid" ] && check_load=1

# A SIGNAL NEVER BECOMES A PASS (DOR-4616). The command runs in the foreground,
# where bash treats SIGINT and SIGQUIT specially: it waits for the command, and
# when the command caught the signal and exited 0 (turbo does, after shutting
# its tasks down) bash carries on as though nothing happened. So a Ctrl-C'd run
# used to exit 0. These traps record the signal instead, and the exit is then
# 128+n whatever the command returned. Neither signal is passed on: a terminal
# sends both to the whole process group, so the command already has it. TERM
# and HUP need no trap: with none set they end this shell at once, which its
# parent sees as a death by that signal, never as 0.
run_command() {
  stopped=0
  trap 'stopped=130' INT
  trap 'stopped=131' QUIT
  "$@"
  status=$?
  trap - INT QUIT
  [ "$stopped" != 0 ] && exit "$stopped"
  exit "$status"
}

run_uncapped() {
  [ -n "$hold_pid" ] && exit 0
  run_command "$@"
}

# THE ORDER LINE (DOR-4209, DOR-4901). Only the label on the order file's top
# line may start, plus the second line's while the machine is healthy (DOR-5073);
# anyone else is refused with exit 75 and told who is next. The
# check runs before every way past the cap below, because it is about whose
# turn it is, not how busy the machine is. Not checked: CI (no order there), a
# nested call (its parent already took the turn) and the copy of this script
# the app's line runs (its parent did too).
# A run refused for the load ran nothing, so it keeps its place at the top (and
# moves down only if it never comes back); any other end leaves the line.
order_keep_place=0
order_leave() {
  [ -n "$ORDER_BEATER" ] && kill "$ORDER_BEATER" 2>/dev/null
  order_lock
  [ "$order_keep_place" = 1 ] || order_pop "$label"
  claim_drop "$label"
  order_rotate_stale
  order_unlock
}
if [ "$order_on" = 1 ] && [ -z "${DORKOS_HEAVY_SLOT_HELD:-}" ] && [ -z "${DORKOS_LOAD_GATE_IN_TURN:-}" ]; then
  case "${CI:-}" in
    '' | 0 | false)
      order_lock
      order_rotate_stale
      next=$(order_top)
      beside=0
      second_wait=0
      if [ -n "$next" ] && [ "$next" != "$label" ] && [ "$(order_second)" = "$label" ]; then
        if why=$(order_second_ok "$SECOND_SWAP_MAX_MB" "$SECOND_FREE_MIN_PCT" \
          "$SECOND_SWAP_GROWTH_MAX_MB" "$SECOND_MAX_LOAD" "$SECOND_DISK_MIN_GB"); then
          beside=1
          echo "[heavy] order: '$label' is second in line and the machine is healthy, so it may start beside '$next'." >&2
        else
          second_wait=1
          echo "[heavy] REFUSE (machine): '$label' is second in line, but $why." >&2
          echo "[heavy] The second may start beside '$next' while swap is under ${SECOND_SWAP_MAX_MB} MB and grew at most ${SECOND_SWAP_GROWTH_MAX_MB} MB since a reading 10 to 30 minutes old, free memory is at least ${SECOND_FREE_MIN_PCT}%, the 5-minute load is under ${SECOND_MAX_LOAD} and free disk is at least ${SECOND_DISK_MIN_GB} GB." >&2
        fi
      fi
      if [ -n "$next" ] && [ "$next" != "$label" ] && [ "$beside" = 0 ]; then
        order_unlock
        echo "[heavy] REFUSE (order): '$label' is not next. Next is '$next'. Order: $(order_lines | tr '\n' '|' | sed 's/|$//; s/|/ | /g')" >&2
        moved=$(order_last_note_for "$label")
        [ -n "$moved" ] && echo "[heavy] about '$label': $moved" >&2
        if [ "$second_wait" = 1 ]; then
          echo "[heavy] Nothing ran. Try again in a few minutes, or when '$label' is on top (exit 75). See: bash scripts/heavy-run-lock.sh --status" >&2
        else
          echo "[heavy] Nothing ran. Try again when '$label' is on top (exit 75). See: bash scripts/heavy-run-lock.sh --status" >&2
        fi
        exit 75
      fi
      if [ -n "$next" ]; then
        if [ -n "$hold_pid" ]; then
          # Kept for <pid>'s life; the line is left with --done.
          claim_take "$label" "$hold_pid" 0
        else
          claim_take "$label" "$$" 1
          trap order_leave EXIT
        fi
        # Only the top's start resets the top's idle clock; a second starting
        # beside it says nothing about the top.
        [ "$beside" = 0 ] && printf '%s\t%s\n' "$(date +%s)" "$label" >"$TOP_STATE" 2>/dev/null
      fi
      order_unlock
      ;;
  esac
fi

if [ "${DORKOS_HEAVY_LOCK:-1}" = 0 ]; then
  # The way out stays open, and is now on the record: an opt-out nobody can see
  # is how a cap stops existing.
  ci_steward_note lock_off
  run_uncapped "$@"
fi
# Nested inside a run that already holds a slot (or already gave up waiting for
# one): waiting again would wait on our own parent.
[ -n "${DORKOS_HEAVY_SLOT_HELD:-}" ] && run_uncapped "$@"
case "${CI:-}" in '' | 0 | false) ;; *) run_uncapped "$@" ;; esac

# THE APP'S LINE, FIRST (DOR-4209 PR5a). A --job (or --tests) waits its turn in
# the line DorkOS keeps for agents' heavy shell jobs, `/tmp/dorkos-load-gate-<uid>`,
# so the repo's runs and agents' runs are one first-come line, under the app's
# `runtimes.loadGate` settings (slots, max load, hard cap). scripts/load-gate/turn.ts
# takes the turn, through the server's own TicketQueue, and once it comes runs
# THIS SCRIPT AGAIN inside it (`DORKOS_LOAD_GATE_IN_TURN=1`), which runs the
# command straight away: THE GATE IS THE LINE (DOR-4209, Nov 21). Its turn
# already judged the load (five-minute average, `runtimes.loadGate.maxLoad`) and
# the slot count, so this lock's slots and its one-minute load guard are not
# asked a second time. They remain for what never joins the gate: the commit
# gate, a bare `turbo` run's --hold slot, and every fall-through below.
#
# The order is the agents' order, and it is the point. An agent's gated command
# already holds an app slot when its nested `heavy-run-lock --job` asks for one
# of these. If repo runs took this lock first, three of them could each hold a
# slot here while waiting for the app's, and the agent's nested call would wait
# out its whole bound behind them; slots held by runs that only wait also stall
# the commit gate. So nothing holds a slot here while it waits for the app.
#
# The commit gate (no --job), --hold, a nested call, CI and DORKOS_HEAVY_LOCK=0
# never join it; DORKOS_LOAD_GATE_LINE=0 skips the line alone, recorded as
# `line_off`. It never fails closed: no tsx, an unusable folder, a helper that
# dies before starting, or one that has not reached the line after
# DORKOS_LOAD_GATE_START_SECONDS (60) all fall through to this lock alone, and a
# run nested inside an agent's gated command goes straight through. A Ctrl-C (or
# TERM, HUP) during the wait runs nothing.
line=0
if [ -n "${DORKOS_LOAD_GATE_IN_TURN:-}" ]; then
  unset DORKOS_LOAD_GATE_IN_TURN
  # THE COMMAND GETS ITS CALLER'S NODE_PATH, NOT PNPM'S (DOR-5530). The helper
  # runs through node_modules/.bin/tsx, pnpm's shim, which exports NODE_PATH as
  # this checkout's node_modules; the helper hands its environment on to this
  # copy. Put back exactly what the caller had, unset included, so a missing
  # dependency never resolves through the shim's path (it reddened dorkos-cloud's
  # conformance test). A run that did not come through join_line carries neither.
  case "${DORKOS_LOAD_GATE_CALLER_NODE_PATH_SET:-}" in
    1) export NODE_PATH="${DORKOS_LOAD_GATE_CALLER_NODE_PATH-}" ;;
    0) unset NODE_PATH ;;
  esac
  unset DORKOS_LOAD_GATE_CALLER_NODE_PATH DORKOS_LOAD_GATE_CALLER_NODE_PATH_SET
  # Nested calls inside the command must not queue behind this run's own turn.
  export DORKOS_HEAVY_SLOT_HELD=1
  run_command "$@"
elif [ "$job" = 1 ] && [ -z "$hold_pid" ]; then
  line=1
fi
# shellcheck source=lib/load-gate-tsx.sh
TURN_START_SECONDS="${DORKOS_LOAD_GATE_START_SECONDS:-60}"
case $TURN_START_SECONDS in '' | *[!0-9]* | 0) TURN_START_SECONDS=60 ;; esac
self="$here/$(basename -- "$0")"

# Returns only to fall through to this lock alone; a turn that ran (or was
# stopped) exits with its status.
join_line() {
  [ "$line" = 1 ] || return 0
  if [ "${DORKOS_LOAD_GATE_LINE:-1}" = 0 ]; then
    ci_steward_note line_off
    return 0
  fi
  # No tsx of its own (a new worktree): the main checkout's (lib/load-gate-tsx.sh).
  . "$here/lib/load-gate-tsx.sh" && load_gate_tsx "$repo_root" || return 0
  # The helper writes `waiting` here once its ticket is in line, `ran` when the
  # command starts, `stopped` when a signal ended the wait.
  turn_file=$(mktemp "${TMPDIR:-/tmp}/dorkos-load-gate-turn.XXXXXX" 2>/dev/null) || return 0
  mode=--job
  [ "$tests" = 1 ] && mode=--tests
  # In the background so the start can be bounded, with this shell's stdin
  # handed on explicitly (a background job's would otherwise be /dev/null).
  { exec 7<&0; } 2>/dev/null || exec 7</dev/null
  # The caller's NODE_PATH, set or not, before pnpm's tsx shim replaces it.
  caller_node_path_set=0
  [ -n "${NODE_PATH+set}" ] && caller_node_path_set=1
  DORKOS_LOAD_GATE_CALLER_NODE_PATH_SET=$caller_node_path_set \
    DORKOS_LOAD_GATE_CALLER_NODE_PATH="${NODE_PATH-}" \
    DORKOS_LOAD_GATE_TURN_FILE="$turn_file" "$TSX" "$TURN_TS" \
    --wrap "$self" "$mode" -- "$@" <&7 7<&- &
  turn_pid=$!
  exec 7<&-
  # Signals sent to this shell alone go to the helper, by the pid held here.
  trap 'kill -INT "$turn_pid" 2>/dev/null' INT
  trap 'kill -TERM "$turn_pid" 2>/dev/null' TERM
  trap 'kill -HUP "$turn_pid" 2>/dev/null' HUP
  # THE START IS BOUNDED. A helper that has not reached the line in time is
  # given up on: `.late` tells it never to start the command, then it is
  # stopped, by its pid only, and this lock runs the command alone.
  (
    for _ in $(seq 1 "$TURN_START_SECONDS"); do
      sleep 1
      [ -s "$turn_file" ] && exit 0
      kill -0 "$turn_pid" 2>/dev/null || exit 0
    done
    [ -s "$turn_file" ] && exit 0
    : >"$turn_file.late"
    kill -TERM "$turn_pid" 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      sleep 0.2
      kill -0 "$turn_pid" 2>/dev/null || exit 0
    done
    kill -KILL "$turn_pid" 2>/dev/null
  ) </dev/null >/dev/null 2>&1 &
  watch_pid=$!
  # A trapped signal ends `wait` early; wait again while the helper lives.
  while :; do
    wait "$turn_pid"
    turn_status=$?
    [ "$turn_status" -gt 128 ] && kill -0 "$turn_pid" 2>/dev/null && continue
    break
  done
  kill "$watch_pid" 2>/dev/null
  wait "$watch_pid" 2>/dev/null
  trap - INT TERM HUP
  turn_said=$(cat -- "$turn_file" 2>/dev/null)
  if [ -e "$turn_file.late" ]; then
    # Both files stay: a wedged helper that wakes later must still see `.late`.
    echo "[heavy-run-lock] the app's line for heavy jobs did not start within ${TURN_START_SECONDS}s — running without it." >&2
    return 0
  fi
  rm -f -- "$turn_file"
  # 75 from the copy inside the turn is its load refusal: nothing ran, so a
  # labelled run keeps its place (a command that itself exits 75 does too).
  [ "$turn_status" = 75 ] && order_keep_place=1
  case $turn_said in ran | stopped) exit "$turn_status" ;; esac
  # Killed by a signal before it could say so: still a stop, so nothing runs.
  case $turn_status in 129 | 130 | 143) exit "$turn_status" ;; esac
  echo "[heavy-run-lock] the app's line for heavy jobs did not start (exit $turn_status) — running without it." >&2
  return 0
}
# THE DISK FLOOR (scripts/lib/heavy-disk.sh). A heavy job reads the free disk
# before it joins any line: under the floor it runs nothing (exit 75), under the
# alert line it warns with the top growers. The commit gate, --hold, a nested
# call, CI and DORKOS_HEAVY_LOCK=0 never get here, or are never checked.
if [ "$job" = 1 ] && [ -z "$hold_pid" ]; then
  # shellcheck source=lib/heavy-disk.sh
  . "$here/lib/heavy-disk.sh"
  # The kept reading lives in the lock folder, only when it is a folder of ours.
  disk_dir="${DORKOS_HEAVY_LOCK_DIR:-/tmp/dorkos-heavy-locks-$(id -u)}"
  # shellcheck disable=SC2174 # -m on the lock directory only, as below
  mkdir -p -m 700 -- "$disk_dir" 2>/dev/null
  { [ -d "$disk_dir" ] && [ ! -L "$disk_dir" ] && [ -O "$disk_dir" ] && [ -w "$disk_dir" ]; } || disk_dir=''
  # Closed to others before anything is written in it (DOR-3509): an older
  # folder of ours may be open, and another user could plant links in it.
  # (No `--`: macOS chmod refuses it, so a relative path gets a `./` instead.)
  case $disk_dir in '' | /*) ;; *) disk_dir="./$disk_dir" ;; esac
  [ -n "$disk_dir" ] && { chmod go-rwx "$disk_dir" 2>/dev/null || disk_dir=''; }
  disk_check "$disk_dir"
  if [ "$?" = 75 ]; then
    order_keep_place=1
    exit 75
  fi
fi
join_line "$@"

case $SLOTS in '' | *[!0-9]* | 0) run_uncapped "$@" ;; esac

if ! command -v "$PERL" >/dev/null 2>&1; then
  echo "[heavy-run-lock] no perl on PATH — running without the host-wide cap." >&2
  run_uncapped "$@"
fi

lock_dir="${DORKOS_HEAVY_LOCK_DIR:-/tmp/dorkos-heavy-locks-$(id -u)}"
# A trailing slash makes `[ -L ]` test the symlink's target, not the link.
while [ "$lock_dir" != / ] && [ "${lock_dir%/}" != "$lock_dir" ]; do lock_dir=${lock_dir%/}; done
# -m on the lock directory only, which is the intent: its parents are /tmp.
# shellcheck disable=SC2174
mkdir -p -m 700 -- "$lock_dir" 2>/dev/null

# ONLY A DIRECTORY THAT IS OURS (DOR-3509). /tmp is shared by every user, so the
# name `/tmp/dorkos-heavy-locks-<uid>` can be taken first by someone else. A
# symlink there would point our slot writes (and their truncate) at a file of
# the squatter's choosing; a directory they own lets them plant symlinked slot
# files or read every holder's command line. Either is refused, the same way an
# unwritable directory is: one line, and the command runs uncapped, because a
# squatter must not be able to stop every build and commit on the host.
#
# These two checks are by PATH, so they only give the common case a clear
# message: a squatter can swap the path after them. The checks that hold are in
# the sidecar, which enters the directory, confirms it is the one it checked,
# closes it to others and uses relative names from there (see "PIN THE
# DIRECTORY" below).
refuse_lock_dir() {
  echo "[heavy-run-lock] refusing lock directory ${lock_dir}: $1 — running without the host-wide cap." >&2
  echo "                 Remove it, or point DORKOS_HEAVY_LOCK_DIR at a directory you own." >&2
}
if [ -L "$lock_dir" ]; then
  refuse_lock_dir "it is a symlink, not a directory"
  run_uncapped "$@"
fi
if [ -e "$lock_dir" ] && [ ! -O "$lock_dir" ]; then
  # One known path, numeric owner field only: `stat` flags differ by platform.
  # shellcheck disable=SC2012
  refuse_lock_dir "it is owned by uid $(ls -ldn -- "$lock_dir" 2>/dev/null | awk '{print $3}'), not by you (uid $(id -u))"
  run_uncapped "$@"
fi

# A person's way past the load guard alone, keeping the slot cap
# (DORKOS_HEAVY_LOCK=0 drops both). Said out loud and recorded, for the same
# reason as lock_off: an opt-out nobody can see is how a guard stops existing.
if [ "$check_load" = 1 ] && [ "${DORKOS_IGNORE_LOAD:-}" = 1 ]; then
  echo "[heavy-run-lock] DORKOS_IGNORE_LOAD=1 — not waiting for load on this run." >&2
  ci_steward_note load_ignored
  check_load=0
fi

# Every ancestor of this wrapper, nearest first. A nested call whose parent
# holds a slot normally says so through DORKOS_HEAVY_SLOT_HELD, but turbo runs
# its tasks in strict env mode and drops that variable, so the sidecar also
# checks whether any slot's holder is one of these pids. `ps` asks about a pid;
# it signals nothing. Bounded, and empty (so no nesting is seen) without ps.
ancestors=''
p=$PPID
for _ in $(seq 1 64); do
  case $p in '' | *[!0-9]* | 0 | 1) break ;; esac
  ancestors="$ancestors $p"
  p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
done

# The sidecar. Arguments: lock dir, slots, wait bound, poll interval, the pid to
# hold the slot for, a one-line description of the holder for waiters, the
# ancestor pids, and 1 to detach once the slot is taken (--hold).
# It prints exactly one line on stdout — `acquired <waited>`, `timeout
# <waited>`, `nested 0` or `refused 0` (the directory failed a check; it says
# why on stderr) — and, once acquired, holds the slot until that pid is gone.
# shellcheck disable=SC2016
holder_src='
use strict;
use warnings;
use Fcntl qw(:flock O_RDWR O_RDONLY O_CREAT O_NOFOLLOW);
use POSIX ();
use Time::HiRes qw(sleep time);

my ($dir, $slots, $wait, $poll, $owner, $what, $ancestors, $detach,
  $check_load, $max_load, $load_wait, $load_poll, $load_cmd) = @ARGV;
my %ancestor = map { $_ => 1 } split " ", ($ancestors // "");
my $start = time;
my $deadline = $start + $wait;
my $load_waited = 0;
$check_load //= 0;
$max_load //= 0;
$load_cmd //= "";
$load_poll = 30 unless defined $load_poll && $load_poll =~ /^\d+(?:\.\d+)?$/ && $load_poll > 0;
$load_wait = 0 unless defined $load_wait && $load_wait =~ /^\d+$/;
STDOUT->autoflush(1);

sub left { my $l = $deadline - time; return $l > 0 ? $l : 0 }
# The answer: the verdict, the seconds waited for a slot, and the seconds
# waited for the load before that.
sub done { print STDOUT "$_[0] ", int(time - $start), " $load_waited\n"; close STDOUT }

sub refuse {
  print STDERR "[heavy-run-lock] $_[0] — running without the host-wide cap.\n";
  print STDERR "                 Remove it, or point DORKOS_HEAVY_LOCK_DIR at a directory you own.\n" if $_[1];
  done("refused");
  exit 0;
}

# PIN THE DIRECTORY (DOR-3509). A check by path and a use by path can see two
# different directories: a squatter swaps the path in between. So enter it
# first, then require that the PATH is a real directory (not a link) with the
# same device and inode as where we are, and that it is ours. From here on
# every name is relative, so it resolves in that directory whatever the path
# later points at.
chdir($dir) or refuse("cannot enter $dir");
my @at = lstat($dir) or refuse("cannot read $dir");
refuse("refusing lock directory $dir: it is a symlink, not a directory", 1) if -l _;
refuse("refusing lock directory $dir: it is not a directory", 1) unless -d _;
my @here = stat(".") or refuse("cannot read $dir");
refuse("refusing lock directory $dir: it changed while it was being checked", 1)
  unless $at[0] == $here[0] && $at[1] == $here[1];
refuse("refusing lock directory $dir: it is owned by uid $here[4], not by you (uid $<)", 1)
  unless $here[4] == $<;
# Ours but left open to others (an older version, or made by hand): close it
# before anything is opened in it. Only group and other bits, so an owner who
# made it read-only still reaches the writability check.
chmod($here[2] & 0700, ".");
# WRITABILITY IS A SEPARATE QUESTION FROM EXISTENCE. Every slot open would fail
# in a directory we cannot write, and every waiter would sit out its whole
# bound blaming busy slots. Asked of the kernel, so nothing is created to ask.
refuse("cannot write $dir") unless -w ".";

sub slot_path { "slot-$_[0]" }

# Every opened file must be a plain file of ours with no other name. O_NOFOLLOW
# stops a symlink; nlink == 1 stops a HARD link to one of our files, which
# O_NOFOLLOW cannot see, and which our truncate would otherwise empty.
sub ours {
  my @s = stat($_[0]);
  return @s && -f _ && $s[4] == $< && $s[3] == 1;
}

sub try_slot {
  my ($k) = @_;
  sysopen(my $fh, slot_path($k), O_RDWR | O_CREAT | O_NOFOLLOW, 0600) or return;
  unless (ours($fh)) { close $fh; return }
  return $fh if flock($fh, LOCK_EX | LOCK_NB);
  close $fh;
  return;
}

sub try_any {
  for my $k (1 .. $slots) { my $fh = try_slot($k); return ($fh, $k) if $fh }
  return;
}

# Who holds each busy slot. A slot file with no lock on it is free whatever it
# says, so only locked files are read; a holder fills its file in just after
# locking, so a blank one is an acquire in progress.
sub holders {
  my @out;
  for my $k (1 .. $slots) {
    sysopen(my $fh, slot_path($k), O_RDONLY | O_NOFOLLOW) or next;
    unless (ours($fh)) { close $fh; next }
    if (flock($fh, LOCK_SH | LOCK_NB)) { close $fh; next }
    my $line = <$fh>;
    close $fh;
    if (defined $line && $line =~ /^(\d+) (\d+) (.*)$/) {
      my $age = int(time - $2);
      push @out, [$1, sprintf("slot-%d: pid %s, %dm%02ds, %s", $k, $1, $age / 60, $age % 60, $3)];
    } else {
      push @out, [0, "slot-$k: taking it now"];
    }
  }
  return @out;
}

# Our own ancestor already holds a slot: waiting would wait on it.
if (grep { $ancestor{ $_->[0] } } holders()) {
  done("nested");
  exit 0;
}

sub say_waiting {
  my @h = map { $_->[1] } holders();
  printf STDERR "[heavy-run-lock] all %d heavy-run slots on this machine are busy — queueing, up to %ds more:\n",
    $slots, int(left());
  print STDERR "                 $_\n" for @h;
}

# The 1-minute load average, or undef when it cannot be read. A fake command
# (DORKOS_HEAVY_LOADAVG_CMD) wins, then /proc/loadavg (Linux), then sysctl
# (macOS, which prints "{ 4.44 7.99 10.98 }"). The first number is the one.
sub load_now {
  my $text;
  if ($load_cmd ne "") {
    open(my $p, "-|", "sh", "-c", $load_cmd) or return;
    local $/;
    $text = <$p>;
    close $p or return;
  } elsif (open(my $f, "<", "/proc/loadavg")) {
    $text = <$f>;
    close $f;
  } elsif (open(my $p, "-|", "sysctl", "-n", "vm.loadavg")) {
    local $/;
    $text = <$p>;
    close $p or return;
  }
  return defined $text && $text =~ /(\d+(?:\.\d+)?)/ ? $1 : undef;
}

# A HEAVY JOB WAITS FOR THE LOAD, THEN REFUSES. Only a --job asks (the shell
# decides), and it asks before queueing, so a job waiting on the load holds no
# slot. A load nobody can read lets the job through.
if ($check_load && $max_load =~ /^\d+(?:\.\d+)?$/ && $max_load > 0) {
  my $load = load_now();
  if (defined $load && $load > $max_load) {
    my $load_deadline = time + $load_wait;
    my $last_said = 0;
    while (defined $load && $load > $max_load) {
      my $l = $load_deadline - time;
      if ($l <= 0) {
        printf STDERR "[heavy-run-lock] the load is %s, over the max of %s, after waiting %ds — refusing this heavy job (exit 75).\n",
          $load, $max_load, int(time - $start);
        my @h = map { $_->[1] } holders();
        print STDERR "                 heavy-run slots held now:\n" if @h;
        print STDERR "                   $_\n" for @h;
        print STDERR "                 Try again later, or run it anyway with DORKOS_HEAVY_LOCK=0.\n";
        print STDOUT "overloaded ", int(time - $start), " ", int($load), "\n";
        close STDOUT;
        exit 0;
      }
      if (time - $last_said >= 60) {
        printf STDERR "[heavy-run-lock] waiting for load: it is %s, over the max of %s — up to %ds more.\n",
          $load, $max_load, int($l);
        $last_said = time;
      }
      sleep($load_poll > $l ? $l : $load_poll);
      $load = load_now();
    }
    $load_waited = int(time - $start);
    # The slot wait starts now: the load wait does not eat into its bound.
    $start = time;
    $deadline = $start + $wait;
  }
}

my ($fh, $k) = try_any();
unless ($fh) {
  say_waiting();
  # Line up behind the other waiters. The queue lock is held only while waiting,
  # so the head of the queue is the only one polling slots.
  my $queue;
  sysopen($queue, "queue", O_RDWR | O_CREAT | O_NOFOLLOW, 0600) or undef $queue;
  if ($queue && !ours($queue)) { close $queue; undef $queue }
  if ($queue) {
    my $ok = eval {
      local $SIG{ALRM} = sub { die "timeout\n" };
      my $l = left();
      die "timeout\n" if $l <= 0;
      alarm(int($l) + 1);
      flock($queue, LOCK_EX) or die "timeout\n";
      alarm 0;
      1;
    };
    alarm 0;
    unless ($ok) { close $queue; undef $queue }
  }
  my $last_said = time;
  while (left() > 0) {
    ($fh, $k) = try_any();
    last if $fh;
    if (time - $last_said >= 60) { say_waiting(); $last_said = time }
    sleep($poll);
  }
  close $queue if $queue;
}

unless ($fh) {
  printf STDERR "[heavy-run-lock] still no free slot after %ds — running anyway, uncapped. The machine is\n",
    int(time - $start);
  print STDERR "                 already saturated and this run adds to it. Recorded as lock_timeout.\n";
  done("timeout");
  exit 0;
}

# Say who holds it, then hold it for as long as the owner lives.
truncate($fh, 0);
syswrite($fh, sprintf("%d %d %s\n", $owner, int(time), $what));
my $release = sub { truncate($fh, 0); close $fh; exit 0 };
$SIG{TERM} = $SIG{HUP} = $release;
done("acquired");
if ($detach) {
  # Held for a process that is not our parent (--hold): leave the task that
  # started us. Its runner waits for EOF on the output we inherited, and its
  # Ctrl-C or hangup belongs to that task, not to this slot. The slot still goes
  # when the owner does, or on TERM.
  $SIG{HUP} = $SIG{INT} = "IGNORE";
  # STDOUT first: done() closed it, and fd 1 must not be reused by STDIN.
  open(STDOUT, ">", "/dev/null");
  open(STDIN, "<", "/dev/null");
  open(STDERR, ">", "/dev/null");
  POSIX::close($_) for grep { $_ != fileno($fh) } 3 .. 63;
  POSIX::setsid();
}
sleep(0.2) while kill(0, $owner);
$release->();
'

describe="$(printf '%s' "$*" | tr '\n' ' ' | cut -c1-160) (in $PWD)"
[ -n "${DORKOS_HEAVY_LABEL:-}" ] && describe="[${DORKOS_HEAVY_LABEL}] $describe"

# Process substitution keeps the wrapped command in the FOREGROUND of this
# shell: same stdin, same terminal, same exit code. fd 9 carries the sidecar's
# one answer and is closed before the command runs, so the command inherits
# nothing of the lock.
owner="${hold_pid:-$$}"
detach=0
[ -n "$hold_pid" ] && detach=1
exec 9< <(exec "$PERL" -e "$holder_src" -- "$lock_dir" "$SLOTS" "$WAIT_SECONDS" "$POLL_SECONDS" "$owner" "$describe" "$ancestors" "$detach" \
  "$check_load" "$MAX_LOAD" "$LOAD_WAIT_SECONDS" "$LOAD_POLL_SECONDS" "${DORKOS_HEAVY_LOADAVG_CMD:-}")
verdict=''
waited=0
extra=0
read -r verdict waited extra <&9
exec 9<&-

# For acquired and timeout, `extra` is the seconds waited for the load first;
# for overloaded, it is the load (whole part) the job was refused at.
case $verdict in
  acquired | timeout)
    [ "${extra:-0}" -gt 0 ] 2>/dev/null && ci_steward_note load_wait "$extra"
    if [ "$verdict" = timeout ]; then
      ci_steward_note lock_timeout "$waited"
    elif [ "${waited:-0}" -gt 0 ] 2>/dev/null; then
      ci_steward_note lock_wait "$waited"
    fi
    ;;
  overloaded)
    [ "${waited:-0}" -gt 0 ] 2>/dev/null && ci_steward_note load_wait "$waited"
    ci_steward_note load_refused "$extra"
    order_keep_place=1
    # EX_TEMPFAIL: nothing is wrong with the command; try again later.
    exit 75
    ;;
  nested | refused) ;;
  *)
    echo "[heavy-run-lock] the lock helper exited without an answer — running without the host-wide cap." >&2
    ;;
esac

# --hold ran nothing: the slot, if taken, is now held for its owner.
[ -n "$hold_pid" ] && exit 0

# Exported even after a timeout: a nested call must not queue a second time
# behind slots its own parent already gave up waiting for.
export DORKOS_HEAVY_SLOT_HELD=1
run_command "$@"
