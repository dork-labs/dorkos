---
id: 261228-041838
title: The server and db suites declare the better-sqlite3 check they load
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

The server and db Vitest configs now load `scripts/lib/native-sqlite-setup.mjs`, which stops the run when
`better-sqlite3` was built for another Node. Both configs read it from outside their package, and a pull
request runs only the suites whose turbo hash its change moved (261031-170302). Undeclared, a change that
breaks only those files would skip the two suites it breaks.

`@dorkos/server#test` gains `scripts/lib/native-sqlite*.mjs` as an input. `@dorkos/db#test` gets its own
entry: the base `test` task plus that input, because turbo replaces a task's `inputs` and does not merge
them.

No rate to target. Checks: a one-line change to a `native-sqlite*.mjs` file runs the server and db suites,
and no other suite's hash moves because of the new entry. Revert by removing both inputs together with the
setup file.
