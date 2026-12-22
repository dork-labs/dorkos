#!/usr/bin/env bash
# Waits until the GitHub release for a tag exists, draft or published, and
# never creates one: a release made here would have no notes (DOR-5713).
#
# WHY IT WAITS SO LONG. The daily release creates the draft in its `surfaces`
# step, after npm publish, about 30 to 40 minutes after the tag push that
# starts publish-community.yml (v0.157.0, v0.158.0, v0.158.1). The old
# ten-minute wait ended before the draft existed, and v0.155.0 to v0.158.1
# each needed a re-run by hand. A release's
# `created_at` is its tagged commit's date, not the draft's, so it cannot say
# when the draft appeared.
#
# It lists the releases and matches tag_name exactly: a writer's token sees
# drafts in the list, and a match is never a prefix (v0.158.1 is not v0.158.10).
#
#   bash scripts/publish-community-wait-for-release.sh <tag> <owner/repo>
#
# COMMUNITY_RELEASE_WAIT_ATTEMPTS (default 120) and
# COMMUNITY_RELEASE_WAIT_SECONDS (default 60) set the wait: two hours.
set -euo pipefail

tag="${1:?usage: publish-community-wait-for-release.sh <tag> <owner/repo>}"
repository="${2:?usage: publish-community-wait-for-release.sh <tag> <owner/repo>}"
attempts="${COMMUNITY_RELEASE_WAIT_ATTEMPTS:-120}"
seconds="${COMMUNITY_RELEASE_WAIT_SECONDS:-60}"

# The tag goes into a jq program below, so only a plain version tag may.
if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "::error::$tag is not a release tag." >&2
  exit 1
fi
if [[ ! "$repository" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "::error::$repository is not owner/repo." >&2
  exit 1
fi

for attempt in $(seq 1 "$attempts"); do
  # A failed list is a miss for this attempt; its own message says why.
  if lines=$(gh api --paginate "repos/$repository/releases?per_page=100" \
    --jq ".[] | select(.tag_name == \"$tag\") | \"\\(.id) \\(.draft)\""); then
    count=$(grep -c . <<<"$lines" || true)
    if [ "$count" -gt 1 ]; then
      echo "::error::There are $count releases for $tag; attach to none of them." >&2
      exit 1
    fi
    if [ "$count" -eq 1 ]; then
      read -r id draft <<<"$lines"
      state=published
      [ "$draft" = true ] && state=draft
      echo "Release $tag found ($state, id $id)."
      exit 0
    fi
  fi
  if [ "$attempt" -lt "$attempts" ]; then
    echo "Release $tag not found yet (attempt $attempt/$attempts); waiting ${seconds}s…"
    sleep "$seconds"
  fi
done
echo "::error::Release $tag does not exist; refusing to create a notes-less release." >&2
exit 1
