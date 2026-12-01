---
id: 261201-082846
title: The rehearsal census matches secrets in any case; the known-failures note names the HTTP status
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Security's nits after reading #4868 and #4869. The census missed an upper-case `Secrets.X`, and GitHub
contexts ignore case. The known-failures note said only "could not be read", so a 403 looked like a network
failure; it now says the HTTP status and nothing else from the error. Nothing measurable should move.
