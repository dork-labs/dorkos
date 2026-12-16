---
id: 261208-073726
title: The browser-native artifact checkouts keep no token in the repo's git config
kind: hygiene
status: proposed
actor: agent
gates:
  [
    wf.browser-native-release-artifact.build-darwin,
    wf.browser-native-release-artifact.verify-linux-handoff,
  ]
prs: []
ratchet-release: []
field-changes: []
---

Found in Security's merge sweep (#5349). Two of the three checkouts in
`browser-native-release-artifact.yml` (the Mac job and the Linux verify job) left the job token in
`.git/config`. The Mac job has `id-token: write` and runs install scripts, so anything it installs
could read that token. The Windows job already set `persist-credentials: false`.

Both checkouts now set `persist-credentials: false`, as the Windows one does. No later step in
either job uses git credentials: they install, build, attest and upload or download artifacts, and
none runs `git push` or `gh`. Nothing else changes, and no required check changes: hygiene.

Revert if a step in either job starts failing on a git or `gh` call that needs the checkout's token.
