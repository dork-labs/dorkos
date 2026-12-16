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
#
# A marker is found however many comments repeat its first line: comments from
# the repository's OWNER, MEMBER or COLLABORATOR associations are tried first,
# then everyone else's, newest first within each group, until the bodies tried
# pass SIGNOFF_MAX_BYTES (default 256 KiB) or SIGNOFF_MAX_TRIES of them (default
# 200) have been tried (signoff_order). Who posted a marker never makes it
# valid; only the signature does.

SIGNOFF_PRINCIPAL=security@dorkos

# Who may post the cloud Security lens's verdict. 0: GitHub Actions
# (`github-actions[bot]`). Any other value is the numeric bot user id of the
# dedicated verdict App, and only that App's statuses count. security-verdict.yml reads this same line
# to decide which token posts the verdict, so the poster and the readers switch
# together. Pinned here, in main's copy, never taken from a variable or the
# event: changing it is a reviewed pull request. How to switch it on:
# ci/security-gate-promotion.md, "The verdict App".
SECURITY_VERDICT_BOT_USER_ID=0
# With the App pinned: the moment it took over, as YYYY-MM-DDTHH:MM:SSZ. A
# GitHub Actions verdict created before then still counts, so PRs reviewed
# before the switch, open or already merged (the release gate reads those),
# need no new review. GitHub sets created_at, so a status posted later cannot
# claim an earlier time. Empty: only the App's verdicts count. Ignored while
# the pin is 0.
SECURITY_VERDICT_APP_SINCE=

# The cloud Security lens's verdict at a commit, from that commit's statuses:
# the newest `security-verdict` status from the poster above, in state
# `success` (security-verdict.yml, from main's copy). A jq function over an
# array of statuses, the poster's bot user id (0: GitHub Actions) and the
# App's start time ("" for none), giving "pass" or "none".
SECURITY_VERDICT_JQ='def security_verdict($bot; $since):
  def actions: (.creator.login // "") == "github-actions[bot]";
  [.[] | select(type == "object" and .context == "security-verdict"
         and (if $bot == 0 then actions
              else (.creator.id == $bot and (.creator.type // "") == "Bot")
                or ($since != "" and actions and (.created_at // "") != ""
                    and .created_at < $since) end))]
  | sort_by(.created_at // "", .id // 0) | last
  | if . != null and .state == "success" then "pass" else "none" end;'

# security_verdict <file> [<jq path to the statuses array>]: prints pass or
# none. Anything unreadable, a poster id that is not a whole number, or a start
# time that is not a UTC timestamp, is none.
security_verdict() {
  [[ "$SECURITY_VERDICT_BOT_USER_ID" =~ ^(0|[1-9][0-9]{0,14})$ ]] || { echo none; return 0; }
  [[ "$SECURITY_VERDICT_APP_SINCE" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)?$ ]] ||
    { echo none; return 0; }
  jq -r --argjson bot "$SECURITY_VERDICT_BOT_USER_ID" --arg since "$SECURITY_VERDICT_APP_SINCE" \
    "$SECURITY_VERDICT_JQ ${2:-.} | security_verdict(\$bot; \$since)" "$1" 2>/dev/null || echo none
}

# The armor after a marker's first line: the signature, then `-->`. Bodies
# over 16 KiB are skipped by every reader.
SIGNED_ARMOR='(?<sig>-----BEGIN SSH SIGNATURE-----\r?\n(?:[A-Za-z0-9+/=]{1,100}\r?\n){1,40}-----END SSH SIGNATURE-----)\r?\n-->'

# How many marker comments a reader tries, and in what order. Both bounds are
# whole numbers; anything else falls back to the default.
SIGNOFF_MAX_BYTES=${SIGNOFF_MAX_BYTES:-262144}
[[ "$SIGNOFF_MAX_BYTES" =~ ^[0-9]{1,9}$ ]] || SIGNOFF_MAX_BYTES=262144
SIGNOFF_MAX_TRIES=${SIGNOFF_MAX_TRIES:-200}
[[ "$SIGNOFF_MAX_TRIES" =~ ^[0-9]{1,4}$ ]] || SIGNOFF_MAX_TRIES=200

# A jq function over an array of candidate markers, each with .at (created_at),
# .id, .trusted (posted by an OWNER, MEMBER or COLLABORATOR) and .bytes (its
# comment body's size): the trusted ones newest first, then the rest newest
# first, cut where the running total of .bytes passes $bytes, and at most $tries.
# signoff_candidate turns a comment {id, created_at, author_association, body}
# into those fields; a missing or unknown association is not trusted.
SIGNOFF_ORDER_JQ='def signoff_candidate:
  {id: (.id // 0), at: (.created_at // ""),
   trusted: (.author_association as $a | ["OWNER", "MEMBER", "COLLABORATOR"] | any(. == $a)),
   bytes: (.body | utf8bytelength)};
def signoff_order($bytes; $tries):
  (map(select(.trusted)) | sort_by(.at, .id) | reverse)
  + (map(select(.trusted | not)) | sort_by(.at, .id) | reverse)
  | [foreach .[] as $c (0; . + $c.bytes; select(. <= $bytes) | $c)]
  | .[:$tries];'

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
# <comments> is a file of JSON objects {id, created_at, author_association,
# body}, one per line. Comments carrying that exact first line are tried in
# signoff_order, so copies of the line cannot hide a valid one; who posted it
# does not make it valid, the signature is the proof. Exit 0 and prints
# "comment <id>" when one verifies; exit 1 and prints why not; exit 2 when
# <comments> is unreadable.
signed_comment() {
  local file=$1 text=$2 ns=$3 signers=$4 w=$5 cand id sig why=''
  jq -c -s --arg first "<!-- $text" --arg armor "$SIGNED_ARMOR" \
    --argjson bytes "$SIGNOFF_MAX_BYTES" --argjson tries "$SIGNOFF_MAX_TRIES" "$SIGNOFF_ORDER_JQ"'
    [ .[] | select(type == "object" and (.body | type) == "string" and (.body | length) <= 16384)
      | . as $c
      | ($c.body | gsub("\r\n"; "\n") | split("\n")) as $l
      | ([range(0; $l | length) | select($l[.] == $first)] | first) as $i
      | select($i != null)
      | ($c | signoff_candidate)
        + {sig: ([$l[($i + 1):] | join("\n") | capture("^" + $armor)] | first | .sig // null)} ]
    | signoff_order($bytes; $tries) | .[]' "$file" >"$w/signoff-candidates" 2>/dev/null || return 2
  while IFS= read -r cand; do
    id=$(jq -r '.id' <<<"$cand")
    [[ "$id" =~ ^[0-9]{1,20}$ ]] || id="?"
    sig=$(jq -r '.sig // ""' <<<"$cand")
    if signed_text_verifies "$signers" "$ns" "$text" "$sig" "$w"; then
      echo "comment $id"
      return 0
    fi
    # Report the first tried marker's reason when none verifies.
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
