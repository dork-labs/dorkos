#!/usr/bin/env bash
# No tracked code may name one person's machine: their home folder or a drive
# that only exists on their desk.
#
# --help
# Purpose: fail when tracked code names one person's home folder or drive.
# Runs in: the required `typecheck` and `policy` jobs (typecheck.yml).
# To fix:  use os.tmpdir(), an env var (DORKOS_TEST_HOMES) or a placeholder
#          like /Users/kai; a file that must name the machine goes in ALLOWED
#          here, with its reason.
# Usage:   bash scripts/check-machine-paths.sh
# --help end
#
# WHY. On 2026-12-09 an external SSD came unplugged. Two tests had its mount
# path written in (`/Volumes/ext-ssd-1/...`), and macOS leaves an unwritable
# folder behind where a drive was, so both failed on that Mac and on nothing
# else (#5495). A path like that passes CI, passes review and works for its
# author, and then breaks for whoever's drive or account name differs.
# Throwaway roots come from `os.tmpdir()` or an env var such as
# DORKOS_TEST_HOMES, never from a literal.
#
# WHAT IT FLAGS. The real machine names in MACHINE below. Placeholder paths
# such as `/Users/kai` or `/Volumes/Data` in fixtures are fine and stay
# unflagged: they name nobody's machine. (It does not add the running
# account's $HOME: a contributor whose login is `kai` would fail every
# fixture that uses it.)
#
# ALLOWED lists the files that name the machine on purpose, each with its
# reason. Adding a file there is a reviewed change to this script.
#
#   bash scripts/check-machine-paths.sh

set -uo pipefail

gate_help="$(dirname "$0")/lib/gate-help.sh"
[ ! -r "$gate_help" ] || . "$gate_help"

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

MACHINE=(
  '/Users/doriancollier'
  '/Volumes/ext-ssd-1'
  '/Volumes/Dorian Backups'
)

# path prefix | reason
ALLOWED=(
  'tools/security-approve/tests/PolicyTests.swift|pins the approve policy to the one real runner account it guards'
  'scripts/agent-computer/qualify.ts|attended qualification on the shared host; its lock is machine-wide by design'
  '.agents/skills/auditing-ui/assets/reference-implementation/|frozen record of the 2026-09 audit run, kept as an example'
  'specs/|historical task records, not code'
  '.dork/visual-companion/|tool session state'
)

# Code and config only: prose may quote a path when it tells a story.
pathspec=('*.ts' '*.tsx' '*.js' '*.mjs' '*.cjs' '*.sh' '*.py' '*.swift'
  '*.yml' '*.yaml' '*.json' ':!scripts/check-machine-paths.sh')
for entry in "${ALLOWED[@]}"; do
  pathspec+=(":!${entry%%|*}")
done

# An empty scan passes by vacuum: a moved checkout or a broken pathspec.
count=$(git -C "$repo_root" ls-files -- "${pathspec[@]}" | wc -l | tr -d ' ')
if [ "$count" -lt 1000 ]; then
  printf 'FAIL  only %s files to scan; the pathspecs above no longer match this repo\n' "$count" >&2
  exit 1
fi

patterns=$(printf '%s\n' "${MACHINE[@]}")
each=()
for path in "${MACHINE[@]}"; do each+=(-e "$path"); done
hits=$(git -C "$repo_root" grep -nF "${each[@]}" -- "${pathspec[@]}")
status=$?
# Above 1 is a failed scan, never a pass.
if [ "$status" -gt 1 ]; then
  printf 'FAIL  git grep failed (exit %s); see its message above\n' "$status" >&2
  exit 1
fi
if [ -n "$hits" ]; then
  printf 'FAIL  a path from one person'"'"'s machine, which breaks on every other one:\n' >&2
  printf '%s\n' "$hits" | sed 's|^|        |' >&2
  printf '        Use os.tmpdir(), an env var (DORKOS_TEST_HOMES) or a placeholder like /Users/kai.\n' >&2
  printf '        If the file must name this machine, add it to ALLOWED in this script with its reason.\n' >&2
  exit 1
fi

# THE DETECTOR MUST BE ABLE TO FAIL. Real machine paths it has to catch, and
# placeholder paths it has to leave alone.
fail=0
for bad in \
  "const DRIVE = '/Volumes/ext-ssd-1/dork-os';" \
  "home: '/Users/doriancollier/.dork'," \
  "cp x '/Volumes/Dorian Backups/y'"; do
  if ! LC_ALL=C grep -F -- "$patterns" <<<"$bad" >/dev/null; then
    printf 'FAIL  the detector missed: %s\n' "$bad" >&2
    fail=1
  fi
done
for good in \
  "const home = '/Users/kai/.dork';" \
  "mount: '/Volumes/Data'," \
  "root: '/Users/dorian/projects',"; do
  if LC_ALL=C grep -F -- "$patterns" <<<"$good" >/dev/null; then
    printf 'FAIL  the detector flagged a placeholder: %s\n' "$good" >&2
    fail=1
  fi
done
[ "$fail" -eq 0 ] || exit 1

printf 'machine-paths: no machine-specific path in %s files\n' "$count"
