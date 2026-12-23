---
id: 261222-233114
title: creating-pull-requests names PR Watcher's tool first; the watch script stays for the merge queue and outside DorkOS
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

PR Watcher (spec `one-wake-and-watchers` O10) wakes a DorkOS chat once for each change to a
pull request, so an agent no longer has to keep a turn alive around `watch-prs.sh`. The skill's
watch section now tells an agent in a DorkOS chat to call `watch_pull_request` and end its turn,
and to ask the person to turn PR Watcher on when the tool is not offered (O11, §11.7).

The script stays, unchanged, for what the tool cannot see yet: merge-queue states (`EJECTED`,
`CONFLICTING`, `AUTO_MERGE_OFF`) and sessions outside DorkOS, where the `pr-watch` command is
named too.

Docs only: no gate, script or required check changes, so no metric should move. Revert if agents
in DorkOS chats stop noticing failed checks or merges they used to catch with the script.
