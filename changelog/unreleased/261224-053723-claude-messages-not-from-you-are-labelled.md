---
covers:
  - "fix(claude-code): label words that are not the owner's with the SDK origin"
---

### Security

- Messages that didn't come from you are now labelled as such for Claude Code's automatic mode, so its safety check no longer treats them as your own words. That covers a stranger's Telegram or Slack message, another member's room post, a mini app's message, a watcher's wake and an outside agent's message, including one that joins a reply already running.
