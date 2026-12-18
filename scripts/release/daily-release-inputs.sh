# shellcheck shell=bash
# daily-release-inputs.sh — the manual release's dispatch inputs (DOR-5123,
# Security Q7): `version`, `p` and `confirm` on daily-release.yml's
# `workflow_dispatch`, for `action=cut` only. Sourced by
# scripts/release/daily-release-cut.sh, never run on its own: it uses
# scripts/daily-release.sh's settings and helpers (GH, NPM, REPO, PACKAGE,
# SEMVER, SHA_RE, pin) and daily-release-previous.sh's npm_and_tags.
#
#   ACTION= REHEARSE= BAD_VERSION= IN_VERSION= IN_P= IN_CONFIRM= RESPECT_SLOT= \
#     scripts/daily-release.sh inputs
#   IN_VERSION= IN_P= IN_CONFIRM= scripts/daily-release.sh inputs-cut <decision>
#   scripts/daily-release.sh inputs-pin <decision> <previous X.Y.Z> <p>
#
# `inputs` (step "Read the state and decide", before any read) checks every
#   input's shape and that it fits the action. A rehearsal takes action=cut
#   and no bad_version; a rollback needs bad_version as X.Y.Z. version, p and
#   confirm=true go with action=cut only. A rehearsal may carry them: it plans
#   the same cut, read only, and writes nothing. version is X.Y.Z with no
#   leading zero, p is 40 lowercase hex, confirm is true or false. An empty
#   string is no input: GitHub passes an input left out as ''. respect_slot
#   (the Mac timer, true or false) goes with action=cut alone: no version, p,
#   confirm=true, rehearse or bad_version, and only on main (GITHUB_REF).
# `inputs-cut` (same step, after `decide`) takes version or p only when the
#   decision is exactly CUT: nothing in flight. A RESUME keeps the P and the
#   version its branch was cut with, and a rollback ships only P_prev, so
#   either refuses them, as does any other decision. version must then be
#   strictly above npm's latest dorkos and the highest vX.Y.Z tag (read as G3
#   reads them, npm_and_tags), and a major above the current major needs
#   confirm=true.
# `inputs-pin` (step "Pick the release point P") refuses unless the decision
#   is CUT, asks release-gate.sh about p (`pin`) and prints `P <p>` only when
#   the gate can cut it (SHIP, or missing only QA's GO).
#
# Every refusal is one ::error line that never repeats an input, and exit 1.
# Exit 0: accepted (inputs-pin prints `P <p>`). 2: usage, or a read failed.
# Fixtures: scripts/test-daily-release-inputs.sh.

ACTOR_RE='^[A-Za-z0-9](-?[A-Za-z0-9])*(\[bot\])?$'

input_refuse() {
  echo "::error::daily-release: $1" >&2
  exit 1
}

# given: 0 when a dispatch carries version, p or confirm=true.
given() { [ -n "${IN_VERSION:-}" ] || [ -n "${IN_P:-}" ] || [ "${IN_CONFIRM:-}" = true ]; }

check_inputs() {
  local action=${ACTION:-cut}
  if [ "${REHEARSE:-}" = true ] && { [ "$action" != cut ] || [ -n "${BAD_VERSION:-}" ]; }; then
    input_refuse 'a rehearsal uses action=cut, with no bad_version. Nothing was read.'
  fi
  if [ "$action" = rollback ] && ! [[ "${BAD_VERSION:-}" =~ $SEMVER ]]; then
    input_refuse 'bad_version must be a plain X.Y.Z version.'
  fi
  if [ "$action" != cut ] && given; then
    input_refuse "version, p and confirm go with action=cut only, not action=$action. Nothing was read."
  fi
  if [ -n "${IN_VERSION:-}" ] && ! [[ "$IN_VERSION" =~ $SEMVER ]]; then
    input_refuse 'version must be a plain X.Y.Z version, with no v and no leading zero. Nothing was read.'
  fi
  if [ -n "${IN_P:-}" ] && ! [[ "$IN_P" =~ $SHA_RE ]]; then
    input_refuse 'p must be a full 40-character lowercase commit SHA. Nothing was read.'
  fi
  case "${IN_CONFIRM:-}" in
    true | false | '') ;;
    *) input_refuse 'confirm must be true or false. Nothing was read.' ;;
  esac
  case "${RESPECT_SLOT:-}" in
    true | false | '') ;;
    *) input_refuse 'respect_slot must be true or false. Nothing was read.' ;;
  esac
  # The Mac timer's dispatch: the daily step at the slot, nothing else.
  if [ "${RESPECT_SLOT:-}" = true ] &&
    { [ "$action" != cut ] || [ "${REHEARSE:-}" = true ] || [ -n "${BAD_VERSION:-}" ] || given; }; then
    input_refuse 'respect_slot goes with action=cut alone: no version, p, confirm, rehearse or bad_version. Nothing was read.'
  fi
  # main's copy only (Security): an off-main dispatch never takes the slot path.
  if [ "${RESPECT_SLOT:-}" = true ] && [ "${GITHUB_REF:-}" != refs/heads/main ]; then
    input_refuse 'respect_slot runs only on main. Nothing was read.'
  fi
}

# major <X.Y.Z>: X.
major() { echo "${1%%.*}"; }

check_cut() {
  local decision=$1 floor
  [ -n "${IN_VERSION:-}" ] || [ -n "${IN_P:-}" ] || return 0
  case "$decision" in
    CUT) ;;
    RESUME\ *)
      floor=${decision#RESUME }
      input_refuse "release/v${floor%% *} is in flight, waiting to resume; a resumed cut keeps its own P and version. Dispatch without version and p."
      ;;
    ROLLBACK\ *)
      input_refuse 'a rollback ships only P_prev at the next patch; version and p are refused with it.'
      ;;
    *)
      input_refuse "version and p apply only to a new cut, with nothing in flight; this run decided ${decision%% *}. Dispatch without them."
      ;;
  esac
  [ -n "${IN_VERSION:-}" ] || return 0
  [[ "$IN_VERSION" =~ $SEMVER ]] || input_refuse 'version must be a plain X.Y.Z version.'
  PREV_WHY=''
  npm_and_tags || err "could not read $PREV_WHY for the version check"
  [[ "$NEWEST_TAG" =~ $SEMVER ]] || err 'there is no vX.Y.Z tag to check the version against'
  if ! semver_gt "$IN_VERSION" "$NPM_LATEST"; then
    input_refuse "version must be above $NPM_LATEST, npm's latest dorkos."
  fi
  if ! semver_gt "$IN_VERSION" "$NEWEST_TAG"; then
    input_refuse "version must be above v$NEWEST_TAG, the highest vX.Y.Z tag."
  fi
  floor=$NPM_LATEST
  semver_gt "$NEWEST_TAG" "$floor" && floor=$NEWEST_TAG
  if [ "$(major "$IN_VERSION")" -gt "$(major "$floor")" ] && [ "${IN_CONFIRM:-}" != true ]; then
    input_refuse "version is a major release above $floor; dispatch it again with confirm=true."
  fi
  return 0
}

pin_input() {
  local decision=$1 previous=$2 p=$3 answer
  [ "$decision" = CUT ] || input_refuse 'p applies only to a new cut; this run decided another step.'
  answer=$(pin "$previous" "$p")
  [ "$answer" = "P $p" ] || input_refuse "release-gate.sh does not ship the commit p names: ${answer#NONE }"
  echo "$answer"
}

# cut_record <file> <X.Y.Z> <P>: the cut's record for the release-record issue
# (scripts/release-record.sh): who started the run and with which inputs.
# ACTOR is github.actor, TRIGGERING_ACTOR github.triggering_actor (who started
# a re-run), GITHUB_EVENT_NAME and GITHUB_RUN_ID are the runner's. Written to
# <file>.tmp and moved, so <file> is whole whenever it exists (the upload is
# guarded on it).
cut_record() {
  local file=$1 v=$2 p=$3 actor=${ACTOR:-} by=${TRIGGERING_ACTOR:-} event=${GITHUB_EVENT_NAME:-}
  [[ "$actor" =~ $ACTOR_RE ]] || actor=''
  [[ "$by" =~ $ACTOR_RE ]] || by=''
  [[ "$event" =~ ^(schedule|workflow_run|workflow_dispatch)$ ]] || event=''
  [[ "${IN_VERSION:-}" =~ $SEMVER ]] || IN_VERSION=''
  [[ "${IN_P:-}" =~ $SHA_RE ]] || IN_P=''
  [ "${IN_CONFIRM:-}" = true ] || IN_CONFIRM=false
  local slot=false
  [ "$event" = workflow_dispatch ] && [ "${RESPECT_SLOT:-}" = true ] && slot=true
  jq -n --arg event "$event" --arg actor "$actor" --arg by "$by" --arg version "$v" --arg p "$p" \
    --arg inVersion "$IN_VERSION" --arg inP "$IN_P" --argjson confirm "$IN_CONFIRM" \
    --argjson slot "$slot" --arg run "${GITHUB_RUN_ID:-}" \
    '{event: $event, actor: $actor, triggering_actor: $by, version: $version, p: $p, run: $run,
      inputs: {version: $inVersion, p: $inP, confirm: $confirm, respect_slot: $slot}}' >"$file.tmp" && mv "$file.tmp" "$file"
}

inputs_command() {
  local what=$1
  shift
  case "$what" in
    inputs) [ $# -eq 0 ] || usage; check_inputs ;;
    inputs-cut) [ $# -eq 1 ] || usage; check_cut "$1" ;;
    inputs-pin) [ $# -eq 3 ] && [[ "$2" =~ $SEMVER ]] && [[ "$3" =~ $SHA_RE ]] || usage; pin_input "$@" ;;
  esac
}
