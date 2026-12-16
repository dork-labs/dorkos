#!/usr/bin/env bash
# scripts-suite-lane: harness (needs node_modules; see scripts/run-scripts-suites.sh)
# Fixture suite for the app's line in scripts/heavy-run-lock.sh (DOR-4209 PR5a):
# a --job waits its turn in the same first-come line as agents' heavy shell
# jobs, through scripts/load-gate/turn.ts and the server's own TicketQueue.
#
#   bash scripts/test-load-gate-turn.sh
#
# What it proves, each case able to go red:
#
#   * ONE LINE. A repo job waits behind a job the app's queue holds (a ticket
#     written by TicketQueue itself, standing in for the server), and an app job
#     waits behind a repo job, first come first served.
#   * IT NAMES THE PROGRAM ONLY. The waiting ticket says `sleep`, not its
#     arguments or an environment assignment in front of it.
#   * IT NEVER WEDGES. A repo run nested inside a job the app already let run
#     (an agent's gated `pnpm build`) goes straight through instead of waiting
#     on its own parent's slot. And the app's line is taken BEFORE the repo's own
#     slot: with the repo lock's one slot wanted by an outside run that is
#     waiting for the app, the agent's nested run still gets it at once (on the
#     old order the outside run held it while it waited, and the nested run
#     queued behind it until its bound ran out).
#   * IT NEVER FAILS CLOSED. A folder that is a symlink or a file, no tsx, a
#     helper that dies before starting the command, and one that hangs on its
#     start all still run it. A helper killed by a signal runs nothing.
#   * A SIGNAL DURING THE WAIT RUNS NOTHING: the helper says `stopped`, leaves
#     the line and exits 128 + 15, and the wrapper starts nothing.
#   * IT GIVES THE SLOT BACK when the command ends: success, failure (exit code
#     kept) and a signal.
#   * A LONG HOLD IS SEEN: the holder is told at 45 min (overridable), alert
#     only, and a waiter's notice names the longest hold (Nov 30, a hung test).
#   * AN IDLE HOLDER GIVES ITS SLOT BACK and keeps running; and with memory to
#     spare a second job starts beside a settled one (both rules overridable).
#   * IT READS THE APP'S SETTINGS. `enabled: false` and `slots: 2` in the
#     config's `runtimes.loadGate` change what a repo job does; the commit gate
#     and DORKOS_LOAD_GATE_LINE=0 (recorded as `line_off`) never join the line.
#
# Needs `pnpm install` (tsx, zod): the line is the server's own code. Every case
# gets its own queue folder, lock folder and DORK_HOME, so the real line on this
# machine is never touched, and the load is fixed at 0 so this host's load never
# decides a case.

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
LOCK="$repo_root/scripts/heavy-run-lock.sh"
TSX_BIN="$repo_root/node_modules/.bin/tsx"

unset CI DORKOS_HEAVY_SLOT_HELD DORKOS_HEAVY_LOCK DORKOS_HEAVY_WAIT_SECONDS DORKOS_HEAVY_SLOTS \
  DORKOS_IGNORE_LOAD DORKOS_LOAD_GATE_LINE DORKOS_LOAD_GATE_TSX DORKOS_LOAD_GATE_SLOTS \
  DORKOS_LOAD_GATE_MAX_LOAD DORKOS_LOAD_GATE_HARD_CAP_MINUTES DORKOS_LOAD_GATE_START_SECONDS \
  DORKOS_LOAD_GATE_IN_TURN DORKOS_LOAD_GATE_TURN_FILE CI_STEWARD_TIMINGS_FILE CI_STEWARD_RUN_ID \
  DORKOS_LOAD_GATE_CALLER_NODE_PATH DORKOS_LOAD_GATE_CALLER_NODE_PATH_SET \
  DORKOS_LOAD_GATE_HOLD_ALERT_MINUTES DORKOS_LOAD_GATE_HOLD_ALERT_EVERY_MINUTES \
  DORKOS_LOAD_GATE_IDLE_MINUTES
export DORKOS_HEAVY_LOADAVG_CMD='echo 0.00'
# No memory to spare unless a case says so, so this host's memory never decides a case.
export DORKOS_LOAD_GATE_MEMORY='0 4 0'
export DORKOS_LOAD_GATE_LOAD=0
export DORKOS_LOAD_GATE_POLL_MS=200

if [ ! -x "$TSX_BIN" ]; then
  echo "FAIL this suite needs tsx at $TSX_BIN — run pnpm install first"
  exit 1
fi

work=$(mktemp -d)
# Only ever the pids this suite itself forked, by the pid (Hard Rule 7).
own_pids=()
cleanup() {
  for p in ${own_pids[@]+"${own_pids[@]}"}; do kill -KILL "$p" 2>/dev/null; done
  rm -rf "$work"
}
trap cleanup EXIT

pass=0
fail=0
ok() {
  pass=$((pass + 1))
  printf 'ok   %s\n' "$1"
}
not_ok() {
  fail=$((fail + 1))
  printf 'FAIL %s\n' "$1"
}
check_eq() {
  if [ "$2" = "$3" ]; then ok "$1"; else not_ok "$1 — wanted $2, got $3"; fi
}
check_contains() {
  if grep <<<"$3" -qF -- "$2"; then ok "$1"; else not_ok "$1 — '$2' not in: $3"; fi
}
check_lacks() {
  if grep <<<"$3" -qF -- "$2"; then not_ok "$1 — '$2' found in: $3"; else ok "$1"; fi
}

# A fresh world for one case: its own queue folder, lock folder and DORK_HOME.
fresh() {
  case_dir=$(mktemp -d "$work/case.XXXXXX")
  export DORKOS_LOAD_GATE_DIR="$case_dir/line"
  export DORKOS_HEAVY_LOCK_DIR="$case_dir/locks"
  export DORK_HOME="$case_dir/home"
  mkdir -p "$DORK_HOME"
  order="$case_dir/order"
  : >"$order"
}

# True once the queue folder holds a running job.
await_slot() {
  for _ in $(seq 1 300); do
    ls "$DORKOS_LOAD_GATE_DIR"/slot-*.json >/dev/null 2>&1 && return 0
    sleep 0.1
  done
  return 1
}
await_ticket() {
  for _ in $(seq 1 300); do
    ls "$DORKOS_LOAD_GATE_DIR"/ticket-*.json >/dev/null 2>&1 && return 0
    sleep 0.1
  done
  return 1
}
await_file() {
  for _ in $(seq 1 300); do
    [ -s "$1" ] && return 0
    sleep 0.1
  done
  return 1
}
# Running jobs and waiting tickets left in the folder: none once everything ended.
leftovers() { find "$DORKOS_LOAD_GATE_DIR" -maxdepth 1 \( -name 'slot-*' -o -name 'ticket-*' -o -name 'through-*' \) 2>/dev/null | wc -l | tr -d ' '; }

# The app's side: a job queued through TicketQueue itself, as the server's gate
# queues an agent's command. It waits its turn, notes when it starts and ends in
# $order, and either sleeps or runs a command as its own child while it holds
# the slot. Written outside the repo, importing the queue by path.
cat >"$work/app-job.mts" <<'TS'
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const [repo, order, ready, mode, ...rest] = process.argv.slice(2) as [string, string, string, string, ...string[]];
const queueModule = `${repo}/apps/server/src/services/core/load-gate/ticket-queue.ts`;
const { TicketQueue } = await import(pathToFileURL(queueModule).href);
const queue = new TicketQueue({ dir: process.env.DORKOS_LOAD_GATE_DIR });
const ticket = queue.enqueue({ job: 'pnpm' });
fs.writeFileSync(ready, 'queued');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
for (;;) {
  queue.beat(ticket);
  if (queue.tryAcquire(ticket, { slots: 1, load: 0, maxLoad: 16 }) === 'slot') break;
  await sleep(100);
}
fs.appendFileSync(order, 'app-start\n');
if (mode === 'run') {
  const child = spawn(rest[0]!, rest.slice(1), { stdio: 'inherit' });
  await new Promise((resolve) => child.on('exit', resolve));
} else {
  await sleep(Number(rest[0]) * 1000);
}
fs.appendFileSync(order, 'app-end\n');
queue.release(ticket);
TS

start_app_job() {
  app_ready="$case_dir/app-ready"
  "$TSX_BIN" "$work/app-job.mts" "$repo_root" "$order" "$app_ready" "$@" >"$case_dir/app-out" 2>&1 &
  app_pid=$!
  own_pids+=("$app_pid")
}

echo "== one line: a repo job waits behind the app's job =="

fresh
export DORKOS_LOAD_GATE_SLOTS=1
start_app_job sleep 3
await_slot || not_ok "the app's job never took its slot, so the next case proves nothing"
out=$(bash "$LOCK" --job bash -c "echo repo-start >>'$order'; echo repo-ran" 2>&1)
check_eq 'the repo job still exits 0' 0 "$?"
check_contains 'its output is forwarded' 'repo-ran' "$out"
check_contains 'it says it is waiting in the line' "waiting in this computer's line for heavy jobs" "$out"
wait "$app_pid" 2>/dev/null
check_eq 'the repo job started only after the app job ended' 'app-start app-end repo-start' "$(tr '\n' ' ' <"$order" | sed 's/ $//')"
check_eq 'nothing is left in the line' 0 "$(leftovers)"

echo ""
echo "== one line: the app's job waits behind a repo job =="

fresh
bash "$LOCK" --job bash -c "echo repo-start >>'$order'; sleep 3; echo repo-end >>'$order'" >/dev/null 2>&1 &
repo_pid=$!
own_pids+=("$repo_pid")
await_slot || not_ok "the repo job never took a slot in the line"
start_app_job sleep 0
wait "$app_pid" 2>/dev/null
wait "$repo_pid" 2>/dev/null
check_eq 'the app job started only after the repo job ended' 'repo-start repo-end app-start app-end' "$(tr '\n' ' ' <"$order" | sed 's/ $//')"
check_eq 'nothing is left in the line' 0 "$(leftovers)"

echo ""
echo "== a ticket names its program only =="

fresh
start_app_job sleep 3
await_slot || not_ok "the app's job never took its slot"
bash "$LOCK" --job env SECRET_PATH=/private/branch sleep 0 >/dev/null 2>&1 &
repo_pid=$!
own_pids+=("$repo_pid")
await_ticket || not_ok 'the repo job never queued a ticket'
ticket_text=$(cat "$DORKOS_LOAD_GATE_DIR"/ticket-*.json 2>/dev/null)
check_contains 'the waiting ticket is labelled by its program' '"job":"sleep"' "$ticket_text"
check_lacks 'and never by what was typed around it' 'SECRET_PATH' "$ticket_text"
wait "$app_pid" "$repo_pid" 2>/dev/null

echo ""
echo "== a repo run nested in a job the app let run goes straight through =="

fresh
# One minute, so a nested run that wrongly queues ends inside this suite too.
export DORKOS_LOAD_GATE_HARD_CAP_MINUTES=1
started=$(date +%s)
start_app_job run bash "$LOCK" --job bash -c 'echo nested-ran'
wait "$app_pid" 2>/dev/null
elapsed=$(($(date +%s) - started))
out=$(cat "$case_dir/app-out")
check_contains 'the nested run ran' 'nested-ran' "$out"
check_lacks 'without waiting on its own parent' 'waiting in' "$out"
if [ "$elapsed" -lt 30 ]; then ok "the nested run finished in ${elapsed}s"; else not_ok "the nested run waited ${elapsed}s for its own parent's slot"; fi
unset DORKOS_LOAD_GATE_HARD_CAP_MINUTES

echo ""
echo "== the app's line comes before the repo's own slot =="

# The stall the old order allowed. The app holds its one slot for an agent's
# command. An outside repo run joins: on the old order it took the repo lock's
# ONE slot first and then waited for the app's, so when the agent's command
# ran its nested `heavy-run-lock --job`, that nested run queued for the repo
# slot behind a run that was only waiting, until its bound ran out. On the new
# order the outside run waits in the app's line holding nothing, and the nested
# run takes the repo slot at once. The agent's command starts its nested run
# only once the outside run is in the app's line, so the race cannot hide it.
fresh
export DORKOS_HEAVY_SLOTS=1 DORKOS_HEAVY_WAIT_SECONDS=10
start_app_job run bash -c "
  for _ in \$(seq 1 300); do ls '$DORKOS_LOAD_GATE_DIR'/ticket-*.json >/dev/null 2>&1 && break; sleep 0.1; done
  sleep 1
  bash '$LOCK' --job bash -c 'echo nested-ran'"
await_slot || not_ok "the app's job never took its slot"
bash "$LOCK" --job bash -c "echo outside-ran >>'$order'" >"$case_dir/outside-out" 2>&1 &
outside_pid=$!
own_pids+=("$outside_pid")
wait "$app_pid" 2>/dev/null
out=$(cat "$case_dir/app-out")
check_contains "the agent's nested run ran" 'nested-ran' "$out"
check_lacks 'without queueing for the repo slot behind a run that only waits' 'heavy-run slots on this machine are busy' "$out"
check_lacks 'and without running uncapped after the bound' 'still no free slot' "$out"
wait "$outside_pid" 2>/dev/null
check_eq 'the outside run ran once the app job ended' 'app-start app-end outside-ran' "$(tr '\n' ' ' <"$order" | sed 's/ $//')"
unset DORKOS_HEAVY_SLOTS DORKOS_HEAVY_WAIT_SECONDS

echo ""
echo "== it never fails closed =="

fresh
mkdir -p "$case_dir/real"
ln -s "$case_dir/real" "$DORKOS_LOAD_GATE_DIR"
out=$(bash "$LOCK" --job bash -c 'echo ran-past-a-symlink; exit 5' 2>&1)
check_eq 'a symlinked queue folder still runs the job, exit code kept' 5 "$?"
check_contains 'its output is forwarded' 'ran-past-a-symlink' "$out"
check_contains 'and it says the line could not be used' 'could not be used' "$out"

fresh
mkdir -p "$(dirname "$DORKOS_LOAD_GATE_DIR")"
: >"$DORKOS_LOAD_GATE_DIR"
out=$(bash "$LOCK" --job bash -c 'echo ran-past-a-file' 2>&1)
check_eq 'a queue folder that is a file still runs the job' 0 "$?"
check_contains 'its output is forwarded' 'ran-past-a-file' "$out"

fresh
out=$(DORKOS_LOAD_GATE_TSX="$work/no-such-tsx" bash "$LOCK" --job bash -c 'echo ran-without-tsx' 2>&1)
check_eq 'no tsx still runs the job' 0 "$?"
check_contains 'its output is forwarded' 'ran-without-tsx' "$out"
check_contains 'and it says so' 'no tsx' "$out"

fresh
printf '#!/usr/bin/env bash\nexit 9\n' >"$work/dying-tsx"
chmod +x "$work/dying-tsx"
out=$(DORKOS_LOAD_GATE_TSX="$work/dying-tsx" bash "$LOCK" --job bash -c 'echo ran-after-the-helper-died' 2>&1)
check_eq 'a helper that dies before starting the command still runs it' 0 "$?"
check_contains 'once' 'ran-after-the-helper-died' "$out"
check_contains 'and it says the line did not start' 'did not start (exit 9)' "$out"

# Killed by a signal before it could write a word (a Ctrl-C during tsx's start):
# that is a stop, never a reason to run the build.
fresh
printf '#!/usr/bin/env bash\nexit 143\n' >"$work/stopped-tsx"
chmod +x "$work/stopped-tsx"
out=$(DORKOS_LOAD_GATE_TSX="$work/stopped-tsx" bash "$LOCK" --job bash -c 'echo must-not-run' 2>&1)
check_eq 'a helper ended by a signal before it said anything exits 128 + 15' 143 "$?"
check_lacks 'and the job never runs' 'must-not-run' "$out"

# A start that hangs is given up on, the helper (only it) is stopped, and the
# job runs on this lock alone.
fresh
printf '#!/usr/bin/env bash\nexec sleep 30\n' >"$work/hung-tsx"
chmod +x "$work/hung-tsx"
started=$(date +%s)
out=$(TMPDIR="$case_dir" DORKOS_LOAD_GATE_START_SECONDS=2 DORKOS_LOAD_GATE_TSX="$work/hung-tsx" \
  bash "$LOCK" --job bash -c 'echo ran-after-a-hung-start' 2>&1)
status=$?
elapsed=$(($(date +%s) - started))
check_eq 'a helper that hangs on its start still runs the job' 0 "$status"
check_contains 'its output is forwarded' 'ran-after-a-hung-start' "$out"
check_contains 'and it says the line did not start in time' 'did not start within 2s' "$out"
if [ "$elapsed" -lt 15 ]; then ok "the hung start was given up on in ${elapsed}s"; else not_ok "the hung start held the job for ${elapsed}s"; fi

echo ""
echo "== the slot comes back however the command ends =="

fresh
out=$(bash "$LOCK" --job bash -c 'echo passed' 2>&1)
check_eq 'a passing job exits 0' 0 "$?"
check_eq 'and leaves nothing in the line' 0 "$(leftovers)"
out=$(bash "$LOCK" --job bash -c 'exit 7' 2>&1)
check_eq 'a failing job keeps its exit code' 7 "$?"
check_eq 'and leaves nothing in the line' 0 "$(leftovers)"
pidf="$case_dir/job-pid"
bash "$LOCK" --job bash -c "echo \$\$ >'$pidf'; exec sleep 30" >/dev/null 2>&1 &
repo_pid=$!
own_pids+=("$repo_pid")
await_slot || not_ok 'the job never took a slot in the line'
await_file "$pidf" || not_ok 'the job never started'
# The job's own process, by the pid it wrote: nothing else on this machine.
kill -TERM "$(cat "$pidf")" 2>/dev/null
wait "$repo_pid" 2>/dev/null
check_eq 'a job ended by a signal exits 128 + 15' 143 "$?"
check_eq 'and leaves nothing in the line' 0 "$(leftovers)"

echo ""
echo "== a signal during the wait runs nothing =="

# The waiting helper's pid is the one its ticket records: this suite's own
# descendant, signalled by that pid and nothing else.
waiting_helper_pid() { sed -n 's/.*"pid":\([0-9][0-9]*\).*/\1/p' "$DORKOS_LOAD_GATE_DIR"/ticket-*.json 2>/dev/null | head -n 1; }
tickets() { find "$DORKOS_LOAD_GATE_DIR" -maxdepth 1 -name 'ticket-*' 2>/dev/null | wc -l | tr -d ' '; }

fresh
start_app_job sleep 8
await_slot || not_ok "the app's job never took its slot"
turn_file="$case_dir/turn"
: >"$turn_file"
DORKOS_LOAD_GATE_TURN_FILE="$turn_file" "$TSX_BIN" "$repo_root/scripts/load-gate/turn.ts" -- \
  bash -c "echo ran >'$case_dir/ran-direct'" >/dev/null 2>&1 &
helper_pid=$!
own_pids+=("$helper_pid")
await_ticket || not_ok 'the helper never queued'
kill -TERM "$(waiting_helper_pid)" 2>/dev/null
wait "$helper_pid" 2>/dev/null
check_eq 'the helper stopped in the wait exits 128 + 15' 143 "$?"
check_eq 'and tells the wrapper it stopped' 'stopped' "$(cat "$turn_file")"
check_eq 'and never starts the command' no "$([ -e "$case_dir/ran-direct" ] && echo yes || echo no)"
check_eq 'and leaves the line' 0 "$(tickets)"

bash "$LOCK" --job bash -c "echo ran >'$case_dir/ran-wrapped'" >/dev/null 2>&1 &
repo_pid=$!
own_pids+=("$repo_pid")
await_ticket || not_ok 'the wrapped job never queued'
kill -TERM "$(waiting_helper_pid)" 2>/dev/null
wait "$repo_pid" 2>/dev/null
check_eq 'through the wrapper, a job stopped in the wait exits 128 + 15' 143 "$?"
check_eq 'and the wrapper never starts it' no "$([ -e "$case_dir/ran-wrapped" ] && echo yes || echo no)"
check_eq 'and it leaves the line' 0 "$(tickets)"
wait "$app_pid" 2>/dev/null

echo ""
echo "== it reads the app's settings, and only a --job joins =="

fresh
unset DORKOS_LOAD_GATE_SLOTS
printf '{"runtimes":{"loadGate":{"slots":2}}}\n' >"$DORK_HOME/config.json"
start_app_job sleep 3
await_slot || not_ok "the app's job never took its slot"
# The job counts the running jobs from inside its turn: two, the app's and its own.
out=$(bash "$LOCK" --job bash -c 'ls "$DORKOS_LOAD_GATE_DIR"/slot-*.json | wc -l | tr -d " "' 2>&1)
check_eq 'slots: 2 in the config runs a second job beside the app job, in its own slot' 2 "$out"
check_lacks 'without waiting' 'waiting in' "$out"
check_lacks 'and in the line, not past it' 'could not be used' "$out"
wait "$app_pid" 2>/dev/null

fresh
printf '{"runtimes":{"loadGate":{"enabled":false}}}\n' >"$DORK_HOME/config.json"
start_app_job sleep 3
await_slot || not_ok "the app's job never took its slot"
out=$(bash "$LOCK" --job bash -c 'echo gate-off' 2>&1)
check_lacks 'enabled: false in the config means a job does not wait' 'waiting in' "$out"
check_lacks 'because the gate is off, not because the line failed' 'could not be used' "$out"
check_contains 'and it ran' 'gate-off' "$out"
check_eq 'nothing of the job is in the line' 0 "$(find "$DORKOS_LOAD_GATE_DIR" -maxdepth 1 -name 'ticket-*' | wc -l | tr -d ' ')"
wait "$app_pid" 2>/dev/null

fresh
export DORKOS_LOAD_GATE_SLOTS=1
start_app_job sleep 3
await_slot || not_ok "the app's job never took its slot"
out=$(bash "$LOCK" bash -c 'echo commit-gate' 2>&1)
check_lacks 'the commit gate (no --job) never joins the line' 'waiting in' "$out"
notes="$case_dir/notes.jsonl"
: >"$notes"
out=$(CI_STEWARD_TIMINGS_FILE="$notes" CI_STEWARD_RUN_ID=fixture DORKOS_LOAD_GATE_LINE=0 \
  bash "$LOCK" --job bash -c 'echo line-off' 2>&1)
check_lacks 'DORKOS_LOAD_GATE_LINE=0 keeps a job out of the line' 'waiting in' "$out"
check_contains 'and it ran' 'line-off' "$out"
check_contains 'and the opt-out is recorded as line_off' '"o":"line_off"' "$(cat "$notes")"
wait "$app_pid" 2>/dev/null

echo ""
echo "== a holder is told when it keeps its slot too long (alert only) =="

fresh
export DORKOS_LOAD_GATE_HOLD_ALERT_MINUTES=0.02 DORKOS_LOAD_GATE_HOLD_ALERT_EVERY_MINUTES=10
out=$(bash "$LOCK" --job bash -c 'sleep 3; echo held-ran' 2>&1)
check_eq 'the long holder still exits 0' 0 "$?"
check_contains 'it ran to the end: the alert stops nothing' 'held-ran' "$out"
check_contains 'the holder is told it has held its slot' 'job has held a heavy-job slot for' "$out"
check_contains 'and what to do if it is stuck' 'If it is stuck rather than working, stop it' "$out"
check_eq 'told once, then not again until the repeat' 1 "$(grep -c 'has held a heavy-job slot' <<<"$out")"
check_eq 'nothing is left in the line' 0 "$(leftovers)"
unset DORKOS_LOAD_GATE_HOLD_ALERT_MINUTES DORKOS_LOAD_GATE_HOLD_ALERT_EVERY_MINUTES

fresh
out=$(bash "$LOCK" --job bash -c 'echo quick-ran' 2>&1)
check_lacks 'a short hold is never alerted' 'has held a heavy-job slot' "$out"

echo ""
echo "== a waiter sees how long the slot has been held =="

fresh
export DORKOS_LOAD_GATE_SLOTS=1
start_app_job sleep 4
await_slot || not_ok "the app's job never took its slot"
# Its marker says it took the slot 125 minutes ago (the file stays fresh, so it still counts as running).
slot_file=$(find "$DORKOS_LOAD_GATE_DIR" -maxdepth 1 -name 'slot-*.json' | head -n 1)
back=$(($(date +%s) * 1000 - 125 * 60000))
node -e 'const fs=require("fs");const [f,t]=process.argv.slice(1);const m=JSON.parse(fs.readFileSync(f,"utf8"));m.acquiredAt=Number(t);fs.writeFileSync(f,JSON.stringify(m));' "$slot_file" "$back"
out=$(bash "$LOCK" --job bash -c 'echo after-ran' 2>&1)
check_contains 'the waiting notice names the longest hold' 'the longest held 125 min' "$out"
check_contains 'and the waiter still runs once the slot is free' 'after-ran' "$out"
wait "$app_pid" 2>/dev/null
unset DORKOS_LOAD_GATE_SLOTS

echo ""
echo "== an idle holder gives its slot back; memory to spare starts one more =="

fresh
export DORKOS_LOAD_GATE_SLOTS=1
# The busy spell is timed, not counted: `ps` reports CPU in whole seconds on
# Linux, so a fixed loop a fast runner finishes in under one never registers.
DORKOS_LOAD_GATE_IDLE_MINUTES=0.05 bash "$LOCK" --job bash -c "sleep 6; end=\$((SECONDS + 3)); while [ \$SECONDS -lt \$end ]; do :; done; sleep 1; echo repo-end >>'$order'" >"$case_dir/idle-out" 2>&1 &
repo_pid=$!
own_pids+=("$repo_pid")
await_slot || not_ok 'the idle job never took a slot'
start_app_job sleep 0
wait "$app_pid" "$repo_pid" 2>/dev/null
check_eq 'the app job ran while the idle job still ran, which ended on its own' 'app-start app-end repo-end' "$(tr '\n' ' ' <"$order" | sed 's/ $//')"
check_contains 'the idle job was told why' 'used next to no CPU' "$(cat "$case_dir/idle-out")"
check_contains 'and told when it got busy again, outside the line' 'is busy again' "$(cat "$case_dir/idle-out")"

fresh
start_app_job sleep 4
await_slot || not_ok "the app's job never took its slot"
# It took its slot two minutes ago, long enough to have settled.
slot_file=$(find "$DORKOS_LOAD_GATE_DIR" -maxdepth 1 -name 'slot-*.json' | head -n 1)
node -e 'const fs=require("fs");const f=process.argv[1];const m=JSON.parse(fs.readFileSync(f,"utf8"));m.acquiredAt-=120000;fs.writeFileSync(f,JSON.stringify(m));' "$slot_file"
out=$(DORKOS_LOAD_GATE_MEMORY='60 1 200' bash "$LOCK" --job bash -c 'ls "$DORKOS_LOAD_GATE_DIR"/slot-*.json | wc -l | tr -d " "' 2>"$case_dir/room-err")
check_eq 'free memory starts a second job past slots: 1, in its own slot' 2 "$out"
check_contains 'and says memory let it in, so it can be counted' 'memory had room' "$(cat "$case_dir/room-err")"
wait "$app_pid" 2>/dev/null
unset DORKOS_LOAD_GATE_SLOTS

echo ""
echo "== the command gets its caller's NODE_PATH, not pnpm's tsx shim's (DOR-5530) =="

# The helper runs through node_modules/.bin/tsx, which exports NODE_PATH; the
# command must see exactly what its caller had, unset included.
fresh
# shellcheck disable=SC2016 # ${NODE_PATH-...} expands in the gated command, not here
out=$(env -u NODE_PATH bash "$LOCK" --job bash -c 'echo "node-path=${NODE_PATH-<unset>}"' 2>&1)
check_eq 'a job with no NODE_PATH still exits 0' 0 "$?"
check_contains 'a caller with no NODE_PATH gives the command none' 'node-path=<unset>' "$out"
check_eq 'nothing is left in the line' 0 "$(leftovers)"

fresh
# shellcheck disable=SC2016 # ${NODE_PATH-...} expands in the gated command, not here
out=$(NODE_PATH=/caller/own/path bash "$LOCK" --job bash -c 'echo "node-path=${NODE_PATH-<unset>}"' 2>&1)
check_eq 'a job with a NODE_PATH still exits 0' 0 "$?"
check_contains "a caller's NODE_PATH reaches the command unchanged" 'node-path=/caller/own/path' "$out"
check_lacks 'the carrier variables never reach the command' 'DORKOS_LOAD_GATE_CALLER' \
  "$(NODE_PATH=/x bash "$LOCK" --job env 2>&1)"

echo ""
printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
