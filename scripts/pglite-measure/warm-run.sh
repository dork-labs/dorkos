#!/usr/bin/env bash
# The warm measurement for DOR-5402: 5 rounds of today, pglite-only and pglite-space (start, memory,
# write speed), then gate 2 (permission reads). The operator can start it from Terminal, and so can
# the builder; either way it holds the load gate's slot (--label pglite-measure) and shows in the
# line. Ops' limits (2026-11-28): 180 minutes in all, pauses included; a pause over 20 minutes
# gives up; on either, the slot is released and the results say which runs are missing. Running
# the same command again does only the missing runs. No raised heap; HOME and the XDG and PNPM
# variables are left alone (each server gets its throwaway home from shapes.ts).
#
#   cd <this worktree> && bash scripts/pglite-measure/warm-run.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
out="/Volumes/ext-ssd-1/dork-os/evidence/2026-11-26-pglite-measure"
[[ -d /Volumes/ext-ssd-1/dork-os ]] || out="$HOME/.pglite-measure/results"
mkdir -p "$out" "$HOME/.pglite-measure/warm"
cd "$root"
# Only the Node the bundle was built for (ops, 2026-11-28): put it first on PATH, so tsx and every
# server it starts run that binary whatever this Terminal's default is.
node_file="$here/out/x/node-path.txt"
[[ -f "$node_file" ]] || { echo "warm-run: not starting: $node_file is missing; build the bundle first." >&2; exit 3; }
node_bin="$(sed -n 1p "$node_file")"
[[ -x "$node_bin" ]] || { echo "warm-run: not starting: the pinned Node $node_bin is not there." >&2; exit 3; }
export PATH="$(dirname "$node_bin"):$PATH"
echo "warm-run: Node $(sed -n 2p "$node_file") at $node_bin"
exec bash scripts/heavy-run-lock.sh --label pglite-measure bash -c '
  set -e
  node_modules/.bin/tsx scripts/pglite-measure/run-measures.ts "$1/warm" "$2/warm-results.jsonl"
  node_modules/.bin/tsx scripts/pglite-measure/gate2-run.ts "$1/gate2" "$2/gate2-results.json"
' warm-run "$HOME/.pglite-measure" "$out"
