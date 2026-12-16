# shellcheck shell=bash
# repo_root and the DISK_* numbers are set by heavy-run-lock.sh.
# shellcheck disable=SC2154
# The disk floor for heavy jobs. Sourced by scripts/heavy-run-lock.sh; not run
# on its own.
#
# WHY THIS EXISTS. contributing/ci.md has said "the disk floor is 25 GB free"
# since October, and nothing enforced it for the first heavy job: only a second
# job beside it checked the disk (DOR-5073). On 2026-12-10 the Mac went from
# 26 GB to 2.2 GB free in about an hour, during a release, with dork.db open.
# The grower was hidden: a 9.3 GB image export in /private/tmp and about 28 GB
# of build cache inside a Docker volume, which `docker builder prune` never
# sees. Nobody had a list of what grew, so the first hour went on looking.
#
# So a heavy job (a --job, --tests or --label run; never the commit gate)
# reads the free disk before it joins any line:
#
#   * Under local.heavy_disk_floor_gb (25) it REFUSES with exit 75, prints the
#     top growers, and runs nothing. A refused labelled run keeps its place.
#   * Under local.heavy_disk_alert_gb (30) it runs, after printing the same
#     list, and records a `disk_low` note.
#   * A reading it cannot get lets the job through, the way an unreadable load
#     does: this wraps gates, and a gate that refuses on a broken reader gets
#     skipped.
#
# THE GROWERS are the places that filled this Mac before: this repo's
# worktrees, the temp folder, the DorkOS data folder (each agent, the
# database, its backups), Codex worktrees, app caches, the pnpm store and
# Docker's disk image. One `du -skx` over them, bounded by
# DORKOS_HEAVY_DISK_DU_SECONDS (45). The reading is kept in the lock folder
# (`disk-sizes.tsv`) and reused for 30 minutes, so a busy hour pays for one
# walk. The top five are ranked by growth since the reading before; a path
# with no earlier reading counts all of its size as growth. Each line names an
# owner from the path: a worktree's branch, an agent's name, the release lane
# for a release clone, or the folder's Unix owner.
#
# DORKOS_HEAVY_DISK_CMD (prints free GB), DORKOS_HEAVY_GROWERS_CMD (prints the
# grower lines) and DORKOS_HEAVY_DISK_ROOTS (a colon-separated list measured in
# place of the usual places) are test hooks, read from the caller's
# environment only.

# Free disk on the volume that holds this checkout, in whole GB, or nothing.
disk_free_gb() {
  if [ -n "${DORKOS_HEAVY_DISK_CMD:-}" ]; then
    sh -c "$DORKOS_HEAVY_DISK_CMD" 2>/dev/null | awk 'NR == 1 && $1 ~ /^[0-9]+([.][0-9]+)?$/ { printf "%d\n", $1 }'
    return 0
  fi
  local target="$repo_root"
  # On macOS the checkout's free space is the Data volume's; `/` is the sealed
  # system snapshot and reports a different number.
  [ -d /System/Volumes/Data ] && target=/System/Volumes/Data
  # shellcheck disable=SC2016 # an awk program
  df -Pk "$target" 2>/dev/null | awk 'NR == 2 && $4 ~ /^[0-9]+$/ { printf "%d\n", $4 / 1048576 }'
}

# The places worth measuring, one per line, that exist.
disk_candidates() {
  local home="${HOME:-}" dork="${DORK_HOME:-${HOME:-}/.dork}" tmp=/tmp p
  if [ -n "${DORKOS_HEAVY_DISK_ROOTS:-}" ]; then
    printf '%s\n' "$DORKOS_HEAVY_DISK_ROOTS" | tr ':' '\n' | while IFS= read -r p; do
      [ -n "$p" ] && [ -e "$p" ] && printf '%s\n' "$p"
    done
    return 0
  fi
  [ -d /private/tmp ] && tmp=/private/tmp
  {
    git -C "$repo_root" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p'
    for p in "$tmp"/* "$dork"/agents/* "$dork"/backups "$dork"/dork.db "$dork"/dork.db-wal \
      "$home"/.codex/worktrees/* "$home"/Library/Caches/* "$home"/Library/pnpm/store \
      "$home"/Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw; do
      # Any user names files in the temp folder: a newline or tab in a name
      # would split it into two arguments, so such a name is skipped.
      case $p in *$'\n'* | *$'\t'*) continue ;; esac
      [ -e "$p" ] && [ ! -L "$p" ] && printf '%s\n' "$p"
    done
  } | awk '!seen[$0]++'
}

# Who a path belongs to, in a few words.
disk_owner() {
  local p=$1 dork="${DORK_HOME:-${HOME:-}/.dork}" branch
  case $p in
    */dorkos-rel-*) echo 'release lane (its clone)' ;;
    "$dork"/agents/*) echo "agent ${p##*/}" ;;
    "$dork"/backups) echo 'DorkOS server (database backups)' ;;
    "$dork"/dork.db*) echo 'DorkOS server (database)' ;;
    */.codex/*) echo 'Codex' ;;
    */Library/Caches/*) echo "app cache (${p##*/})" ;;
    */pnpm/store) echo 'pnpm store (the coordinator prunes it)' ;;
    */Docker.raw) echo 'Docker (see docker system df -v; volumes hide build cache)' ;;
    *)
      if branch=$(git -C "$p" symbolic-ref --short -q HEAD 2>/dev/null) && [ -n "$branch" ]; then
        echo "worktree, branch $branch"
      else
        # shellcheck disable=SC2012 # one known path; `stat` flags differ by platform
        echo "user $(ls -ld -- "$p" 2>/dev/null | awk '{ print $3 }')"
      fi
      ;;
  esac
}

# "<kb>\t<path>" for every candidate, bounded. perl's alarm survives exec, and
# `du` is exec'd directly (no xargs), so the bound ends `du` itself and nothing
# else (Hard Rule 7). `--` keeps a name starting with `-` from being an option.
disk_measure() {
  local secs="${DORKOS_HEAVY_DISK_DU_SECONDS:-45}" p
  local paths=()
  while IFS= read -r p; do paths+=("$p"); done < <(disk_candidates)
  [ "${#paths[@]}" -gt 0 ] || return 0
  "${PERL:-perl}" -e 'alarm shift; exec @ARGV' "$secs" du -skx -- "${paths[@]}" 2>/dev/null
}

# A path or owner fit to print: printable characters only, at most 120.
disk_clean() { printf '%s' "$1" | LC_ALL=C tr -cd '[:print:]' | cut -c 1-120; }

# The top five growers, one line each: "+<growth> GB (now <size> GB)  <path>  (<owner>)".
disk_growers() {
  if [ -n "${DORKOS_HEAVY_GROWERS_CMD:-}" ]; then
    sh -c "$DORKOS_HEAVY_GROWERS_CMD" 2>/dev/null | head -n 5
    return 0
  fi
  local dir=$1 now prev path line tmpf scratch=''
  # No lock folder of ours: measure into a throwaway one, keeping nothing.
  if [ -z "$dir" ]; then
    scratch=$(mktemp -d "${TMPDIR:-/tmp}/dorkos-heavy-disk.XXXXXX" 2>/dev/null) || return 0
    dir=$scratch
  fi
  now="$dir/disk-sizes.tsv"
  prev="$dir/disk-sizes.prev.tsv"
  # A reading under 30 minutes old is reused; an older one becomes the
  # baseline growth is measured from.
  # A link, or a file that is not ours, in place of a kept file is never read
  # or written through.
  { [ -L "$now" ] || { [ -e "$now" ] && [ ! -O "$now" ]; }; } && rm -f -- "$now"
  { [ -L "$prev" ] || { [ -e "$prev" ] && [ ! -O "$prev" ]; }; } && rm -f -- "$prev"
  if [ ! -s "$now" ] || [ -n "$(find "$now" -mmin +30 2>/dev/null)" ]; then
    [ -s "$now" ] && mv -f -- "$now" "$prev" 2>/dev/null
    # A fresh, unguessable name, created by mktemp, then renamed into place.
    tmpf=$(mktemp "$dir/disk-sizes.XXXXXX" 2>/dev/null) || tmpf=''
    if [ -n "$tmpf" ]; then
      disk_measure >"$tmpf" 2>/dev/null
      if [ -s "$tmpf" ]; then mv -f -- "$tmpf" "$now"; else rm -f -- "$tmpf"; fi
    fi
  fi
  local ranked=''
  # shellcheck disable=SC2016 # an awk program
  [ -s "$now" ] && ranked=$(awk -F'\t' -v prev="$prev" '
    BEGIN { while ((getline l < prev) > 0) { split(l, f, "\t"); was[f[2]] = f[1] } }
    { g = $1 - ($2 in was ? was[$2] : 0); printf "%d\t%d\t%s\n", g, $1, $2 }' "$now" |
    sort -t "$(printf '\t')" -k1,1nr | head -n 5)
  [ -n "$scratch" ] && rm -rf -- "$scratch"
  [ -n "$ranked" ] || return 0
  printf '%s\n' "$ranked" | while IFS="$(printf '\t')" read -r growth size path; do
    line=$(awk -v g="$growth" -v s="$size" 'BEGIN { printf "%+.1f GB (now %.1f GB)", g / 1048576, s / 1048576 }')
    # Another user's name is never printed: an agent reads this list, and a
    # file name is anybody's words.
    if [ -O "$path" ]; then
      printf '%s  %s  (%s)\n' "$line" "$(disk_clean "$path")" "$(disk_clean "$(disk_owner "$path")")"
    else
      # shellcheck disable=SC2012 # one known path; `stat` flags differ by platform
      printf '%s  %s/<another user'"'"'s file, uid %s>\n' "$line" "$(disk_clean "${path%/*}")" \
        "$(ls -ldn -- "$path" 2>/dev/null | awk '{ print $3 }')"
    fi
  done
}

# Causes `du` can't name, one line each. Both filled this Mac before:
#   * a running buildx CONTAINER builder (image moby/buildkit). Its build cache
#     lives in a Docker volume, so `docker builder prune` never sees it; on
#     2026-12-10 that was about 28 GB inside Docker's disk image;
#   * a worktree installed with every platform's binaries (`pnpm install
#     --force`: `.modules.yaml` skipped nothing), about 3.5 GB each on macOS.
# DORKOS_HEAVY_DOCKER_PS_CMD (prints "<image> <name>" lines) and
# DORKOS_HEAVY_WORKTREES (a colon-separated list) are test hooks.
disk_causes() {
  local ps='' img name wt f
  if [ -n "${DORKOS_HEAVY_DOCKER_PS_CMD:-}" ]; then
    ps=$(sh -c "$DORKOS_HEAVY_DOCKER_PS_CMD" 2>/dev/null)
  elif command -v docker >/dev/null 2>&1; then
    # Bounded like `du`: a stuck daemon must not hold a heavy job.
    ps=$("${PERL:-perl}" -e 'alarm shift; exec @ARGV' 10 docker ps --format '{{.Image}} {{.Names}}' 2>/dev/null)
  fi
  printf '%s\n' "$ps" | while read -r img name; do
    case $img in moby/buildkit*)
      echo "a buildx container builder is running ($(disk_clean "$name")): its build cache is in a Docker volume that \`docker builder prune\` never sees. If it is yours, when done: docker buildx rm <builder>." ;;
    esac
  done
  [ "$(uname -s 2>/dev/null)" = Darwin ] || [ -n "${DORKOS_HEAVY_WORKTREES:-}" ] || return 0
  {
    if [ -n "${DORKOS_HEAVY_WORKTREES:-}" ]; then
      printf '%s\n' "$DORKOS_HEAVY_WORKTREES" | tr ':' '\n'
    else
      git -C "$repo_root" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p'
    fi
  } | while IFS= read -r wt; do
    f="$wt/node_modules/.modules.yaml"
    # Only a regular file of ours, read at most 1 MB: a FIFO or a link to
    # /dev/zero planted at a stale path must not hang a heavy job.
    [ -n "$wt" ] && [ -f "$f" ] && [ ! -L "$f" ] && [ -O "$f" ] &&
      head -c 1048576 "$f" 2>/dev/null | grep -q '"skipped": \[\]' &&
      echo "$(disk_clean "$wt") has every platform's binaries (installed with --force): delete its node_modules and run pnpm install --frozen-lockfile."
  done
}

# Exit 75 under the floor, a warning under the alert line, nothing otherwise.
# Arguments: the lock folder (for the kept reading). Returns 75 to refuse.
disk_check() {
  local dir=$1 free
  free=$(disk_free_gb)
  case $free in '' | *[!0-9]*) return 0 ;; esac
  [ "$free" -lt "$DISK_ALERT_GB" ] || return 0
  if [ "$free" -lt "$DISK_FLOOR_GB" ]; then
    echo "[heavy] REFUSE (disk): ${free} GB free, under the ${DISK_FLOOR_GB} GB floor (contributing/ci.md). Nothing ran." >&2
  else
    echo "[heavy] DISK LOW: ${free} GB free, under the ${DISK_ALERT_GB} GB alert line. Heavy jobs stop at ${DISK_FLOOR_GB} GB." >&2
  fi
  echo "[heavy] Top growers (growth since the last reading, path, owner):" >&2
  disk_growers "$dir" | sed 's/^/[heavy]   /' >&2
  disk_causes | head -n 5 | sed 's/^/[heavy] Cause: /' >&2
  if [ "$free" -lt "$DISK_FLOOR_GB" ]; then
    echo "[heavy] Free space first: merged worktrees (scripts/worktree-janitor.sh), your own temp folders, Docker you built. Then try again (exit 75), or DORKOS_HEAVY_LOCK=0 to run anyway." >&2
    ci_steward_note disk_refused "$free"
    return 75
  fi
  ci_steward_note disk_low "$free"
  return 0
}
