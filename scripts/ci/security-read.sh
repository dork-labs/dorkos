#!/usr/bin/env bash
# security-read.sh — Security's pre-open read marker: what it binds to, how
# Security signs it, and how an author, open-pr.sh and pr-gates check it.
#
#   scripts/ci/security-read.sh payload [--base <commit>] [--base-ref <name>] [--repo <owner/name>] [--head <rev>]
#   scripts/ci/security-read.sh sign --key <private-key-file> [same options]
#   scripts/ci/security-read.sh verify <marker-file> [same options] [--allowed-signers <file>]
#   scripts/ci/security-read.sh scope < <paths, one per line>
#   scripts/ci/security-read.sh listing [-C <git-dir>] <merge-base> <head>
#   scripts/ci/security-read.sh fetch-listing <owner/name> <merge-base> <head>
#   scripts/ci/security-read.sh check <body-file> <owner/name> <base-ref> <listing-file> <allowed-signers>
#   scripts/ci/security-read.sh namespace-allowed <allowed-signers>
#
# WHY (decided Dec 16, the lead, the owner and Security). The cloud review
# refuses some pull requests: today any that edits
# .github/workflows/claude-code-review.yml (ci/security/lens-refused-paths has
# the list and the why). Such a PR gets no cloud Security verdict, so it used to
# wait after open for Security to sign its head, and every push or rebase voided
# the sign (#5733, #5734). Now Security reads the change BEFORE the PR opens,
# signs what it read, and the marker rides in the PR body; pr-gates accepts it
# in place of the cloud verdict on exactly those PRs. Every other PR is decided
# as before.
#
# WHAT THE SIGN BINDS TO. Not a commit. The listing: one line per file changed
# between the merge-base and the head,
#     <base-mode> <head-mode> <base-blob> <head-blob> <path>
# from `git diff --raw --no-renames` (a rename is a delete plus an add; a
# missing side is mode 000000 and an all-zero blob), sorted by path in byte
# order, each line ending in a newline. Its SHA-256 is `set`, and its line count
# is `n`. Security signs exactly this text, with no newline:
#     dorkos-security-read v1 repo=<owner/name> base=<base-ref> scope=all set=<64 hex> n=<count>
# with `ssh-keygen -Y sign -n dorkos-security-read`, the same key as its review
# marker, verified as security@dorkos against main's ci/security/allowed_signers.
# The namespace is new so a pre-open read can never pass as a per-head review
# (dorkos-security-review) or the other way round. So:
#   - a rebase or force-push that changes no changed file's bytes or mode on
#     either side keeps the read valid;
#   - any change to a file's content or mode, or a file added to or dropped
#     from the change, breaks it, and the check names each such file (from the
#     unsigned `files:` copy of the listing, used only when its SHA-256 is the
#     signed `set`). Main moving on does not break it by itself: the listing is
#     measured from the merge-base, so main changing a file the branch also
#     changes breaks it only once the branch merges or rebases that main.
# A copy on another PR counts only if that PR makes exactly the same change.
#
# THE MARKER, as `sign` prints it and open-pr.sh puts it in the PR body:
#     ```dorkos-security-read
#     dorkos-security-read v1 repo=... base=main scope=all set=... n=...
#     -----BEGIN SSH SIGNATURE-----
#     ...
#     -----END SSH SIGNATURE-----
#     files:
#     <the listing>
#     ```
# A body carries at most one; two or more count as none. pr-gates does not run
# on `edited`, so a marker pasted into the body after open counts only after a
# push or a re-run of pr-gates; open-pr.sh --security-read adds it at open.
#
# MODES
#   payload  prints the text to sign and the listing, for the local branch
#            (--head, default HEAD) against its merge-base with --base (default
#            origin/main). Security reads `git diff <merge-base> <head>`.
#   sign     the same, signed with the private key file passed as --key (its
#            path is only ever handed to ssh-keygen; nothing here reads a key or
#            knows where one lives). Prints the marker block.
#   verify   an author's local check of a marker file against the branch:
#            the listing, then the signature against --allowed-signers (default
#            --base's own ci/security/allowed_signers, read with git show).
#            Prints the canonical marker block on success.
#   scope    prints the paths on stdin that the cloud review refuses
#            (LENS_REFUSED_PATHS gives the list; default ci/security/
#            lens-refused-paths beside this script's repository).
#   listing  the canonical listing for two commits in this or the -C git dir.
#   fetch-listing  the same from a throwaway repository: blobless, depth-1
#            fetches of the two commits from SECURITY_READ_REMOTE (default
#            https://github.com/<owner/name>.git), as exact-revert-check.sh
#            does. GH_TOKEN, when set, goes as an HTTP header through the
#            environment. Nothing is checked out or run.
#   check    pr-gates' question: does <body-file> carry a marker for this repo,
#            base ref and <listing-file> that verifies against <allowed-signers>?
#   namespace-allowed  exit 0 when <allowed-signers> has a security@dorkos line
#            allowed to sign dorkos-security-read.
#
# Exit codes: 0 yes / done; 1 no (the reason is printed); 2 usage, or something
# could not be read or computed. Needs git, ssh-keygen, and sha256sum or shasum.
# Fixtures: scripts/test-security-read.sh. Ledger:
# ci/ledger/261216-180000-security-read-before-open.md.

set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
NS=dorkos-security-read
PRINCIPAL=security@dorkos
LENS_REFUSED_PATHS=${LENS_REFUSED_PATHS:-$here/../../ci/security/lens-refused-paths}
TEXT_RE='^dorkos-security-read v1 repo=([A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}) base=([A-Za-z0-9._/-]{1,200}) scope=(all) set=([0-9a-f]{64}) n=([1-9][0-9]{0,6})$'
LINE_RE='^[0-7]{6} [0-7]{6} [0-9a-f]{40}([0-9a-f]{24})? [0-9a-f]{40}([0-9a-f]{24})? [^[:cntrl:]]+$'
FENCE='```dorkos-security-read'

usage() {
  sed -n '4,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "security-read: $*" >&2
  exit 2
}

sha256() { # stdin -> 64 hex
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | cut -d' ' -f1
  else
    return 2
  fi
}

w=$(mktemp -d) || err "no temp dir"
trap 'rm -rf "$w"' EXIT

# listing <git-dir or ""> <merge-base> <head> > the canonical listing. Exit 2
# on anything git cannot answer, a line git prints in an unexpected shape, a
# path with a control character, or an empty change.
listing() {
  local gd=$1 mb=$2 hd=$3 meta path line
  local -a g=(git)
  [ -n "$gd" ] && g=(git -C "$gd")
  "${g[@]}" -c core.hooksPath=/dev/null diff --raw -z --no-renames --no-abbrev --no-ext-diff \
    --no-textconv "$mb" "$hd" -- >"$w/raw" 2>"$w/raw.err" ||
    err "git could not diff ${mb:0:10}..${hd:0:10}: $(tail -n 1 "$w/raw.err")"
  : >"$w/unsorted"
  while IFS= read -r -d '' meta && IFS= read -r -d '' path; do
    [[ "$meta" =~ ^:([0-7]{6})\ ([0-7]{6})\ ([0-9a-f]{40,64})\ ([0-9a-f]{40,64})\ [A-Z][0-9]*$ ]] ||
      err "unexpected git diff line: $meta"
    line="${BASH_REMATCH[1]} ${BASH_REMATCH[2]} ${BASH_REMATCH[3]} ${BASH_REMATCH[4]}"
    [[ "$path" =~ [[:cntrl:]] ]] && err "a changed path has a control character; it cannot be listed"
    printf '%s %s\n' "$line" "$path" >>"$w/unsorted"
  done <"$w/raw"
  [ -s "$w/unsorted" ] || err "${mb:0:10}..${hd:0:10} changes nothing"
  LC_ALL=C sort -t ' ' -k5 "$w/unsorted"
}

# text <repo> <base-ref> <listing-file>: the signed text, rebuilt from values.
text_for() {
  local set n
  set=$(sha256 <"$3") || err "no sha256sum or shasum"
  n=$(wc -l <"$3" | tr -d ' ')
  printf 'dorkos-security-read v1 repo=%s base=%s scope=all set=%s n=%s' "$1" "$2" "$set" "$n"
}

# namespace_allowed <allowed-signers>: a line for security@dorkos whose
# namespaces= names dorkos-security-read, or that has no namespaces= at all.
namespace_allowed() {
  local line ns n
  [ -r "$1" ] || return 1
  while IFS= read -r line; do
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    [[ "${line%%[[:space:]]*}" =~ (^|,)security@dorkos(,|$) ]] || continue
    if [[ "$line" =~ namespaces=\"([^\"]*)\" ]]; then
      IFS=, read -r -a ns <<<"${BASH_REMATCH[1]}"
      for n in "${ns[@]}"; do [ "$n" = "$NS" ] && return 0; done
    else
      return 0
    fi
  done <"$1"
  return 1
}

# parse <body-file>: splits the one marker into $w/m.text, $w/m.sig and
# $w/m.files. Exit 0 found one, 1 none, 3 more than one.
parse() {
  tr -d '\r' <"$1" >"$w/body" || err "could not read $1"
  rm -f "$w/m.text" "$w/m.sig" "$w/m.files" "$w/m.count"
  awk -v d="$w" '
    /^dorkos-security-read v1 / { count++ }
    state == 0 && /^dorkos-security-read v1 / { if (count == 1) { print > (d "/m.text"); state = 1 }; next }
    state == 1 { if ($0 == "-----BEGIN SSH SIGNATURE-----") { print > (d "/m.sig"); state = 2 } else state = 9; next }
    state == 2 { print > (d "/m.sig"); if ($0 == "-----END SSH SIGNATURE-----") state = 3; next }
    state == 3 { state = ($0 == "files:") ? 4 : 9; next }
    state == 4 { if ($0 ~ /^```/ || $0 == "") state = 9; else print > (d "/m.files"); next }
    END { print count + 0 > (d "/m.count") }
  ' "$w/body" || err "could not read the marker"
  case "$(cat "$w/m.count")" in
    0) return 1 ;;
    1) return 0 ;;
    *) return 3 ;;
  esac
}

# what_changed <signed listing> <actual listing>: one line per path whose line
# differs, saying how.
what_changed() {
  awk '
    function key(s) { for (i = 1; i <= 4; i++) sub(/^[^ ]+ /, "", s); return s }
    FNR == NR { a[key($0)] = $0; next }
    { p = key($0); b[p] = $0 }
    END {
      for (p in b) {
        if (!(p in a)) { print p " (added to the change since Security read it)"; continue }
        if (a[p] == b[p]) continue
        split(a[p], x, " "); split(b[p], y, " ")
        if (x[3] != y[3] || x[1] != y[1]) print p " (main changed it since Security read it; its base side differs)"
        else if (x[4] != y[4]) print p " (content changed since Security read it)"
        else print p " (mode changed since Security read it)"
      }
      for (p in a) if (!(p in b)) print p " (no longer in the change)"
    }' "$1" "$2" | LC_ALL=C sort
}

# check <body> <repo> <base-ref> <listing> <signers>: pr-gates' and verify's
# one decision. Prints "ok <text>" and exits 0, or prints why not and exits 1.
check() {
  local body=$1 repo=$2 base=$3 lst=$4 signers=$5 rc=0 text want mrepo mbase mset mn fset
  [ -s "$lst" ] || err "the listing $lst is empty"
  parse "$body" || rc=$?
  case "$rc" in
    0) ;;
    1) echo "no pre-open read marker (a line starting 'dorkos-security-read v1 ')"; return 1 ;;
    3) echo "more than one pre-open read marker; a body carries exactly one"; return 1 ;;
  esac
  text=$(cat "$w/m.text")
  [[ "$text" =~ $TEXT_RE ]] || { echo "the marker's first line is not a well-formed v1 marker"; return 1; }
  mrepo=${BASH_REMATCH[1]} mbase=${BASH_REMATCH[2]} mset=${BASH_REMATCH[4]} mn=${BASH_REMATCH[5]}
  [ "$mrepo" = "$repo" ] || { echo "the marker is for $mrepo, not $repo"; return 1; }
  [ "$mbase" = "$base" ] || { echo "the marker is for base $mbase, not $base"; return 1; }
  want=$(text_for "$repo" "$base" "$lst")
  if [ "$text" != "$want" ]; then
    echo "Security read a different change (signed set ${mset:0:12}, n=$mn; this change is set $(sed -E 's/.* set=([0-9a-f]{12}).* n=([0-9]+)$/\1, n=\2/' <<<"$want"))."
    fset=""
    if [ -s "$w/m.files" ] && ! grep -qvE "$LINE_RE" "$w/m.files"; then
      fset=$(sha256 <"$w/m.files")
    fi
    if [ "$fset" = "$mset" ]; then
      echo "Files that differ from what Security read:"
      what_changed "$w/m.files" "$lst" | head -n 50 | sed 's/^/  /'
    else
      echo "The marker's files: list does not match its signed set, so the changed files can't be named."
    fi
    echo "Send Security the new diff for a new read before the change can count."
    return 1
  fi
  if ! namespace_allowed "$signers"; then
    echo "main's ci/security/allowed_signers has no security@dorkos key for $NS yet, so no pre-open read counts (Security adds the line)"
    return 1
  fi
  command -v ssh-keygen >/dev/null 2>&1 || err "ssh-keygen is not installed"
  if ! grep -qxE '[A-Za-z0-9+/=]{1,100}|-----(BEGIN|END) SSH SIGNATURE-----' "$w/m.sig" ||
    grep -qvxE '[A-Za-z0-9+/=]{1,100}|-----(BEGIN|END) SSH SIGNATURE-----' "$w/m.sig"; then
    echo "the marker has no well-formed SSH signature"
    return 1
  fi
  if ! printf '%s' "$want" | ssh-keygen -Y verify -f "$signers" -I "$PRINCIPAL" -n "$NS" \
    -s "$w/m.sig" >"$w/verify.out" 2>&1; then
    echo "the signature does not verify as $PRINCIPAL in namespace $NS against main's ci/security/allowed_signers"
    return 1
  fi
  echo "ok $want"
}

# local_opts "$@": --base, --base-ref, --repo, --head, --key, --allowed-signers.
BASE=origin/main BASE_REF=main HEAD_REV=HEAD KEY="" SIGNERS="" REPO_OPT=""
local_opts() {
  while [ $# -gt 0 ]; do
    [ $# -ge 2 ] || usage
    case "$1" in
      --base) BASE=$2 ;;
      --base-ref) BASE_REF=$2 ;;
      --repo) REPO_OPT=$2 ;;
      --head) HEAD_REV=$2 ;;
      --key) KEY=$2 ;;
      --allowed-signers) SIGNERS=$2 ;;
      *) usage ;;
    esac
    shift 2
  done
}
# The repository: --repo, else REPO, else origin's GitHub URL, else dork-labs/dorkos.
local_repo() {
  local url
  if [ -n "$REPO_OPT" ]; then
    echo "$REPO_OPT"
  elif [ -n "${REPO:-}" ]; then
    echo "$REPO"
  elif url=$(git remote get-url origin 2>/dev/null) &&
    [[ "$url" =~ github\.com[:/]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)$ ]]; then
    echo "${BASH_REMATCH[1]%.git}"
  else
    echo dork-labs/dorkos
  fi
}
# local_listing: the local branch's listing to $w/listing; sets MB.
local_listing() {
  git rev-parse --verify --quiet "$BASE^{commit}" >/dev/null || err "$BASE is not a commit here; git fetch origin main first"
  git rev-parse --verify --quiet "$HEAD_REV^{commit}" >/dev/null || err "$HEAD_REV is not a commit here"
  MB=$(git merge-base "$BASE" "$HEAD_REV") || err "no merge base between $BASE and $HEAD_REV"
  listing "" "$MB" "$(git rev-parse "$HEAD_REV^{commit}")" >"$w/listing" || exit 2
}

mode=${1:-}
[ $# -gt 0 ] && shift
case "$mode" in
  -h | --help) usage ;;
  payload | sign)
    local_opts "$@"
    repo=$(local_repo)
    local_listing
    text=$(text_for "$repo" "$BASE_REF" "$w/listing")
    if [ "$mode" = payload ]; then
      echo "$text"
      echo "files:"
      cat "$w/listing"
      echo "read: git diff $MB $(git rev-parse "$HEAD_REV")" >&2
      exit 0
    fi
    [ -n "$KEY" ] || err "sign needs --key <private-key-file>"
    [ -r "$KEY" ] || err "cannot read the key file $KEY"
    printf '%s' "$text" | ssh-keygen -q -Y sign -f "$KEY" -n "$NS" >"$w/sig" 2>"$w/sign.err" ||
      err "ssh-keygen could not sign: $(tail -n 1 "$w/sign.err")"
    printf '%s\n%s\n' "$FENCE" "$text"
    cat "$w/sig"
    echo "files:"
    cat "$w/listing"
    echo '```'
    ;;
  verify)
    [ $# -ge 1 ] || usage
    marker=$1
    shift
    local_opts "$@"
    [ -r "$marker" ] || err "cannot read $marker"
    repo=$(local_repo)
    local_listing
    if [ -z "$SIGNERS" ]; then
      SIGNERS=$w/allowed_signers
      git show "$BASE:ci/security/allowed_signers" >"$SIGNERS" 2>/dev/null || : >"$SIGNERS"
    fi
    out=$(check "$marker" "$repo" "$BASE_REF" "$w/listing" "$SIGNERS") || {
      rc=$?
      echo "$out" >&2
      exit "$rc"
    }
    echo "security-read: verified, ${out#ok }" >&2
    printf '%s\n%s\n' "$FENCE" "$(cat "$w/m.text")"
    cat "$w/m.sig"
    echo "files:"
    cat "$w/listing"
    echo '```'
    ;;
  scope)
    [ $# -eq 0 ] || usage
    [ -r "$LENS_REFUSED_PATHS" ] || err "cannot read $LENS_REFUSED_PATHS"
    grep -vE '^[[:space:]]*(#|$)' "$LENS_REFUSED_PATHS" >"$w/patterns"
    [ -s "$w/patterns" ] || exit 0
    # grep exits 1 when nothing matches: that is an empty answer, not an error.
    grep -v '^$' | grep -iE -f "$w/patterns" | LC_ALL=C sort -u
    rc=${PIPESTATUS[1]}
    [ "$rc" -le 1 ] || err "could not match paths against $LENS_REFUSED_PATHS"
    exit 0
    ;;
  listing)
    gd=""
    if [ "${1:-}" = -C ]; then
      [ $# -ge 2 ] || usage
      gd=$2
      shift 2
    fi
    [ $# -eq 2 ] || usage
    listing "$gd" "$1" "$2"
    ;;
  fetch-listing)
    [ $# -eq 3 ] && [[ "$1" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] && [[ "$2" =~ ^[0-9a-f]{40}$ ]] &&
      [[ "$3" =~ ^[0-9a-f]{40}$ ]] || usage
    remote=${SECURITY_READ_REMOTE:-https://github.com/$1.git}
    export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
    unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
    if [ -n "${GH_TOKEN:-}" ] && [[ "$remote" == https://github.com/* ]]; then
      auth=$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')
      export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader \
        GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $auth"
    fi
    git init -q "$w/r" 2>/dev/null || err "could not make a scratch repository"
    if ! { git -C "$w/r" remote add origin "$remote" &&
      git -C "$w/r" config remote.origin.promisor true &&
      git -C "$w/r" config remote.origin.partialclonefilter blob:none; }; then
      err "could not set up the scratch repository"
    fi
    git -C "$w/r" -c core.hooksPath=/dev/null fetch -q --no-tags --no-write-fetch-head --depth=1 \
      --filter=blob:none origin "$2" "$3" 2>"$w/fetch.err" ||
      err "could not fetch ${2:0:10} and ${3:0:10}: $(tail -n 1 "$w/fetch.err")"
    listing "$w/r" "$2" "$3"
    ;;
  check)
    [ $# -eq 5 ] || usage
    [ -r "$1" ] || err "cannot read $1"
    [ -r "$4" ] || err "cannot read $4"
    check "$@"
    ;;
  namespace-allowed)
    [ $# -eq 1 ] || usage
    namespace_allowed "$1"
    ;;
  *) usage ;;
esac
