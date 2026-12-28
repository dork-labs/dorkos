---
id: 261227-232107
title: The release record keeps the inputs of a cut that a bot dispatched
kind: hygiene
status: proposed
actor: agent
gates: [wf.release-publish.record]
prs: []
ratchet-release: []
field-changes: []
---

Follow-up to 261227-154500, from its Security read. That change records a cut dispatched by
`github-actions[bot]` as a backstop with no inputs. If such a cut ever carried inputs, the record hid them.

It is now a backstop only when `version` and `p` are empty and `confirm` is false. Otherwise the record names
the bot and lists the inputs, as it does for a person. `release-wake.yml` sends none, so its records stay the same.

Pinned in `scripts/test-release-record.sh`. Nothing measurable moves. Revert if a cut that `release-wake.yml`
resumed is recorded with a dispatcher.
