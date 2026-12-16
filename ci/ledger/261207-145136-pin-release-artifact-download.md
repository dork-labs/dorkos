---
id: 261207-145136
title: Pin the browser-native release artifact's download step to a commit
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.browser-native-release-artifact.verify-linux-handoff
prs: [5323]
ratchet-release: []
field-changes: []
---

## Why

The `verify-linux-handoff` job downloaded the darwin browser build and the Windows OpenCode owner with `actions/download-artifact@v8`, a moving tag. Other release workflows already pin that action to the v8.0.2 commit. A release artifact's download is where a swapped action would matter most, so it gets the same pin. Some non-release jobs (`cli-smoke-test.yml`, `test.yml`, `windows-custody-witness.yml`) still use the tag; they produce no release artifact.

## What changed

Both download steps now use `actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2`. Same version the tag pointed to, so nothing measurable should move.

## Revert if

The pinned commit stops resolving, or the job's downloads fail where the tag worked.
