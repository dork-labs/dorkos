# pr-watch

Watch one GitHub pull request from a terminal, a script or a CI job. It reports each change once: merged, closed, checks failed or passed, a review, a comment. It needs nothing from DorkOS.

```bash
node packages/pr-watch/src/cli.ts acme/site#123
node packages/pr-watch/src/cli.ts https://github.com/acme/site/pull/123 --events merged,checks_failed --json
node packages/pr-watch/src/cli.ts acme/site#123 --exec ./notify.sh       # each change as JSON on stdin
node packages/pr-watch/src/cli.ts acme/site#123 --webhook https://example.test/hook
node packages/pr-watch/src/cli.ts acme/site#123 --state pr.json --once    # one poll, for a scheduled job
```

It reads GitHub with `GH_TOKEN` or `GITHUB_TOKEN`, or else your `gh` sign-in. It exits 0 once the pull request is merged or closed, or its time runs out. `--help` lists every option.

Each change has an `eventId` that stays the same however often the change is seen, so a receiver can drop repeats. A program or web address that fails to take a change gets it again on the next poll.

## Inside DorkOS

The PR Watcher mini app (`apps/server/src/core-extensions/pr-watcher/`) is a thin layer on this package: it reads GitHub through the person's GitHub connection and turns each change into a wake for the chat that asked. GitHub events are optional: when the person subscribes PR Watcher to them in Settings, an event makes it check that pull request sooner. PR Watcher never subscribes itself, and it keeps checking on its own schedule either way, so the same change is still one wake. A mini app may not import a package, so it carries an exact copy of `src/watch-core.ts`. After changing that file, run `pnpm --filter @dorkos/pr-watch sync`; a test fails while the copies differ.
