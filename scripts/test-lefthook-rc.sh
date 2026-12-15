#!/usr/bin/env bash
# Fixture suite for scripts/lefthook-rc.sh, the file every git hook sources so it
# finds node and pnpm when the shell that ran git has neither on PATH.
#
#   bash scripts/test-lefthook-rc.sh
#   SCRIPT=/path/to/candidate.sh bash scripts/test-lefthook-rc.sh
#
# Hermetic: each case sources the file in a fresh `sh` whose PATH holds only a
# folder of links to the few system tools the file uses, whose HOME is a temp
# folder, and whose "system" folders are fake ones (DORKOS_RC_TEST_SYSTEM_DIRS), so
# this computer's own nvm, Homebrew or pnpm can never satisfy a case. The fake
# node and pnpm are two-line scripts; nothing here runs the real ones.

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
script=${SCRIPT:-$repo_root/scripts/lefthook-rc.sh}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

failures=0
pass() { printf 'ok   %s\n' "$1"; }
fail() {
  printf 'FAIL %s\n     %s\n' "$1" "$2"
  failures=$((failures + 1))
}

# The only tools on PATH: what the rc file and the probe below call.
sysbin=$tmp/sysbin
mkdir -p "$sysbin"
for tool in sh ls grep sort tail tr cut dirname printf cat; do
  found=$(command -v "$tool")
  [ -n "$found" ] && [ "${found#/}" != "$found" ] && ln -s "$found" "$sysbin/$tool"
done

fake_tool() {
  mkdir -p "$1"
  printf '#!/bin/sh\necho %s\n' "$1/$2" >"$1/$2"
  chmod +x "$1/$2"
}

# Sources the rc file from folder $1 with HOME $2 and the extra env in the rest, then
# prints where node and pnpm resolve (or "none") and the final PATH.
probe() {
  local dir=$1 home=$2
  shift 2
  (
    cd "$dir" &&
      env -i PATH="$sysbin" HOME="$home" DORKOS_RC_TEST_SYSTEM_DIRS="$tmp/system-none" "$@" \
        "$sysbin/sh" -c '. "$1"; for t in node pnpm; do command -v "$t" || echo none; done; echo "$PATH"' \
        probe "$script"
  )
}

# 1. Nothing on PATH: nvm's newest install of the .nvmrc major wins, and pnpm comes
#    from that same folder (a corepack shim).
home1=$tmp/home1
fake_tool "$home1/.nvm/versions/node/v24.9.1/bin" node
fake_tool "$home1/.nvm/versions/node/v24.19.0/bin" node
fake_tool "$home1/.nvm/versions/node/v24.19.0/bin" pnpm
fake_tool "$home1/.nvm/versions/node/v22.23.3/bin" node
repo1=$tmp/repo1
mkdir -p "$repo1"
printf '24\n' >"$repo1/.nvmrc"
out=$(probe "$repo1" "$home1")
want_node=$home1/.nvm/versions/node/v24.19.0/bin/node
want_pnpm=$home1/.nvm/versions/node/v24.19.0/bin/pnpm
if [ "$(printf '%s\n' "$out" | sed -n 1p)" = "$want_node" ] && [ "$(printf '%s\n' "$out" | sed -n 2p)" = "$want_pnpm" ]; then
  pass 'no node or pnpm: picks the newest nvm install of the .nvmrc major'
else
  fail 'no node or pnpm: picks the newest nvm install of the .nvmrc major' "got: $out"
fi

# 2. The .nvmrc major decides, not the newest version overall.
repo2=$tmp/repo2
mkdir -p "$repo2"
printf 'v22\n' >"$repo2/.nvmrc"
out=$(probe "$repo2" "$home1")
if [ "$(printf '%s\n' "$out" | sed -n 1p)" = "$home1/.nvm/versions/node/v22.23.3/bin/node" ]; then
  pass '.nvmrc says 22: uses v22, not the newer v24'
else
  fail '.nvmrc says 22: uses v22, not the newer v24' "got: $out"
fi

# 3. NVM_DIR wins over ~/.nvm, and pnpm missing beside node is found in PNPM_HOME.
nvm3=$tmp/nvm3
fake_tool "$nvm3/versions/node/v24.1.0/bin" node
fake_tool "$tmp/pnpm-home" pnpm
out=$(probe "$repo1" "$tmp/home-empty" NVM_DIR="$nvm3" PNPM_HOME="$tmp/pnpm-home")
if [ "$(printf '%s\n' "$out" | sed -n 1p)" = "$nvm3/versions/node/v24.1.0/bin/node" ] && [ "$(printf '%s\n' "$out" | sed -n 2p)" = "$tmp/pnpm-home/pnpm" ]; then
  pass 'NVM_DIR and PNPM_HOME are honoured'
else
  fail 'NVM_DIR and PNPM_HOME are honoured' "got: $out"
fi

# 4. A Homebrew-style system folder is the last resort for both.
fake_tool "$tmp/system-brew" node
fake_tool "$tmp/system-brew" pnpm
out=$(cd "$repo1" && env -i PATH="$sysbin" HOME="$tmp/home-empty" DORKOS_RC_TEST_SYSTEM_DIRS="$tmp/system-brew" \
  "$sysbin/sh" -c '. "$1"; command -v node; command -v pnpm' probe "$script")
if [ "$out" = "$tmp/system-brew/node
$tmp/system-brew/pnpm" ]; then
  pass 'falls back to the system folders'
else
  fail 'falls back to the system folders' "got: $out"
fi

# 5. Both already on PATH: PATH is left exactly as it was.
fake_tool "$tmp/already" node
fake_tool "$tmp/already" pnpm
before=$tmp/already:$sysbin
out=$(cd "$repo1" && env -i PATH="$before" HOME="$home1" DORKOS_RC_TEST_SYSTEM_DIRS="$tmp/system-brew" \
  "$sysbin/sh" -c '. "$1"; echo "$PATH"' probe "$script")
if [ "$out" = "$before" ]; then
  pass 'node and pnpm already on PATH: PATH unchanged'
else
  fail 'node and pnpm already on PATH: PATH unchanged' "got: $out"
fi

# 6. Found nowhere: PATH unchanged, and sourcing never fails a hook, even under set -e.
out=$(cd "$repo1" && env -i PATH="$sysbin" HOME="$tmp/home-empty" DORKOS_RC_TEST_SYSTEM_DIRS="$tmp/system-none" \
  "$sysbin/sh" -c 'set -e; . "$1"; echo "after:$PATH"' probe "$script")
if [ "$out" = "after:$sysbin" ]; then
  pass 'nothing found: PATH unchanged and the hook goes on'
else
  fail 'nothing found: PATH unchanged and the hook goes on' "got: $out"
fi

# 7. No helper names leak into the hook's shell.
out=$(cd "$repo1" && env -i PATH="$sysbin" HOME="$home1" DORKOS_RC_TEST_SYSTEM_DIRS="$tmp/system-none" \
  "$sysbin/sh" -c '. "$1"; command -v dorkos_rc_try || echo clean; echo "${dorkos_rc_major-unset}"' probe "$script")
if [ "$out" = "clean
unset" ]; then
  pass 'leaves no functions or variables behind'
else
  fail 'leaves no functions or variables behind' "got: $out"
fi

# 8. A found folder is appended: a tool the PATH already had keeps winning. Here pnpm is on
#    PATH and node is not; nvm's folder holds both, and pnpm must still resolve to the first.
fake_tool "$tmp/own-pnpm" pnpm
out=$(cd "$repo1" && env -i PATH="$tmp/own-pnpm:$sysbin" HOME="$home1" DORKOS_RC_TEST_SYSTEM_DIRS="$tmp/system-none" \
  "$sysbin/sh" -c '. "$1"; command -v node; command -v pnpm' probe "$script")
if [ "$out" = "$want_node
$tmp/own-pnpm/pnpm" ]; then
  pass 'appends: a pnpm already on PATH is not shadowed by the nvm folder'
else
  fail 'appends: a pnpm already on PATH is not shadowed by the nvm folder' "got: $out"
fi

# 9. lefthook.yml sources this file, resolved from the checkout the hook runs in.
if grep -qxF "rc: '\"\$(git rev-parse --show-toplevel)/scripts/lefthook-rc.sh\"'" "$repo_root/lefthook.yml"; then
  pass 'lefthook.yml rc points at scripts/lefthook-rc.sh'
else
  fail 'lefthook.yml rc points at scripts/lefthook-rc.sh' 'no matching rc: line'
fi

if [ "$failures" -gt 0 ]; then
  printf '\n%d case(s) failed\n' "$failures"
  exit 1
fi
printf '\nall cases passed\n'
