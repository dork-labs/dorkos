---
id: 261210-152436
title: No machine-specific paths in code (typecheck and policy step)
kind: hygiene
status: active
actor: agent
gates:
  - wf.typecheck.typecheck
  - wf.typecheck.policy
prs: []
ratchet-release: []
field-changes: []
---

On 2026-12-09 the maintainer's external SSD came unplugged. Two files had its
mount path written in: the replay demo's home root and the folder-allows binary
test (`/Volumes/ext-ssd-1/...`). macOS leaves an unwritable folder where a drive
was, so both failed on that Mac and passed everywhere else. #5495 moves them
to `DORKOS_TEST_HOMES` or `os.tmpdir()`. This step stops the next one.

`scripts/check-machine-paths.sh` uses `git grep` to scan tracked code and config
(ts, tsx, js, mjs, cjs, sh, py, swift, yml, yaml, json) for the real machine
names it lists: the maintainer's home folder and two of their drives.
Placeholder paths such as `/Users/kai` or `/Volumes/Data` are not flagged, so
the roughly 340 files whose fixtures use them stay as they are. Files that name
the machine on purpose sit in the script's ALLOWED list, each with its reason:
the approve-policy tests, the attended agent-computer qualify script, the
frozen 2026-09 audit reference scripts, `specs/` task records and the visual
companion's state. Two hook install comments now use a placeholder instead.
The script checks itself:

- it refuses to pass if it scans fewer than 1,000 files;
- a failed `git grep` counts as a failure;
- it must catch three real-path samples and leave three placeholders alone.

It runs in both `typecheck` and `policy`, beside the retired-vocabulary gate
and for the same reason: both are required, unfiltered and report on
`merge_group`. It needs only git, and takes under a second. No required check,
deadline, shard, retry or coverage rule changes. Revert by removing the two
steps; the script is safe to keep.
