#!/usr/bin/env bash
# release-gate.sh — may release vX.Y.Z, cut from main commit P, go to npm now?
#
#   scripts/release-gate.sh decide <facts.json>
#   scripts/release-gate.sh facts <version> <P-sha> [<release-branch-tip>]
#   scripts/release-gate.sh qa-run <version> <P-sha> <release-branch-tip>
#
# DOR-5123 (daily release, design §5 `gate`). The decision the Release Publish
# workflow's `gate` job makes right before npm, with nobody clicking approve.
# It re-proves, at publish time, what made P worth releasing:
#
#   1. P is on main's first-parent history, nothing on main since has reverted
#      it, and no auto-revert PR is open for it;
#   2. P's own full run is green: the newest completed run of each full-run
#      workflow (FULL_RUN_WORKFLOWS, default browser-test.yml) on P, from a
#      `push` or `schedule` on main (FULL_RUN_EVENTS), concluded success;
#   3. P came through the merge queue green: every context in main's
#      ci/required-checks.json has a GitHub Actions check run on P from a
#      gh-readonly-queue/main/* build, and its latest attempt passed (success,
#      or skipped as GitHub's queue counts it). A squash queue merge lands the
#      queue's own commit on main, so those runs sit on P's SHA. A context
#      that is a workflow organization ruleset 28474099 can require (pr-gates,
#      not-held, release-window) counts only from that workflow, by workflow
#      id: the ruleset's copy when it ran on P, else the repository's own
#      (main's .github/scripts/required-workflow-runs.jq names both). When both
#      copies ran on P, the other copy's latest attempt must pass too. Every id
#      must be a positive integer, or it refuses.
#   4. Security read every merge since the last release (PM rule, Dec 4;
#      Security's design read, Dec 6). The range is main's first-parent
#      history from P back to where the newest vX.Y.Z tag below this version
#      meets it (the previous release's P, or its release commit when that
#      landed on main). Each commit in it is a squash merge; for its merged PR
#      (commits/<sha>/pulls), except the merge-tail app's back-merge
#      (dorkos-merge-tail[bot], head release-backmerge/vX.Y.Z in this repo):
#        a. Security reviewed the merged head: a passing `security-verdict`
#           status there (counted by ci/security/signoff.sh, the same rule as
#           pr-gates), or Security's signed review marker for that head; or,
#           as pr-gates lets one merge with no sign-off (DOR-5122), the PR is
#           the merge-tail app's auto-revert/<sha12> PR and main's
#           scripts/ci/exact-revert-check.sh, read at the head this compared,
#           proves it the exact revert of a merged PR's commit S, at the merged
#           head and at the squash on main (revert_facts). S must be in P's
#           history and either a merge in this range that passed (a) itself,
#           by sha and PR, or in the previous release's history: a revert puts
#           back code from before S, so S must be code a gate already read.
#           A failed or odd answer from that check refuses, naming the PR;
#        b. if any `security-conditions` status was ever posted, in any state,
#           on the merged head or on the squash commit, the PR carries
#           Security's signed CHECKED marker, namespace dorkos-security-checked:
#             <!-- dorkos-security-checked v1 repo=<owner/name> pr=<n> sha=<squash sha>
#             -----BEGIN SSH SIGNATURE-----
#             ...
#             -----END SSH SIGNATURE-----
#             -->
#      With a release-branch tip (Release Publish's `gate`, once the branch has
#      commits; the cut has none and omits it), every commit in P..tip is read
#      too. The release commit (no trailer, subject `chore(release): vX.Y.Z`)
#      is skipped. Every other commit must carry exactly one
#      `(cherry picked from commit <sha>)` line, read as proof.ts's
#      checkReleaseCherryPicks reads it, and its source is checked like a
#      merge in the range: the merged PR into main whose squash is that source,
#      a. at its merged head, b. CHECKED for that source sha. A commit with no
#      such line (and not the release commit) or with more than one refuses.
#      Security's signed RELEASE-OK for exactly this version and P stands in
#      for a and b on the merges in the range only, never for picks: those are
#      checked whether or not it exists (namespace dorkos-security-release-ok, signed text
#      `dorkos-security-release-ok v1 repo=<owner/name> version=X.Y.Z p=<P>`),
#      as a comment on one of the 10 newest issues labelled release-ok, open or
#      closed. `decide` says on stderr when it was used, and facts.security
#      records which issue and comment. Every signature verifies against main's
#      ci/security/allowed_signers, read at the head it compared, as
#      security@dorkos (ci/security/signoff.sh). A range plus picks longer than
#      MAX_SECURITY_MERGES (150) is refused unread: RELEASE-OK covers the range,
#      never the picks. However short the range, one of the two must hold: the
#      read of every merge in it, or the RELEASE-OK.
#   6. The PM said GO on every merged PR in the range, and every pick's source
#      PR, that changes PM-owned text (DOR-5741, PM ruling Dec 23). Checked
#      after rule 4 and before rule 5, so rule 5 stays last. Main's
#      ci/pm-go-paths.json and scripts/ci/pm-go-paths.jq, read through the
#      contents API at the head facts compared (never a checkout's or a
#      branch's copy), say whether a merge's squash on main (its files and
#      patches, commits/<sha>) touches a PM case. Such a PR needs, in a comment
#      on it from the repository's OWNER, MEMBER or COLLABORATOR association
#      that also carries the PM's agent provenance line (PM_AGENT), a line that
#      is exactly `dorkos-pm-go v1 repo=<owner/name> pr=<n> head=<merged head>`,
#      the head in full. A GO for another head, PR or repository, or from
#      another agent, is no GO. Security's RELEASE-OK never stands in for it:
#      under a RELEASE-OK the range is still read for this rule alone (each
#      merge's PR, files and, when it touches a case, comments). The back-merge
#      is exempt. The refusal names the oldest such merge first, as `no PM GO
#      for #<n> at its merged head <head> (PM text: <cases>), merged as
#      <squash>`: scripts/daily-release.sh's pick reads that squash and steps
#      below it, so the cut never stalls on it.
#   5. QA said GO on exactly this version and P (DOR-5689: 0.148.0 and 0.149.0
#      shipped before QA had checked the commit they shipped): a line that is
#      exactly `dorkos-qa-go v1 repo=<owner/name> version=X.Y.Z p=<P>`, give or
#      take surrounding whitespace, in a comment from the repository's OWNER,
#      MEMBER or COLLABORATOR association on one of the same 10 release-ok
#      issues, in a comment that also carries QA's agent provenance line
#      (`<!-- agent:provenance {..."agent":"dork:agent:<QA's id>"...} -->`, as
#      @dorkos/shared/provenance writes it). It is not signed (QA holds no
#      key): every agent posts through the same GitHub login, so the line says
#      which agent posted it. That catches a process mistake, not a forgery;
#      we trust our own agents. P is in full: a short sha, another commit or another version
#      is no GO. Checked last, so `REFUSE no QA GO ...` means every other rule
#      held (the daily cut relies on that: it picks P before QA can check it).
#      OR (DOR-5740; Security's rule) a release-qa run stands as the GO: one
#      of release-qa.yml's runs (read from repos/$REPO/actions/workflows/
#      release-qa.yml/runs?event=workflow_dispatch&branch=main, and every
#      field below checked on each run, never the query's filter alone) whose
#      path is exactly .github/workflows/release-qa.yml, head_branch main,
#      event workflow_dispatch, repository this one, status completed,
#      conclusion success and display_title, compared as a string, exactly
#      `release-qa v<X.Y.Z> <P> <tip>`, tip being the release-branch tip the
#      gate was given (none at the cut, so no run counts there). release-qa.yml
#      re-derives P on main and fails unless the branch is at that tip, so a
#      green run proves its title; a pick since then moves the tip, and the old
#      run no longer counts. The runs are read only when no GO comment counts;
#      a failed read refuses as unreadable.
#
# `qa-run <version> <P> <tip>` prints the newest such run for that tip, its
# status and conclusion aside, as `none`, `pending`, `success` or `failure`,
# for scripts/daily-release.sh, which dispatches release-qa.yml. A run for an
# older tip is `none`, so the new tip gets its own run. Exit 2 when the runs
# cannot be read.
#
# What it does NOT re-check, because proof.ts (job `prove`) and release-cli.ts
# (job `prepare`) already prove it: the tip equals expected_sha, the branch was
# cut at P (merge-base with main), and P..tip holds only the release commit
# (version files, changelog, API version) and clean cherry-picks of main.
#
# `decide` prints exactly one line, `SHIP` or `REFUSE <reason>`, and exits 0.
# The caller ships only on the exact line `SHIP`.
# facts.json: {version, p, repo, mainHead, unreadable[], compare{status, ahead_by,
#   behind_by, commits[{sha, parents[], message}]}, pSubject, pr, revertPrOpen,
#   fullRuns{workflows[], events[], runs[]}, required[], checkRuns[], suites[],
#   requiredWorkflows{<name>: {repo, ruleset}}, queueRuns[{id, suite, workflow_id}],
#   security{previous, base, releaseOk{issue, comment, version, p},
#   qaGo{issue, comment, version, p}, qaRuns[release-qa runs], tooMany, merges[{sha, pr,
#   head, backmerge, verdict, review, reviewWhy, conditions, checked, checkedWhy, revert, pm}],
#   pmMerges[{sha, pr, head, backmerge, pm}] (rule 6's read under a RELEASE-OK, else null),
#   tip, picks[{pick, source, trailer, ...a merge's fields for the source}]}}
#   (tip and picks are null when no tip was given.) pm is null when the merge
#   touches no PM case, else {cases[], paths[], gos[{pr, head, comment}]}.
# `facts` builds it from read-only GitHub reads (GH overrides the binary; REPO
# defaults to $GITHUB_REPOSITORY, then dork-labs/dorkos). A read that fails is
# listed in `unreadable`, and `decide` refuses on it. It needs
# ci/security/signoff.sh beside scripts/ (every checkout of this file takes it),
# ssh-keygen when a signed marker is found, and git and a fetch from github.com
# when an auto-revert PR has no sign-off (main's exact-revert-check.sh, read
# through the contents API, so no checkout needs it; GH_TOKEN, as gh's, is the
# job's read-only token).
#
# Exit codes: 0 a decision (or facts) was printed; 2 usage or unreadable input.
# Fixtures: scripts/test-release-gate.sh.
set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
FULL_RUN_WORKFLOWS=${FULL_RUN_WORKFLOWS:-browser-test.yml test.yml}
FULL_RUN_EVENTS=${FULL_RUN_EVENTS:-push schedule}
# The GitHub Actions app. Only its check runs count, never statuses.
ACTIONS_APP_ID=15368
# DorkOS QA, whose provenance line a GO comment must carry (rule 5).
QA_AGENT=dork:agent:01M57RQ2F88MFMBCEQF1CF70DH
# DorkOS PM, whose provenance line a PM GO comment must carry (rule 6).
PM_AGENT=dork:agent:01M57KGE3B5S52KHV32HQJK6R8
# Rule 4: at most this many merges are read; the back-merge is exempt.
MAX_SECURITY_MERGES=${MAX_SECURITY_MERGES:-150}
MERGE_TAIL_APP='dorkos-merge-tail[bot]'
BACKMERGE_REF_RE='^release-backmerge/v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
# Rule 5's release-qa runs (Security's rule, DOR-5740): over a list of runs,
# those that are release-qa.yml dispatched on main in $repo with the run name
# `release-qa v$v $p $tip` (the release-branch tip it tested), status and
# conclusion aside. Every field is compared as a string; nothing read is ever
# made into a pattern. No tip, no run.
# shellcheck disable=SC2016 # $repo, $v, $p and $tip are jq variables, not shell ones.
QA_RUN_DEF='def qa_runs($repo; $v; $p; $tip):
  [ .[]? | objects
    | select(($repo | type) == "string" and $repo != "" and ($v | type) == "string" and ($p | type) == "string"
        and ($tip | type) == "string" and ($tip | test("^[0-9a-f]{40}$"))
        and .path == ".github/workflows/release-qa.yml" and .head_branch == "main"
        and .event == "workflow_dispatch" and .repository == $repo
        and .display_title == ("release-qa v" + $v + " " + $p + " " + $tip)) ];
  def qa_green: any(.[]; .status == "completed" and .conclusion == "success");'

usage() {
  sed -n '4,6p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "release-gate: $*" >&2
  exit 2
}
# How Security's sign-offs are counted, shared with scripts/pr-gates-check.sh.
# shellcheck source=../ci/security/signoff.sh
. "$(dirname "${BASH_SOURCE[0]}")/../ci/security/signoff.sh" 2>/dev/null || err "could not load ci/security/signoff.sh"

decide() {
  local f=$1
  local decision
  jq -e 'type == "object"' "$f" >/dev/null 2>&1 || err "unreadable facts: $f"
  decision=$(jq -r --argjson app "$ACTIONS_APP_ID" "$QA_RUN_DEF"'
    def sha: type == "string" and test("^[0-9a-f]{40}$");
    def passing: . == "success" or . == "skipped";
    def refuse(r): "REFUSE " + r;
    def latest: group_by(.suite) | map(sort_by(.id) | last);
    def ids_ok: type == "object" and length > 0
      and all(.[]; type == "object" and ([.repo, .ruleset] | all(type == "number" and . > 0 and . == floor)));
    . as $f
    | ($f.p // "") as $p
    | (($f.compare.commits // []) | map({key: .sha, value: (.parents[0] // "")}) | from_entries) as $parent
    | (if ($f.pr // 0) > 0 then "#\($f.pr)([^0-9]|$)" else null end) as $prRef
    | [($f.compare.commits // [])[]
        | select(
            (.message | contains($p) and test("revert"; "i"))
            or ((.message | split("\n")[0] | test("^revert"; "i"))
                and (($prRef != null and (.message | test($prRef)))
                     or (($f.pSubject // "") != "" and (.message | contains("\"" + $f.pSubject + "\""))))))
        | .sha] as $reverts
    # 2: the newest completed run of each full-run workflow on P.
    | [($f.fullRuns.workflows // [])[] as $w
        | [($f.fullRuns.runs // [])[]
            | select(.workflow == $w and .head_sha == $p and .head_branch == "main"
                     and .status == "completed"
                     and (.event as $e | ($f.fullRuns.events // []) | index($e)))]
        | sort_by(.created_at, .id) | last
        | {w: $w, run: .}] as $full
    # 3: each required context, from P own merge-queue build, latest attempt per suite.
    | ([($f.suites // [])[] | select((.head_branch // "") | startswith("gh-readonly-queue/main/")) | .id]) as $queue
    | (($f.queueRuns // []) | map({key: (.suite | tostring), value: .workflow_id}) | from_entries) as $wid
    | [($f.required // [])[] as $c
        | [($f.checkRuns // [])[]
            | select(.name == $c and .app_id == $app and (.suite as $s | $queue | index($s)))
            | . + {wid: $wid[.suite | tostring]}]
        # A required workflow by workflow id, never by name alone: its ruleset copy
        # if it ran, else its own. `other` is the copy not counted, when it ran too.
        | (($f.requiredWorkflows[$c]? | objects) // null) as $w
        | if $w == null then {runs: ., other: []}
          else (if any(.[]; .wid == $w.ruleset) then [$w.ruleset, $w.repo] else [$w.repo, $w.ruleset] end) as [$id, $alt]
            | {runs: map(select(.wid == $id)), other: map(select(.wid == $alt))} end
        | {c: $c, runs: (.runs | latest), other: (.other | latest)}] as $req
    # 4: Security read every merge in the range (facts.security)
    | ($f.security // null) as $s
    # 5: a green release-qa run for exactly this version, P and tip (DOR-5740).
    | ((($s | objects | .qaRuns) | arrays) // [] | qa_runs($f.repo; $f.version; $p; (($s | objects | .tip) // null)) | qa_green) as $qaRunGo
    | def prs: map("#\(.pr)" + if .pick then " (picked as \(.pick[0:12]))" else "" end)
        | if length > 10 then .[:10] + ["and \(length - 10) more"] else . end | join(", ");
      # Picks on the release branch after P (null at the cut: no tip).
      ($s.picks // []) as $pk
    | ($pk | map(select(.source == null))) as $nosource
    # A found sign-off records the version and P it named; both must match.
    | def names_p: type == "object" and .version == $f.version and .p == $p;
      def semver: split(".") | map(tonumber);
      # The QA GO: for this version and P, or, for a rollback to a commit that
      # already shipped, the GO of the older version that shipped from this
      # same P (facts read where the tag of that version meets main).
      def go_ok: type == "object" and .p == $p
        and (.version == $f.version
             or (.shipped == $p and (.version | type) == "string"
                 and (.version | test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$"))
                 and ((.version | semver) < ($f.version | semver))));
      .
    # A RELEASE-OK covers the merges since the previous release, never the picks.
    | ($s.releaseOk | names_p) as $ok
    | ([if $ok then empty else ($s.merges // [])[] | select(.backmerge != true) end]
       + [$pk[] | select(.source != null and .backmerge != true)]) as $m
    | def overrides($l): if ($l | any(.pick)) then "; a RELEASE-OK never covers cherry-picks after P"
        else "; a Security RELEASE-OK for v\($f.version) at P \($p[0:12]) overrides" end;
      .
    | ($m | map(select((.pr // 0) <= 0))) as $nopr
    | ($m | map(select((.pr // 0) > 0 and .gates != "pass"))) as $ungated
    # An exact auto-revert needs no sign-off of its own (DOR-5122, as in
    # pr-gates), only when what it reverts, S, is code this release trusts: in
    # P history, and a merge in this range Security reviewed (by sha and PR) or
    # in the previous release history. A revert of an unreviewed commit, or of
    # a revert (no review of its own), is not a free pass.
    | [($s.merges // [])[] | select((.pr // 0) > 0 and .backmerge != true and (.verdict == "pass" or .review == "pass"))
        | {sha, pr}] as $reviewed
    | def revert_ok: any(.revert | objects | .exact == true and (.of | sha) and .ancestor == true
        and (.beforeBase == true or (.of as $o | .ofPr as $n | any($reviewed[]; .sha == $o and .pr == $n))); .);
      def revert_note: map(select(.revert | objects | .exact == true))
        | if length == 0 then "" else
            "; " + (map("#\(.pr) is an exact revert of \(.revert.of[0:12]) (#\(.revert.ofPr)), "
              + if .revert.ancestor != true then "which is not in P history"
                else "which is neither a merge Security reviewed in this range nor in the previous release" end)
              | join("; ")) end;
      .
    | ($m | map(select((.pr // 0) > 0 and .verdict != "pass" and .review != "pass" and (revert_ok | not)))) as $unreviewed
    | ($m | map(select((.pr // 0) > 0 and .conditions != false and .checked != "pass"))) as $unchecked
    # 6: the PM GO, on every merge (oldest first) and pick whose change touches
    # a PM case. A RELEASE-OK never stands in: under one, pmMerges is the read.
    | def no_pm_go: map(objects | select(.backmerge != true and (.pr // 0) > 0
          and (.pm | type) == "object" and ((.pm.cases // []) | length) > 0)
        | select(.head as $h | .pr as $n | ((.pm.gos // []) | any(.[]; objects | .head == $h and .pr == $n)) | not));
      .
    | ((if $ok then ($s.pmMerges // []) else ($s.merges // []) end) | arrays | reverse | no_pm_go) as $nopmMerges
    | ($pk | no_pm_go) as $nopmPicks
    | if ($f.version // "" | test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$") | not) then refuse("bad version")
      elif ($p | sha | not) then refuse("bad P sha")
      elif ($f.unreadable // ["facts"] | length) > 0 then refuse("unreadable: " + ($f.unreadable // ["facts"] | join(", ")))
      elif ($f.mainHead | sha | not) then refuse("unreadable: main head")
      elif ($f.requiredWorkflows | ids_ok | not) then refuse("unreadable: required workflow ids")
      # 1. On main, first parent, not reverted.
      elif (["ahead", "identical"] | index($f.compare.status)) == null or $f.compare.behind_by != 0 then
        refuse("P \($p[0:12]) is not on main (compare says \($f.compare.status))")
      elif ($f.compare.commits | length) != $f.compare.ahead_by then
        refuse("main history read incomplete (\($f.compare.commits | length) of \($f.compare.ahead_by) commits)")
      elif ($f.mainHead != $p and ([$f.mainHead | recurse($parent[.] // empty)] | index($p)) == null) then
        refuse("P \($p[0:12]) is not on main first-parent history")
      elif ($reverts | length) > 0 then
        refuse("P \($p[0:12])\(if ($f.pr // 0) > 0 then " (#\($f.pr))" else "" end) was reverted on main by \($reverts[0][0:12])")
      elif $f.revertPrOpen != false then refuse("an auto-revert PR is open for P \($p[0:12])")
      # 2. P own full run.
      elif ($full | length) == 0 then refuse("no full-run workflow configured")
      elif ($full | map(select(.run == null)) | length) > 0 then
        ($full | map(select(.run == null)) | first) as $m
        | refuse("no completed full \($m.w) run on P \($p[0:12]) from \(($f.fullRuns.events // []) | join("/")) on main")
      elif ($full | map(select(.run.conclusion != "success")) | length) > 0 then
        ($full | map(select(.run.conclusion != "success")) | first) as $m
        | refuse("the newest full \($m.w) run on P (\($m.run.id)) concluded \($m.run.conclusion)")
      # 3. Required checks from the merge queue.
      elif ($req | length) == 0 then refuse("main required-checks list is empty")
      elif ($req | map(select(.runs | length == 0)) | length) > 0 then
        refuse("required check \($req | map(select(.runs | length == 0)) | first | .c) has no merge-queue run on P \($p[0:12])")
      elif ($req | map(select(.runs | any(.conclusion | passing | not))) | length) > 0 then
        ($req | map(select(.runs | any(.conclusion | passing | not))) | first) as $m
        | refuse("required check \($m.c) on P merge-queue build is \($m.runs | map(.conclusion // .status // "pending") | map(select(passing | not)) | first)")
      elif ($req | map(select(.other | any(.conclusion | passing | not))) | length) > 0 then
        ($req | map(select(.other | any(.conclusion | passing | not))) | first) as $m
        | refuse("required check \($m.c): its other copy on P merge-queue build is \($m.other | map(.conclusion // .status // "pending") | map(select(passing | not)) | first)")
      # 4. Security read every merge since the last release
      elif ($s | type) != "object" then refuse("unreadable: Security release checks")
      elif ($s.tooMany // 0) > 0 and $ok then
        refuse("the release branch after P holds \($s.tooMany) cherry-picks, more than the gate reads; a RELEASE-OK never covers cherry-picks after P")
      elif ($s.tooMany // 0) > 0 then
        refuse("the range since v\($s.previous) holds \($s.tooMany) merges, more than the gate reads; a Security RELEASE-OK for v\($f.version) at P \($p[0:12]) covers it")
      elif ($ok | not) and ($s.merges | type) != "array" then refuse("unreadable: Security release checks")
      elif ($s.tip != null and ($s.picks | type) != "array") then refuse("unreadable: Security release checks")
      elif ($nosource | length) > 0 then
        refuse("release-branch commit \($nosource[0].pick[0:12]) after P is neither the release commit nor a cherry-pick with exactly one (cherry picked from commit <sha>) line, so the Security review of it cannot be checked; a RELEASE-OK never covers cherry-picks after P")
      elif ($nopr | length) > 0 then
        if $nopr[0].pick then
          refuse("cherry-pick \($nopr[0].pick[0:12]) names source \($nopr[0].source[0:12]), which is no merged pull request'"'"'s squash on main, so the Security review of it cannot be checked; a RELEASE-OK never covers cherry-picks after P")
        else
          refuse("main commit \($nopr[0].sha[0:12]) since v\($s.previous) has no merged pull request, so the Security review of it cannot be checked")
        end
      elif ($ungated | length) > 0 then
        refuse("no passing pr-gates at the merged head of \($ungated | prs), so it may have merged outside the merge queue\(overrides($ungated))")
      elif ($unreviewed | length) > 0 then
        refuse("Security has not reviewed \($unreviewed | prs) at the merged head (no passing security-verdict and no verified signed review)\($unreviewed | revert_note)\(overrides($unreviewed))")
      elif ($unchecked | length) > 0 then
        refuse("the Security conditions on \($unchecked | prs) have no verified CHECKED marker for the merge on main\(overrides($unchecked))")
      # 6. The PM GO on PM-owned text (DOR-5741). The oldest merge first, with
      # its squash in full: the daily cut steps below it (daily-release.sh).
      elif ($nopmMerges | length) > 0 then
        $nopmMerges[0] as $n
        | refuse("no PM GO for #\($n.pr) at its merged head \($n.head) (PM text: \($n.pm.cases | join(", "))), merged as \($n.sha)"
            + (if ($nopmMerges | length) > 1 then "; nor for \($nopmMerges[1:] | prs)" else "" end)
            + (if ($nopmPicks | length) > 0 then "; nor for \($nopmPicks | prs)" else "" end)
            + "; the PM posts `dorkos-pm-go v1 repo=\($f.repo) pr=\($n.pr) head=\($n.head)` on #\($n.pr) with its provenance line, or the cut takes a P before \($n.sha[0:12])")
      elif ($nopmPicks | length) > 0 then
        $nopmPicks[0] as $n
        | refuse("no PM GO for #\($n.pr) (picked as \($n.pick[0:12])) at its merged head \($n.head) (PM text: \($n.pm.cases | join(", ")))"
            + (if ($nopmPicks | length) > 1 then "; nor for \($nopmPicks[1:] | prs)" else "" end)
            + "; the PM posts `dorkos-pm-go v1 repo=\($f.repo) pr=\($n.pr) head=\($n.head)` on #\($n.pr) with its provenance line")
      # 5. QA GO for exactly this version and P, last of all.
      elif ($s.qaGo | go_ok | not) and ($qaRunGo | not) then
        ($s.qaDrift // null) as $d
        | if ($d | type) == "object" and ($d.p | sha) and $d.p != $p then
            refuse("no QA GO for v\($f.version) at P \($p); QA'"'"'s GO for v\($f.version) names \($d.p[0:12]), and "
              + (if $d.status == "ahead" then
                   "main moved past it by \($d.ahead) commit\(if $d.ahead == 1 then "" else "s" end)"
                   + (if ($d.prs | length) > 0 then " (\($d.prs | map("#\(.)") | .[:10] | join(", "))\(if ($d.prs | length) > 10 then ", and \(($d.prs | length) - 10) more" else "" end))" else "" end)
                 else "this P is not after it (compare says \($d.status))" end)
              + ", so it does not cover this release; QA must check this P, or the release must go back to \($d.p[0:12])")
          else
            refuse("no QA GO for v\($f.version) at P \($p); QA must post it for this exact version and full P on a release-ok issue, with its provenance line")
          end
      else "SHIP"
      end' "$f") || err "could not decide"
  echo "$decision"
  # For the release record: which comments carried the sign-offs.
  [ "$decision" = SHIP ] || return 0
  # A GO comment for this P, else the release-qa run that stood as the GO.
  jq -r "$QA_RUN_DEF"'. as $f | select(($f.security.qaGo | type) != "object" or $f.security.qaGo.p != $f.p)
    | (($f.security.qaRuns | arrays) // [] | qa_runs($f.repo; $f.version; $f.p; $f.security.tip)
       | map(select(.status == "completed" and .conclusion == "success")) | sort_by(.created_at // "", .id // 0) | last)
    | "release-gate: release-qa run \(.id) (release-qa v\($f.version) \($f.p) \($f.security.tip)) stands as QA'"'"'s GO"' \
    "$f" >&2 2>/dev/null || true
  jq -r 'select((.security.qaGo | type) == "object" and .security.qaGo.p == .p)
    | .version as $v | .security.qaGo | if .version == $v then "release-gate: QA'"'"'s GO (issue #\(.issue), \(.comment)) names this version and P"
    else "release-gate: QA'"'"'s GO for v\(.version) (issue #\(.issue), \(.comment)) stands for this rollback: v\(.version) shipped from this same P" end' \
    "$f" >&2 2>/dev/null || true
  jq -r 'select((.security.releaseOk | type) == "object") | .security.releaseOk
    | "release-gate: Security'"'"'s RELEASE-OK (issue #\(.issue), \(.comment)) stood in for the per-merge Security checks since the previous release (never for cherry-picks after P)"' \
    "$f" >&2 2>/dev/null || true
  jq -r '[(.security.merges // [])[], (.security.picks // [])[] | objects
      | select(.verdict != "pass" and .review != "pass" and (.revert | objects | .exact == true))][]
    | "release-gate: #\(.pr) is an exact revert of \(.revert.of) (#\(.revert.ofPr)), proven by main'"'"'s scripts/ci/exact-revert-check.sh, so it needed no Security sign-off of its own (DOR-5122)"' \
    "$f" >&2 2>/dev/null || true
  jq -r '[(.security.merges // [])[], (.security.pmMerges // [])[], (.security.picks // [])[] | objects
      | select((.pm | type) == "object") | . as $m | {pr, head, go: ([.pm.gos[]? | select(.head == $m.head and .pr == $m.pr)] | first)}
      | select(.go != null)] | unique_by(.pr)[]
    | "release-gate: the PM'"'"'s GO (\(.go.comment)) covers the PM text in #\(.pr) at its merged head \(.head)"' \
    "$f" >&2 2>/dev/null || true
}

# paged <path> <jq>: every page of a list whose pages give {total, items}, as one
# JSON array; fails unless the items add up to the total.
paged() {
  local raw try
  for try in 1 2 3; do
    raw=$("$GH" api --hostname github.com --paginate "$1" --jq "$2") &&
      jq -cs 'if length > 0 and (map(.items | length) | add) == .[0].total
        and (map(.items) | add | map(.id) | unique | length) == .[0].total
        then map(.items) | add else error("short") end' <<<"$raw" 2>/dev/null && return 0
    [ "$try" -lt 3 ] && sleep "${RELEASE_GATE_RETRY_SLEEP:-5}"
  done
  return 1
}

# revert_facts <pr> <merged head> <squash sha> <workdir> <main head> <P> <base>:
# whether PR <pr>, the merge-tail app's auto-revert/<sha12> PR with no
# sign-off, is an exact revert (DOR-5122), as one line of JSON. Main's
# scripts/ci/exact-revert-check.sh at the head facts compared (never P's or a
# branch's copy, as pr-gates runs main's) proves it at the merged head and at
# the squash on main, or says it is not: {exact: false, why}. Only its exit 0
# with the one line naming this head and squash counts: {exact: true, of: S,
# ofPr: S's PR, ancestor: S is in P's history, beforeBase: S is in the
# previous release's}. Anything else is a failed read, named through `mark`,
# exit 1, so it refuses and names the PR.
revert_facts() {
  local pr=$1 head=$2 sha=$3 w=$4 hsha=$5 p=$6 base=$7 out rc of ofPr st anc=false before=false
  local check=$w/exact-revert-check.sh
  if [ ! -s "$check" ] && ! { "$GH" api --hostname github.com "repos/$REPO/contents/scripts/ci/exact-revert-check.sh?ref=$hsha" \
    --jq '.content | gsub("\n"; "") | @base64d' >"$check" && [ -s "$check" ]; }; then
    rm -f "$check"
    mark "Security: #$pr exact-revert check"
    return 1
  fi
  out=$(REPO="$REPO" GH="$GH" bash "$check" "$pr" "$head" "$sha" 2>"$w/exact-revert.err" </dev/null)
  rc=$?
  if [ "$rc" -eq 1 ]; then
    jq -cn --arg why "${out#not-exact-revert: }" '{exact: false, why: $why}'
    return 0
  fi
  if [ "$rc" -ne 0 ] ||
    ! [[ "$out" =~ ^exact-revert\ ([0-9a-f]{40})\ pr=([1-9][0-9]{0,9})\ head=([0-9a-f]{40})\ merge=([0-9a-f]{40})$ ]] ||
    [ "${BASH_REMATCH[3]}" != "$head" ] || [ "${BASH_REMATCH[4]}" != "$sha" ]; then
    echo "release-gate: the exact-revert check of #$pr answered exit $rc: $(tail -n 1 "$w/exact-revert.err" | cut -c1-300)" >&2
    mark "Security: #$pr exact-revert check"
    return 1
  fi
  of=${BASH_REMATCH[1]} ofPr=${BASH_REMATCH[2]}
  # A revert puts back the code from before S, so S must be code this release
  # already trusts: in P's history, and either read in this range (decide
  # checks its review) or in the previous release's history, which that
  # release's gate read. Asked of GitHub, never inferred from the range list.
  if ! st=$("$GH" api --hostname github.com "repos/$REPO/compare/$of...$p?per_page=1" --jq .status); then
    mark "Security: #$pr exact-revert check"
    return 1
  fi
  { [ "$st" = ahead ] || [ "$st" = identical ]; } && anc=true
  if [ -n "$base" ]; then
    if ! st=$("$GH" api --hostname github.com "repos/$REPO/compare/$of...$base?per_page=1" --jq .status); then
      mark "Security: #$pr exact-revert check"
      return 1
    fi
    { [ "$st" = ahead ] || [ "$st" = identical ]; } && before=true
  fi
  jq -cn --arg of "$of" --argjson ofPr "$ofPr" --argjson anc "$anc" --argjson before "$before" \
    '{exact: true, of: $of, ofPr: $ofPr, ancestor: $anc, beforeBase: $before}'
}

# merge_facts <squash sha> <(#N) from its subject, or empty> <workdir> <any|main>
# <main head> <P> <previous release's commit, or empty>: prints one merge's
# rule-4 facts (a line of JSON) for the merged PR whose squash on main is
# <squash sha>. A failed read is named through `mark`, exit 1.
# merged_pr <squash sha> <(#N) from its subject, or empty> <any|main>: the
# merged PR whose squash this is, as one line of JSON ({number: 0} for none);
# by its subject's (#N) only when GitHub names no PR with this merge commit. A
# pick's source must be a squash into main itself (base main, no subject
# fallback). Exit 1 when the read fails.
merged_pr() {
  local raw
  raw=$("$GH" api --hostname github.com "repos/$REPO/commits/$1/pulls" \
    --jq '[.[] | select(.merged_at != null) | {number, merge: .merge_commit_sha, base: (.base.ref // ""), head: .head.sha, ref: .head.ref, headRepo: (.head.repo.full_name // ""), author: .user.login, authorType: .user.type}]') ||
    return 1
  jq -ce --arg sha "$1" --arg n "$2" --arg into "$3" '
    map(select($into == "any" or .base == $into))
    | (map(select(.merge == $sha)) + map(select($n != "" and (.number | tostring) == $n))) | first // {number: 0}' <<<"$raw" 2>/dev/null
}

# is_backmerge <merged_pr JSON>: the merge-tail app's back-merge
# (release-window.yml proved it at merge).
is_backmerge() {
  jq -e --arg app "$MERGE_TAIL_APP" --arg repo "$REPO" --arg re "$BACKMERGE_REF_RE" \
    '.author == $app and .authorType == "Bot" and .headRepo == $repo and (.ref // "" | test($re))' \
    <<<"$1" >/dev/null 2>&1
}

# pm_rule <main head> <workdir>: main's PM path list and matching rule (rule
# 6), at the head facts compared, into <workdir>/pm/. Exit 1 when either
# cannot be read or the list names no case.
pm_rule() {
  mkdir -p "$2/pm" || return 1
  "$GH" api --hostname github.com "repos/$REPO/contents/ci/pm-go-paths.json?ref=$1" \
    --jq '.content | gsub("\n"; "") | @base64d' >"$2/pm/pm-go-paths.json" &&
    jq -e '.cases | type == "array" and length > 0' "$2/pm/pm-go-paths.json" >/dev/null 2>&1 &&
    "$GH" api --hostname github.com "repos/$REPO/contents/scripts/ci/pm-go-paths.jq?ref=$1" \
      --jq '.content | gsub("\n"; "") | @base64d' >"$2/pm/pm-go-paths.jq" &&
    jq -n -L "$2/pm" 'include "pm-go-paths"; [] | pm_hits({cases: []})' >/dev/null 2>&1
}

# pm_facts <squash sha> <pr> <workdir>: rule 6's facts for one merged PR, as
# one line of JSON: null when its squash on main touches no PM case, else
# {cases, paths, gos}: the cases in list order, the paths, and every PM GO on
# the PR for this repository and PR number (decide checks the head). Needs
# pm_rule's files. A failed read is named through `mark`, exit 1.
pm_facts() {
  local sha=$1 pr=$2 w=$3 hits
  if ! "$GH" api --hostname github.com --paginate "repos/$REPO/commits/$sha?per_page=100" \
    --jq '.files[]? | {filename, previous_filename, patch} | tojson' >"$w/pm-files" ||
    ! jq -s . "$w/pm-files" >"$w/pm-files.json" 2>/dev/null ||
    ! hits=$(jq -c -L "$w/pm" --slurpfile cfg "$w/pm/pm-go-paths.json" 'include "pm-go-paths"; pm_hits($cfg[0])' \
      "$w/pm-files.json" 2>/dev/null) || [ -z "$hits" ]; then
    mark "PM GO: #$pr files"
    return 1
  fi
  if [ "$hits" = '[]' ]; then
    echo null
    return 0
  fi
  if ! "$GH" api --hostname github.com --paginate "repos/$REPO/issues/$pr/comments?per_page=100" \
    --jq '.[] | {id, created_at, author_association, body} | tojson' >"$w/pm-comments" ||
    ! jq -cs --arg repo "$REPO" --arg pr "$pr" --arg pm "$PM_AGENT" --argjson hits "$hits" "$PM_GO_JQ"'
      | {cases: (reduce ($hits[] | .case) as $c ([]; if any(.[]; . == $c) then . else . + [$c] end)),
         paths: ($hits | map(.path) | unique), gos: .}' "$w/pm-comments" 2>/dev/null; then
    mark "PM GO: #$pr comments"
    return 1
  fi
}

# pm_merge_facts <squash sha> <(#N) from its subject, or empty> <workdir>:
# rule 6 alone for one merge in the range, for a RELEASE-OK, which stands in
# for rule 4 but never for this: {sha, pr, head, backmerge, pm}. A commit with
# no merged PR is {sha, pr: 0} (no PR can carry a GO; Security's RELEASE-OK
# covered it). A failed read is named through `mark`, exit 1.
pm_merge_facts() {
  local sha=$1 w=$3 raw mpr mhead
  if ! raw=$(merged_pr "$sha" "$2" any); then
    mark "PM GO: the pull request for ${sha:0:12}"
    return 1
  fi
  mpr=$(jq -r .number <<<"$raw")
  if ! [[ "$mpr" =~ ^[1-9][0-9]*$ ]]; then
    jq -c --arg sha "$sha" -n '{sha: $sha, pr: 0}'
    return 0
  fi
  if is_backmerge "$raw"; then
    jq -c --arg sha "$sha" --argjson pr "$mpr" -n '{sha: $sha, pr: $pr, backmerge: true}'
    return 0
  fi
  mhead=$(jq -r .head <<<"$raw")
  [[ "$mhead" =~ ^[0-9a-f]{40}$ ]] || { mark "PM GO: #$mpr head"; return 1; }
  pm_facts "$sha" "$mpr" "$w" >"$w/pm.json" || return 1
  jq -c --arg sha "$sha" --argjson pr "$mpr" --arg head "$mhead" --slurpfile pm "$w/pm.json" -n \
    '{sha: $sha, pr: $pr, head: $head, backmerge: false, pm: $pm[0]}'
}

merge_facts() {
  local sha=$1 n=$2 w=$3 into=$4 hsha=$5 p=$6 base=$7 raw mpr mhead verdict conditions review reviewWhy checked checkedWhy gates
  local revert=null
  if ! raw=$(merged_pr "$sha" "$n" "$into"); then
    mark "Security: the pull request for ${sha:0:12}"
    return 1
  fi
  mpr=$(jq -r .number <<<"$raw")
  if ! [[ "$mpr" =~ ^[1-9][0-9]*$ ]]; then
    jq -c --arg sha "$sha" -n '{sha: $sha, pr: 0}'
    return 0
  fi
  if is_backmerge "$raw"; then
    jq -c --arg sha "$sha" --argjson pr "$mpr" -n '{sha: $sha, pr: $pr, backmerge: true}'
    return 0
  fi
  mhead=$(jq -r .head <<<"$raw")
  [[ "$mhead" =~ ^[0-9a-f]{40}$ ]] || { mark "Security: #$mpr head"; return 1; }
  # pr-gates at the merged head, read rather than assumed (DOR-5689): a
  # required check proves nothing for an admin or hand merge, which skips the
  # queue. Every GitHub Actions check suite that ran it there must have passed
  # on its latest attempt, and at least one did run it.
  if ! "$GH" api --hostname github.com --paginate \
    "repos/$REPO/commits/$mhead/check-runs?check_name=pr-gates&app_id=$ACTIONS_APP_ID&filter=all&per_page=100" \
    --jq '.check_runs[] | {id, status, conclusion, suite: .check_suite.id} | tojson' >"$w/pr-gates" ||
    ! gates=$(jq -rs 'group_by(.suite) | map(sort_by(.id) | last)
      | if length == 0 then "none"
        elif all(.[]; .conclusion == "success") then "pass"
        else map(select(.conclusion != "success") | .conclusion // .status // "pending") | first end' \
      "$w/pr-gates" 2>/dev/null); then
    mark "Security: #$mpr pr-gates"
    return 1
  fi
  # Every status ever posted on the merged head and on the squash (the list,
  # not the combined status, so an older entry still counts).
  if ! "$GH" api --hostname github.com --paginate "repos/$REPO/commits/$mhead/statuses?per_page=100" \
    --jq '.[] | tojson' >"$w/head-statuses" ||
    ! "$GH" api --hostname github.com --paginate "repos/$REPO/commits/$sha/statuses?per_page=100" \
      --jq '.[] | tojson' >"$w/squash-statuses" ||
    ! jq -s . "$w/head-statuses" >"$w/head-statuses.json" 2>/dev/null ||
    ! conditions=$(cat "$w/head-statuses" "$w/squash-statuses" | jq -s 'any(.[]; .context? == "security-conditions")' 2>/dev/null); then
    mark "Security: #$mpr statuses"
    return 1
  fi
  verdict=$(security_verdict "$w/head-statuses.json")
  review=none reviewWhy='' checked=null checkedWhy=''
  if [ "$verdict" != pass ] || [ "$conditions" = true ]; then
    if ! "$GH" api --hostname github.com --paginate "repos/$REPO/issues/$mpr/comments?per_page=100" \
      --jq '.[] | {id, created_at, author_association, body} | tojson' >"$w/comments"; then
      mark "Security: #$mpr comments"
      return 1
    fi
    if [ "$verdict" != pass ]; then
      reviewWhy=$(signed_comment "$w/comments" "dorkos-security-review v1 repo=$REPO pr=$mpr head=$mhead verdict=pass" \
        dorkos-security-review "$w/allowed_signers" "$w")
      case $? in 0) review=pass ;; 1) ;; *) mark "Security: #$mpr comments"; return 1 ;; esac
    fi
    if [ "$conditions" = true ]; then
      checkedWhy=$(signed_comment "$w/comments" "dorkos-security-checked v1 repo=$REPO pr=$mpr sha=$sha" \
        dorkos-security-checked "$w/allowed_signers" "$w")
      case $? in 0) checked='"pass"' ;; 1) checked='"none"' ;; *) mark "Security: #$mpr comments"; return 1 ;; esac
    fi
  fi
  # No sign-off, and the merge-tail app's auto-revert branch in this repository:
  # is it an exact revert (as pr-gates lets one merge with no sign-off)? A
  # title, a label or a trailer is never asked; any other PR is not.
  if [ "$verdict" != pass ] && [ "$review" != pass ] &&
    jq -e --arg app "$MERGE_TAIL_APP" --arg repo "$REPO" \
      '.author == $app and .authorType == "Bot" and .headRepo == $repo and (.ref // "" | test("^auto-revert/[0-9a-f]{12}$"))' \
      <<<"$raw" >/dev/null 2>&1; then
    # Not in a subshell: `mark` must reach facts' list.
    revert_facts "$mpr" "$mhead" "$sha" "$w" "$hsha" "$p" "$base" >"$w/revert.json" || return 1
    revert=$(cat "$w/revert.json")
  fi
  # Rule 6: does its squash touch PM-owned text, and the PM GOs on it.
  pm_facts "$sha" "$mpr" "$w" >"$w/pm.json" || return 1
  jq -c -n --arg sha "$sha" --argjson pr "$mpr" --arg head "$mhead" --arg verdict "$verdict" \
    --arg review "$review" --arg reviewWhy "$reviewWhy" --argjson conditions "$conditions" \
    --argjson checked "$checked" --arg checkedWhy "$checkedWhy" --arg gates "$gates" --argjson revert "$revert" \
    --slurpfile pm "$w/pm.json" \
    '{sha: $sha, pr: $pr, head: $head, backmerge: false, gates: $gates, verdict: $verdict, review: $review,
      reviewWhy: $reviewWhy, conditions: $conditions, checked: $checked, checkedWhy: $checkedWhy, revert: $revert,
      pm: $pm[0]}'
}

# QA's GO (rule 5): a comment from the repository's OWNER, MEMBER or
# COLLABORATOR association with a line that is exactly
# `dorkos-qa-go v1 repo=$repo version=X.Y.Z p=$p`, give or take surrounding
# whitespace, and a line of its own that is an agent provenance line (either
# name readers accept) whose agent is $qa. Over one issue's comments, one JSON
# object per line; prints one "<version> <p> comment <id>" per such line that
# names P (any version) or this version (any p), oldest comment first.
# shellcheck disable=SC2016 # $repo, $p, $version, $qa and $c are jq variables, not shell ones.
QA_GO_JQ='[ .[] | select(type == "object" and (.body | type) == "string" and (.body | length) <= 16384
      and (.author_association as $a | ["OWNER", "MEMBER", "COLLABORATOR"] | any(. == $a))
      and ([.body | gsub("\r"; "") | split("\n")[] | sub("^\\s+"; "") | sub("\\s+$"; "")
            | capture("^<!--\\s*(agent|flow):provenance\\s+(?<j>\\{.*\\})\\s*-->$").j
            | (try fromjson catch null) | objects | .agent] | any(. == $qa))) as $c
    | $c.body | gsub("\r"; "") | split("\n")[] | sub("^\\s+"; "") | sub("\\s+$"; "")
    | capture("^dorkos-qa-go v1 repo=(?<r>[^ ]+) version=(?<v>(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)) p=(?<p>[^ ]+)$")
    | select(.r == $repo and (.p == $p or .v == $version)) | {v, p, c: $c} ]
  | sort_by(.c.created_at // "", .c.id // 0) | .[] | "\(.v) \(.p) comment \(.c.id // "?")"'

# The PM's GO (rule 6): over one PR's comments, one JSON object per line, every
# line that is exactly `dorkos-pm-go v1 repo=$repo pr=$pr head=<40 hex>`, give
# or take surrounding whitespace, in a comment from the repository's OWNER,
# MEMBER or COLLABORATOR association that has a line of its own that is an
# agent provenance line (either name readers accept) whose agent is $pm. An
# array of {pr, head, comment}, oldest first. Not signed, like QA's GO.
# shellcheck disable=SC2016 # $repo, $pr, $pm and $c are jq variables, not shell ones.
PM_GO_JQ='[ .[] | select(type == "object" and (.body | type) == "string" and (.body | length) <= 16384
      and (.author_association as $a | ["OWNER", "MEMBER", "COLLABORATOR"] | any(. == $a))
      and ([.body | gsub("\r"; "") | split("\n")[] | sub("^\\s+"; "") | sub("\\s+$"; "")
            | capture("^<!--\\s*(agent|flow):provenance\\s+(?<j>\\{.*\\})\\s*-->$").j
            | (try fromjson catch null) | objects | .agent] | any(. == $pm))) as $c
    | $c.body | gsub("\r"; "") | split("\n")[] | sub("^\\s+"; "") | sub("\\s+$"; "")
    | capture("^dorkos-pm-go v1 repo=(?<r>[^ ]+) pr=(?<n>[1-9][0-9]{0,9}) head=(?<h>[0-9a-f]{40})$")
    | select(.r == $repo and .n == $pr) | {pr: (.n | tonumber), head: .h, comment: "comment \($c.id // "?")", t: ($c.created_at // "")} ]
  | sort_by(.t) | map(del(.t))'

# qa_runs_read: release-qa.yml's dispatches on main, one page, newest first,
# as a JSON array of the fields rule 5 checks on each. Exit 1 when the read
# fails. The query's filters only narrow the list; decide checks every field.
qa_runs_read() {
  local raw
  raw=$("$GH" api --hostname github.com "repos/$REPO/actions/workflows/release-qa.yml/runs?event=workflow_dispatch&branch=main&per_page=100" \
    --jq '[.workflow_runs[] | {id, path, head_branch, event, status, conclusion, display_title, created_at,
      repository: .repository.full_name}]') || return 1
  jq -ce 'arrays' <<<"$raw" 2>/dev/null || return 1
}

# qa_run <X.Y.Z> <P> <tip>: the newest release-qa run for exactly this version,
# P and release-branch tip (rule 5's checks, status and conclusion aside): none,
# pending, success or failure (any other conclusion). A run for an older tip is
# not this one, so it is none. Exit 2 when the runs cannot be read.
qa_run() {
  local runs
  runs=$(qa_runs_read) || err "could not read the release-qa runs"
  jq -r --arg repo "$REPO" --arg v "$1" --arg p "$2" --arg tip "$3" "$QA_RUN_DEF"'qa_runs($repo; $v; $p; $tip)
    | sort_by(.created_at // "", .id // 0) | last
    | if . == null then "none" elif .status != "completed" then "pending"
      elif .conclusion == "success" then "success" else "failure" end' <<<"$runs" ||
    err "could not read the release-qa runs"
}

# shipped_from <X.Y.Z>: where release vX.Y.Z's tag meets main (its P), or
# nothing when there is no such tag. Exit 1 when a read fails.
shipped_from() {
  local v=$1 raw type sha
  [[ "$v" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || return 1
  raw=$("$GH" api --hostname github.com "repos/$REPO/git/matching-refs/tags/v$v" \
    --jq ".[] | select(.ref == \"refs/tags/v$v\") | \"\(.object.type) \(.object.sha)\"") || return 1
  [ -n "$raw" ] || return 0
  read -r type sha <<<"$raw" || return 1
  if [ "$type" = tag ]; then
    raw=$("$GH" api --hostname github.com "repos/$REPO/git/tags/$sha" --jq '"\(.object.type) \(.object.sha)"') || return 1
    read -r type sha <<<"$raw" || return 1
  fi
  [ "$type" = commit ] && [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  raw=$("$GH" api --hostname github.com "repos/$REPO/compare/main...$sha" --jq .merge_base_commit.sha) || return 1
  [[ "$raw" =~ ^[0-9a-f]{40}$ ]] || return 1
  echo "$raw"
}

# security_facts <version> <P> <main head sha> <workdir> [<tip>]: rules 4 and 5's
# facts, as SEC (JSON). A failed read is named through `mark` and leaves SEC null.
security_facts() {
  local version=$1 p=$2 hsha=$3 w=$4 tip=${5:-} raw n issue why rc prev base type sha merges line
  local picks src list ok=null go=null found shipped v range
  local drift=null qaRuns=null green=false
  : >"$w/qa-go-other"
  : >"$w/qa-go-drift"
  SEC=null
  # Main's signers, at the head it compared, never a checkout's.
  if ! "$GH" api --hostname github.com "repos/$REPO/contents/ci/security/allowed_signers?ref=$hsha" \
    --jq '.content | gsub("\n"; "") | @base64d' >"$w/allowed_signers"; then
    mark 'Security signers'
    return
  fi

  # RELEASE-OK for exactly this version and P, on one of the 10 newest issues
  # labelled release-ok: then the range since the previous release is not
  # read. It never covers the picks after P, which are read either way. QA's
  # GO for exactly this version and P, on the same issues (rule 5).
  if ! raw=$("$GH" api --hostname github.com "repos/$REPO/issues?labels=release-ok&state=all&sort=created&direction=desc&per_page=10" \
    --jq '.[].number') || { [ -n "$raw" ] && grep -qvE '^[0-9]+$' <<<"$raw"; }; then
    mark 'release-ok issues (Security RELEASE-OK, QA GO)'
    return
  fi
  for issue in $raw; do
    if ! "$GH" api --hostname github.com --paginate "repos/$REPO/issues/$issue/comments?per_page=100" \
      --jq '.[] | {id, created_at, author_association, body} | tojson' >"$w/release-ok"; then
      mark 'release-ok issues (Security RELEASE-OK, QA GO)'
      return
    fi
    if [ "$ok" = null ]; then
      why=$(signed_comment "$w/release-ok" "dorkos-security-release-ok v1 repo=$REPO version=$version p=$p" \
        dorkos-security-release-ok "$w/allowed_signers" "$w")
      rc=$?
      if [ "$rc" -eq 0 ]; then
        ok=$(jq -cn --argjson issue "$issue" --arg comment "$why" --arg version "$version" --arg p "$p" \
          '{issue: $issue, comment: $comment, version: $version, p: $p}')
      elif [ "$rc" -ne 1 ]; then
        mark 'Security RELEASE-OK'
        return
      fi
    fi
    if [ "$go" = null ]; then
      if ! found=$(jq -rs --arg repo "$REPO" --arg p "$p" --arg version "$version" --arg qa "$QA_AGENT" \
        "$QA_GO_JQ" "$w/release-ok" 2>/dev/null); then
        mark 'QA GO'
        return
      fi
      why=$(awk -v v="$version" -v p="$p" 'NF == 4 && $1 == v && $2 == p { l = $3 " " $4 } END { if (l != "") print l }' <<<"$found")
      [ -z "$why" ] || go=$(jq -cn --argjson issue "$issue" --arg comment "$why" --arg version "$version" --arg p "$p" \
        '{issue: $issue, comment: $comment, version: $version, p: $p}')
      # A GO naming P with another version: a rollback may reuse it (below).
      awk -v v="$version" -v p="$p" -v i="$issue" 'NF == 4 && $1 != v && $2 == p { print i, $1, $3, $4 }' \
        <<<"$found" >>"$w/qa-go-other"
      # A GO for this version at another full P: QA checked a commit this
      # release has moved off (below).
      awk -v v="$version" -v p="$p" -v i="$issue" 'NF == 4 && $1 == v && $2 != p && $2 ~ /^[0-9a-f]{40}$/ { print i, $2, $3, $4 }' \
        <<<"$found" >>"$w/qa-go-drift"
    fi
    [ "$ok" = null ] || [ "$go" = null ] || break
  done
  # A rollback to a commit that already shipped (DOR-5689): QA already checked
  # P when an older version shipped from it, so that version's GO stands. Its
  # tag must meet main at P. The three newest such versions are tried.
  if [ "$go" = null ] && [ -s "$w/qa-go-other" ]; then
    while read -r issue v why; do
      if ! shipped=$(shipped_from "$v"); then
        mark "QA GO: where v$v shipped from"
        return
      fi
      if [ "$shipped" = "$p" ]; then
        go=$(jq -cn --argjson issue "$issue" --arg comment "$why" --arg version "$v" --arg p "$p" --arg shipped "$shipped" \
          '{issue: $issue, comment: $comment, version: $version, p: $p, shipped: $shipped}')
        break
      fi
    done < <(jq -nRr --arg cur "$version" '
      def semver: split(".") | map(tonumber);
      [inputs | split(" ") | select(length == 4) | {i: .[0], v: .[1], c: "\(.[2]) \(.[3])"}
        | select((.v | semver) < ($cur | semver))]
      | group_by(.v) | map(last) | sort_by(.v | semver) | reverse | .[:3][] | "\(.i) \(.v) \(.c)"' \
      "$w/qa-go-other" 2>/dev/null)
  fi
  # No GO comment counts: a green release-qa run for exactly this version, P
  # and tip stands as the GO (DOR-5740). decide checks every field of every run.
  if [ "$go" = null ]; then
    if ! qaRuns=$(qa_runs_read); then
      mark 'QA GO: release-qa runs'
      return
    fi
    jq -e --arg repo "$REPO" --arg v "$version" --arg p "$p" --arg tip "$tip" "$QA_RUN_DEF"'qa_runs($repo; $v; $p; $tip) | qa_green' \
      <<<"$qaRuns" >/dev/null 2>&1 && green=true
  fi
  # No GO for this P, but one for this version at another commit Q (DOR-5689:
  # #5538 merged after 0.151.0's P while the release waited): the release has
  # moved off the commit QA checked. Name what moved in, so the refusal says
  # why the GO does not count. The newest such GO: the first issue's last.
  if [ "$go" = null ] && [ "$green" = false ] && [ -s "$w/qa-go-drift" ]; then
    read -r issue sha why < <(awk -v i="$(head -n1 "$w/qa-go-drift" | cut -d' ' -f1)" '$1 == i { l = $0 } END { print l }' \
      "$w/qa-go-drift")
    if ! raw=$("$GH" api --hostname github.com "repos/$REPO/compare/$sha...$p?per_page=100" \
      --jq '{status, ahead_by, prs: [.commits[] | .commit.message | split("\n")[0] | capture("\\(#(?<n>[0-9]+)\\)$").n | tonumber]}') ||
      ! drift=$(jq -c --argjson issue "$issue" --arg comment "$why" --arg q "$sha" \
        'select((.status | type) == "string" and (.ahead_by | type) == "number")
         | {issue: $issue, comment: $comment, p: $q, status, ahead: .ahead_by, prs}' <<<"$raw" 2>/dev/null) ||
      [ -z "$drift" ]; then
      mark 'QA GO: what moved since QA checked'
      return
    fi
  fi

  # Rule 6's list and rule, main's copy at the head it compared.
  if ! pm_rule "$hsha" "$w"; then
    mark 'PM GO: main path list'
    return
  fi

  merges='[]' prev='' base=''
  # Read under a RELEASE-OK too: it stands in for rule 4, never for rule 6.
  # The previous release: the newest vX.Y.Z tag below this version, at its commit.
  if ! raw=$("$GH" api --hostname github.com --paginate "repos/$REPO/git/matching-refs/tags/v" --jq '.[].ref') ||
    ! prev=$(jq -rRs --arg v "$version" '($v | split(".") | map(tonumber)) as $cur
      | [split("\n")[] | ltrimstr("refs/tags/v")
         | select(test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$")) | split(".") | map(tonumber)
         | select(. < $cur)] | sort | last // empty | map(tostring) | join(".")' <<<"$raw") || [ -z "$prev" ]; then
    mark 'Security: previous release tag'
    return
  fi
  if ! raw=$("$GH" api --hostname github.com "repos/$REPO/git/ref/tags/v$prev" --jq '"\(.object.type) \(.object.sha)"') ||
    ! read -r type sha <<<"$raw"; then
    mark 'Security: previous release tag'
    return
  fi
  if [ "$type" = tag ]; then
    raw=$("$GH" api --hostname github.com "repos/$REPO/git/tags/$sha" --jq '"\(.object.type) \(.object.sha)"') &&
      read -r type sha <<<"$raw" || type=''
  fi
  if [ "$type" != commit ] || ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    mark 'Security: previous release tag'
    return
  fi
  base=$sha

  # Main's first-parent history from P back to where that release meets it.
  if ! raw=$("$GH" api --hostname github.com --paginate "repos/$REPO/compare/$base...$p?per_page=100" \
    --jq '{ahead_by, commits: [.commits[] | {sha, parents: [.parents[].sha], message: .commit.message}]}') ||
    ! merges=$(jq -cs --arg p "$p" '(map(.commits) | add // []) as $c
      | if length == 0 or ($c | length) != .[0].ahead_by then error("short") else
        ($c | map({key: .sha, value: .}) | from_entries) as $by
        | def back: if $by[.] == null then empty else ., ($by[.].parents[0] // empty | back) end;
        [$p | back | {sha: ., subject: ($by[.].message | split("\n")[0])}] end' <<<"$raw" 2>/dev/null); then
    mark 'Security: merges since the previous release'
    return
  fi
  # range: every merge since the previous release; merges: rule 4's read of
  # it, none under a RELEASE-OK.
  range=$merges
  [ "$ok" = null ] || merges='[]'
  # The release branch after P: each commit a pick (its one source on main) or
  # the release commit, which is skipped. Anything else has no source.
  picks='[]'
  if [ -n "$tip" ]; then
    if ! raw=$("$GH" api --hostname github.com --paginate "repos/$REPO/compare/$p...$tip?per_page=100" \
      --jq '{status, ahead_by, behind_by, commits: [.commits[] | {sha, message: .commit.message}]}') ||
      ! picks=$(jq -cs --arg version "$version" '(map(.commits) | add // []) as $c
        | if length == 0 or (.[0].status as $st | ["ahead", "identical"] | index($st)) == null or .[0].behind_by != 0
             or ($c | length) != .[0].ahead_by or any($c[]; .sha | test("^[0-9a-f]{40}$") | not)
          then error("short") else
          [$c[] | (.message | split("\n") | map(sub("^\\s+"; "") | sub("\\s+$"; ""))) as $l
            | [$l[] | capture("^\\(cherry picked from commit (?<s>[a-f0-9]{40})\\)$").s] as $src
            | if ($src | length) == 1 then {pick: .sha, source: $src[0], trailer: "one"}
              elif ($src | length) == 0 and $l[0] == "chore(release): v\($version)" then empty
              else {pick: .sha, source: null, trailer: (if ($src | length) == 0 then "none" else "many" end)} end] end' \
        <<<"$raw" 2>/dev/null); then
      mark 'Security: the release branch after P'
      return
    fi
  fi
  n=$(( $(jq length <<<"$merges") + $(jq length <<<"$picks") ))
  if [ "$n" -gt "$MAX_SECURITY_MERGES" ]; then
    SEC=$(jq -cn --arg prev "$prev" --arg base "$base" --argjson n "$n" --arg tip "$tip" --argjson ok "$ok" --argjson go "$go" --argjson drift "$drift" --argjson qaRuns "$qaRuns" \
      '{previous: (if $prev == "" then null else $prev end), base: (if $base == "" then null else $base end),
        releaseOk: $ok, qaGo: $go, qaDrift: $drift, qaRuns: $qaRuns, tooMany: $n, merges: null, pmMerges: null,
        tip: (if $tip == "" then null else $tip end), picks: null}')
    return
  fi

  list=$w/merges.jsonl
  : >"$list"
  while IFS= read -r line; do
    merge_facts "$(jq -r .sha <<<"$line")" "$(jq -r '.subject | capture("\\(#(?<n>[0-9]+)\\)$").n // ""' <<<"$line")" \
      "$w" any "$hsha" "$p" "$base" >>"$list" || return
  done < <(jq -c '.[]' <<<"$merges")
  # Picks after P, each checked by its source on main.
  : >"$w/picks.jsonl"
  if [ -n "$tip" ]; then
    while IFS= read -r line; do
      src=$(jq -r '.source // ""' <<<"$line")
      if [ -z "$src" ]; then
        printf '%s\n' "$line" >>"$w/picks.jsonl"
        continue
      fi
      merge_facts "$src" '' "$w" main "$hsha" "$p" "$base" >"$w/pick.json" || return
      jq -c --argjson pick "$line" '$pick + .' "$w/pick.json" >>"$w/picks.jsonl" || {
        mark 'Security: the release branch after P'
        return
      }
    done < <(jq -c '.[]' <<<"$picks")
  fi
  # Rule 6 under a RELEASE-OK: each merge in the range, for the PM GO alone.
  : >"$w/pm-merges.jsonl"
  if [ "$ok" != null ]; then
    while IFS= read -r line; do
      pm_merge_facts "$(jq -r .sha <<<"$line")" "$(jq -r '.subject | capture("\\(#(?<n>[0-9]+)\\)$").n // ""' <<<"$line")" \
        "$w" >>"$w/pm-merges.jsonl" || return
    done < <(jq -c '.[]' <<<"$range")
  fi
  SEC=$(jq -cn --arg prev "$prev" --arg base "$base" --arg tip "$tip" --argjson ok "$ok" --argjson go "$go" --argjson drift "$drift" --argjson qaRuns "$qaRuns" \
    --slurpfile merges "$list" --slurpfile picks "$w/picks.jsonl" --slurpfile pmMerges "$w/pm-merges.jsonl" \
    '{previous: (if $prev == "" then null else $prev end), base: (if $base == "" then null else $base end),
      releaseOk: $ok, qaGo: $go, qaDrift: $drift, qaRuns: $qaRuns, tooMany: 0, merges: (if $ok == null then $merges else null end),
      pmMerges: (if $ok == null then null else $pmMerges end),
      tip: (if $tip == "" then null else $tip end), picks: (if $tip == "" then null else $picks end)}') || {
    SEC=null
    mark 'Security: merges since the previous release'
  }
}

facts() {
  local version=$1 p=$2 tip=${3:-} unreadable=() raw
  local head='null' compare='null' subject='' pr=0 open='null' required='null' runs='[]' checks='null' suites='null'
  local rw='null' qruns='null' lib SEC=null
  # mark <what>: note a failed read.
  mark() { unreadable+=("$1"); }

  if raw=$("$GH" api --hostname github.com "repos/$REPO/commits/main" --jq .sha) && [[ "$raw" =~ ^[0-9a-f]{40}$ ]]; then
    head="\"$raw\""
  else mark 'main head'; fi

  if [ "$head" != null ]; then
    # Oldest first, every page: P..main with each commit's parents and message.
    if raw=$("$GH" api --hostname github.com --paginate "repos/$REPO/compare/$p...$(jq -r . <<<"$head")?per_page=100" \
      --jq '{status, ahead_by, behind_by, commits: [.commits[] | {sha, parents: [.parents[].sha], message: .commit.message}]}') &&
      compare=$(jq -cs 'if length == 0 then error("empty") else {status: .[0].status, ahead_by: .[0].ahead_by,
        behind_by: .[0].behind_by, commits: (map(.commits) | add)} end' <<<"$raw" 2>/dev/null); then :
    else compare='null'; mark 'main history'; fi
    if raw=$("$GH" api --hostname github.com "repos/$REPO/contents/ci/required-checks.json?ref=$(jq -r . <<<"$head")" \
      --jq '.content | gsub("\n"; "") | @base64d | fromjson | .contexts') &&
      jq -e 'type == "array" and length > 0 and all(type == "string")' <<<"$raw" >/dev/null 2>&1; then
      required=$(jq -c . <<<"$raw")
    else mark 'required checks'; fi
    # main's ids of the workflows an organization ruleset can require, read from
    # its jq module at the same head and resolved there.
    lib=$(mktemp -d) || err "no temp dir"
    if "$GH" api --hostname github.com "repos/$REPO/contents/.github/scripts/required-workflow-runs.jq?ref=$(jq -r . <<<"$head")" \
      --jq '.content | gsub("\n"; "") | @base64d' >"$lib/required-workflow-runs.jq" &&
      raw=$(jq -nc -L "$lib" 'include "required-workflow-runs"; required_workflows' 2>/dev/null) &&
      jq -e 'type == "object" and length > 0' <<<"$raw" >/dev/null 2>&1; then
      rw=$raw
    else mark 'required workflow ids'; fi
    rm -rf "$lib"
  fi

  if raw=$("$GH" api --hostname github.com "repos/$REPO/commits/$p" --jq '.commit.message | split("\n")[0]'); then
    subject=$raw
  else mark 'P commit'; fi
  if raw=$("$GH" api --hostname github.com "repos/$REPO/commits/$p/pulls" --jq '[.[] | select(.merged_at != null)] | first | .number // 0') &&
    [[ "$raw" =~ ^[0-9]+$ ]]; then
    pr=$raw
  else mark 'P pull request'; fi
  if raw=$("$GH" api --hostname github.com "repos/$REPO/pulls?state=open&head=${REPO%%/*}:auto-revert/${p:0:12}" --jq 'length > 0') &&
    [[ "$raw" =~ ^(true|false)$ ]]; then
    open=$raw
  else mark 'open auto-revert PRs'; fi

  local w wfs
  read -ra wfs <<<"$FULL_RUN_WORKFLOWS"
  for w in ${wfs[@]+"${wfs[@]}"}; do
    if raw=$("$GH" api --hostname github.com "repos/$REPO/actions/workflows/$w/runs?head_sha=$p&per_page=100" \
      --jq '{total: .total_count, runs: [.workflow_runs[] | {id, event, status, conclusion, head_sha, head_branch, created_at, path}]}') &&
      jq -e '(.runs | length) == .total' <<<"$raw" >/dev/null 2>&1; then
      runs=$(jq -c --argjson acc "$runs" --arg w "$w" '$acc + [.runs[] | . + {workflow: $w}]' <<<"$raw")
    else mark "$w runs"; fi
  done

  # Every attempt of every GitHub Actions check run on P (decide takes the latest
  # per suite, and sees both copies of a required workflow), and the build (suite)
  # that made each. Suites keep appearing on main commits (workflow_run), so a
  # count that moved between pages is read again, up to three times.
  if checks=$(paged "repos/$REPO/commits/$p/check-runs?app_id=$ACTIONS_APP_ID&filter=all&per_page=100" \
    '{total: .total_count, items: [.check_runs[] | {id, name, status, conclusion, app_id: .app.id, suite: .check_suite.id}]}'); then :
  else checks='null'; mark 'check runs'; fi
  if suites=$(paged "repos/$REPO/commits/$p/check-suites?app_id=$ACTIONS_APP_ID&per_page=100" \
    '{total: .total_count, items: [.check_suites[] | {id, head_branch, app_id: .app.id}]}'); then :
  else suites='null'; mark 'check suites'; fi
  # Which workflow made each merge-queue build's suite on P: a required workflow
  # counts by workflow id (rule 3).
  if qruns=$(paged "repos/$REPO/actions/runs?head_sha=$p&event=merge_group&per_page=100" \
    '{total: .total_count, items: [.workflow_runs[] | {id, suite: .check_suite_id, workflow_id}]}'); then :
  else qruns='null'; mark 'queue runs'; fi

  # Rule 4: Security read every merge since the previous release.
  if [ "$head" != null ]; then
    lib=$(mktemp -d) || err "no temp dir"
    security_facts "$version" "$p" "$(jq -r . <<<"$head")" "$lib" "$tip"
    rm -rf "$lib"
  fi

  local events workflows list
  read -ra list <<<"$FULL_RUN_EVENTS"
  events=$(jq -cn '$ARGS.positional' --args ${list[@]+"${list[@]}"})
  workflows=$(jq -cn '$ARGS.positional' --args ${wfs[@]+"${wfs[@]}"})
  jq -n --arg version "$version" --arg p "$p" --arg repo "$REPO" --argjson head "$head" --argjson compare "$compare" \
    --arg subject "$subject" --argjson pr "$pr" --argjson open "$open" --argjson required "$required" \
    --argjson runs "$runs" --argjson checks "$checks" --argjson suites "$suites" --argjson events "$events" \
    --argjson workflows "$workflows" --argjson rw "$rw" --argjson qruns "$qruns" --argjson security "$SEC" \
    --args '{version: $version, p: $p, repo: $repo, mainHead: $head,
      unreadable: $ARGS.positional, compare: $compare, pSubject: $subject, pr: $pr, revertPrOpen: $open,
      fullRuns: {workflows: $workflows, events: $events, runs: $runs},
      required: $required, checkRuns: $checks, suites: $suites,
      requiredWorkflows: $rw, queueRuns: $qruns, security: $security}' ${unreadable[@]+"${unreadable[@]}"}
}

case "${1:-}" in
  decide) [ $# -eq 2 ] || usage; decide "$2" ;;
  facts)
    { [ $# -eq 3 ] || { [ $# -eq 4 ] && [[ "$4" =~ ^[0-9a-f]{40}$ ]]; }; } &&
      [[ "$2" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] && [[ "$3" =~ ^[0-9a-f]{40}$ ]] || usage
    facts "$2" "$3" "${4:-}"
    ;;
  qa-run)
    [ $# -eq 4 ] && [[ "$2" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] && [[ "$3" =~ ^[0-9a-f]{40}$ ]] &&
      [[ "$4" =~ ^[0-9a-f]{40}$ ]] || usage
    qa_run "$2" "$3" "$4"
    ;;
  *) usage ;;
esac
