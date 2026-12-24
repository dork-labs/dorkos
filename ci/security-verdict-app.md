# The verdict App

How the cloud Security lens's `security-verdict` status can move from GitHub Actions
to a dedicated GitHub App, and back.

`pr-gates` and the release gate count the cloud Security lens's `security-verdict`
status. Who may post it is one pinned line in main's `ci/security/signoff.sh`:

- `SECURITY_VERDICT_BOT_USER_ID=0` (today): a status from `github-actions[bot]`
  counts.
- Any other value is the numeric bot user id of the dedicated **DorkOS Security
  Verdict** App. Only a status whose `creator.id` is that id, and whose creator is a
  `Bot`, counts. A GitHub Actions status no longer does, whatever its name.

`security-verdict.yml` reads the same line (its `poster` job), so the poster and every
reader switch in the same merge. With the App pinned, the posting job enters the
`security-verdict` environment and mints a token from the App's key, narrowed to
`statuses: write`. It reads with the workflow token as before.

Switching it on, in this order:

1. **The owner** creates the App from
   [`security-verdict-app.manifest.json`](security-verdict-app.manifest.json) via
   [GitHub's manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)
   (statuses write, metadata read, no events, no webhook), installs it on **dorkos
   only**, and makes a private key.
2. **The owner** creates the environment `security-verdict` with deployment branches
   limited to `main`, and adds two environment secrets: `SECURITY_VERDICT_APP_CLIENT_ID`
   (the App's client id) and `SECURITY_VERDICT_APP_PRIVATE_KEY` (the key's PEM). They go
   nowhere else.
3. Anyone reads the bot user id, which is public: `gh api '/users/<app-slug>%5Bbot%5D' --jq .id`.
4. A reviewed PR sets the pin to that id and `SECURITY_VERDICT_APP_SINCE` to a UTC
   time shortly after it will merge (`YYYY-MM-DDTHH:MM:SSZ`). It lands like any change
   to `ci/security/`, with Security's signed review.

Until step 4 merges nothing changes. After it, a GitHub Actions verdict created
before `SECURITY_VERDICT_APP_SINCE` still counts, so open PRs and the merges the next
release gate reads need no new review; one created after it never counts. GitHub sets
`created_at`, so a status cannot claim an earlier time. Check the first review run
after the switch: its `security-verdict` status must come from the App. To switch
back, a PR sets the pin to `0`; App verdicts then stop counting, so re-run review on
open PRs.
