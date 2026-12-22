#!/usr/bin/env bash
# QA's release rows as a CI job (DOR-5740). The release-qa workflow calls this twice:
#
#   run.sh prepare --new <P's packed tgz> --old <last published tgz> [--older <tgz>] --work <dir>
#       Installs each build into <dir>/{new,old,older} and bundles the seed. `older` is the backup
#       row's baseline: the newest release before `old` with fewer migrations (pick-older.mjs finds
#       it when it isn't given). Needs the network
#       (dependencies come from the public registry, at least a day old, as every packaged
#       install in CI takes them: DOR-5609).
#
#   run.sh rows --work <dir> --out <dir> --version X.Y.Z --p <full sha>
#       Runs every row with the network cut to loopback. On Linux it first moves itself into a
#       network namespace of its own that holds only `lo` (sudo unshare), then drops back to the
#       calling user. A machine that already has no network (a container run with
#       --network none) sets RELEASE_QA_SEALED=1. Either way the `seal` row proves it, and
#       nothing passes without it. Exits 0 only when every row passed; <out>/go.txt then holds
#       QA's GO line for this exact version and P.
#
# Nothing here reads a secret, a real home, or a live account (rows/rows.py says what each row does).
set -euo pipefail

# A test run never sends analytics, wherever it is started (DOR-5726).
export DO_NOT_TRACK=1

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
cmd="${1:-}"
shift || true

usage() {
  echo "usage: run.sh prepare --new <tgz> --old <tgz> [--older <tgz>] --work <dir>" >&2
  echo "       run.sh rows --work <dir> --out <dir> --version X.Y.Z --p <full sha> [rows.py options]" >&2
  exit 2
}

case "$cmd" in
  prepare)
    new="" old="" older="" work=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --new) new="$2"; shift 2 ;;
        --old) old="$2"; shift 2 ;;
        --older) older="$2"; shift 2 ;;
        --work) work="$2"; shift 2 ;;
        *) usage ;;
      esac
    done
    [ -n "$new" ] && [ -n "$old" ] && [ -n "$work" ] || usage
    mkdir -p "$work"
    # The backup row's baseline: the newest earlier release with fewer migrations, unless named.
    if [ -z "$older" ]; then
      older="$(node "$here/pick-older.mjs" "$old" "$work/older-pick")"
      [ -n "$older" ] || echo "prepare: no earlier release with fewer migrations; timing-backup will say so if the range migrates" >&2
    fi
    before="$(node -e 'process.stdout.write(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())')"
    for pair in "new:$new" "old:$old" ${older:+"older:$older"}; do
      label="${pair%%:*}" tgz="${pair#*:}"
      [ -f "$tgz" ] || { echo "prepare: $label tarball not found: $tgz" >&2; exit 2; }
      mkdir -p "$work/$label"
      npm install --prefix "$work/$label" --before="$before" --no-audit --no-fund --loglevel=error "$(cd "$(dirname "$tgz")" && pwd)/$(basename "$tgz")"
      echo "prepare: $label = dorkos $(node -p "require('$work/$label/node_modules/dorkos/package.json').version")"
    done
    node "$root/scripts/release-qa/seed/bundle.mjs" "$work/seed.mjs"
    ;;

  rows)
    if [ -z "${RELEASE_QA_SEALED:-}" ] && [ "$(uname -s)" = Linux ]; then
      # A namespace with only loopback in it, then back to this user for every row.
      exec sudo unshare --net -- env PATH="$PATH" HOME="$HOME" RELEASE_QA_SEALED=1 \
        bash -c 'ip link set lo up && exec setpriv --reuid="$0" --regid="$1" --init-groups env HOME="$HOME" PATH="$PATH" RELEASE_QA_SEALED=1 DO_NOT_TRACK=1 bash "$2" rows "${@:3}"' \
        "$(id -u)" "$(id -g)" "$here/run.sh" "$@"
    fi
    exec python3 -I "$here/rows/rows.py" "$@"
    ;;

  *) usage ;;
esac
