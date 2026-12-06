# shellcheck shell=bash
# signoff.sh — how Security's sign-offs are counted. Sourced by
# scripts/pr-gates-check.sh (pr-gates and the merge queue's security-gate) and
# scripts/release-gate.sh (the daily cut and Release Publish's `gate` job), so
# both read them the same way. Never run on its own. Needs jq, and ssh-keygen
# to verify a signature. Fixtures: scripts/test-pr-gates-check.sh and
# scripts/test-release-gate.sh.
#
# Two kinds of sign-off:
#   - the cloud Security lens's verdict, a `security-verdict` commit status
#     (security_verdict);
#   - a signed marker in a comment: an HTML comment whose first line is
#     `<!-- <signed text>`, then Security's armored SSH signature over exactly
#     <signed text> (no newline), then `-->`. The signature must verify against
#     main's ci/security/allowed_signers as security@dorkos, under the marker's
#     own namespace (signed_text_verifies, signed_comment):
#       dorkos-security-review      the review marker (pr-gates);
#       dorkos-security-checked     Security's post-merge read of a merge that
#                                   carried conditions (release-gate);
#       dorkos-security-release-ok  Security's override for one release
#                                   (release-gate).

SIGNOFF_PRINCIPAL=security@dorkos

# The cloud Security lens's verdict at a commit, from that commit's statuses:
# the newest `security-verdict` status posted by GitHub Actions, in state
# `success` (security-verdict.yml, from main's copy). A jq function over an
# array of statuses, giving "pass" or "none".
SECURITY_VERDICT_JQ='def security_verdict:
  [.[] | select(type == "object" and .context == "security-verdict"
         and (.creator.login // "") == "github-actions[bot]")]
  | sort_by(.created_at // "", .id // 0) | last
  | if . != null and .state == "success" then "pass" else "none" end;'

# security_verdict <file> [<jq path to the statuses array>]: prints pass or
# none. Anything unreadable is none.
security_verdict() {
  jq -r "$SECURITY_VERDICT_JQ ${2:-.} | security_verdict" "$1" 2>/dev/null || echo none
}

# The armor after a marker's first line: the signature, then `-->`. Bodies
# over 16 KiB are skipped by every reader.
SIGNED_ARMOR='(?<sig>-----BEGIN SSH SIGNATURE-----\r?\n(?:[A-Za-z0-9+/=]{1,100}\r?\n){1,40}-----END SSH SIGNATURE-----)\r?\n-->'

# signed_text_verifies <allowed_signers> <namespace> <text> <armor> <workdir>:
# exit 0 when <armor> is a well-formed SSH signature over exactly <text> by
# security@dorkos under <namespace>, per <allowed_signers>. Else exit 1, with
# SIGNOFF_WHY one of: armor (not a well-formed signature), nokey (no key line
# in <allowed_signers>), nokeygen (ssh-keygen missing), verify (it does not
# verify). The signature is only ever written to a file for ssh-keygen.
signed_text_verifies() {
  local signers=$1 ns=$2 text=$3 sig=$4 w=$5 line
  SIGNOFF_WHY=armor
  [ -n "$sig" ] || return 1
  while IFS= read -r line; do
    [[ "$line" =~ ^(-----(BEGIN|END)\ SSH\ SIGNATURE-----|[A-Za-z0-9+/=]{1,100})$ ]] || return 1
  done <<<"$sig"
  SIGNOFF_WHY=nokey
  [ -f "$signers" ] && grep -qvE '^[[:space:]]*(#|$)' "$signers" || return 1
  SIGNOFF_WHY=nokeygen
  command -v ssh-keygen >/dev/null 2>&1 || return 1
  SIGNOFF_WHY=verify
  printf '%s\n' "$sig" >"$w/signoff.sig"
  printf '%s' "$text" | ssh-keygen -Y verify -f "$signers" -I "$SIGNOFF_PRINCIPAL" \
    -n "$ns" -s "$w/signoff.sig" >"$w/signoff-verify.out" 2>&1 || return 1
  SIGNOFF_WHY=''
}

# signed_comment <comments> <text> <namespace> <allowed_signers> <workdir>:
# whether any comment carries a marker for exactly <text> that verifies.
# <comments> is a file of JSON objects {id, created_at, body}, one per line.
# The 20 newest comments carrying that exact first line are tried, newest
# first, so a junk copy cannot hide a valid one; who posted it does not
# matter, the signature is the proof. Exit 0 and prints "comment <id>" when
# one verifies; exit 1 and prints why not; exit 2 when <comments> is unreadable.
signed_comment() {
  local file=$1 text=$2 ns=$3 signers=$4 w=$5 cand id sig why='' n=0
  jq -c -s --arg first "<!-- $text" --arg armor "$SIGNED_ARMOR" '
    [ .[] | select(type == "object" and (.body | type) == "string" and (.body | length) <= 16384)
      | . as $c
      | ($c.body | gsub("\r\n"; "\n") | split("\n")) as $l
      | ([range(0; $l | length) | select($l[.] == $first)] | first) as $i
      | select($i != null)
      | {id: ($c.id // 0), at: ($c.created_at // ""),
         sig: ([$l[($i + 1):] | join("\n") | capture("^" + $armor)] | first | .sig // null)} ]
    | sort_by(.at, .id) | reverse | .[:20] | .[]' "$file" >"$w/signoff-candidates" 2>/dev/null || return 2
  while IFS= read -r cand && [ "$n" -lt 20 ]; do
    n=$((n + 1))
    id=$(jq -r '.id' <<<"$cand")
    [[ "$id" =~ ^[0-9]{1,20}$ ]] || id="?"
    sig=$(jq -r '.sig // ""' <<<"$cand")
    if signed_text_verifies "$signers" "$ns" "$text" "$sig" "$w"; then
      echo "comment $id"
      return 0
    fi
    # Report the newest marker's reason when none verifies.
    [ -n "$why" ] || case "$SIGNOFF_WHY" in
      armor) why="comment $id has no well-formed SSH signature" ;;
      nokey) why="comment $id; main has no Security key in ci/security/allowed_signers" ;;
      nokeygen) why="comment $id; ssh-keygen is not installed" ;;
      *) why="comment $id does not verify against main's key" ;;
    esac
  done <"$w/signoff-candidates"
  echo "${why:-no marker}"
  return 1
}
