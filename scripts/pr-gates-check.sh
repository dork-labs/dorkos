#!/usr/bin/env bash
# pr-gates-check.sh — are the sign-off gates met at this PR's head?
#
#   scripts/pr-gates-check.sh run <pr-number>
#   scripts/pr-gates-check.sh payload <pr-number>
#   scripts/pr-gates-check.sh decide <arm-door verdict line>
#   scripts/pr-gates-check.sh signoff <pr-number> <head-sha>
#
# --help
# Purpose: are the sign-off gates met at this PR's head (Security's signed review
#          or passing cloud verdict; QA's and the designer's notes print only)?
#          An exact auto-revert of a commit on main needs no sign-off.
# Runs in: the required `pr-gates` check.
# To fix:  get Security's sign-off at the current head; any push needs a new one.
#          The reasons it prints name what is missing.
# Usage:   scripts/pr-gates-check.sh run|payload <pr-number>
#          scripts/pr-gates-check.sh decide <arm-door verdict line>
#          scripts/pr-gates-check.sh signoff <pr-number> <head-sha>
# --help end
#
# The decision behind .github/workflows/pr-gates.yml (DOR-5107's prerequisite,
# under DOR-5098: every merge gate in the cloud, then auto-merge at PR open).
#
# Today arm-door (a `merge_group` workflow) takes a PR back out of the queue when
# its head lacks a sign-off: Security's `security-reviewed` label added at or
# after the head, QA's `qa-real-data` where scripts/qa-real-data.sh asks for it,
# and the designer's `design-ok` where scripts/design-ok.sh asks for it. That
# works only while a person or the local arm script waits for those labels
# before queueing. Once PRs turn on auto-merge when they open, GitHub queues a
# PR the moment its required checks are green, and arm-door would bounce it.
#
# This check asks the same question on the pull request, on every open, push and
# label change, with the same decision code: it builds arm-door's payload and runs
# `scripts/arm-door.sh verdict`. When `pr-gates` is a required check, auto-merge
# simply waits for the sign-offs.
#
# Three differences from arm-door:
#   - The verify-proof reason (`no-proof`) is dropped. The proof arm-door looks
#     for is the other required checks being green, and as a required check
#     itself, this one sits beside them.
#   - Only Security's sign-off counts (DOR-5119, Dorian, Nov 23: release fast,
#     fix forward). No local agent reviews an open PR, so QA's `qa-real-data`
#     and the designer's `design-ok` are no longer merge gates: QA and the
#     designer sweep each day's merges instead (DOR-5120). Their reasons are
#     still printed, as a note, so the sweep can see what it will pick up.
#   - Security's sign-off is a signed review marker or the cloud verdict, never
#     a label. arm-door is shown no `security-reviewed` label events, and the
#     check asks for one of:
#       - a PR comment carrying Security's signed review marker for this PR's
#         own repo, number and current head, whose SSH signature verifies
#         against main's ci/security/allowed_signers (ALLOWED_SIGNERS gives the
#         path; pr-gates.yml passes main's copy, never the PR's):
#           <!-- dorkos-security-review v1 repo=<owner/name> pr=<n> head=<sha> verdict=pass
#           -----BEGIN SSH SIGNATURE-----
#           ...
#           -----END SSH SIGNATURE-----
#           -->
#         The signed text is the marker's first line without `<!-- `, and no
#         newline. The text is rebuilt from this PR's own values, then:
#           printf '%s' "$text" | ssh-keygen -Y verify -f <allowed_signers> \
#             -I security@dorkos -n dorkos-security-review -s <sig>
#         Any marker comment for the head may carry it, however many repeat
#         its first line: they are tried in ci/security/signoff.sh's order
#         (OWNER, MEMBER and COLLABORATOR comments first, then the rest, newest
#         first, within a byte budget). Who posted it does not make it valid,
#         the signature is the proof. With no key line on main, no
#         signature counts.
#       - the cloud Security lens's passing `security-verdict` status (below).
#     A `security-reviewed` label with neither is printed as a note.
#     An exact auto-revert needs neither (Dec 9, after PR #5451 sat red for
#     about three hours while main stayed red: the cloud review does not run
#     on auto-revert's bot PR). With no sign-off at the head, the check asks
#     scripts/ci/exact-revert-check.sh (EXACT_REVERT_CHECK gives the path;
#     pr-gates.yml sparse-checks-out main's copy) whether the PR is
#     dorkos-merge-tail[bot]'s one-commit `auto-revert/<sha12>` branch in this
#     repository whose tree is exactly `git revert <sha>` of a merged PR's
#     commit on main, applied to a parent on main. Proven from git and GitHub,
#     never from a label or a title; that script's header has the rules. Only
#     its exit 0, with a line naming this very head, counts. Anything else (not
#     a revert, a fork, an extra edit, a read or fetch that failed, the script
#     missing from an older base) leaves the rule above exactly as it was, so
#     it can never turn a failed read into a pass. Reverting puts back code
#     that already passed review on its way in; the revert of a later fix is
#     auto-revert's own trade-off (DOR-5122), not this check's.
#     Outside contributions: a pull request from another repository that
#     changes workflows, scripts, package manifests or lockfiles (the paths in
#     OUTSIDE_REVIEW_PATHS) needs Security's signed review; the cloud verdict
#     alone does not count for it. Same-repository PRs are unchanged.
#     A PR the cloud review refuses (Dec 16): one that changes a path in
#     ci/security/lens-refused-paths (today only claude-code-review.yml) gets
#     no cloud verdict. On such a PR only, Security's pre-open read marker in
#     the PR body (namespace dorkos-security-read, bound to the merge-base..head
#     change of every file, not to a commit) counts in place of the cloud
#     verdict, when it verifies against main's allowed_signers; the PR must come
#     from this repository and its author be an OWNER, MEMBER or COLLABORATOR.
#     The change is rebuilt from a blobless, depth-1 fetch of the merge-base and
#     the head (scripts/ci/security-read.sh, SECURITY_READ gives the path;
#     pr-gates.yml sparse-checks out main's copy and the list). Every other PR
#     never reads the body, and is decided exactly as before.
#     Signed-review paths: on any pull request, a change to the files that
#     decide how Security's sign-off is counted (SIGNED_REVIEW_PATHS), or a PR
#     from Dependabot, needs Security's own signature: its signed review, or on
#     a PR the cloud review refuses, its pre-open read. So does a file list that
#     is incomplete or too long to check (SIGNED_REVIEW_MAX_FILES or more).
#
# Fails closed: any read that fails is exit 2, and so is an `unreadable`
# verdict. (arm-door fails open because it must never jam the queue; a required
# check that cannot decide must not pass.)
#
# Reads only, through `gh api` (GH overrides the binary). REPO defaults to
# $GITHUB_REPOSITORY, then dork-labs/dorkos. Needs scripts/arm-door.sh,
# qa-real-data.sh and design-ok.sh beside it, ci/required-checks.json
# (REQUIRED_CHECKS overrides the path), ci/security/signoff.sh (how Security's
# sign-offs are counted, shared with scripts/release-gate.sh), ssh-keygen
# when a marker is found, and scripts/ci/exact-revert-check.sh with git when
# a head has no sign-off (without it, no exact-revert pass).
#
# Exit codes: 0 gates met; 1 a gate is missing (the reasons are printed);
# 2 usage, or something could not be read or decided.
# Fixtures: scripts/test-pr-gates-check.sh (and scripts/test-exact-revert-check.sh).

# --help (DOR-4950). A gate checked out alone, as the PR-side gates are, runs without it.
gate_help="$(dirname "$0")/lib/gate-help.sh"
# shellcheck source=lib/gate-help.sh
[ ! -r "$gate_help" ] || . "$gate_help"

set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REQUIRED_CHECKS=${REQUIRED_CHECKS:-$here/../ci/required-checks.json}
ALLOWED_SIGNERS=${ALLOWED_SIGNERS:-$here/../ci/security/allowed_signers}
EXACT_REVERT_CHECK=${EXACT_REVERT_CHECK:-$here/ci/exact-revert-check.sh}
SECURITY_READ=${SECURITY_READ:-$here/ci/security-read.sh}
SIG_NAMESPACE=dorkos-security-review

usage() {
  sed -n '4,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "pr-gates-check: $*" >&2
  exit 2
}
# How Security's sign-offs are counted, shared with scripts/release-gate.sh.
# shellcheck source=../ci/security/signoff.sh
. "$here/../ci/security/signoff.sh" 2>/dev/null || err "could not load ci/security/signoff.sh"

# What each arm-door reason means, for the person reading a red check.
explain() {
  case "$1" in
    no-security-signoff) echo "Security has not signed off at this head: no signed review marker that verifies against main's key, and no passing cloud security-verdict." ;;
    outside-contribution-needs-signed-review) echo "this pull request comes from another repository and changes workflows, scripts, package manifests or lockfiles, so it needs Security's signed review marker at this head; the cloud security-verdict alone does not count for it." ;;
    needs-signed-review) echo "this pull request needs Security's signed review marker at this head, or its pre-open read where the cloud review refuses the PR (the lines above say why); the cloud security-verdict alone does not count for it." ;;
    no-qa-label) echo "this PR touches config or migration code and has no qa-real-data label from QA." ;;
    qa-label-older-than-head) echo "qa-real-data was added before the latest push; QA re-checks this head." ;;
    no-design-ok) echo "this PR changes something a person sees and has no design-ok from the designer." ;;
    design-ok-older-than-head) echo "design-ok was added before the latest push; the designer re-checks this head." ;;
    *) echo "$1" ;;
  esac
}

# Security's sign-off may come from the cloud Security lens (Dorian, Nov 23):
# its passing `security-verdict` status on the head (security_verdict in
# ci/security/signoff.sh, the one rule release-gate.sh uses too).
cloud_security() { # <payload.json> -> pass | none
  security_verdict "$1" .statuses
}

# Outside contributions (review policy): a pull request from another repository
# that changes any of these needs Security's signed review; the cloud verdict
# alone does not count for it. A rename counts under both its old and new name,
# and names match without regard to case. The directories are the ones whose
# files the workflows run (`bash`, `node`, `python3` and `pnpm` steps, including
# any `scripts/` directory), what pnpm reads when it installs, what the Docker
# image build reads (publish-docker.yml), and the desktop packaging config and
# resources that desktop-release.yml builds and signs with.
OUTSIDE_REVIEW_PATHS='^\.github/|(^|/)scripts/|^tools/|^\.claude/|^ci/|^patches/|^packages/ci-steward/|(^|/)package\.json$|(^|/)pnpm-lock\.yaml$|(^|/)pnpm-workspace\.yaml$|(^|/)\.npmrc$|(^|/)\.pnpmfile\.c?js$|(^|/)lefthook(-local)?\.ya?ml$|(^|/)turbo\.json$|(^|/)dockerfile[^/]*$|^docker/|^apps/desktop/build/|^apps/desktop/electron-builder\.[^/]+$|^apps/desktop/electron\.vite\.config\.[^/]+$'

# outside_review <payload.json>: prints the paths (one JSON string per line) that
# need Security's signed review because the PR comes from another repository;
# nothing for a same-repository PR or one that changes none of them. Fails
# closed: an unreadable base repository or an incomplete file list is exit 2,
# and a head repository that no longer exists counts as another repository.
outside_review() {
  jq -r --arg re "$OUTSIDE_REVIEW_PATHS" '
    if (.baseRepo | type) != "string" or .baseRepo == "" then error("base repository")
    elif (.headRepo | type) == "string" and .headRepo == .baseRepo then empty
    elif (.files | type) != "array" or (.changedFiles | type) != "number"
      or (.files | length) != .changedFiles or .changedFiles == 0 then error("file list")
    else [.files[] | (.filename, .previous_filename) | select(type == "string")
          | select(test($re; "i"))] | unique | .[] | tojson
    end' "$1" 2>/dev/null || return 2
}

# Signed-review paths (review policy): on any pull request, a change to these
# needs Security's own signature, because they decide how Security's sign-off is
# counted; the cloud verdict alone does not count for them. A rename counts
# under both its old and new name, and names match without regard to case. So
# does a PR from Dependabot. A file list GitHub could not give whole, or one of
# SIGNED_REVIEW_MAX_FILES files or more, counts the same way.
SIGNED_REVIEW_PATHS='^\.github/workflows/(claude-code-review|security-verdict)\.yml$|^ci/security/|^scripts/(pr-gates-check|security-verdict-check)\.sh$'
SIGNED_REVIEW_MAX_FILES=300

# signed_paths <payload.json>: prints why this PR needs Security's signed review
# (one line each; a changed path as a JSON string), or nothing. Fails closed:
# an author it cannot read and an incomplete or overlong file list print a
# reason; only a payload jq cannot read at all is exit 2.
signed_paths() {
  jq -r --arg re "$SIGNED_REVIEW_PATHS" --argjson max "$SIGNED_REVIEW_MAX_FILES" '
    (if (.author | type) != "string" or .author == "" then "the author could not be read"
     elif (.author | ascii_downcase) == "dependabot[bot]" then "the author is dependabot[bot]"
     else empty end),
    (if (.files | type) != "array" or (.changedFiles | type) != "number"
       or (.files | length) != .changedFiles or .changedFiles == 0
     then "the full list of changed files could not be read"
     elif .changedFiles >= $max then "it changes \(.changedFiles) files, too many to check one by one"
     else [.files[] | (.filename, .previous_filename) | select(type == "string")
           | select(test($re; "i"))] | unique | .[] | "changed: \(tojson)"
     end)' "$1" 2>/dev/null || return 2
}

# SECURITY_SIGNOFF (signed | cloud | read | revert | none) says whether Security signed
# off at the head, or the head is an exact auto-revert that needs no sign-off
# (REVERT_OF names it); anything else is none. SIGNED_REVIEW_ONLY=yes (an
# outside contribution or a signed-review path, above) means only Security's
# own signature counts: `signed`, and for a signed-review path also `read`.
# SIGNED_REVIEW_WHY (outside | paths) says which, outside when unset.
# arm-door's own Security-label reasons never count either way.
decide() {
  local line=$1 reasons="" r out=() later=() list=()
  case "$line" in
    "KEEP gates-met"*) ;;
    "PULL "*) reasons=${line#PULL } ;;
    "KEEP unreadable "*)
      err "could not decide: ${line#KEEP unreadable } could not be read. Re-run this check."
      ;;
    *) err "unexpected verdict '$line'" ;;
  esac
  case "${SECURITY_SIGNOFF:-none}:${SIGNED_REVIEW_ONLY:-no}" in
    signed:*) ;;
    cloud:no) ;;
    read:no) ;;
    revert:no) ;;
    *:no) out+=(no-security-signoff) ;;
    read:yes) [ "${SIGNED_REVIEW_WHY:-outside}" = paths ] ||
      out+=(outside-contribution-needs-signed-review) ;;
    *) if [ "${SIGNED_REVIEW_WHY:-outside}" = outside ]; then
      out+=(outside-contribution-needs-signed-review)
    else
      out+=(needs-signed-review)
    fi ;;
  esac
  [ -n "$reasons" ] && IFS=, read -r -a list <<<"$reasons"
  for r in ${list[@]+"${list[@]}"}; do
    case "$r" in
      no-proof | no-security-label | security-label-older-than-head) continue ;;
      no-qa-label | qa-label-older-than-head | no-design-ok | design-ok-older-than-head)
        later+=("$r")
        continue
        ;;
    esac
    out+=("$r")
  done
  for r in ${later[@]+"${later[@]}"}; do
    echo "Note (not a merge gate; the daily sweep picks it up): $r: $(explain "$r")"
  done
  if [ "${#out[@]}" -eq 0 ]; then
    [ "${SECURITY_SIGNOFF:-}" = revert ] &&
      echo "OK: ${REVERT_OF:-an exact revert}; no Security sign-off needed for a pure revert (DOR-5122)."
    echo "OK: every sign-off gate is met at this head (the other required checks are the proof)."
    exit 0
  fi
  echo "WAIT: a sign-off is missing at this head:" >&2
  for r in "${out[@]}"; do echo "  - $r: $(explain "$r")" >&2; done
  echo "This check re-runs on every label change and push." >&2
  exit 1
}

# Security's signed review marker. The marker's first line, then the armor, then
# `-->`; bodies over 16 KiB are skipped. Fields are matched by exact patterns and
# the signature is only ever written to a file for ssh-keygen.
MARKER_LINE='(^|\n)<!-- dorkos-security-review v1 repo=(?<repo>[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}) pr=(?<pr>[0-9]{1,10}) head=(?<head>[0-9a-f]{40}) verdict=(?<verdict>[a-z]{1,16})\r?\n'
MARKER_ARMOR=$SIGNED_ARMOR

# signed_review <pr> <head> <workdir>: sets SIGNED (pass | none | bad) and
# SIGNED_WHY. A failed read is exit 2.
signed_review() {
  local pr=$1 head=$2 w=$3 cand why
  SIGNED=none SIGNED_WHY="no signed review marker for this head"
  "$GH" api --paginate "repos/$REPO/issues/$pr/comments?per_page=100" \
    --jq '.[] | {id, created_at, author_association, body} | tojson' >"$w/comments" ||
    err "could not read #$pr's comments"
  # The marker comments for this head, in signoff_order, one per line.
  jq -c -s --arg head "$head" --arg line "$MARKER_LINE" --arg armor "$MARKER_ARMOR" \
    --argjson bytes "$SIGNOFF_MAX_BYTES" --argjson tries "$SIGNOFF_MAX_TRIES" "$SIGNOFF_ORDER_JQ"'
    [ .[] | select(type == "object" and (.body | type) == "string" and (.body | length) <= 16384)
      | . as $c
      | ([$c.body | capture($line)] | .[0]) as $m
      | select($m != null and $m.head == $head)
      | ([$c.body | capture($line + $armor)] | .[0]) as $a
      | ($c | signoff_candidate)
        + {repo: $m.repo, pr: $m.pr, head: $m.head, verdict: $m.verdict,
           sig: (if $a != null and ([$a.repo, $a.pr, $a.head, $a.verdict] == [$m.repo, $m.pr, $m.head, $m.verdict])
                 then ($a.sig | gsub("\r"; "")) else null end)} ]
    | signoff_order($bytes; $tries) | .[]' "$w/comments" >"$w/markers" ||
    err "could not read #$pr's comments"
  while IFS= read -r cand; do
    why=$(check_marker "$cand" "$pr" "$head" "$w") && {
      SIGNED=pass SIGNED_WHY=$why
      return 0
    }
    # Report the first tried marker's reason when none verifies.
    [ "$SIGNED" = bad ] || SIGNED_WHY="the newest marker for this head ($why)"
    SIGNED=bad
  done <"$w/markers"
  return 0
}

# check_marker <candidate json> <pr> <head> <workdir>: exit 0 and prints
# "comment <id>" when it verifies, else exit 1 and prints why not.
check_marker() {
  local sel=$1 pr=$2 head=$3 w=$4 repo mpr mhead verdict sig id text
  id=$(jq -r '.id' <<<"$sel")
  repo=$(jq -r '.repo' <<<"$sel")
  mpr=$(jq -r '.pr' <<<"$sel")
  mhead=$(jq -r '.head' <<<"$sel")
  verdict=$(jq -r '.verdict' <<<"$sel")
  sig=$(jq -r '.sig // ""' <<<"$sel")
  [[ "$id" =~ ^[0-9]{1,20}$ ]] || id="?"
  if [ "$repo" != "$REPO" ] || [ "$mpr" != "$pr" ] || [ "$mhead" != "$head" ]; then
    echo "comment $id names another repo or PR"
    return 1
  fi
  if [ "$verdict" != pass ]; then
    echo "comment $id is not a pass"
    return 1
  fi
  text="dorkos-security-review v1 repo=$REPO pr=$pr head=$head verdict=pass"
  if signed_text_verifies "$ALLOWED_SIGNERS" "$SIG_NAMESPACE" "$text" "$sig" "$w"; then
    echo "comment $id"
    return 0
  fi
  case "$SIGNOFF_WHY" in
    armor) echo "comment $id has no well-formed SSH signature" ;;
    nokey) echo "comment $id; main has no Security key in ci/security/allowed_signers, so no signature counts yet" ;;
    nokeygen) echo "comment $id; ssh-keygen is not installed" ;;
    *) echo "comment $id does not verify against main's key" ;;
  esac
  return 1
}

# security_signoff <pr> <head> <payload.json> <workdir>: Security's sign-off at
# <head>, the one decision both `run` (pr-gates) and `signoff` (the merge queue's
# security-gate, per queued PR) use. Sets SECURITY_SIGNOFF (signed | cloud | read |
# none), SIGNED_REVIEW_ONLY (yes | no) and SIGNED_REVIEW_WHY (outside | paths) and
# prints why. The payload needs .statuses for <head>, and .files, .changedFiles,
# .headRepo, .baseRepo and .author for the PR.
security_signoff() {
  local pr=$1 head=$2 payload=$3 w=$4 outside paths n
  signed_review "$pr" "$head" "$w"
  SECURITY_SIGNOFF=none
  if [ "$SIGNED" = pass ]; then
    SECURITY_SIGNOFF=signed
    echo "Security's signed review for this head verifies against main's key ($SIGNED_WHY), which counts as Security's sign-off."
  elif [ "$SIGNED" = bad ]; then
    echo "Signed review not counted: $SIGNED_WHY."
  fi
  outside=$(outside_review "$payload") ||
    err "could not tell whether #$pr comes from another repository and what it changes. Re-run this check."
  paths=$(signed_paths "$payload") ||
    err "could not tell who opened #$pr and what it changes. Re-run this check."
  SIGNED_REVIEW_ONLY=no SIGNED_REVIEW_WHY=
  if [ -n "$outside" ]; then
    SIGNED_REVIEW_ONLY=yes SIGNED_REVIEW_WHY=outside
    echo "Outside contribution: this pull request comes from another repository and changes these paths, so only Security's signed review counts:"
    head -n 20 <<<"$outside" | sed 's/^/  changed: /'
    n=$(wc -l <<<"$outside" | tr -d ' ')
    [ "$n" -gt 20 ] && echo "  changed: ...and $((n - 20)) more"
  fi
  if [ -n "$paths" ]; then
    SIGNED_REVIEW_ONLY=yes SIGNED_REVIEW_WHY=${SIGNED_REVIEW_WHY:-paths}
    echo "Signed review needed: only Security's own signature counts for this pull request, because:"
    head -n 20 <<<"$paths" | sed 's/^/  /'
    n=$(wc -l <<<"$paths" | tr -d ' ')
    [ "$n" -gt 20 ] && echo "  ...and $((n - 20)) more"
  fi
  if [ "$(cloud_security "$payload")" = pass ]; then
    if [ "$SIGNED_REVIEW_WHY" = outside ]; then
      echo "The cloud Security lens passed this head (security-verdict), but for an outside contribution like this one only Security's signed review counts."
    elif [ "$SIGNED_REVIEW_ONLY" = yes ]; then
      echo "The cloud Security lens passed this head (security-verdict), but for this pull request only Security's own signature counts."
    else
      [ "$SECURITY_SIGNOFF" = none ] && SECURITY_SIGNOFF=cloud
      echo "The cloud Security lens passed this head (security-verdict), which counts as Security's sign-off."
    fi
  fi
  security_read "$pr" "$head" "$payload" "$w"
  if [ "$SIGNED" != pass ] && jq -e '.labels | any(. == "security-reviewed")' "$payload" >/dev/null 2>&1; then
    echo "Note: the security-reviewed label is on this PR, but a label alone is not Security's sign-off. Security signs off with a signed review marker in a comment (or the cloud verdict passes)."
  fi
  [ "$SECURITY_SIGNOFF:$SIGNED_REVIEW_ONLY" = none:no ] && exact_revert "$pr" "$head" "$w"
  return 0
}

# security_read <pr> <head> <payload.json> <workdir>: on a PR the cloud review
# refuses (a path in ci/security/lens-refused-paths, by either name of a
# rename), Security's pre-open read marker in the PR body counts in place of
# the cloud verdict: SECURITY_SIGNOFF=read. On any other PR it returns at once
# and prints nothing. Never for an outside contribution or an author outside
# the repository. A read or fetch that fails is exit 2 (fail closed).
security_read() {
  local pr=$1 head=$2 payload=$3 w=$4 scoped pull body_head base assoc mb out rc
  [ -r "$SECURITY_READ" ] || return 0
  jq -r '.files[]? | (.filename, .previous_filename) | select(type == "string")' "$payload" \
    >"$w/read-paths" 2>/dev/null || err "could not read #$pr's files. Re-run this check."
  scoped=$(bash "$SECURITY_READ" scope <"$w/read-paths") ||
    err "could not match #$pr's files against ci/security/lens-refused-paths. Re-run this check."
  [ -n "$scoped" ] || return 0
  echo "The cloud review refuses this PR: it changes $(head -n 1 <<<"$scoped") (ci/security/lens-refused-paths), so it gets no cloud verdict. Security's pre-open read marker in the PR body can stand in for it."
  case "$SECURITY_SIGNOFF" in signed | cloud) return 0 ;; esac
  if [ "${SIGNED_REVIEW_WHY:-}" = outside ]; then
    echo "Pre-open read not counted: it never counts for a pull request from another repository."
    return 0
  fi
  pull=$("$GH" api "repos/$REPO/pulls/$pr" --jq '{body: (.body // ""), assoc: (.author_association // ""),
    base: (.base.ref // ""), head: (.head.sha // ""), headRepo: (.head.repo.full_name // ""),
    baseRepo: (.base.repo.full_name // "")} | tojson') || err "could not read #$pr"
  if ! { body_head=$(jq -r .head <<<"$pull") && base=$(jq -r .base <<<"$pull") &&
    assoc=$(jq -r .assoc <<<"$pull"); }; then
    err "could not read #$pr"
  fi
  if [ "$(jq -r --arg repo "$REPO" '.headRepo == .baseRepo and .baseRepo == $repo' <<<"$pull")" != true ]; then
    echo "Pre-open read not counted: it never counts for a pull request from another repository."
    return 0
  fi
  case "$assoc" in
    OWNER | MEMBER | COLLABORATOR) ;;
    *)
      echo "Pre-open read not counted: it never counts for an author outside the repository (${assoc:-none})."
      return 0
      ;;
  esac
  if [ "$body_head" != "$head" ]; then
    echo "Pre-open read not counted: #$pr's head is now ${body_head:0:10}, not ${head:0:10}; this check re-runs on the push."
    return 0
  fi
  jq -r .body <<<"$pull" >"$w/read-body" || err "could not read #$pr's body"
  if ! tr -d '\r' <"$w/read-body" | grep '^dorkos-security-read v1 ' >/dev/null; then
    echo "Pre-open read not counted: the PR body has none. Security reads such a change before it opens (scripts/ci/security-read.sh sign; scripts/open-pr.sh --security-read)."
    return 0
  fi
  [[ "$base" =~ ^[A-Za-z0-9._/-]{1,200}$ ]] || err "unexpected base '$base' for #$pr"
  mb=$("$GH" api "repos/$REPO/compare/$base...$head" --jq .merge_base_commit.sha) ||
    err "could not read #$pr's merge base. Re-run this check."
  [[ "$mb" =~ ^[0-9a-f]{40}$ ]] || err "unexpected merge base '$mb' for #$pr"
  bash "$SECURITY_READ" fetch-listing "$REPO" "$mb" "$head" >"$w/read-listing" 2>"$w/read.err" ||
    err "could not rebuild #$pr's change from git ($(tail -n 1 "$w/read.err" | cut -c1-300)). Re-run this check."
  out=$(bash "$SECURITY_READ" check "$w/read-body" "$REPO" "$base" "$w/read-listing" "$ALLOWED_SIGNERS" 2>&1)
  rc=$?
  case "$rc" in
    0)
      SECURITY_SIGNOFF='read'
      echo "Security's pre-open read covers this change (${out#ok }) and verifies against main's key, which counts in place of the cloud verdict on a PR the cloud review refuses."
      ;;
    1)
      echo "Pre-open read not counted:"
      printf '%s\n' "$out" | sed 's/^/  /'
      ;;
    *) err "could not check the pre-open read: $(tail -n 1 <<<"$out" | cut -c1-300)" ;;
  esac
  return 0
}

# exact_revert <pr> <head> <workdir>: with no sign-off at <head>, is the PR an
# exact auto-revert of a commit on main (scripts/ci/exact-revert-check.sh)? Sets
# SECURITY_SIGNOFF=revert and REVERT_OF only on that script's exit 0 with a
# line naming <head>; on anything else it prints why and changes nothing.
exact_revert() {
  local pr=$1 head=$2 w=$3 out rc
  REVERT_OF=
  [ -r "$EXACT_REVERT_CHECK" ] || return 0
  out=$(REPO="$REPO" GH="$GH" bash "$EXACT_REVERT_CHECK" "$pr" "$head" 2>"$w/exact-revert.err")
  rc=$?
  case "$rc:$out" in
    0:*)
      if [[ "$out" =~ ^exact-revert\ ([0-9a-f]{40})\ pr=([1-9][0-9]{0,9})\ head=([0-9a-f]{40})$ ]] &&
        [ "${BASH_REMATCH[3]}" = "$head" ]; then
        SECURITY_SIGNOFF=revert
        REVERT_OF="exact revert of ${BASH_REMATCH[1]} (#${BASH_REMATCH[2]})"
        echo "This head is an $REVERT_OF, auto-revert's one-commit PR, proven from git and GitHub (scripts/ci/exact-revert-check.sh), so it needs no Security sign-off."
      else
        echo "The exact-revert check answered something unexpected; the usual rule applies."
      fi
      ;;
    1:) ;;
    1:not-exact-revert:*) echo "Not an exact revert:${out#not-exact-revert:}; the usual rule applies." ;;
    *) echo "The exact-revert check could not decide ($(tail -n 1 "$w/exact-revert.err" | cut -c1-300)); the usual rule applies." ;;
  esac
  return 0
}

# Prints arm-door's payload for <pr>, built from the same reads as
# .github/workflows/arm-door.yml, but any failed read is exit 2.
payload() {
  local pr=$1 w head committed seen branch
  w=$(mktemp -d) || err "no temp dir"
  trap 'rm -rf "$w"' RETURN
  head=$("$GH" api "repos/$REPO/pulls/$pr" --jq .head.sha) || err "could not read #$pr"
  [[ "$head" =~ ^[0-9a-f]{40}$ ]] || err "unexpected head '$head' for #$pr"
  "$GH" api "repos/$REPO/pulls/$pr" \
    --jq '{title, changed_files, branch: .head.ref, headRepo: .head.repo.full_name, baseRepo: .base.repo.full_name, author: .user.login}' \
    >"$w/pull" ||
    err "could not read #$pr"
  committed=$("$GH" api "repos/$REPO/commits/$head" --jq '.commit.committer.date') ||
    err "could not read the head commit"
  branch=$(jq -r .branch "$w/pull")
  # When this PR last got the head: its latest typecheck.yml pull_request run on
  # the PR's own branch, from this repo (DOR-4706; arm-door.yml has the why).
  "$GH" api --paginate "repos/$REPO/actions/runs?head_sha=$head&event=pull_request&per_page=100" \
    --jq '.workflow_runs[] | "\(.path)\t\(.head_branch)\t\(.head_repository.full_name)\t\(.created_at)"' \
    >"$w/runs-by-branch" || err "could not read the head's workflow runs"
  seen=$(awk -F'\t' -v b="$branch" -v r="$REPO" \
    '$1==".github/workflows/typecheck.yml" && $2==b && $3==r && $4!="" {print $4}' "$w/runs-by-branch" |
    sort | tail -1)
  "$GH" api --paginate "repos/$REPO/commits/$head/statuses?per_page=100" --jq '.[] | tojson' >"$w/statuses" ||
    err "could not read the head's statuses"
  "$GH" api --paginate "repos/$REPO/commits/$head/check-runs?per_page=100" --jq '.check_runs[] | tojson' >"$w/runs" ||
    err "could not read the head's check runs"
  "$GH" api --paginate "repos/$REPO/issues/$pr/events?per_page=100" \
    --jq '.[] | select(.event == "labeled") | {name: .label.name, at: .created_at} | tojson' >"$w/events" ||
    err "could not read #$pr's label events"
  "$GH" api --paginate "repos/$REPO/issues/$pr/labels?per_page=100" --jq '.[].name | tojson' >"$w/labels" ||
    err "could not read #$pr's labels"
  "$GH" api --paginate "repos/$REPO/pulls/$pr/files?per_page=100" \
    --jq '.[] | {filename, previous_filename, status, additions, deletions, patch} | tojson' >"$w/files" ||
    err "could not read #$pr's files"
  local pjq
  pjq=$(bash "$here/qa-real-data.sh" patches-jq) || err "could not load qa-real-data.sh's patch filter"
  jq -r -s "$pjq" "$w/files" >"$w/patches" || err "could not build the patch text"
  jq -c '.contexts // null' "$REQUIRED_CHECKS" >"$w/required" || err "could not read $REQUIRED_CHECKS"

  jq -n --arg head "$head" --arg committed "$committed" --arg seen "$seen" \
    --slurpfile pull "$w/pull" --slurpfile statuses "$w/statuses" --slurpfile runs "$w/runs" \
    --slurpfile events "$w/events" --slurpfile labels "$w/labels" --slurpfile files "$w/files" \
    --rawfile patches "$w/patches" --slurpfile required "$w/required" '
    {head: $head, headCommittedAt: $committed,
     headSeenAt: (if $seen == "" then null else $seen end),
     labelEvents: [$events[] | select(.name == "security-reviewed") | .at],
     qaLabelEvents: [$events[] | select(.name == "qa-real-data") | .at],
     designLabelEvents: [$events[] | select(.name == "design-ok") | .at],
     statuses: $statuses, checkRuns: $runs, required: $required[0],
     files: [$files[] | {filename, previous_filename}], changedFiles: $pull[0].changed_files,
     labels: $labels, patches: $patches, title: $pull[0].title,
     headRepo: $pull[0].headRepo, baseRepo: $pull[0].baseRepo, author: $pull[0].author}' || err "could not build the payload"
}

# signoff_payload <pr> <head> <workdir>: the reads security_signoff needs, for
# <head> only. The PR's head must still be <head>, so its file list is that
# head's; anything else is exit 1 (the queue's entry is stale), a failed read 2.
signoff_payload() {
  local pr=$1 head=$2 w=$3 now
  "$GH" api "repos/$REPO/pulls/$pr" \
    --jq '{head: .head.sha, changedFiles: .changed_files, headRepo: .head.repo.full_name, baseRepo: .base.repo.full_name, author: .user.login}' \
    >"$w/pull" || err "could not read #$pr"
  now=$(jq -r .head "$w/pull") || err "could not read #$pr"
  if [ "$now" != "$head" ]; then
    echo "SIGNOFF none: #$pr's head is now ${now:0:10}, not ${head:0:10}" >&2
    exit 1
  fi
  "$GH" api --paginate "repos/$REPO/commits/$head/statuses?per_page=100" --jq '.[] | tojson' >"$w/statuses" ||
    err "could not read the head's statuses"
  "$GH" api --paginate "repos/$REPO/pulls/$pr/files?per_page=100" \
    --jq '.[] | {filename, previous_filename} | tojson' >"$w/files" ||
    err "could not read #$pr's files"
  jq -n --slurpfile pull "$w/pull" --slurpfile statuses "$w/statuses" --slurpfile files "$w/files" '
    {statuses: $statuses, files: $files, changedFiles: $pull[0].changedFiles,
     headRepo: $pull[0].headRepo, baseRepo: $pull[0].baseRepo, author: $pull[0].author}' || err "could not build the payload"
}

mode=${1:-}
case "$mode" in
  payload)
    [ $# -eq 2 ] && [[ "$2" =~ ^[1-9][0-9]*$ ]] || usage
    payload "$2"
    ;;
  decide)
    [ $# -eq 2 ] || usage
    decide "$2"
    ;;
  run)
    [ $# -eq 2 ] && [[ "$2" =~ ^[1-9][0-9]*$ ]] || usage
    tmp=$(mktemp -d) || err "no temp dir"
    trap 'rm -rf "$tmp"' EXIT
    payload "$2" >"$tmp/payload.json" || exit 2
    # A label proves nothing (every agent acts as one login): arm-door sees none.
    jq '.labelEvents = []' "$tmp/payload.json" >"$tmp/door.json" || err "could not build the payload"
    line=$(bash "$here/arm-door.sh" verdict "$tmp/door.json" | head -n 1)
    echo "arm-door verdict for #$2: ${line:-<none>}"
    head=$(jq -r .head "$tmp/payload.json")
    security_signoff "$2" "$head" "$tmp/payload.json" "$tmp"
    export SECURITY_SIGNOFF SIGNED_REVIEW_ONLY SIGNED_REVIEW_WHY REVERT_OF
    decide "$line"
    ;;
  signoff)
    # One queued PR at one exact head: exit 0 when Security signed off there, by
    # the same rule as `run` (pr-gates); 1 when not; 2 when it cannot tell.
    [ $# -eq 3 ] && [[ "$2" =~ ^[1-9][0-9]*$ ]] && [[ "$3" =~ ^[0-9a-f]{40}$ ]] || usage
    tmp=$(mktemp -d) || err "no temp dir"
    trap 'rm -rf "$tmp"' EXIT
    signoff_payload "$2" "$3" "$tmp" >"$tmp/payload.json" || exit $?
    security_signoff "$2" "$3" "$tmp/payload.json" "$tmp"
    case "$SECURITY_SIGNOFF:$SIGNED_REVIEW_ONLY" in
      signed:*) echo "SIGNOFF pass: Security's signed review for #$2 at ${3:0:10}" ;;
      cloud:no) echo "SIGNOFF pass: the cloud Security lens passed #$2 at ${3:0:10}" ;;
      read:no) echo "SIGNOFF pass: Security's pre-open read covers #$2 at ${3:0:10}, which the cloud review refuses" ;;
      read:yes) if [ "$SIGNED_REVIEW_WHY" = paths ]; then
        echo "SIGNOFF pass: Security's pre-open read covers #$2 at ${3:0:10}, which the cloud review refuses"
      else
        echo "SIGNOFF none: #$2 at ${3:0:10} is an outside contribution and has no signed review"
        exit 1
      fi ;;
      revert:no) echo "SIGNOFF pass: #$2 at ${3:0:10} is an $REVERT_OF, which needs no sign-off" ;;
      *:yes)
        if [ "$SIGNED_REVIEW_WHY" = outside ]; then
          echo "SIGNOFF none: #$2 at ${3:0:10} is an outside contribution and has no signed review"
        else
          echo "SIGNOFF none: #$2 at ${3:0:10} needs Security's signed review and has none"
        fi
        exit 1
        ;;
      *) echo "SIGNOFF none: #$2 at ${3:0:10} has no signed review and no passing cloud verdict"; exit 1 ;;
    esac
    ;;
  *) usage ;;
esac
