---
id: 270102-052446
title: The age download retries a dropped connection
kind: hygiene
status: proposed
actor: agent
gates: [wf.scripts-test.fixtures]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5098. On Jan 2, 2027 the required `fixtures` check failed on #6737 (run 53251320105, job 164909068542) because one download dropped: `curl: (35) Recv failure: Connection reset by peer`.
`scripts/install-age.sh` already passed `--retry 3`, but curl does not retry a reset connection
unless told to.

**The change:** `--retry-all-errors` on that one `curl`. The pinned SHA-256 check is unchanged and
still runs before anything is unpacked. The review workflow uses the same script.

**Tested** against a local server that resets its first two connections: one connection and no file
with the old flags, three connections and the file with the new one.

**Revert** if a download that can never work (a removed release) makes the job noticeably slower:
three retries wait about 7 seconds in all.
