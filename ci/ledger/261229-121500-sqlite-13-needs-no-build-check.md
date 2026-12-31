---
id: 261229-121500
title: The better-sqlite3 build check goes, because 13 has no wrong build
kind: hygiene
status: reverted
actor: agent
gates: [wf.cli-smoke-test.old-linux]
prs: []
ratchet-release: []
field-changes: []
---

`better-sqlite3` 13 uses Node-API and ships one binary per platform, which every Node we support and
Electron load. The mismatch that `scripts/lib/native-sqlite*.mjs` caught can't happen, so the check, the
repair after `pnpm install`, their suite and the two turbo inputs 261228-041838 added all go.

`desktop-smoke`, `desktop-release` and the Windows packaging jobs now rebuild only `node-pty`.

The new `old-linux` job in `cli-smoke-test` covers what 13 takes away: its Linux binary needs glibc 2.34.
On Debian 11 it proves the CLI says so before it touches data, and that going back a version works.
It also starts the CLI on Alpine.

No rate to target. Check: the server and db suites run, and the packaged app opens its database in
`desktop-smoke`. To undo it, revert the pull request that adds this entry.

**Reverted.** 13 frees a prepared query only when the event loop gets a turn (WiseLibs/better-sqlite3#1535),
and 0.168.0's release test failed on memory and second start. `better-sqlite3` is back at 12.11.1, with the
build check, the repair, their suite and the turbo inputs. The `old-linux` job is gone: 12's binary runs there.
