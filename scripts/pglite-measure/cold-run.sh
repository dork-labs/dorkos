#!/usr/bin/env bash
# Cold runs for DOR-5402. OPERATOR ONLY: a person runs this from Terminal right after logging in to
# a freshly restarted Mac, with no agent running. It refuses inside an agent's shell (CLAUDECODE
# set). It runs outside `pnpm heavy` on purpose, once for each of the two restarts, on ops' terms
# (2026-11-28): the load gate starts Node (tsx) itself, and a cold first leg must pay to load Node.
# Any later rerun by an agent goes through `pnpm heavy`, and its first leg has Node cached.
#
# The operator's steps, each restart (ops, 2026-11-28):
#   1. Restart the Mac and log in. Open no terminal in a DorkOS folder, and do not open herdr or any
#      agent session: a shell started in a DorkOS checkout runs `nvm use 24`, which starts Node 24
#      and spoils the cold leg.
#   2. Open Terminal at the home folder. Do not `cd` anywhere. Run the script by its full path:
#        After restart A:  bash /Users/doriancollier/Keep/dork-os/dorkos-wt/dor-5402-pglite-measure/scripts/pglite-measure/cold-run.sh today
#        After restart B:  bash /Users/doriancollier/Keep/dork-os/dorkos-wt/dor-5402-pglite-measure/scripts/pglite-measure/cold-run.sh pglite-space
#      (A Terminal at home loads only nvm's default Node 22, a different file from the Node 24 the
#      bundle runs on, which cold-run.py reads from out/x/node-path.txt as text, never by starting it.)
#   3. Results go to /Volumes/ext-ssd-1/dork-os/evidence/2026-11-26-pglite-measure/cold/, or to
#      ~/.pglite-measure/cold-results/ when the external drive is not mounted.
#
# It needs only the built bundle and the seeded homes already on disk, and writes one results
# file. Nothing in this script or in cold-run.py starts Node before the timed shape does.
# It refuses to start when:
#   1. CLAUDECODE is set (an agent's shell);
#   2. any process named claude is alive (counted, never listed);
#   3. a heavy job holds either line of the load gate:
#      - /tmp/dorkos-load-gate-<uid>: any slot-*.json or ticket-*.json file;
#      - /tmp/dorkos-heavy-locks-<uid>: a slot whose flock is held, probed without blocking
#        (perl, as heavy-run-lock.sh does; the slot files always exist);
#   4. the one-minute load is above 16;
#   5. it is run from inside a folder that has an .nvmrc (or under one): run it from home.
# One process tree, a 15-minute limit, no raised heap; HOME and the XDG and PNPM variables are
# left alone (each server gets its throwaway home from cold-run.py, not from this shell).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
first="${1:-}"
if [[ "$first" != "today" && "$first" != "pglite-space" ]]; then
  echo "usage: cold-run.sh today|pglite-space" >&2
  exit 2
fi

refuse() {
  echo "cold-run: not starting: $1" >&2
  exit 3
}

# 1. Operator only.
[[ -z "${CLAUDECODE:-}" ]] || refuse "this is an agent's shell (CLAUDECODE is set). Only a person runs this."

# 2. No agent running. Count only; never print command lines.
# pgrep exits 1 when nothing matches, which is the case we want; keep pipefail from ending here.
claudes=$( (pgrep -x claude 2>/dev/null || true) | wc -l | tr -d ' ')
[[ "$claudes" == "0" ]] || refuse "$claudes process(es) named claude are running. Close every agent session first."

# 3. Neither line of the load gate is held.
uid=$(id -u)
app_line="/tmp/dorkos-load-gate-$uid"
if [[ -d "$app_line" ]]; then
  held=$(find "$app_line" -maxdepth 1 \( -name 'slot-*.json' -o -name 'ticket-*.json' \) | wc -l | tr -d ' ')
  [[ "$held" == "0" ]] || refuse "$held heavy job(s) hold or wait in the app's line ($app_line)."
fi
plain_lock="/tmp/dorkos-heavy-locks-$uid"
if [[ -d "$plain_lock" ]]; then
  busy=$(perl -MFcntl=:flock -e '
    my $n = 0;
    for my $f (glob("$ARGV[0]/slot-*")) {
      open(my $fh, "<", $f) or next;
      $n++ unless flock($fh, LOCK_SH | LOCK_NB);
      close $fh;
    }
    print $n;' "$plain_lock")
  [[ "$busy" == "0" ]] || refuse "$busy slot(s) of the heavy-job lock are held ($plain_lock)."
fi

# 5. Run from the home folder (architect, 2026-11-28). A folder with an .nvmrc, or any folder
#    under one, means this shell ran `nvm use` on the way in, which started Node.
dir="$PWD"
while :; do
  [[ -f "$dir/.nvmrc" ]] && refuse "this Terminal is inside $dir, which has an .nvmrc. Open a new Terminal at your home folder and run me by my full path, with no cd."
  [[ "$dir" == "/" ]] && break
  dir="$(dirname "$dir")"
done

# 4. A quiet Mac.
load=$(sysctl -n vm.loadavg | awk '{print $2}')
awk -v l="$load" 'BEGIN { exit (l > 16) ? 0 : 1 }' && refuse "the one-minute load is $load (over 16). Wait a few minutes and run it again."

# The line to read back.
boot=$(sysctl -n kern.boottime | sed -E 's/^\{ sec = ([0-9]+),.*/\1/')
since=$(( $(date +%s) - boot ))
nodes=$( (pgrep -x node 2>/dev/null || true) | wc -l | tr -d ' ')
# Of those, the ones running the pinned Node 24 binary: the program path only, never a command line.
pinned_bin="$(sed -n 1p "$here/out/x/node-path.txt" 2>/dev/null || true)"
pinned=0
for pid in $(pgrep -x node 2>/dev/null || true); do
  [[ -n "$pinned_bin" && "$(ps -o comm= -p "$pid" 2>/dev/null)" == "$pinned_bin" ]] && pinned=$((pinned + 1))
done
echo "cold-run: ${since} s since boot; load ${load}; processes named claude: ${claudes}; named node: ${nodes}, of them the pinned Node 24: ${pinned}"

out="/Volumes/ext-ssd-1/dork-os/evidence/2026-11-26-pglite-measure/cold"
[[ -d /Volumes/ext-ssd-1/dork-os ]] || out="$HOME/.pglite-measure/cold-results"
export COLD_RUN_CWD="$PWD" COLD_RUN_NODE_COUNT="$nodes" COLD_RUN_PINNED_NODE_COUNT="$pinned" COLD_RUN_SINCE_BOOT="$since"
exec /usr/bin/python3 "$here/cold-run.py" "$first" "$out"
